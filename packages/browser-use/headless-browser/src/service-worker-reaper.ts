/**
 * Stop the service workers no open tab uses, so their renderers exit.
 *
 * Playwright attaches the DevTools protocol to every service worker of the context, and Chrome never stops a worker
 * on idle while DevTools is attached to it. A job site's worker therefore keeps a renderer of its own running after
 * the tab that started it has closed: on the event host, after five hours of job applications, 33 such renderers held
 * 777 MB (proportional set size) of a 5 GiB container whose Chromium also draws on a virtual display, and the number
 * only grew with each new site. The reaper looks once per interval through a DevTools session on any open page,
 * and stops each running worker version that has controlled no page for the whole idle limit. Chrome starts the
 * worker again on the next navigation or fetch in its scope, as it does after its own idle stop, so no page loses it.
 */

import type { Context } from '@deepseek-ai/cordis'
import { firstLine } from './error.ts'

/** One worker version as `ServiceWorker.workerVersionUpdated` reports it; only the fields the reaper reads. */
export interface ServiceWorkerVersion {
  readonly versionId: string
  readonly scriptURL: string
  readonly runningStatus: 'stopped' | 'starting' | 'running' | 'stopping'
  /** Target ids of the pages the version controls; absent when it controls none. */
  readonly controlledClients?: readonly string[]
}

/** The DevTools session operations the reaper needs; a Playwright `CDPSession` satisfies them. */
export interface ReaperSession {
  send(method: 'ServiceWorker.enable' | 'ServiceWorker.disable'): Promise<unknown>
  send(method: 'ServiceWorker.stopWorker', params: { versionId: string }): Promise<unknown>
  on(event: 'ServiceWorker.workerVersionUpdated', listener: (event: { versions: readonly ServiceWorkerVersion[] }) => void): unknown
  detach(): Promise<void>
}

/** How the reaper reaches the browser and the clock; a test replaces every part. */
export interface ServiceWorkerReaperDeps {
  /** Open a DevTools session on any open page of the context; nothing when no page is open. */
  readonly session: () => Promise<ReaperSession | undefined>
  /** Clock in milliseconds; `Date.now` by default. */
  readonly now?: () => number
  /** Wait for the versions Chrome reports after `ServiceWorker.enable`; a timer by default. */
  readonly settle?: (ms: number) => Promise<void>
}

/** When the reaper looks and when it acts. */
export interface ServiceWorkerReaperOptions {
  readonly log: Pick<Context['logger'], 'info' | 'warn'>
  /** Time between two sweeps. */
  readonly intervalMs?: number
  /** How long a running version must control no page before it is stopped. */
  readonly idleMs?: number
}

/** Time between two sweeps by default. */
export const SERVICE_WORKER_SWEEP_MS = 60_000
/** How long a worker may run without a page by default: twice Chrome's own 30-second idle stop. */
export const SERVICE_WORKER_IDLE_MS = 60_000
/** How long a sweep waits for Chrome to report the versions after enabling the domain. */
export const SERVICE_WORKER_SETTLE_MS = 500
/** Longest one sweep may take before the reaper gives up on it. */
export const SERVICE_WORKER_SWEEP_DEADLINE_MS = 20_000

/**
 * The origin of a worker's script, for the log: the path can carry account or tracking ids.
 * @param url - the script URL.
 * @returns its origin, or the text before any query when it is not a URL.
 */
export function workerOrigin(url: string): string {
  try {
    return new URL(url).origin
  } catch (error: unknown) {
    void error
    return url.replace(/\?.*$/su, '')
  }
}

/**
 * Open the reaper's DevTools sessions on the first open page of a context.
 * @param context - the browser context; a Playwright `BrowserContext` satisfies it.
 * @returns the reaper's `session` dependency: a session on an open page, or nothing while no page is open.
 */
export function pageSessions<Page extends { isClosed(): boolean }>(context: {
  pages(): readonly Page[]
  newCDPSession(page: NoInfer<Page>): Promise<ReaperSession>
}): () => Promise<ReaperSession | undefined> {
  return async () => {
    const page = context.pages().find(open => !open.isClosed())
    return page === undefined ? undefined : await context.newCDPSession(page)
  }
}

/** Stops service workers that have controlled no page for the idle limit, on a timer. */
export class ServiceWorkerReaper {
  readonly #options: ServiceWorkerReaperOptions
  readonly #deps: ServiceWorkerReaperDeps
  /** When each running version was first seen controlling no page. */
  readonly #idleSince = new Map<string, number>()
  #timer: ReturnType<typeof setInterval> | undefined
  #sweeping = false
  #stopped = 0

