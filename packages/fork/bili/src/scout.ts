/**
 * The scouting wakes: a configured number of read-only turns a day, at random times spread over a
 * window, in which the account's Session browses, reads videos through their subtitles, grades them
 * into the pool for the daily share (`src/pool.ts`), and coins the ones worth it. A wake's final
 * answer goes nowhere; the DM channel keeps it in the Session.
 *
 * The day's plan is stored before it is due, so a restart never runs a wake twice. A due wake waits
 * while the Session is in a turn or the owner's messages wait for an answer, and is `missed` once the
 * next wake comes due or the window ends. A message from the owner stops a wake's turn; the wake goes
 * on once the owner is quiet. A wake whose turn read or graded fewer than the watch floor
 * is prompted once more to keep browsing; the host counts the structured tool calls of the turn
 * (subtitle pages `bili_video` returned, `bili_candidate` grades, coin writes) and never reads its answer.
 */
import { errorText } from '@deepseek-ai/dsh-service-kit'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { ScoutPool } from './pool.ts'
import type { AccountWakeHost } from './share.ts'
import type { biliDomain, ScoutWakeRecord } from './storage.ts'
import { scoutContinuePrompt, scoutPrompt } from './text.ts'
import { dayKey, formatStamp, localTime, parseClock } from './time.ts'

/** Configuration of the scouting wakes. */
export interface ScoutConfig {
  /** Wakes a day; 0 turns scouting off. */
  wakes: number
  /** Start of the window, `HH:MM` in the account's `timeZone`. */
  start: string
  /** End of the window, `HH:MM` (or `24:00`) in the same zone; later than `start`. */
  end: string
  /** Videos a wake must read through subtitles and grade before its turn counts as done. */
  minWatched: number
}

/** A wake whose turn has not ended this long after its prompt is `failed` (the turn was lost). */
export const SCOUT_TURN_MS = 60 * 60_000
/** Wakes kept in storage; older rows are deleted. */
export const SCOUT_KEPT = 60
/** Candidates and seen videos a wake prompt lists. */
const SCOUT_POOL_LISTED = 15
const SCOUT_SEEN_LISTED = 60

/** What a wake's turn did, counted from its tool calls. */
export interface WakeCounts {
  /** Distinct videos a subtitle page of was read. */
  read: Set<string>
  /** Distinct videos graded with `bili_candidate`. */
  graded: Set<string>
  /** Coin writes `sent`. */
  coins: number
}

/** What the wakes need of the account; the DM channel keeps a wake's answer, and a wake waits while the owner is messaging. */
export interface ScoutHost extends AccountWakeHost {
  readonly pool: Pick<ScoutPool, 'taste' | 'candidates' | 'seen'>
}

/**
 * Fail at load on a scouting window that cannot work.
 * @param config - the scouting configuration.
 * @returns the window's start and end as minutes after midnight.
 */
export function assertScoutConfig(config: ScoutConfig): { start: number; end: number } {
  const start = parseClock(config.start)
  const end = config.end === '24:00' ? 1440 : parseClock(config.end)
  if (start === undefined || end === undefined) throw new Error(`bili: scout.start and scout.end must be HH:MM (got "${config.start}" and "${config.end}")`)
  if (end <= start) throw new Error(`bili: scout.end (${config.end}) must be after scout.start (${config.start}) on the same day`)
  return { start, end }
}

/**
 * The wake whose turn runs; `promptedAt` is its latest prompt, `due` holds what a continuation still asks for
 * until it is prompted, `yielded` that its turn is being stopped for the owner.
 */
interface RunningWake {
  key: string
  sessionId: string
  row: ScoutWakeRecord
  promptedAt: number
  counts: WakeCounts
  continued: boolean
  due?: string
  yielded?: boolean
}

/** The scouting wakes' schedule, counts, and bookkeeping. */
export class ScoutWakes {
  /** The wake whose turn runs now. */
  private running: RunningWake | undefined
  /** Hold reasons already logged per key. */
  private readonly logged = new Map<string, string>()
  private readonly clocks: { start: number; end: number }

