import { format } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import {
  SERVICE_WORKER_IDLE_MS,
  SERVICE_WORKER_SWEEP_DEADLINE_MS,
  SERVICE_WORKER_SWEEP_MS,
  pageSessions,
  ServiceWorkerReaper,
  workerOrigin,
  type ReaperSession,
  type ServiceWorkerVersion,
} from '../src/service-worker-reaper.ts'

/**
 * A reaper over a scripted browser: each sweep's session reports `versions` after enable.
 * @param idleMs - the idle limit.
 * @returns the reaper, the versions to edit, the clock to move, the stops, the detaches, and the log.
 */
function harness(idleMs = 60_000) {
  const versions = new Map<string, ServiceWorkerVersion>()
  let clock = 0
  const stops: string[] = []
  const calls: string[] = []
  const infos: string[] = []
  const warnings: string[] = []
  let detached = 0
  let failStop = false
  const session = (): ReaperSession => {
    let listener: ((event: { versions: readonly ServiceWorkerVersion[] }) => void) | undefined
    return {
      send: async (method: string, params?: { versionId: string }) => {
        calls.push(method)
        if (method === 'ServiceWorker.enable') listener?.({ versions: [...versions.values()] })
        if (method === 'ServiceWorker.stopWorker') {
          if (failStop) throw new Error('Target closed')
          stops.push(params?.versionId ?? '')
          const version = versions.get(params?.versionId ?? '')
          if (version !== undefined) versions.set(version.versionId, { ...version, runningStatus: 'stopped' })
        }
        return {}
      },
      on: (_event: string, handler: (event: { versions: readonly ServiceWorkerVersion[] }) => void) => { listener = handler },
      detach: async () => { detached++ },
    }
  }
  const reaper = new ServiceWorkerReaper({
    idleMs,
    log: {
      info: (text: string, ...args: unknown[]) => { infos.push(format(text, ...args)) },
      warn: (text: string, ...args: unknown[]) => { warnings.push(format(text, ...args)) },
    },
  }, { session: async () => session(), now: () => clock, settle: async () => {} })
  /**
   * Move the clock by 60 s and sweep.
   * @returns the versions stopped by the sweep.
   */
  const step = async (): Promise<string[]> => {
    clock += 60_000
    return await reaper.sweep()
  }
  const failStops = (): void => { failStop = true }
  return { reaper, versions, step, stops, calls, infos, warnings, detached: () => detached, failStops }
}

/**
 * One worker version.
 * @param id - the version id.
 * @param runningStatus - whether it runs.
 * @param controlledClients - the pages it controls.
 * @returns the version.
 */
function version(id: string, runningStatus: ServiceWorkerVersion['runningStatus'], controlledClients: string[] = []): ServiceWorkerVersion {
  return { versionId: id, scriptURL: `https://jobs${id}.example.com/sw.js?session=secret`, runningStatus, controlledClients }
}

describe('workerOrigin', () => {
  it('keeps the origin and drops the path and query', () => {
    expect(workerOrigin('https://app.joinhandshake.com/sw.js?v=3')).toBe('https://app.joinhandshake.com')
    expect(workerOrigin('not a url?token=1')).toBe('not a url')
    expect(workerOrigin('plain')).toBe('plain')
  })
})

describe('pageSessions', () => {
  it('opens the session on the first open page, and none while every page is closed', async () => {
    const opened: string[] = []
    const fake = { send: async () => ({}), on: () => fake, detach: async () => {} }
    const pages = [{ name: 'gone', isClosed: () => true }, { name: 'live', isClosed: () => false }]
    const open = pageSessions({
      pages: () => pages,
      newCDPSession: async (page: { name: string }) => { opened.push(page.name); return fake },
    })
    expect(await open()).toBe(fake)
    expect(opened).toEqual(['live'])
    pages.pop()
    expect(await open()).toBeUndefined()
    expect(opened).toEqual(['live'])
  })
})

