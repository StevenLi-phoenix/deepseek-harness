import { spawn } from 'node:child_process'
import { format } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import { parseCpuTime, parseRendererCpu, RENDERER_SAMPLE_MS, RendererWatchdog, type RendererCpu } from '../src/renderer-watchdog.ts'

const PROFILE = '/home/dsh/.dsh/data/headless-browser/profile'

/**
 * A watchdog over a scripted process table and clock.
 * @param limitMs - the busy limit.
 * @returns the watchdog, the table to edit, the clock to move, the kills, and the warnings.
 */
function harness(limitMs = 120_000) {
  const table = new Map<number, number>()
  let clock = 0
  const kills: number[] = []
  const warnings: string[] = []
  const watchdog = new RendererWatchdog({
    profileDir: PROFILE,
    limitMs,
    log: { info: () => {}, warn: (text: string, ...args: unknown[]) => { warnings.push(format(text, ...args)) } },
  }, {
    list: async (): Promise<RendererCpu[]> => [...table].map(([pid, cpuSeconds]) => ({ pid, cpuSeconds })),
    kill: (pid) => { kills.push(pid); table.delete(pid); return true },
    now: () => clock,
  })
  /**
   * Move the clock by 30 s, add CPU seconds to each renderer, and take a sample.
   * @param use - CPU seconds each renderer used in these 30 s.
   * @returns the pids killed by the sample.
   */
  const step = async (use: Record<number, number>): Promise<number[]> => {
    clock += 30_000
    for (const [pid, seconds] of Object.entries(use)) table.set(Number(pid), (table.get(Number(pid)) ?? 0) + seconds)
    return await watchdog.sample()
  }
  return { watchdog, table, step, kills, warnings }
}

describe('parseCpuTime', () => {
  it('reads the forms ps prints for the time column', () => {
    expect(parseCpuTime('00:22')).toBe(22)
    expect(parseCpuTime('00:22:31')).toBe(22 * 60 + 31)
    expect(parseCpuTime('1-02:03:04')).toBe(86_400 + 2 * 3_600 + 3 * 60 + 4)
    expect(parseCpuTime('3:07.25')).toBe(187.25)
    expect(parseCpuTime('TIME')).toBeUndefined()
  })
})

describe('parseRendererCpu', () => {
  it('keeps only the renderers of this profile', () => {
    const listing = [
      `  422 00:00:31 /opt/google/chrome/chrome --user-data-dir=${PROFILE} --remote-debugging-pipe`,
      `  592 00:22:31 /opt/google/chrome/chrome --type=renderer --user-data-dir=${PROFILE} --renderer-client-id=9`,
      '  700 00:01:00 /opt/google/chrome/chrome --type=renderer --user-data-dir=/tmp/other-profile',
      '  800 00:00:02 node server.js',
      `  900 ?? /opt/google/chrome/chrome --type=renderer --user-data-dir=${PROFILE}`,
    ].join('\n')
    expect(parseRendererCpu(listing, PROFILE)).toEqual([{ pid: 592, cpuSeconds: 22 * 60 + 31 }])
  })
})

