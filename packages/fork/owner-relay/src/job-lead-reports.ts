/**
 * What the main agent hears from the job lead. The lead keeps one current report through its `job_report` tool: a
 * summary and the complete list of items only the owner can act on, each under a stable key. An owner item whose key is
 * new, or whose text differs from what the main agent was last told under that key, goes to the main agent at once;
 * items that change within `ownerCoalesceMs` of a forward wait and go together at the end of that window, and an
 * unchanged item is never sent again. A changed summary goes once, when the lead has had no running turn for `quietMs`
 * (its run ended) or `digestMaxMs` after it changed while the lead keeps running. The lead's final answers are not
 * forwarded. The report and what the main agent was told are saved atomically, so a restart forwards what was still
 * pending and nothing twice.
 */

import { errorText } from '@deepseek-ai/dsh-service-kit'
import { readJobLeadReport, writeJobLeadReport, type JobLeadOwnerItem, type JobLeadReportState } from './job-lead-report-state.ts'
import { truncateForwardedText } from './rules.ts'

/** Keys of resolved items kept to name in the next owner forward; older ones are dropped unnamed. */
const MAX_RESOLVED = 50

/** Opening line of an owner forward. */
const OWNER_HEADER = 'New or changed items only the owner can act on; the owner has not been told these yet:'

/** Timing of the job-lead reports, in milliseconds. */
export interface JobLeadReportTiming {
  /** After an owner forward, later new or changed items wait this long and go together. */
  readonly ownerCoalesceMs: number
  /** The lead has had no running turn this long: a changed summary goes to the main agent. */
  readonly quietMs: number
  /** The longest a changed summary waits for the lead to go quiet. */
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
  /** Runs a forward or a save as background work that teardown waits for. */
  readonly track: (work: Promise<void>) => void
  /** The report state file. */
  readonly file: string
  readonly log: { info(text: string): void; warn(text: string): void }
}

/** One report of the job lead: its complete current state, which replaces the previous one. */
export interface JobLeadReport {
  /**
   * The complete current report: completions since the last report, open employer steps, deadlines at risk, stuck rows
   * by blocker; its forward is cut to the byte cap.
   */
  readonly summary: string
  /** Every item only the owner can act on, each under a key unique within the list. */
  readonly ownerItems: readonly { readonly key: string; readonly text: string }[]
}

/** How a report compares with the previous one. */
export interface JobLeadReportResult {
  /** Keys the previous report did not list. */
  readonly newKeys: readonly string[]
  /** Keys whose text differs from the previous report. */
  readonly changedKeys: readonly string[]
  /** Number of items listed with the same text as before. */
  readonly unchanged: number
  /** Keys the previous report listed and this one does not. */
  readonly resolvedKeys: readonly string[]
  /** Whether the summary differs from the previous one. */
  readonly summaryChanged: boolean
}

/** An owner item that is new or changed since the main agent was last told. */
function pendingItem(item: JobLeadOwnerItem, sending: ReadonlyMap<string, string>): boolean {
  return item.told !== item.text && sending.get(item.key) !== item.text
}

/**
 * The text of one owner forward, within the byte cap: as many pending items as fit, a line naming how many follow,
 * and the resolved keys when they fit too.
 * @param pending - the items to forward, in the lead's order.
 * @param resolved - keys the main agent was told about that the lead no longer lists.
 * @param maxBytes - UTF-8 byte cap of the text.
 * @returns the text, the items it carries, and whether it names the resolved keys.
 */
export function ownerForwardText(
  pending: readonly JobLeadOwnerItem[], resolved: readonly string[], maxBytes: number,
): { readonly text: string; readonly items: readonly JobLeadOwnerItem[]; readonly namesResolved: boolean } {
  const lines = [OWNER_HEADER]
  const items: JobLeadOwnerItem[] = []
  const more = (count: number): string => count === 0 ? '' : `\n(${count} more item(s) follow in a later message.)`
  for (const [index, item] of pending.entries()) {
    const line = `- ${item.key}: ${item.text}${item.told === undefined ? '' : ' (updated)'}`
    // The first item always goes, cut by the final truncation when it alone is too long.
    if (items.length > 0 && Buffer.byteLength([...lines, line].join('\n') + more(pending.length - index - 1)) > maxBytes) break
    lines.push(line)
    items.push(item)
  }
  const left = pending.length - items.length
  const resolvedLine = `No longer open: ${resolved.join(', ')}.`
  const namesResolved = resolved.length > 0 && left === 0 && Buffer.byteLength([...lines, resolvedLine].join('\n')) <= maxBytes
  if (namesResolved) lines.push(resolvedLine)
  return { text: truncateForwardedText(lines.join('\n') + more(left), maxBytes), items, namesResolved }
}

