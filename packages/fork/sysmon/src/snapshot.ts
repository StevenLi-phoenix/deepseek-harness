/**
 * What the Host system status route answers, shared by both halves as types
 * only. Every reading the Host could not take is `null` or an empty list,
 * never `0`. `sources.platform` names the sampler that took the reading.
 */

/** The operating system whose own sources a snapshot was read from. */
export type SysmonPlatform = 'macos' | 'linux'

/** State of the macmon power reader: `missing` when the binary is absent, `failed` when it ran but gave no reading. */
export type MacmonStatus = 'ok' | 'missing' | 'failed'

/** Processor load. */
export interface CpuReading {
  /** Share of non-idle time across all cores, 0-1; null without a measuring window (the first sample without one). */
  readonly usage: number | null
  /** Logical cores. */
  readonly cores: number
  /** Load averages over 1, 5, and 15 minutes. */
  readonly load: readonly [number, number, number]
}

/**
 * Why `used` is an estimate: `no-macmon` is macOS total minus free pages
 * (macmon missing or without a reading), which counts the file cache as used; `no-mem-available` is Linux
 * `MemTotal − MemFree − Buffers − Cached` on a kernel without `MemAvailable`;
 * `meminfo-unreadable` is Node's total minus free memory because
 * `/proc/meminfo` could not be read.
 */
export type MemoryEstimate = 'no-macmon' | 'no-mem-available' | 'meminfo-unreadable'

/** The memory limit of the control group the service runs in, in bytes. */
export interface MemoryLimit {
  /** What the group uses now (`memory.current`, or `memory.usage_in_bytes` on cgroup v1). */
  readonly used: number
  /** The limit that ends the service when reached (`memory.max`, or `memory.limit_in_bytes` on cgroup v1). */
  readonly max: number
}

/** Memory in bytes. */
export interface MemoryReading {
  readonly total: number
  readonly used: number
  /** Null when the platform source gave no swap figures. */
  readonly swapTotal: number | null
  readonly swapUsed: number | null
  /** Null when `used` is exact; otherwise how it was estimated. */
  readonly estimate: MemoryEstimate | null
  /** The service's control group limit; null without one (`max`) or without cgroup files (macOS). */
  readonly limit: MemoryLimit | null
}

/** One named power reading in watts. */
export interface PowerPart {
  /** Sensor name: `CPU`, `GPU`, `ANE` from macmon; a RAPL subzone name such as `core` or `dram` on Linux. */
  readonly name: string
  readonly watts: number | null
}

/** Power draw in watts. */
export interface PowerReading {
  /** What `total` measures: the whole machine (macOS SMC) or the CPU packages (Linux RAPL `package-*` zones). */
  readonly scope: 'system' | 'package'
  readonly total: number | null
  readonly parts: readonly PowerPart[]
}

/** One temperature sensor in °C. */
export interface TemperatureSensor {
  /** Sensor name: `CPU`/`GPU` die averages from macmon; the hwmon label (`Package id 0`, `Core 0`) or thermal zone type on Linux. */
  readonly name: string
  readonly celsius: number
}

/** One volume, in bytes. `used` is everything not available to the Host user, so `used + free = total`. */
export interface DiskReading {
  readonly mount: string
  readonly label: string
  readonly total: number
  readonly used: number
  readonly free: number
  /** Later configured mounts that report the same filesystem; the volume is shown once, under the first. */
  readonly otherMounts: readonly string[]
}

/** Why a configured mount has no reading. */
export type SkipReason = 'not found' | 'not permitted' | 'unreadable'

/** A configured mount that could not be read, such as an unplugged external disk. */
export interface SkippedMount {
  readonly mount: string
  readonly label: string
  readonly reason: SkipReason
}

/** Where a macOS snapshot's power, temperature, and memory came from. */
export interface MacosSources {
  readonly platform: 'macos'
  readonly macmon: MacmonStatus
}

/** Which Linux kernel interfaces a snapshot read. */
export interface LinuxSources {
  readonly platform: 'linux'
  /** The control group version whose memory files were read, or `none`. */
  readonly cgroup: 'v2' | 'v1' | 'none'
  /** `hwmon` (`/sys/class/hwmon`), `thermal` (`/sys/class/thermal`), or `none`. */
  readonly temperature: 'hwmon' | 'thermal' | 'none'
  /** `rapl` (`/sys/class/powercap` energy counters) or `none`. */
  readonly power: 'rapl' | 'none'
}

/** The sampler's sources, tagged by platform. */
export type SysmonSources = MacosSources | LinuxSources

/** How long things have run, in seconds. */
export interface Uptime {
  /** Since the DSH service process started. */
  readonly service: number
  /** Since the machine (the container's host, in a container) booted. */
  readonly host: number
}

/** Body of `GET api/sysmon`. */
export interface SysmonSnapshot {
  /** When the sample was taken, epoch milliseconds. */
  readonly sampledAt: number
  readonly uptime: Uptime
  readonly cpu: CpuReading
  readonly memory: MemoryReading
  /** Null without a power source (no macmon reading, no RAPL counter, a virtual machine). */
  readonly power: PowerReading | null
  /** Empty without temperature sensors. */
  readonly temperature: readonly TemperatureSensor[]
  /** Configured mounts that could be read, one per filesystem, in configuration order. */
  readonly disks: readonly DiskReading[]
  /** Configured mounts that could not be read. */
  readonly skippedMounts: readonly SkippedMount[]
  readonly sources: SysmonSources
}

/** Absolute Host registration path of the system status route. */
export const SYSMON_PATH = '/api/sysmon'
/** Document-relative form the browser fetches. */
export const SYSMON_ROUTE = SYSMON_PATH.slice(1)
