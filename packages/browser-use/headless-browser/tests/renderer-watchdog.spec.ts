import { format } from 'node:util'
import { describe, expect, it } from 'vitest'
import { parseCpuTime, parseRendererCpu, RendererWatchdog, type RendererCpu } from '../src/renderer-watchdog.ts'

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
      `  592 00:22:31 /opt/google/chrome/chrome --type=renderer --crashpad-handler-pid=424 --user-data-dir=${PROFILE} --renderer-client-id=9`,
      '  700 00:01:00 /opt/google/chrome/chrome --type=renderer --user-data-dir=/tmp/other-profile',
      '  800 00:00:02 node server.js',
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
    const watchdog = new RendererWatchdog({ profileDir: PROFILE, log: { info: () => {}, warn: (text: string, ...args: unknown[]) => { warnings.push(format(text, ...args)) } } }, {
      list: async () => { throw new Error('ps: not found') },
    })
    expect(await watchdog.sample()).toEqual([])
    expect(warnings.join('\n')).toMatch(/listing the renderer processes failed: ps: not found/u)
  })
})
