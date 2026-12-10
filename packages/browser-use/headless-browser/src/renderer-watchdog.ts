/**
 * Watch the renderer processes of this profile's browser and kill one that has run a full core for minutes.
 *
 * A page whose script never yields keeps its renderer busy and stops answering the DevTools protocol, so every tool
 * call on that page waits without end, and so do the calls on other tabs the renderer serves (same-site tabs share
 * one) and the tab list, which reads each page's title. A desktop Chrome would offer its user "Wait / Exit page"; no
 * one is there to click it here, and on the event host the job-apply lanes all stopped for twenty minutes and more
 * until an operator killed the renderer. The watchdog samples each renderer's CPU time once per interval and kills a
 * renderer that stayed at a full core for the whole limit. Playwright then reports its pages as crashed, the calls
 * waiting on them fail with that, and the tab strip closes the pages with the advice to open them again.
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { firstLine } from './error.ts'

/** One renderer process and the CPU time it has used. */
export interface RendererCpu {
  readonly pid: number
  /** CPU seconds used since the process started, user and system. */
  readonly cpuSeconds: number
}

/** How the watchdog reaches the machine and the clock; a test replaces every part. */
export interface RendererWatchdogDeps {
  /** This profile's renderer processes and their CPU time; `ps` by default. */
  readonly list?: (profileDir: string) => Promise<readonly RendererCpu[]>
  /** Kill one renderer; `SIGKILL` by default. Returns whether the signal was sent. */
  readonly kill?: (pid: number) => boolean
  /** Clock in milliseconds; `Date.now` by default. */
  readonly now?: () => number
}

/** When the watchdog looks and when it acts. */
export interface RendererWatchdogOptions {
  /** The browser's `--user-data-dir`, which every one of its renderers carries on its command line. */
  readonly profileDir: string
  readonly log: Pick<Context['logger'], 'info' | 'warn'>
  /** Time between two samples. */
  readonly intervalMs?: number
  /** How long a renderer must stay busy before it is killed. */
  readonly limitMs?: number
  /** Share of one core, from 0 to 1, a renderer must use over a sample to count as busy in it. */
  readonly busyShare?: number
}

/** Time between two samples by default. */
export const RENDERER_SAMPLE_MS = 30_000
/** How long a renderer may run a full core before it is killed, by default: no job form computes for minutes. */
export const RENDERER_BUSY_LIMIT_MS = 5 * 60_000
/** Share of a core that counts as busy by default; `ps` reports whole CPU seconds, so a sample is a few percent off. */
export const RENDERER_BUSY_SHARE = 0.9
const PS_TIMEOUT_MS = 5_000
const execFileAsync = promisify(execFile)

/**
 * Read a `ps` `time` column: `[[dd-]hh:]mm:ss`, with an optional fraction on the seconds.
 * @param text - the column.
 * @returns the seconds, or nothing when the text is not a time.
 */
export function parseCpuTime(text: string): number | undefined {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/u.exec(text.trim())
  if (match === null) return undefined
  const [, days = '0', hours = '0', minutes = '0', seconds = '0'] = match
  return Number(days) * 86_400 + Number(hours) * 3_600 + Number(minutes) * 60 + Number(seconds)
}

/**
 * Pick one profile's renderers out of a `ps -Ao pid=,time=,command=` listing.
 * @param text - the listing.
 * @param profileDir - the profile the renderers were started with.
 * @returns one row per renderer of that profile.
 */
export function parseRendererCpu(text: string, profileDir: string): RendererCpu[] {
  const flag = `--user-data-dir=${profileDir}`
  const rows: RendererCpu[] = []
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\S+)\s+(.*)$/u.exec(line)
    if (match === null) continue
    const [, pid = '', time = '', command = ''] = match
    if (!command.includes('--type=renderer') || !command.includes(flag)) continue
    const cpuSeconds = parseCpuTime(time)
    if (cpuSeconds !== undefined) rows.push({ pid: Number(pid), cpuSeconds })
  }
  return rows
}

/**
 * List one profile's renderers with `ps`.
 * @param profileDir - the profile the renderers were started with.
 * @returns their pids and CPU time.
 */