  /**
   * @param options - the logger and the thresholds.
   * @param deps - the DevTools session, the clock, and the settle wait.
   */
  constructor(options: ServiceWorkerReaperOptions, deps: ServiceWorkerReaperDeps) {
    this.#options = options
    this.#deps = deps
  }

  /** Workers stopped since this reaper was made. */
  get stoppedCount(): number {
    return this.#stopped
  }

  /** Start sweeping; the timer does not keep the process alive. */
  start(): void {
    if (this.#timer !== undefined) return
    this.#timer = setInterval(() => { void this.sweep() }, this.#options.intervalMs ?? SERVICE_WORKER_SWEEP_MS)
    this.#timer.unref()
  }

  /** Stop sweeping and forget every version. */
  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer)
    this.#timer = undefined
    this.#idleSince.clear()
  }

  /**
   * Take one sweep: note which running versions control no page, and stop those idle for the whole limit.
   * A sweep that cannot reach the browser is logged and skipped; one still running when the next is due makes that
   * one a no-op.
   * @returns the version ids that were stopped.
   */
  async sweep(): Promise<string[]> {
    if (this.#sweeping) return []
    this.#sweeping = true
    let timer: ReturnType<typeof setTimeout> | undefined
    // A page whose renderer hangs never answers the session it was asked for; the next sweep must not wait on it.
    const deadline = new Promise<string[]>((resolve) => {
      timer = setTimeout(() => {
        this.#options.log.warn('headless-browser: the service-worker sweep took longer than %ds; skipped', SERVICE_WORKER_SWEEP_DEADLINE_MS / 1000)
        resolve([])
      }, SERVICE_WORKER_SWEEP_DEADLINE_MS)
      timer.unref()
    })
    try {
      return await Promise.race([this.#sweep(), deadline])
    } finally {
      clearTimeout(timer)
      this.#sweeping = false
    }
  }

  async #sweep(): Promise<string[]> {
    let session: ReaperSession | undefined
    try {
      session = await this.#deps.session()
    } catch (error: unknown) {
      this.#options.log.warn('headless-browser: opening a session for the service-worker sweep failed: %s', firstLine(error))
      return []
    }
    if (session === undefined) return []
    const versions = new Map<string, ServiceWorkerVersion>()
    session.on('ServiceWorker.workerVersionUpdated', (event) => {
      for (const version of event.versions) versions.set(version.versionId, version)
    })
    const stopped: string[] = []
    try {
      await session.send('ServiceWorker.enable')
      await (this.#deps.settle ?? sleep)(SERVICE_WORKER_SETTLE_MS)
      const now = (this.#deps.now ?? Date.now)()
      const limit = this.#options.idleMs ?? SERVICE_WORKER_IDLE_MS
      const origins: string[] = []
      for (const [id, version] of versions) {
        const idle = version.runningStatus === 'running' && (version.controlledClients?.length ?? 0) === 0
        if (!idle) {
          this.#idleSince.delete(id)
          continue
        }
        const since = this.#idleSince.get(id)
        if (since === undefined) {
          this.#idleSince.set(id, now)
          continue
        }
        if (now - since < limit) continue
        try {
          await session.send('ServiceWorker.stopWorker', { versionId: id })
          this.#idleSince.delete(id)
          stopped.push(id)
          origins.push(workerOrigin(version.scriptURL))
        } catch (error: unknown) {
          this.#options.log.warn('headless-browser: stopping the idle service worker of %s failed: %s', workerOrigin(version.scriptURL), firstLine(error))
        }
      }
      // A version Chrome no longer reports is gone; its idle clock goes with it.
      for (const id of [...this.#idleSince.keys()]) if (!versions.has(id)) this.#idleSince.delete(id)
      this.#stopped += stopped.length
      if (stopped.length > 0) {
        this.#options.log.info('headless-browser: stopped %d service worker(s) no open tab used, so their renderers can exit: %s (%d in total)', stopped.length, origins.join(', '), this.#stopped)
      }
    } catch (error: unknown) {
      this.#options.log.warn('headless-browser: the service-worker sweep failed: %s', firstLine(error))
    } finally {
      await session.send('ServiceWorker.disable').catch((error: unknown) => { void error })
      await session.detach().catch((error: unknown) => { void error })
    }
    return stopped
  }
}

/**
 * Wait a while.
 * @param ms - milliseconds.
 */
async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => { setTimeout(resolve, ms).unref() })
}
