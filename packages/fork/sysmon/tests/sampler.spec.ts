import { describe, expect, it, vi } from 'vitest'
import {
  CPU_BASELINE_MAX_AGE_MS, MIN_FRESH_MS, SystemSampler, attempt, cpuTicks, cpuUsage, readDisks,
  type CpuTimes, type FsStats, type PlatformReading, type PlatformSampler, type Probes,
} from '../src/sampler.ts'

/** `count` identical cores, each with these tick totals. */
function cores(count: number, busy: number, idle: number): CpuTimes[] {
  return Array.from({ length: count }, () => ({ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } }))
}

const GiB = 1024 ** 3

/** A filesystem of `blocks` 4 KiB blocks with `bavail` available. */
function fs(blocks: number, bavail: number, files = 1000, ffree = 500): FsStats {
  return { bsize: 4096, blocks, bfree: bavail, bavail, files, ffree }
}

const READING: PlatformReading = {
  memory: { total: 16 * GiB, used: 10 * GiB, swapTotal: 2 * GiB, swapUsed: GiB, estimate: null, limit: null },
  power: { scope: 'system', total: 7.78, parts: [{ name: 'CPU', watts: 2.16 }] },
  temperature: [{ name: 'CPU', celsius: 49.6 }],
  sources: { platform: 'macos', macmon: 'ok' },
}

/** A platform sampler that answers `READING` and counts its reads. */
function platform(reading: PlatformReading = READING) {
  const read = vi.fn<PlatformSampler['read']>(() => Promise.resolve(reading))
  return { read }
}

/** Probes for a 4-core machine whose ticks advance on every `cpus()` call. */
function harness(overrides: Partial<Probes> = {}) {
  let now = 1_000_000
  let busy = 0
  let idle = 0
  const logger = { info: vi.fn<(message: string) => void>(), warn: vi.fn<(message: string) => void>() }
  const probes: Partial<Probes> = {
    // Each read advances 250 ms busy and 750 ms idle per core: 25% load.
    cpus: () => { busy += 250; idle += 750; return cores(4, busy, idle) },
    loadavg: () => [1.5, 1.25, 1],
    uptime: () => 90_061,
    processUptime: () => 1_800.5,
    statfs: (path: string): FsStats => {
      if (path === '/System/Volumes/Data') return fs(59840624, 4920743)
      throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    },
    now: () => now,
    ...overrides,
  }
  const advance = (ms: number): void => { now += ms }
  return { probes, logger, advance }
}

describe('cpuUsage', () => {
  it('is the non-idle share of the ticks between two readings', () => {
    const before = cpuTicks(cores(4, 1000, 9000))
    const after = cpuTicks(cores(4, 1250, 9750))
    expect(before).toEqual({ idle: 36000, total: 40000, cores: 4 })
    expect(cpuUsage(before, after)).toBeCloseTo(0.25)
  })

  it('is null on the first sample, after a core count change, or over a window too short to measure', () => {
    const now = cpuTicks(cores(4, 1000, 9000))
    expect(cpuUsage(undefined, now)).toBeNull()
    expect(cpuUsage(cpuTicks(cores(2, 0, 0)), now)).toBeNull()
    // 4 cores need at least 400 ms of ticks between readings.
    expect(cpuUsage(now, cpuTicks(cores(4, 1050, 9040)))).toBeNull()
    expect(cpuUsage(cpuTicks([]), cpuTicks([]))).toBeNull()
  })

  it('stays within 0-1 when counters misbehave', () => {
    expect(cpuUsage(cpuTicks(cores(1, 0, 1000)), cpuTicks(cores(1, 1000, 1000)))).toBe(1)
    expect(cpuUsage(cpuTicks(cores(1, 0, 1000)), cpuTicks(cores(1, 0, 2000)))).toBe(0)
    expect(cpuUsage(cpuTicks(cores(1, 0, 5000)), cpuTicks(cores(1, 2000, 4000)))).toBeNull()
  })
})