  /**
   * @param host - storage, the pool, prompting, time, and the logger.
   * @param config - wakes a day, window, and watch floor; checked by {@link assertScoutConfig}.
   */
  constructor(private readonly host: ScoutHost, private readonly config: ScoutConfig) {
    this.clocks = assertScoutConfig(config)
  }

  /** Run once a minute: settle a lost turn, plan today's wakes, and prompt the earliest due one. */
  async tick(): Promise<void> {
    const now = this.host.now()
    await this.settleLost(now)
    if (this.running?.due !== undefined) {
      const hold = this.host.holdReason(now, await this.host.ready)
      if (hold === undefined) await this.continueWake(this.running, this.running.due)
      else this.waits(this.running.key, hold)
      return
    }
    if (this.config.wakes === 0) return
    const day = dayKey(now, this.host.timeZone)
    const domain = await this.host.ready
    const rows = this.today(domain, day)
    if (rows.length === 0) {
      await this.plan(day, now)
      return
    }
    const end = localTime(day, this.clocks.end, this.host.timeZone)
    for (const [key, row] of rows) {
      if (row.outcome !== undefined || row.firedAt !== undefined) continue
      if (now < row.planAt) return
      const next = rows.find(([, other]) => other.index > row.index)?.[1]
      if ((next !== undefined && now >= next.planAt) || now >= end) {
        const waited = this.logged.get(key)
        await this.settle(key, row, 'missed', `${next !== undefined && now >= next.planAt ? 'the next wake came due' : 'the window ended'} before it could run${waited === undefined ? '' : ` (${waited})`}`)
        continue
      }
      await this.fire(key, row, now)
      return
    }
  }

  /** Today's rows by index. */
  private today(domain: Domain<typeof biliDomain>, day: string): [string, ScoutWakeRecord][] {
    return [...domain.table('scout_wakes').entries()].filter(([, row]) => row.day === day).sort(([, a], [, b]) => a.index - b.index)
  }

  /** Store today's wakes: one random time in each equal slice of what is left of the window. */
  private async plan(day: string, now: number): Promise<void> {
    const start = localTime(day, this.clocks.start, this.host.timeZone)
    const end = localTime(day, this.clocks.end, this.host.timeZone)
    const from = Math.max(start, now + 60_000)
    const count = this.config.wakes
    const slice = (end - from) / count
    const records: ScoutWakeRecord[] = []
    for (let index = 0; index < count; index += 1) {
      records.push(from >= end
        ? { day, index, planAt: end, outcome: 'missed', detail: `planned at ${formatStamp(now, this.host.timeZone)}, after the window`, settledAt: now }
        : { day, index, planAt: Math.floor(from + slice * (index + this.host.random())) })
    }
    await this.host.serialize(async () => {
      const domain = await this.host.ready
      for (const record of records) await domain.table('scout_wakes').put(`${day}#${record.index}`, record)
      const old = [...domain.table('scout_wakes').entries()].sort(([, a], [, b]) => b.planAt - a.planAt).slice(SCOUT_KEPT)
      for (const [key] of old) await domain.table('scout_wakes').delete(key)
    })
    this.host.logger.info(from >= end
      ? `bili: today's ${count} scouting wake(s) (${day}) are missed: the window ${this.config.start}–${this.config.end} is over`
      : `bili: today's ${count} scouting wake(s) (${day}) are planned at ${records.map(row => formatStamp(row.planAt, this.host.timeZone)).join(', ')}`)
  }