/** The job lead's saved report and the timers that forward it; timers are cleared by {@link dispose}. */
export class JobLeadReports {
  private state: JobLeadReportState
  /** Owner item texts being forwarded now, by key; they are not pending while in flight. */
  private readonly sending = new Map<string, string>()
  private ownerTimer: NodeJS.Timeout | undefined
  private quietTimer: NodeJS.Timeout | undefined
  private maxTimer: NodeJS.Timeout | undefined
  private busy = false
  private disposed = false
  /** State changes and saves run one at a time, in order. */
  private queue: Promise<void> = Promise.resolve()

  /**
   * Read the saved state.
   * @param deps - timing, the forward, the lead's Session, the state file, and the log.
   * @throws when the state file exists but cannot be read.
   */
  constructor(private readonly deps: JobLeadReportsDeps) {
    this.state = readJobLeadReport(deps.file, (text) => { deps.log.warn(text) })
  }

  /** Forward what a restart left: pending owner items at once, an unforwarded summary once the lead is quiet. */
  start(): void {
    const pending = this.pending().length
    if (pending > 0) {
      this.deps.log.info(`owner-relay: ${pending} job-lead owner item(s) were saved but not forwarded; forwarding them now`)
      this.forwardOwner()
    }
    if (!this.state.summaryForwarded) {
      this.deps.log.info('owner-relay: the job lead\'s saved summary was not forwarded; it goes once the lead is quiet')
      this.armDigest()
    }
  }

  /** The lead started a turn: a quiet wait restarts when it ends. */
  turnStarted(): void {
    this.busy = true
    clearTimeout(this.quietTimer)
    this.quietTimer = undefined
  }

  /** The lead ended a turn, whatever it answered. */
  turnEnded(): void {
    this.busy = false
    this.armQuiet()
  }

  /**
   * Replace the current report and save it; new or changed owner items go at once or at the end of the open window,
   * and a changed summary goes when the lead is quiet.
   * @param report - the complete current report; keys are unique within `ownerItems`.
   * @returns how the report compares with the previous one, once it is saved.
   * @throws when the report could not be saved; the previous report stays current.
   */
  report(report: JobLeadReport): Promise<JobLeadReportResult> {
    return this.serial(async () => {
      const previous = this.state
      const before = new Map(previous.ownerItems.map(item => [item.key, item]))
      const listed = new Set(report.ownerItems.map(item => item.key))
      const newKeys: string[] = []
      const changedKeys: string[] = []
      const ownerItems = report.ownerItems.map(({ key, text }): JobLeadOwnerItem => {
        const old = before.get(key)
        if (old === undefined) newKeys.push(key)
        else if (old.text !== text) changedKeys.push(key)
        return { key, text, ...(old?.told === undefined ? {} : { told: old.told }) }
      })
      const resolvedKeys = previous.ownerItems.filter(item => !listed.has(item.key)).map(item => item.key)
      const told = previous.ownerItems.filter(item => !listed.has(item.key) && (item.told !== undefined || this.sending.has(item.key)))
      const resolved = [...previous.resolved.filter(key => !listed.has(key)), ...told.map(item => item.key)].slice(-MAX_RESOLVED)
      const { summary } = report
      const summaryChanged = summary !== previous.summary
      const next: JobLeadReportState = {
        ...previous, summary, ownerItems, resolved,
        summaryForwarded: summaryChanged ? false : previous.summaryForwarded,
      }
      await writeJobLeadReport(this.deps.file, next)
      this.state = next
      const unchanged = ownerItems.length - newKeys.length - changedKeys.length
      this.deps.log.info(`owner-relay: job-lead report taken: owner items ${newKeys.length} new, ${changedKeys.length} changed, ${unchanged} unchanged, ${resolvedKeys.length} resolved; summary ${summaryChanged ? 'changed' : 'unchanged'}`)
      if (summaryChanged) this.armDigest()
      if (!this.disposed && this.ownerTimer === undefined && this.pending().length > 0) this.forwardOwner()
      return { newKeys, changedKeys, unchanged, resolvedKeys, summaryChanged }
    })
  }

  /** Clear every timer; what was not forwarded stays saved and goes after the next start. */
  dispose(): void {
    this.disposed = true
    for (const timer of [this.ownerTimer, this.quietTimer, this.maxTimer]) clearTimeout(timer)
    this.ownerTimer = this.quietTimer = this.maxTimer = undefined
    const pending = this.pending().length
    if (pending > 0 || !this.state.summaryForwarded) {
      this.deps.log.info(`owner-relay: stopping with ${pending} job-lead owner item(s) and ${this.state.summaryForwarded ? 'no' : 'one'} summary not forwarded; they are saved and go after the next start`)
    }
  }