describe('readDisks', () => {
  it('maps statfs blocks to bytes, used plus free equals total, and skips mounts it cannot read', () => {
    const errors: Record<string, string> = { '/Volumes/Gone': 'ENOENT', '/Volumes/Locked': 'EACCES', '/Volumes/Odd': 'EIO' }
    const statfs = (path: string): FsStats => {
      if (path === '/Volumes/Empty') return fs(0, 0)
      const code = errors[path]
      if (code !== undefined) throw Object.assign(new Error(code), { code })
      return fs(1000, 250)
    }
    const mounts = ['/Volumes/Gone', '/System/Volumes/Data', '/Volumes/Locked', '/Volumes/Odd', '/Volumes/Empty']
      .map(mount => ({ mount, label: mount.split('/').at(-1) ?? mount }))
    expect(readDisks(mounts, statfs)).toEqual({
      disks: [{ mount: '/System/Volumes/Data', label: 'Data', total: 4_096_000, used: 3_072_000, free: 1_024_000, otherMounts: [] }],
      skipped: [
        { mount: '/Volumes/Gone', label: 'Gone', reason: 'not found' },
        { mount: '/Volumes/Locked', label: 'Locked', reason: 'not permitted' },
        { mount: '/Volumes/Odd', label: 'Odd', reason: 'unreadable' },
        { mount: '/Volumes/Empty', label: 'Empty', reason: 'unreadable' },
      ],
    })
  })

  it('shows two mounts on one filesystem once, under the first, and keeps volumes that only share a size', () => {
    // The container: the overlay root and the home volume report the host disk's numbers.
    const host = fs(26_000_000, 9_300_000, 6_500_000, 5_900_000)
    const statfs = (path: string): FsStats => {
      if (path === '/Volumes/TwinA') return fs(1000, 600)
      if (path === '/Volumes/TwinB') return fs(1000, 400)
      return host
    }
    const mounts = ['/', '/Users/dsh-runtime', '/Volumes/TwinA', '/Volumes/TwinB'].map(mount => ({ mount, label: mount }))
    expect(readDisks(mounts, statfs).disks.map(disk => [disk.mount, disk.otherMounts])).toEqual([
      ['/', ['/Users/dsh-runtime']],
      ['/Volumes/TwinA', []],
      ['/Volumes/TwinB', []],
    ])
  })

  it('treats a statfs failure that is not an error object as unreadable', () => {
    const statfs = (): FsStats => { throw 'plain string' }
    expect(readDisks([{ mount: '/odd', label: 'Odd' }], statfs).skipped).toEqual([{ mount: '/odd', label: 'Odd', reason: 'unreadable' }])
  })
})

describe('attempt', () => {
  it('answers the fallback when the probe throws', () => {
    expect(attempt(() => 1, 2)).toBe(1)
    expect(attempt(() => { throw new Error('no') }, 2)).toBe(2)
  })
})