describe('RendererWatchdog', () => {
  it('kills a renderer that runs a full core for the whole limit, and only that one', async () => {
    const { step, kills, warnings } = harness()
    expect(await step({ 592: 0, 600: 0 })).toEqual([])
    // 592 spins at a full core; 600 is a normal page using a few seconds.
    expect(await step({ 592: 30, 600: 3 })).toEqual([])
    expect(await step({ 592: 30, 600: 3 })).toEqual([])
    expect(await step({ 592: 30, 600: 3 })).toEqual([])
    expect(await step({ 592: 30, 600: 3 })).toEqual([592])
    expect(kills).toEqual([592])
    expect(warnings.join('\n')).toMatch(/renderer 592 ran a full core for 120s without yielding; killed it/u)
  })

  it('starts the count again when a renderer yields', async () => {
    const { step, kills } = harness()
    await step({ 592: 0 })
    await step({ 592: 30 })
    await step({ 592: 30 })
    await step({ 592: 30 })
    // A quiet sample before the limit: a heavy page that finished its work.
    await step({ 592: 5 })
    await step({ 592: 30 })
    await step({ 592: 30 })
    await step({ 592: 30 })
    expect(kills).toEqual([])
    expect(await step({ 592: 30 })).toEqual([592])
  })

  it('treats a reused pid as a new process', async () => {
    const { table, step, kills } = harness()
    await step({ 592: 500 })
    await step({ 592: 30 })
    await step({ 592: 30 })
    // The renderer exited and a new process got its pid, with less CPU time than the old one.
    table.set(592, 1)
    await step({})
    await step({ 592: 30 })
    await step({ 592: 30 })
    expect(kills).toEqual([])
  })

  it('logs and skips a sample when the process list cannot be read', async () => {
    const warnings: string[] = []
    const watchdog = new RendererWatchdog({ profileDir: PROFILE, log: logTo(warnings) }, {
      list: async () => { throw new Error('ps: not found') },
    })
    expect(await watchdog.sample()).toEqual([])
    expect(warnings.join('\n')).toMatch(/listing the renderer processes failed: ps: not found/u)
  })

  it('says so when the renderer exited before the kill, and forgets renderers that are gone', async () => {
    const warnings: string[] = []
    let clock = 0
    let rows: RendererCpu[] = [{ pid: 592, cpuSeconds: 0 }, { pid: 600, cpuSeconds: 0 }]
    const watchdog = new RendererWatchdog({ profileDir: PROFILE, limitMs: 30_000, log: logTo(warnings) }, {
      list: async () => rows,
      kill: () => false,
      now: () => clock,
    })
    await watchdog.sample()
    clock = 30_000
    rows = [{ pid: 592, cpuSeconds: 30 }]
    expect(await watchdog.sample()).toEqual([])
    expect(warnings.join('\n')).toMatch(/renderer 592 ran a full core for 30s without yielding; it exited before the kill/u)
  })

  it('skips a sample while the previous one is still listing', async () => {
    let release: (rows: RendererCpu[]) => void = () => {}
    const watchdog = new RendererWatchdog({ profileDir: PROFILE, log: logTo([]) }, {
      list: async () => await new Promise<RendererCpu[]>((resolve) => { release = resolve }),
    })
    const first = watchdog.sample()
    expect(await watchdog.sample()).toEqual([])
    release([])
    expect(await first).toEqual([])
  })

  it('samples on its timer from start until stop', async () => {
    vi.useFakeTimers()
    try {
      let listed = 0
      const watchdog = new RendererWatchdog({ profileDir: PROFILE, intervalMs: 1_000, log: logTo([]) }, {
        list: async () => { listed += 1; return [] },
      })
      watchdog.start()
      watchdog.start()
      await vi.advanceTimersByTimeAsync(2_500)
      expect(listed).toBe(2)
      watchdog.stop()
      watchdog.stop()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(listed).toBe(2)

      // Without an interval it samples every 30 seconds.
      const standard = new RendererWatchdog({ profileDir: PROFILE, log: logTo([]) }, {
        list: async () => { listed += 1; return [] },
      })
      standard.start()
      await vi.advanceTimersByTimeAsync(RENDERER_SAMPLE_MS)
      expect(listed).toBe(3)
      standard.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('lists with ps and kills with SIGKILL by default', async () => {
    // Nothing on the machine runs with this profile, so the real listing finds no renderer.
    const idle = new RendererWatchdog({ profileDir: `/nonexistent/${String(process.pid)}/profile`, log: logTo([]) })
    expect(await idle.sample()).toEqual([])

    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    const exited = new Promise<NodeJS.Signals | null>((resolve) => { child.once('exit', (_code, signal) => { resolve(signal) }) })
    const pid = child.pid ?? 0
    let clock = 0
    let cpuSeconds = 0
    const watchdog = new RendererWatchdog({ profileDir: PROFILE, limitMs: 30_000, log: logTo([]) }, {
      list: async () => [{ pid, cpuSeconds }],
      now: () => clock,
    })
    await watchdog.sample()
    clock = 30_000
    cpuSeconds = 30
    expect(await watchdog.sample()).toEqual([pid])
    expect(await exited).toBe('SIGKILL')

    // The same pid again, now gone: the default kill reports that no signal was sent.
    clock = 0
    cpuSeconds = 0
    const late = new RendererWatchdog({ profileDir: PROFILE, limitMs: 30_000, log: logTo([]) }, {
      list: async () => [{ pid, cpuSeconds }],
      now: () => clock,
    })
    await late.sample()
    clock = 30_000
    cpuSeconds = 30
    expect(await late.sample()).toEqual([])
  })
})

/**
 * A logger that keeps its warnings.
 * @param warnings - where the formatted warnings go.
 * @returns the logger.
 */
function logTo(warnings: string[]): { info: () => void; warn: (text: string, ...args: unknown[]) => void } {
  return { info: () => {}, warn: (text: string, ...args: unknown[]) => { warnings.push(format(text, ...args)) } }
}