  private pending(): JobLeadOwnerItem[] {
    return this.state.ownerItems.filter(item => pendingItem(item, this.sending))
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  /** Change the state in order and save it; a failed save is logged and the change stays in memory. */
  private update(change: (state: JobLeadReportState) => JobLeadReportState, done: () => void): void {
    this.deps.track(this.serial(async () => {
      this.state = change(this.state)
      done()
      try {
        await writeJobLeadReport(this.deps.file, this.state)
      } catch (error: unknown) {
        this.deps.log.warn(`owner-relay: could not save the job-lead report state: ${errorText(error)}`)
      }
    }))
  }

  private armDigest(): void {
    if (this.disposed) return
    this.maxTimer ??= setTimeout(() => { this.digest(`no quiet in ${this.deps.timing.digestMaxMs} ms`) }, this.deps.timing.digestMaxMs)
    this.armQuiet()
  }

  private armQuiet(): void {
    if (this.disposed || this.busy || this.state.summaryForwarded) return
    clearTimeout(this.quietTimer)
    this.quietTimer = setTimeout(() => { this.digest(`the lead was quiet for ${this.deps.timing.quietMs} ms`) }, this.deps.timing.quietMs)
  }

  /** Forward the pending owner items and open a window; items of a failed forward stay pending for the window's end. */
  private forwardOwner(): void {
    const { text, items, namesResolved } = ownerForwardText(this.pending(), this.state.resolved, this.deps.maxForwardBytes)
    for (const item of items) this.sending.set(item.key, item.text)
    this.ownerTimer = setTimeout(() => {
      this.ownerTimer = undefined
      if (this.pending().length > 0) this.forwardOwner()
    }, this.deps.timing.ownerCoalesceMs)
    const resolved = namesResolved ? new Set(this.state.resolved) : new Set<string>()
    const release = (): void => { for (const item of items) if (this.sending.get(item.key) === item.text) this.sending.delete(item.key) }
    this.send(text, `${items.length} owner item(s)${resolved.size === 0 ? '' : ` and ${resolved.size} resolved key(s)`}`, () => {
      const sent = new Map(items.map(item => [item.key, item.text]))
      this.update(state => ({
        ...state,
        ownerItems: state.ownerItems.map(item => sent.has(item.key) ? { ...item, told: sent.get(item.key) as string } : item),
        resolved: state.resolved.filter(key => !resolved.has(key)),
      }), release)
    }, release)
  }

  /** Forward the current summary if the main agent does not have it; a failed digest is retried after `digestMaxMs`. */
  private digest(why: string): void {
    for (const timer of [this.quietTimer, this.maxTimer]) clearTimeout(timer)
    this.quietTimer = this.maxTimer = undefined
    const { summary, summaryForwarded, ownerItems } = this.state
    /* v8 ignore next -- the timers are armed only for an unforwarded summary, and a new report never forwards one itself */
    if (summary === undefined || summaryForwarded) return
    const sessionId = this.deps.sessionId()
    /* v8 ignore next -- reports are taken only while the route is enabled, which always has a target Session */
    const from = sessionId === undefined ? '' : ` (Session ${sessionId})`
    const open = ownerItems.length === 0 ? ''
      : `\n\n(${ownerItems.length} owner item(s) are open; each reached you when it was new or changed, so they are not repeated here.)`
    this.send(`The job lead's current report${from}:\n${summary}${open}`, `the summary (${why})`, () => {
      this.update(state => state.summary === summary ? { ...state, summaryForwarded: true } : state, () => {})
    }, () => {
      if (!this.disposed) this.maxTimer ??= setTimeout(() => { this.digest('retrying a summary that failed') }, this.deps.timing.digestMaxMs)
    })
  }

  private send(text: string, what: string, sent: () => void, failed: () => void): void {
    const forwarded = truncateForwardedText(text, this.deps.maxForwardBytes)
    // A CJK summary within job_report's 6000-character bound can pass the byte cap; say when the forward was cut.
    if (forwarded !== text) {
      this.deps.log.warn(`owner-relay: ${what} of the job lead is ${Buffer.byteLength(text)} bytes; forwarded the first ${this.deps.maxForwardBytes}`)
    }
    this.deps.track(this.deps.tell(forwarded).then(
      () => {
        this.deps.log.info(`owner-relay: forwarded ${what} of the job lead to the main agent`)
        sent()
      },
      (error: unknown) => {
        failed()
        this.deps.log.warn(`owner-relay: could not forward ${what} of the job lead to the main agent; kept for the next try: ${errorText(error)}`)
      },
    ))
  }
}