describe('SystemSampler', () => {
  const MOUNTS = [{ mount: '/System/Volumes/Data', label: 'Internal' }, { mount: '/Volumes/MiniSSD', label: 'MiniSSD' }]

  it('joins the platform reading with CPU, both uptimes, and disks', async () => {
    const { probes, logger } = harness()
    const sampler = new SystemSampler({ platform: platform(), mounts: MOUNTS, cacheMs: 2000, logger, probes })
    expect(await sampler.sample()).toEqual({
      sampledAt: 1_000_000,
      uptime: { service: 1_800.5, host: 90_061 },
      // The first sample measures across the platform reading.
      cpu: { usage: 0.25, cores: 4, load: [1.5, 1.25, 1] },
      memory: READING.memory,
      power: READING.power,
      temperature: READING.temperature,
      disks: [{ mount: '/System/Volumes/Data', label: 'Internal', total: 59840624 * 4096, used: (59840624 - 4920743) * 4096, free: 4920743 * 4096, otherMounts: [] }],
      skippedMounts: [{ mount: '/Volumes/MiniSSD', label: 'MiniSSD', reason: 'not found' }],
      sources: { platform: 'macos', macmon: 'ok' },
    })
    expect(logger.warn).toHaveBeenCalledWith('sysmon: /Volumes/MiniSSD skipped (not found)')
  })

  it('measures CPU from the previous sample while it is recent', async () => {
    let calls = 0
    const ticks = [cores(2, 0, 0), cores(2, 0, 0), cores(2, 200, 200), cores(2, 500, 500), cores(2, 500, 500), cores(2, 500, 500)]
    const { probes, logger, advance } = harness({ cpus: () => ticks[Math.min(calls++, ticks.length - 1)]! })
    const sampler = new SystemSampler({ platform: platform(), mounts: [], cacheMs: 2000, logger, probes })
    // An instant platform reading gives a sample no window of its own.
    expect((await sampler.sample()).cpu.usage).toBeNull()
    advance(5000)
    // Previous sample (0/0) to this one's end (500/500 per core): half busy.
    expect((await sampler.sample()).cpu.usage).toBeCloseTo(0.5)
    advance(CPU_BASELINE_MAX_AGE_MS + 1)
    // Too old a baseline: this sample's own instant window is all there is.
    expect((await sampler.sample()).cpu.usage).toBeNull()
  })

  it('never rejects, even when every probe throws', async () => {
    const boom = (): never => { throw new Error('probe failed') }
    const { logger } = harness()
    const sampler = new SystemSampler({
      platform: platform(),
      mounts: [{ mount: '/', label: 'Root' }],
      cacheMs: 0,
      logger,
      probes: { cpus: boom, loadavg: boom, uptime: boom, processUptime: boom, statfs: boom, now: () => 5 },
    })
    expect(await sampler.sample()).toMatchObject({
      sampledAt: 5,
      uptime: { service: 0, host: 0 },
      cpu: { usage: null, cores: 0, load: [0, 0, 0] },
      disks: [],
      skippedMounts: [{ mount: '/', label: 'Root', reason: 'unreadable' }],
    })
  })

  it('serves a cached snapshot, shares a sample in flight, and lets fresh requests through at most every 2 s', async () => {
    const { probes, logger, advance } = harness()
    const source = platform()
    const sampler = new SystemSampler({ platform: source, mounts: [], cacheMs: 10_000, logger, probes })
    const [a, b] = await Promise.all([sampler.read(), sampler.read()])
    expect(a).toBe(b)
    expect(source.read).toHaveBeenCalledTimes(1)
    advance(MIN_FRESH_MS - 1)
    expect(await sampler.read(true)).toBe(a)
    expect(source.read).toHaveBeenCalledTimes(1)
    advance(1)
    const fresh = await sampler.read(true)
    expect(fresh).not.toBe(a)
    expect(source.read).toHaveBeenCalledTimes(2)
    advance(9_999)
    expect(await sampler.read()).toBe(fresh)
    advance(1)
    await sampler.read()
    expect(source.read).toHaveBeenCalledTimes(3)
  })

  it('logs each volume state change once: skipped, back, and sharing a filesystem', async () => {
    let state: 'gone' | 'back' | 'shared' = 'gone'
    const { probes, logger } = harness({
      statfs: (path: string): FsStats => {
        if (path === '/Volumes/Back' && state === 'gone') throw Object.assign(new Error(path), { code: 'ENOENT' })
        return path === '/' || state === 'shared' ? fs(100, 50) : fs(200, 50)
      },
    })
    const mounts = [{ mount: '/', label: 'Root' }, { mount: '/Volumes/Back', label: 'Back' }]
    const sampler = new SystemSampler({ platform: platform(), mounts, cacheMs: 0, logger, probes })
    expect((await sampler.sample()).skippedMounts).toHaveLength(1)
    await sampler.sample()
    expect(logger.warn.mock.calls).toEqual([['sysmon: /Volumes/Back skipped (not found)']])
    state = 'back'
    expect((await sampler.sample()).disks).toHaveLength(2)
    state = 'shared'
    expect((await sampler.sample()).disks).toEqual([expect.objectContaining({ mount: '/', otherMounts: ['/Volumes/Back'] })])
    await sampler.sample()
    state = 'back'
    await sampler.sample()
    expect(logger.info.mock.calls).toEqual([
      ['sysmon: /Volumes/Back reads again'],
      ['sysmon: /Volumes/Back is on the same filesystem as /; shown once'],
    ])
  })
})