describe('ServiceWorkerReaper', () => {
  it('uses the documented defaults', () => {
    expect(SERVICE_WORKER_SWEEP_MS).toBe(60_000)
    expect(SERVICE_WORKER_IDLE_MS).toBe(60_000)
  })

  it('stops a running worker only after it controlled no page for the whole limit', async () => {
    const { versions, step, stops, infos, detached } = harness()
    versions.set('1', version('1', 'running'))
    expect(await step()).toEqual([])
    expect(await step()).toEqual(['1'])
    expect(stops).toEqual(['1'])
    expect(infos).toEqual([expect.stringContaining('stopped 1 service worker(s) no open tab used')])
    expect(infos[0]).toContain('https://jobs1.example.com')
    expect(infos[0]).not.toContain('secret')
    expect(detached()).toBe(2)
  })

  it('leaves workers that control a page or are not running, and restarts the clock when a page returns', async () => {
    const { versions, step, stops } = harness()
    versions.set('busy', version('busy', 'running', ['page-1']))
    versions.set('down', version('down', 'stopped'))
    versions.set('back', version('back', 'running'))
    await step()
    versions.set('back', version('back', 'running', ['page-2']))
    await step()
    versions.set('back', version('back', 'running'))
    expect(await step()).toEqual([])
    expect(await step()).toEqual(['back'])
    expect(stops).toEqual(['back'])
  })

  it('waits out a longer idle limit and treats a version without a client list as controlling none', async () => {
    const { versions, step } = harness(150_000)
    versions.set('1', { versionId: '1', scriptURL: 'https://a.example.com/sw.js', runningStatus: 'running' })
    expect(await step()).toEqual([])
    expect(await step()).toEqual([])
    expect(await step()).toEqual([])
    expect(await step()).toEqual(['1'])
  })

  it('uses its own clock, settle wait and idle limit when none are given', async () => {
    const infos: string[] = []
    let sweeps = 0
    const session: ReaperSession = {
      send: async () => ({}),
      on: (_event: string, handler: (event: { versions: readonly ServiceWorkerVersion[] }) => void) => {
        sweeps++
        handler({ versions: [version('1', 'running')] })
      },
      detach: async () => {},
    }
    const log = { info: (text: string) => { infos.push(text) }, warn: () => {} }
    const reaper = new ServiceWorkerReaper({ log }, { session: async () => session })
    expect(await reaper.sweep()).toEqual([])
    expect(await reaper.sweep()).toEqual([])
    expect(sweeps).toBe(2)
    expect(infos).toEqual([])
  })

  it('logs a failed enable and survives a disable and detach that fail', async () => {
    const warnings: string[] = []
    const session: ReaperSession = {
      send: async (method: string) => { throw new Error(`${method} failed`) },
      on: () => session,
      detach: async () => { throw new Error('detach failed') },
    }
    const log = { info: () => {}, warn: (text: string, ...args: unknown[]) => { warnings.push(format(text, ...args)) } }
    const reaper = new ServiceWorkerReaper({ log }, { session: async () => session, settle: async () => {} })
    expect(await reaper.sweep()).toEqual([])
    expect(warnings).toEqual(['headless-browser: the service-worker sweep failed: ServiceWorker.enable failed'])
  })

  it('stops cleanly without having started', () => {
    const reaper = new ServiceWorkerReaper({ log: { info: () => {}, warn: () => {} } }, { session: async () => undefined })
    reaper.stop()
    expect(reaper.stoppedCount).toBe(0)
  })

  it('forgets a version Chrome no longer reports', async () => {
    const { reaper, versions, step } = harness()
    versions.set('gone', version('gone', 'running'))
    await step()
    versions.delete('gone')
    await step()
    versions.set('gone', version('gone', 'running'))
    expect(await step()).toEqual([])
    expect(reaper.stoppedCount).toBe(0)
  })

  it('skips a sweep when no page is open', async () => {
    const warnings: string[] = []
    const log = { info: () => {}, warn: (text: string) => { warnings.push(text) } }
    const reaper = new ServiceWorkerReaper({ log }, { session: async () => undefined })
    expect(await reaper.sweep()).toEqual([])
    expect(warnings).toEqual([])
  })

  it('logs a session that cannot open and a stop that fails, and still detaches', async () => {
    const warnings: string[] = []
    const log = { info: () => {}, warn: (text: string, ...args: unknown[]) => { warnings.push(format(text, ...args)) } }
    const broken = new ServiceWorkerReaper({ log }, {
      session: async () => { throw new Error('Target page, context or browser has been closed') },
    })
    expect(await broken.sweep()).toEqual([])
    expect(warnings).toEqual([expect.stringContaining('opening a session for the service-worker sweep failed: Target page')])

    const scripted = harness()
    scripted.versions.set('1', version('1', 'running'))
    await scripted.step()
    scripted.failStops()
    expect(await scripted.step()).toEqual([])
    expect(scripted.warnings).toEqual([expect.stringContaining('stopping the idle service worker of https://jobs1.example.com failed: Target closed')])
    expect(scripted.calls.at(-1)).toBe('ServiceWorker.disable')
    expect(scripted.detached()).toBe(2)
  })

  it('gives up on a sweep that hangs so the next one can run', async () => {
    vi.useFakeTimers()
    try {
      const warnings: string[] = []
      let opened = 0
      const reaper = new ServiceWorkerReaper({ log: { info: () => {}, warn: (text: string) => { warnings.push(text) } } }, {
        session: async () => {
          opened++
          return opened === 1 ? await new Promise<never>(() => {}) : undefined
        },
      })
      const first = reaper.sweep()
      expect(await reaper.sweep()).toEqual([])
      await vi.advanceTimersByTimeAsync(SERVICE_WORKER_SWEEP_DEADLINE_MS)
      expect(await first).toEqual([])
      expect(warnings).toEqual([expect.stringContaining('took longer than')])
      expect(await reaper.sweep()).toEqual([])
      expect(opened).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('sweeps on its timer until stopped', async () => {
    vi.useFakeTimers()
    try {
      let opened = 0
      const session = async (): Promise<undefined> => { opened++; return undefined }
      const reaper = new ServiceWorkerReaper({ log: { info: () => {}, warn: () => {} } }, { session })
      reaper.start()
      reaper.start()
      await vi.advanceTimersByTimeAsync(SERVICE_WORKER_SWEEP_MS * 2)
      expect(opened).toBe(2)
      reaper.stop()
      await vi.advanceTimersByTimeAsync(SERVICE_WORKER_SWEEP_MS * 2)
      expect(opened).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
