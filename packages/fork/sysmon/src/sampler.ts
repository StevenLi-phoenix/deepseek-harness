/**
 * One system status sample and the cache in front of it. The platform's own
 * sources (memory, power, temperature) come from a {@link PlatformSampler};
 * CPU ticks, load, uptimes, and disks come from Node on every platform. Every
 * probe is a seam (tests replace them), every failure becomes a null field or a
 * `sources`/`skippedMounts` entry, and a sample never rejects. A source that
 * stops or resumes working is logged once per change, not once per request.
 */

import { statfsSync } from 'node:fs'
import { cpus, loadavg, uptime } from 'node:os'
import type {
  CpuReading, DiskReading, MemoryReading, PowerReading, SkipReason, SkippedMount, SysmonSnapshot, SysmonSources, TemperatureSensor,
} from './snapshot.ts'

/** One volume to show. */
export interface SysmonMount {
  /** Mount point passed to `statfs`, for example `/Volumes/MiniSSD`. */
  mount: string
  /** Name shown on the volume's row. */
  label: string
}

/** A forced refresh still reuses a sample younger than this. */
export const MIN_FRESH_MS = 2000

/** A previous sample older than this is too old to measure CPU usage (or RAPL power) against; the sample's own window is used instead. */
export const CPU_BASELINE_MAX_AGE_MS = 30_000

/** A CPU window shorter than this per core is too coarse for the 10 ms tick counters. */
export const CPU_MIN_WINDOW_PER_CORE_MS = 100

/** The `os.cpus()` fields this package reads. */
export interface CpuTimes {
  readonly times: { readonly user: number; readonly nice: number; readonly sys: number; readonly idle: number; readonly irq: number }
}

/** What `statfs` answers, in blocks and inodes. */
export interface FsStats {
  readonly bsize: number
  readonly blocks: number
  readonly bfree: number
  readonly bavail: number
  readonly files: number
  readonly ffree: number
}

/** Host probes every platform shares; tests replace any of them. */
export interface Probes {
  readonly cpus: () => readonly CpuTimes[]
  readonly loadavg: () => readonly number[]
  /** Seconds since the machine booted. */
  readonly uptime: () => number
  /** Seconds since this process started. */
  readonly processUptime: () => number
  readonly statfs: (path: string) => FsStats
  readonly now: () => number
}

/** The real probes. */
export const NODE_PROBES: Probes = {
  cpus,
  loadavg,
  uptime,
  processUptime: () => process.uptime(),
  statfs: path => statfsSync(path),
  now: () => Date.now(),
}

/** The slice of the Cordis logger this package writes to. */
export interface SamplerLogger {
  info(message: string): void
  warn(message: string): void
}

/** What a platform sampler reads from its own sources. */
export interface PlatformReading {
  readonly memory: MemoryReading
  readonly power: PowerReading | null
  readonly temperature: readonly TemperatureSensor[]
  readonly sources: SysmonSources
}

/** One platform's memory, power, and temperature reader (macmon on macOS, `/proc` and `/sys` on Linux). */
export interface PlatformSampler {
  /**
   * Take one reading. It may take a measuring window (macmon's run, RAPL's counters), across which CPU usage is measured too.
   * @returns the reading; never rejects.
   */
  read(): Promise<PlatformReading>
}

/** Summed tick counters of all cores, in milliseconds. */
export interface CpuTicks {
  readonly idle: number
  readonly total: number
  readonly cores: number
}

/**
 * Sum the tick counters of all cores.
 * @param list - `os.cpus()`.
 * @returns idle and total milliseconds and the core count.
 */
export function cpuTicks(list: readonly CpuTimes[]): CpuTicks {
  let idle = 0
  let total = 0
  for (const { times } of list) {
    idle += times.idle
    total += times.user + times.nice + times.sys + times.idle + times.irq
  }
  return { idle, total, cores: list.length }
}

/**
 * Share of non-idle time between two tick readings.
 * @param previous - the earlier reading; undefined on the first sample.
 * @param current - the later reading.
 * @returns usage in 0-1, or null without a usable window (no earlier reading, a changed core count, or a window too short to measure).
 */
export function cpuUsage(previous: CpuTicks | undefined, current: CpuTicks): number | null {
  if (previous === undefined || previous.cores !== current.cores || current.cores === 0) return null
  const total = current.total - previous.total
  const idle = current.idle - previous.idle
  if (total < current.cores * CPU_MIN_WINDOW_PER_CORE_MS || idle < 0) return null
  return Math.min(1, Math.max(0, 1 - idle / total))
}

function skipReason(error: unknown): SkipReason {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'not found'
  if (code === 'EACCES' || code === 'EPERM') return 'not permitted'
  return 'unreadable'
}

/** Two mounts report the same filesystem when every size and inode count `statfs` gives matches. */
function sameFilesystem(a: FsStats, b: FsStats): boolean {
  return a.bsize === b.bsize && a.blocks === b.blocks && a.bfree === b.bfree && a.bavail === b.bavail
    && a.files === b.files && a.ffree === b.ffree
}

/**
 * Read each configured mount with `statfs`. A mount whose filesystem an
 * earlier mount already reported (a container's overlay root and a volume on
 * the same host disk) joins that row's `otherMounts` instead of repeating it.
 * @param mounts - volumes in display order.
 * @param statfs - the `statfs` seam.
 * @returns readings of the mounts that could be read, one per filesystem, and the rest with why.
 */
