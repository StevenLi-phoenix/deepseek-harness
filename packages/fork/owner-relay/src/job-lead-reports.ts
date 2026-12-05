/**
 * What the main agent hears from the job lead. Each line of a job-lead answer that begins with `OWNER:` is an item
 * only the owner can act on (an employer step, a verification, a decision, a deadline inside 24 hours): it goes to the
 * main agent at once, and items that arrive within `ownerCoalesceMs` of a forward wait and go together at the end of
 * that window. The rest of every answer is held; when the lead has had no running turn for `quietMs` (its run ended),
 * or `digestMaxMs` after the first held answer while it keeps running, the newest held answer goes as one digest.
 * The number of main-agent turns therefore depends on time, not on how many answers the lead writes. A held answer
 * that is not the newest is not forwarded; it stays in the job lead's Session log.
 */

import { errorText } from '@deepseek-ai/dsh-service-kit'
import { truncateForwardedText } from './rules.ts'

/** A line that is an item for the owner; the marker stays on the forwarded line. */
const OWNER_LINE = /^\s*OWNER:/u

/** Timing of the job-lead reports, in milliseconds. */
export interface JobLeadReportTiming {
  /** After an owner item is forwarded, later items wait this long and go together. */
  readonly ownerCoalesceMs: number
  /** The lead has had no running turn this long: its held answers go as one digest. */
  readonly quietMs: number
  /** The longest a held answer waits for the lead to go quiet. */
  readonly digestMaxMs: number
}

/** What {@link JobLeadReports} needs of the relay. */
export interface JobLeadReportsDeps {
  readonly timing: JobLeadReportTiming
  /** UTF-8 byte cap of one forwarded text. */
  readonly maxForwardBytes: number
  /** Hands a text to the main agent; rejects when it could not. */
  readonly tell: (text: string) => Promise<void>
  /** The job lead's current Session, named in a digest. */
  readonly sessionId: () => string | undefined
  /** Runs a forward as background work that teardown waits for. */
  readonly track: (work: Promise<void>) => void
  readonly log: { info(text: string): void; warn(text: string): void }
}

/**
 * Split one job-lead answer into its owner items and the rest.
 * @param text - the answer the relay decided to deliver.
 * @returns the `OWNER:` lines, trimmed, and the other lines joined and trimmed (empty when there are none).
 */
export function splitJobLeadAnswer(text: string): { readonly owner: readonly string[]; readonly rest: string } {
  const lines = text.split('\n')
  return {
    owner: lines.filter(line => OWNER_LINE.test(line)).map(line => line.trim()),
    rest: lines.filter(line => !OWNER_LINE.test(line)).join('\n').trim(),
  }
}

/** The held answers of the job lead and the owner items waiting for their window; timers are cleared by {@link dispose}. */
export class JobLeadReports {
  private readonly pending: string[] = []
  private readonly held: string[] = []
  private ownerTimer: NodeJS.Timeout | undefined
  private quietTimer: NodeJS.Timeout | undefined
  private maxTimer: NodeJS.Timeout | undefined
  private busy = false

  /** @param deps - timing, the forward, the lead's Session, and the log. */
  constructor(private readonly deps: JobLeadReportsDeps) {}

  /**
   * The lead started a turn: a quiet wait restarts when it ends.
   */
  turnStarted(): void {
    this.busy = true
    clearTimeout(this.quietTimer)
    this.quietTimer = undefined
  }

  /**
   * The lead ended a turn, whatever it answered.
   */
  turnEnded(): void {
    this.busy = false
    this.armQuiet()
  }

  /**
   * Take one answer of the lead: forward its owner items now or at the end of the open window, and hold the rest.
   * @param text - the answer; the relay calls this after {@link turnEnded}.
   */
  take(text: string): void {
    const { owner, rest } = splitJobLeadAnswer(text)
    for (const line of owner) if (!this.pending.includes(line)) this.pending.push(line)
    if (rest !== '') {
      this.held.push(rest)
      this.maxTimer ??= setTimeout(() => { this.digest(`no quiet in ${this.deps.timing.digestMaxMs} ms`) }, this.deps.timing.digestMaxMs)
      this.armQuiet()
    }
    this.deps.log.info(`owner-relay: job-lead answer taken: ${owner.length} owner item(s)${this.ownerTimer === undefined ? '' : ' waiting for the open window'}, ${this.held.length} answer(s) held for the digest`)
    if (this.ownerTimer === undefined && this.pending.length > 0) this.forwardOwner()
  }

  /** Clear every timer; what is pending or held stays only in the job lead's Session log. */
  dispose(): void {
    for (const timer of [this.ownerTimer, this.quietTimer, this.maxTimer]) clearTimeout(timer)
    this.ownerTimer = this.quietTimer = this.maxTimer = undefined
    if (this.pending.length > 0 || this.held.length > 0) {
      this.deps.log.warn(`owner-relay: stopping with ${this.pending.length} owner item(s) and ${this.held.length} held job-lead answer(s) not forwarded; they stay in the job lead's Session`)
    }
  }

  private armQuiet(): void {
    if (this.busy || this.held.length === 0) return
    clearTimeout(this.quietTimer)
    this.quietTimer = setTimeout(() => { this.digest(`the lead was quiet for ${this.deps.timing.quietMs} ms`) }, this.deps.timing.quietMs)
  }

  /** Forward the waiting owner items and open a window; items of a failed forward wait for the window's end. */
  private forwardOwner(): void {
    const items = this.pending.splice(0)
    this.ownerTimer = setTimeout(() => {
      this.ownerTimer = undefined
      if (this.pending.length > 0) this.forwardOwner()
    }, this.deps.timing.ownerCoalesceMs)
    this.send(items.join('\n'), `${items.length} owner item(s)`, () => {
      this.pending.unshift(...items.filter(item => !this.pending.includes(item)))
    })
  }

  /** Forward the newest held answer as the digest; a failed digest is held again and retried after `digestMaxMs`. */
  private digest(why: string): void {
    for (const timer of [this.quietTimer, this.maxTimer]) clearTimeout(timer)
    this.quietTimer = this.maxTimer = undefined
    const answers = this.held.splice(0)
    /* v8 ignore next -- both timers are armed only while an answer is held, and each clears the other here */
    if (answers.length === 0) return
    const newest = answers.at(-1) as string
    const sessionId = this.deps.sessionId()
    /* v8 ignore next 2 -- answers are taken only while the route is enabled, which always has a target Session */
    const text = answers.length === 1 ? newest
      : `${newest}\n\n(The newest of ${answers.length} job-lead reports since the last digest; the earlier ones stay in the job lead's Session${sessionId === undefined ? '' : ` ${sessionId}`}.)`
    this.send(text, `the digest of ${answers.length} answer(s) (${why})`, () => {
      this.held.unshift(...answers)
      this.maxTimer ??= setTimeout(() => { this.digest('retrying a digest that failed') }, this.deps.timing.digestMaxMs)
    })
  }

  private send(text: string, what: string, restore: () => void): void {
    this.deps.track(this.deps.tell(truncateForwardedText(text, this.deps.maxForwardBytes)).then(
      () => { this.deps.log.info(`owner-relay: forwarded ${what} of the job lead to the main agent`) },
      (error: unknown) => {
        restore()
        this.deps.log.warn(`owner-relay: could not forward ${what} of the job lead to the main agent; kept for the next try: ${errorText(error)}`)
      },
    ))
  }
}