async function listRenderers(profileDir: string): Promise<readonly RendererCpu[]> {
  const { stdout } = await execFileAsync('ps', ['-Ao', 'pid=,time=,command='], { timeout: PS_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 })
  return parseRendererCpu(stdout, profileDir)
}

/**
 * Send `SIGKILL` to one renderer.
 * @param pid - the renderer.
 * @returns whether the signal was sent; a renderer that already exited is not an error.
 */
function killRenderer(pid: number): boolean {
  try {
    process.kill(pid, 'SIGKILL')
    return true
  } catch (error: unknown) {
    void error
    return false
  }
}

/** What the watchdog last saw of one renderer. */
interface Seen {
  readonly cpuSeconds: number
  readonly at: number
  /** When the renderer's current busy stretch began; nothing while it is not busy. */
  readonly busySince?: number
}

/** Samples this profile's renderers on a timer and kills one that stays busy past the limit. */
export class RendererWatchdog {
  readonly #options: RendererWatchdogOptions
  readonly #deps: RendererWatchdogDeps
  readonly #seen = new Map<number, Seen>()
  #timer: ReturnType<typeof setInterval> | undefined
  #sampling = false

  /**
   * @param options - the profile, the logger, and the thresholds.
   * @param deps - the process listing, the kill, and the clock.
   */
  constructor(options: RendererWatchdogOptions, deps: RendererWatchdogDeps = {}) {
    this.#options = options
    this.#deps = deps
  }

  /** Start sampling; the timer does not keep the process alive. */
  start(): void {
    if (this.#timer !== undefined) return
    this.#timer = setInterval(() => { void this.sample() }, this.#options.intervalMs ?? RENDERER_SAMPLE_MS)
    this.#timer.unref()
  }

  /** Stop sampling and forget every renderer. */
  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer)
    this.#timer = undefined
    this.#seen.clear()
  }

  /**
   * Take one sample: note each renderer's CPU use since the last one, and kill those busy for the whole limit.
   * A sample that cannot list the processes is logged and skipped. A sample still running when the next one is
   * due makes that one a no-op.
   * @returns the pids that were killed.
   */
  async sample(): Promise<number[]> {
    if (this.#sampling) return []
    this.#sampling = true
    try {
      return await this.#sample()
    } finally {
      this.#sampling = false
    }
  }

  async #sample(): Promise<number[]> {
    let rows: readonly RendererCpu[]
    try {
      rows = await (this.#deps.list ?? listRenderers)(this.#options.profileDir)
    } catch (error: unknown) {
      this.#options.log.warn('headless-browser: listing the renderer processes failed: %s', firstLine(error))
      return []
    }
    const now = (this.#deps.now ?? Date.now)()
    const limit = this.#options.limitMs ?? RENDERER_BUSY_LIMIT_MS
    const share = this.#options.busyShare ?? RENDERER_BUSY_SHARE
    const killed: number[] = []
    const alive = new Set<number>()
    for (const row of rows) {
      alive.add(row.pid)
      const last = this.#seen.get(row.pid)
      if (last === undefined || row.cpuSeconds < last.cpuSeconds || now <= last.at) {
        // First sight, or a reused pid: a stretch starts at the next sample.
        this.#seen.set(row.pid, { cpuSeconds: row.cpuSeconds, at: now })
        continue
      }
      const used = (row.cpuSeconds - last.cpuSeconds) / ((now - last.at) / 1000)
      const busySince = used >= share ? last.busySince ?? last.at : undefined
      if (busySince !== undefined && now - busySince >= limit) {
        const seconds = Math.round((now - busySince) / 1000)
        const sent = (this.#deps.kill ?? killRenderer)(row.pid)
        const outcome = sent
          ? 'killed it, so the calls waiting on its pages fail as crashed instead of waiting'
          : 'it exited before the kill'
        this.#options.log.warn('headless-browser: renderer %d ran a full core for %ds without yielding; %s', row.pid, seconds, outcome)
        this.#seen.delete(row.pid)
        if (sent) killed.push(row.pid)
        continue
      }
      this.#seen.set(row.pid, { cpuSeconds: row.cpuSeconds, at: now, ...busySince === undefined ? {} : { busySince } })
    }
    for (const pid of [...this.#seen.keys()]) if (!alive.has(pid)) this.#seen.delete(pid)
    return killed
  }
}