export function readDisks(mounts: readonly SysmonMount[], statfs: Probes['statfs']): { disks: DiskReading[]; skipped: SkippedMount[] } {
  const read: Array<{ stats: FsStats; disk: DiskReading & { otherMounts: string[] } }> = []
  const skipped: SkippedMount[] = []
  for (const { mount, label } of mounts) {
    let stats: FsStats
    try {
      stats = statfs(mount)
    } catch (error) {
      skipped.push({ mount, label, reason: skipReason(error) })
      continue
    }
    const total = stats.blocks * stats.bsize
    const free = Math.min(total, stats.bavail * stats.bsize)
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(free) || free < 0) {
      skipped.push({ mount, label, reason: 'unreadable' })
      continue
    }
    const same = read.find(entry => sameFilesystem(entry.stats, stats))
    if (same !== undefined) {
      same.disk.otherMounts.push(mount)
      continue
    }
    read.push({ stats, disk: { mount, label, total, used: total - free, free, otherMounts: [] } })
  }
  return { disks: read.map(entry => entry.disk), skipped }
}

/** Sampler settings. */
export interface SamplerOptions {
  readonly platform: PlatformSampler
  readonly mounts: readonly SysmonMount[]
  /** How long a snapshot is served from cache, in milliseconds. */
  readonly cacheMs: number
  readonly logger: SamplerLogger
  readonly probes?: Partial<Probes>
}

/**
 * Run a probe that may throw.
 * @param probe - the probe.
 * @param fallback - the value when it throws.
 * @returns the probe's value, or the fallback.
 */
export function attempt<T>(probe: () => T, fallback: T): T {
  try {
    return probe()
  } catch {
    return fallback
  }
}

/** Last logged state of a mount, so changes are logged once. */
type MountState = SkipReason | 'ok' | { readonly sameAs: string }

const SKIP_REASONS: ReadonlySet<string> = new Set<SkipReason>(['not found', 'not permitted', 'unreadable'])

function mountStateText(state: MountState): string {
  return typeof state === 'string' ? state : `same filesystem as ${state.sameAs}`
}

/** Samples the Host on demand, caches the snapshot, and shares a sample in flight. */
export class SystemSampler {
  private readonly probes: Probes
  private cached: { readonly at: number; readonly snapshot: SysmonSnapshot } | undefined
  private inFlight: Promise<SysmonSnapshot> | undefined
  private previousCpu: { readonly at: number; readonly ticks: CpuTicks } | undefined
  private readonly loggedMounts = new Map<string, string>()

  /** @param options - the platform sampler, mounts, cache age, logger, and probe overrides. */
  constructor(private readonly options: SamplerOptions) {
    this.probes = { ...NODE_PROBES, ...options.probes }
  }

  /**
   * A snapshot no older than `cacheMs`; concurrent callers share one sample.
   * @param fresh - bypass the cache, though not for a sample younger than {@link MIN_FRESH_MS}.
   * @returns the snapshot; never rejects.
   */
  read(fresh = false): Promise<SysmonSnapshot> {
    const maxAge = fresh ? Math.min(MIN_FRESH_MS, this.options.cacheMs) : this.options.cacheMs
    if (this.cached !== undefined && this.probes.now() - this.cached.at < maxAge) return Promise.resolve(this.cached.snapshot)
    this.inFlight ??= this.sample()
      .then((snapshot) => {
        this.cached = { at: this.probes.now(), snapshot }
        return snapshot
      })
      .finally(() => { this.inFlight = undefined })
    return this.inFlight
  }

  /**
   * Take one uncached sample. CPU usage is measured from the previous sample
   * when it is recent, else across the platform reading's own window.
   * @returns the snapshot; never rejects.
   */
  async sample(): Promise<SysmonSnapshot> {
    const { probes } = this
    const before = cpuTicks(attempt(() => probes.cpus(), []))
    const reading = await this.options.platform.read()
    const at = probes.now()
    const after = cpuTicks(attempt(() => probes.cpus(), []))
    const recent = this.previousCpu !== undefined && at - this.previousCpu.at <= CPU_BASELINE_MAX_AGE_MS
    const usage = cpuUsage(recent ? this.previousCpu?.ticks : before, after)
    this.previousCpu = { at, ticks: after }
    const { disks, skipped } = readDisks(this.options.mounts, probes.statfs)
    this.logMounts(disks, skipped)
    const load = attempt(() => probes.loadavg(), [])
    const cpu: CpuReading = {
      usage,
      cores: after.cores,
      load: [load[0] ?? 0, load[1] ?? 0, load[2] ?? 0],
    }
    return {
      sampledAt: at,
      uptime: { service: attempt(() => probes.processUptime(), 0), host: attempt(() => probes.uptime(), 0) },
      cpu,
      memory: reading.memory,
      power: reading.power,
      temperature: reading.temperature,
      disks,
      skippedMounts: skipped,
      sources: reading.sources,
    }
  }

  private logMounts(disks: readonly DiskReading[], skipped: readonly SkippedMount[]): void {
    const states: Array<[string, MountState]> = [
      ...disks.flatMap(({ mount, otherMounts }): Array<[string, MountState]> => [
        [mount, 'ok'],
        ...otherMounts.map((other): [string, MountState] => [other, { sameAs: mount }]),
      ]),
      ...skipped.map(({ mount, reason }): [string, MountState] => [mount, reason]),
    ]
    const { logger } = this.options
    for (const [mount, state] of states) {
      const text = mountStateText(state)
      const previous = this.loggedMounts.get(mount)
      if (previous === text) continue
      this.loggedMounts.set(mount, text)
      if (state === 'ok') {
        if (previous !== undefined && SKIP_REASONS.has(previous)) logger.info(`sysmon: ${mount} reads again`)
      } else if (typeof state === 'string') {
        logger.warn(`sysmon: ${mount} skipped (${state})`)
      } else {
        logger.info(`sysmon: ${mount} is on the ${text}; shown once`)
      }
    }
  }
}