  /** Prompt the Session with a due wake unless something holds it. */
  private async fire(key: string, row: ScoutWakeRecord, now: number): Promise<void> {
    if (this.running !== undefined) return
    const domain = await this.host.ready
    const hold = this.host.holdReason(now, domain)
    if (hold !== undefined) {
      this.waits(key, hold)
      return
    }
    const { pool: store, timeZone } = this.host
    const [taste, pool, seen] = await Promise.all([store.taste(), store.candidates(SCOUT_POOL_LISTED), store.seen(SCOUT_SEEN_LISTED)])
    const { wakes: count, minWatched } = this.config
    const text = scoutPrompt({ now, timeZone, index: row.index + 1, count, minWatched, taste, pool, seen })
    let sessionId: string | undefined
    try {
      sessionId = await this.host.prompt(text)
    } catch (error: unknown) {
      this.waits(key, `the Session could not be prompted: ${errorText(error)}`)
      return
    }
    if (sessionId === undefined) {
      this.waits(key, 'the Session is in a turn')
      return
    }
    const fired: ScoutWakeRecord = { ...row, firedAt: now, sessionId }
    const counts: WakeCounts = { read: new Set(), graded: new Set(), coins: 0 }
    this.running = { key, sessionId, row: fired, promptedAt: now, counts, continued: false }
    this.logged.delete(key)
    await this.host.serialize(async () => {
      await domain.table('scout_wakes').put(key, fired)
    })
    this.host.logger.info(`bili: scouting wake ${key} prompted Session ${sessionId} (${text.length} chars; ${taste.length} taste note(s), ${pool.length} candidate(s), ${seen.length} opened video(s) listed)`)
  }

  /** Prompt the running wake once more to reach the watch floor; a busy Session waits for the next tick. */
  private async continueWake(running: RunningWake, missing: string): Promise<void> {
    let sessionId: string | undefined
    try {
      const { read, graded } = running.counts
      const text = scoutContinuePrompt({ read: read.size, graded: graded.size, minWatched: this.config.minWatched, missing })
      sessionId = await this.host.prompt(text)
    } catch (error: unknown) {
      this.running = undefined
      await this.settle(running.key, running.row, 'done', `${this.countText(running.counts)}; below the watch floor of ${this.config.minWatched}, and the Session could not be prompted again: ${errorText(error)}`)
      return
    }
    if (sessionId === undefined) {
      this.waits(running.key, 'the Session is in a turn')
      return
    }
    delete running.due
    running.sessionId = sessionId
    running.promptedAt = this.host.now()
    this.host.logger.info(`bili: scouting wake ${running.key} prompted Session ${sessionId} to keep browsing`)
  }

  /** One line of a wake's counts. */
  private countText(counts: WakeCounts): string {
    return `${counts.read.size} read, ${counts.graded.size} graded, ${counts.coins} coin write(s)`
  }

  /** Log a wait once per reason. */
  private waits(key: string, reason: string): void {
    if (this.logged.get(key) !== reason) this.host.logger.info(`bili: scouting wake ${key} waits: ${reason}`)
    this.logged.set(key, reason)
  }

  /**
   * `bili_video` returned a subtitle page of a video; counted for the running wake.
   * @param bvid - BV id.
   */
  noteRead(bvid: string): void {
    this.running?.counts.read.add(bvid)
  }

  /**
   * `bili_candidate` graded a video; counted for the running wake.
   * @param bvid - BV id.
   */
  noteGraded(bvid: string): void {
    this.running?.counts.graded.add(bvid)
  }

  /** A coin write was sent; counted for the running wake. */
  noteCoin(): void {
    if (this.running !== undefined) this.running.counts.coins += 1
  }

  /**
   * The Session's turn is about to be stopped for the owner's messages.
   * @param sessionId - the account's Session.
   */
  yieldTurn(sessionId: string): void {
    if (this.running?.sessionId === sessionId) this.running.yielded = true
  }

  /**
   * The DM channel saw the running wake's turn end. Below the watch floor the first time, the Session
   * is prompted once to keep browsing; otherwise the wake is settled. A turn stopped for the owner's
   * messages goes on later and does not use up that one prompt.
   * @param sessionId - the account's Session.
   * @param completed - whether the turn completed (not stopped, failed, or cut).
   */
  async turnEnded(sessionId: string, completed: boolean): Promise<void> {
    const running = this.running
    if (running?.sessionId !== sessionId) {
      this.host.logger.info(`bili: Session ${sessionId} ended a scouting turn that was already given up; its record stays`)
      return
    }
    const counts = this.countText(running.counts)
    const yielded = running.yielded === true
    delete running.yielded
    if (!completed && yielded) {
      const rest = this.shortfall(running.counts)
      if (rest === undefined) {
        this.running = undefined
        await this.settle(running.key, running.row, 'done', `${counts}; stopped for the owner's messages`)
        return
      }
      running.due = rest
      this.host.logger.info(`bili: scouting wake ${running.key} stopped for the owner's messages (${counts}); it goes on once the owner is quiet`)
      return
    }
    if (!completed) {
      this.running = undefined
      await this.settle(running.key, running.row, 'failed', `the turn did not complete (${counts})`)
      return
    }
    const short = this.shortfall(running.counts)
    if (short !== undefined && !running.continued) {
      // Prompted from the next tick, once the Session is idle again.
      running.continued = true
      running.due = short
      this.host.logger.info(`bili: scouting wake ${running.key} ended below the watch floor (${counts}); it is asked to keep browsing: ${short}`)
      return
    }
    this.running = undefined
    await this.settle(running.key, running.row, 'done', short === undefined ? counts : `${counts}; below the watch floor of ${this.config.minWatched}`)
  }

  /** What the wake still lacks against the watch floor, or undefined when it reached it. */
  private shortfall(counts: WakeCounts): string | undefined {
    const ungraded = [...counts.read].filter(bvid => !counts.graded.has(bvid))
    const lacking: string[] = []
    if (counts.read.size < this.config.minWatched) lacking.push(`read the subtitles of ${this.config.minWatched - counts.read.size} more video(s)`)
    if (ungraded.length > 0) lacking.push(`grade ${ungraded.join(', ')} with bili_candidate`)
    else if (counts.graded.size < this.config.minWatched) lacking.push(`grade ${this.config.minWatched - counts.graded.size} more video(s)`)
    return lacking.length === 0 ? undefined : lacking.join('; ')
  }

  /** Record a wake's outcome. */
  private async settle(key: string, row: ScoutWakeRecord, outcome: NonNullable<ScoutWakeRecord['outcome']>, detail: string): Promise<void> {
    await this.host.serialize(async () => {
      const domain = await this.host.ready
      await domain.table('scout_wakes').put(key, { ...row, outcome, detail, settledAt: this.host.now() })
    })
    this.logged.delete(key)
    const line = `bili: scouting wake ${key} ended ${outcome}: ${detail}`
    if (outcome === 'failed') this.host.logger.warn(line)
    else this.host.logger.info(line)
  }

  /** A wake prompted long ago whose turn never ended is `failed`; a wake of an earlier day still waiting is `missed`. */
  private async settleLost(now: number): Promise<void> {
    const domain = await this.host.ready
    const today = dayKey(now, this.host.timeZone)
    for (const [key, row] of [...domain.table('scout_wakes').entries()]) {
      if (row.outcome !== undefined) continue
      if (row.firedAt !== undefined) {
        const running = this.running?.key === key ? this.running : undefined
        // A wake waiting to go on has no turn to lose, and one that went on has the whole hour again: counted from the
        // first prompt, a wake the owner's messages had stopped was given up a minute after it went on.
        if (running?.due !== undefined || now - (running?.promptedAt ?? row.firedAt) < SCOUT_TURN_MS) continue
        if (running !== undefined) this.running = undefined
        await this.settle(key, row, 'failed', `its turn did not end within ${SCOUT_TURN_MS / 60_000} min (DSH restarted, or the turn hung)`)
      } else if (row.day !== today) {
        await this.settle(key, row, 'missed', 'its day ended before it could run')
      }
    }
  }
}
