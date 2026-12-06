/**
 * The Linux platform sampler: memory from `/proc/meminfo` and the service's
 * control group, temperatures from hwmon (CPU sensors first) or thermal zones,
 * and power from readable RAPL energy counters. Every file is read as text and
 * only numbers are taken from it; a file that cannot be read is an absent
 * source, never an error.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { freemem, totalmem } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { attempt, CPU_BASELINE_MAX_AGE_MS, type PlatformReading, type PlatformSampler, type SamplerLogger } from './sampler.ts'
import type { LinuxSources, MemoryLimit, MemoryReading, PowerPart, PowerReading, TemperatureSensor } from './snapshot.ts'

/** Linux probes; tests replace any of them. */
export interface LinuxProbes {
  /** A file's text; throws when it cannot be read. */
  readonly read: (path: string) => string
  /** A directory's entry names; throws when it cannot be listed. */
  readonly list: (dir: string) => readonly string[]
  readonly totalmem: () => number
  readonly freemem: () => number
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
}

/** The real Linux probes. */
export const NODE_LINUX_PROBES: LinuxProbes = {
  read: path => readFileSync(path, 'utf8'),
  list: dir => readdirSync(dir),
  totalmem,
  freemem,
  now: () => Date.now(),
  sleep: async (ms) => { await sleep(ms) },
}

/** RAPL counters are read twice this far apart when no recent earlier reading exists, as macmon's 500 ms sample. */
export const RAPL_WINDOW_MS = 500

/** hwmon chips that measure the CPU die; when any is present, only their sensors are shown. */
export const CPU_HWMON_CHIPS: ReadonlySet<string> = new Set(['coretemp', 'k10temp', 'zenpower', 'cpu_thermal'])

/** A cgroup v1 limit at or above this is the kernel's "no limit" value. */
const CGROUP_V1_UNLIMITED = 2 ** 62

const MEMINFO = '/proc/meminfo'
const SELF_CGROUP = '/proc/self/cgroup'
const CGROUP_ROOT = '/sys/fs/cgroup'
const HWMON = '/sys/class/hwmon'
const THERMAL = '/sys/class/thermal'
const POWERCAP = '/sys/class/powercap'

function text(probes: LinuxProbes, path: string): string | undefined {
  return attempt(() => probes.read(path).trim(), undefined)
}

function entries(probes: LinuxProbes, dir: string, pattern: RegExp): string[] {
  return attempt(() => probes.list(dir), []).filter(name => pattern.test(name)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
}

function wholeNumber(value: string | undefined): number | undefined {
  return value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined
}

/**
 * Parse `/proc/meminfo`.
 * @param content - the file's text.
 * @returns each `Name: <n> kB` field in bytes, and each unitless field as is.
 */
export function parseMeminfo(content: string): Map<string, number> {
  const fields = new Map<string, number>()
  for (const line of content.split('\n')) {
    const [, name, value, kB] = /^([^:\s]+):\s+(\d+)(\s+kB)?$/.exec(line.trim()) ?? []
    if (name !== undefined) fields.set(name, Number(value) * (kB === undefined ? 1 : 1024))
  }
  return fields
}

/**
 * Machine memory from `/proc/meminfo`: used is `MemTotal − MemAvailable`,
 * the kernel's own estimate of what new work can take without swapping.
 * Without `MemAvailable` (kernels before 3.14) it is
 * `MemTotal − MemFree − Buffers − Cached`; without the file, Node's figures.
 * @param probes - the Linux probes.
 * @returns the reading without the control group limit.
 */
export function readMemory(probes: LinuxProbes): Omit<MemoryReading, 'limit'> {
  const content = text(probes, MEMINFO)
  const info = content === undefined ? new Map<string, number>() : parseMeminfo(content)
  const total = info.get('MemTotal')
  if (total === undefined) {
    const nodeTotal = attempt(() => probes.totalmem(), 0)
    const nodeFree = attempt(() => probes.freemem(), 0)
    return { total: nodeTotal, used: Math.max(0, nodeTotal - nodeFree), swapTotal: null, swapUsed: null, estimate: 'meminfo-unreadable' }
  }
  const swapTotal = info.get('SwapTotal')
  const swapFree = info.get('SwapFree')
  const swap = swapTotal === undefined || swapFree === undefined
    ? { swapTotal: null, swapUsed: null }
    : { swapTotal, swapUsed: Math.max(0, swapTotal - swapFree) }
  const available = info.get('MemAvailable')
  const free = available ?? (info.get('MemFree') ?? 0) + (info.get('Buffers') ?? 0) + (info.get('Cached') ?? 0)
  return { total, used: Math.min(total, Math.max(0, total - free)), ...swap, estimate: available === undefined ? 'no-mem-available' : null }
}

function cgroupDir(root: string, path: string): string {
  return path === '/' ? root : `${root}${path}`
}

/** The v2 limit of the nearest group, from the process's own up to the root, that sets one. */
function cgroupV2(probes: LinuxProbes, path: string): { found: boolean; limit: MemoryLimit | null } {
  let found = false
  for (let dir = path; ; dir = dir.slice(0, dir.lastIndexOf('/')) || '/') {
    const base = cgroupDir(CGROUP_ROOT, dir)
    const max = text(probes, `${base}/memory.max`)
    if (max !== undefined) found = true
    const limit = wholeNumber(max)
    if (limit !== undefined) {
      const used = wholeNumber(text(probes, `${base}/memory.current`))
      return { found, limit: used === undefined ? null : { used, max: limit } }
    }
    if (dir === '/') return { found, limit: null }
  }
}

/** The v1 memory controller's limit, at the process's path or, in a container without a cgroup namespace, at the mount root. */
function cgroupV1(probes: LinuxProbes, path: string): { found: boolean; limit: MemoryLimit | null } {
  for (const base of [cgroupDir(`${CGROUP_ROOT}/memory`, path), `${CGROUP_ROOT}/memory`]) {
    const limit = wholeNumber(text(probes, `${base}/memory.limit_in_bytes`))
    const used = wholeNumber(text(probes, `${base}/memory.usage_in_bytes`))
    if (limit === undefined || used === undefined) continue
    return { found: true, limit: limit >= CGROUP_V1_UNLIMITED ? null : { used, max: limit } }
  }
  return { found: false, limit: null }
}

/**
 * The memory limit of the control group this process runs in.
 * @param probes - the Linux probes.
 * @returns the cgroup version whose files were read (`none` without any) and the limit, null when it is `max` or unreadable.
 */
export function readCgroupLimit(probes: LinuxProbes): { version: LinuxSources['cgroup']; limit: MemoryLimit | null } {
  const lines = (text(probes, SELF_CGROUP) ?? '').split('\n')
  const v2 = lines.find(line => line.startsWith('0::'))
  if (v2 !== undefined) {
    const result = cgroupV2(probes, v2.slice(3) || '/')
    if (result.found) return { version: 'v2', limit: result.limit }
  }
  const v1 = lines.flatMap((line) => {
    const [, controllers, path] = /^\d+:([^:]*):(.*)$/.exec(line) ?? []
    return controllers?.split(',').includes('memory') ? [path || '/'] : []
  })[0]
  if (v1 !== undefined) {
    const result = cgroupV1(probes, v1)
    if (result.found) return { version: 'v1', limit: result.limit }
  }
  return { version: 'none', limit: null }
}

/** A reading in millidegrees, or undefined outside the range a present sensor reports. */
function celsius(value: string | undefined): number | undefined {
  const parsed = value !== undefined && /^-?\d+$/.test(value) ? Number(value) / 1000 : Number.NaN
  // Absent sensors report 0, negative values, or sentinels such as 255 °C.
  return parsed > 0 && parsed < 200 ? parsed : undefined
}

/**
 * Temperatures from hwmon: the CPU chips' sensors (coretemp's package and
 * cores) when any exists, else every chip's; each named by its label, else
 * `<chip> temp<n>`. Without hwmon readings, the thermal zones, named by type.
 * @param probes - the Linux probes.
 * @returns the source and the sensors in chip and sensor order.
 */
export function readTemperatures(probes: LinuxProbes): { source: LinuxSources['temperature']; sensors: TemperatureSensor[] } {
  const chips = entries(probes, HWMON, /^hwmon\d+$/).map((dir) => {
    const base = `${HWMON}/${dir}`
    const chip = text(probes, `${base}/name`) ?? dir
    const sensors = entries(probes, base, /^temp\d+_input$/).flatMap((file): TemperatureSensor[] => {
      const value = celsius(text(probes, `${base}/${file}`))
      if (value === undefined) return []
      const index = file.slice(0, -'_input'.length)
      return [{ name: text(probes, `${base}/${index}_label`) || `${chip} ${index}`, celsius: value }]
    })
    return { chip, sensors }
  })
  const cpu = chips.filter(entry => CPU_HWMON_CHIPS.has(entry.chip) && entry.sensors.length > 0)
  const hwmon = (cpu.length > 0 ? cpu : chips).flatMap(entry => entry.sensors)
  if (hwmon.length > 0) return { source: 'hwmon', sensors: hwmon }
  const zones = entries(probes, THERMAL, /^thermal_zone\d+$/).flatMap((zone): TemperatureSensor[] => {
    const value = celsius(text(probes, `${THERMAL}/${zone}/temp`))
    return value === undefined ? [] : [{ name: text(probes, `${THERMAL}/${zone}/type`) || zone, celsius: value }]
  })
  return zones.length > 0 ? { source: 'thermal', sensors: zones } : { source: 'none', sensors: [] }
}

/** One RAPL zone's counter. */
export interface RaplCounter {
  /** Zone directory under `/sys/class/powercap`, such as `intel-rapl:0` or `intel-rapl:0/intel-rapl:0:0`. */
  readonly dir: string
  readonly name: string
  /** The package zone's name for a subzone; undefined for a package zone. */
  readonly parent: string | undefined
  /** `energy_uj`, microjoules. */
  readonly energy: number
  /** `max_energy_range_uj`, where `energy` wraps. */
  readonly range: number
}

/** All readable counters at one instant. */
export interface RaplSample {
  readonly at: number
  readonly counters: readonly RaplCounter[]
}

function raplCounter(probes: LinuxProbes, dir: string, parent: string | undefined): RaplCounter | undefined {
  const base = `${POWERCAP}/${dir}`
  const name = text(probes, `${base}/name`)
  const energy = wholeNumber(text(probes, `${base}/energy_uj`))
  const range = wholeNumber(text(probes, `${base}/max_energy_range_uj`))
  return name === undefined || energy === undefined || range === undefined ? undefined : { dir, name, parent, energy, range }
}

/**
 * Read every readable RAPL `package-*` zone and its subzones.
 * @param probes - the Linux probes.
 * @returns the counters, or undefined when no package zone is readable (no RAPL, or counters only root may read).
 */
export function readRapl(probes: LinuxProbes): RaplSample | undefined {
  const counters: RaplCounter[] = []
  for (const zone of entries(probes, POWERCAP, /^intel-rapl:\d+$/)) {
    const counter = raplCounter(probes, zone, undefined)
    if (counter === undefined || !counter.name.startsWith('package')) continue
    counters.push(counter)
    for (const sub of entries(probes, `${POWERCAP}/${zone}`, /^intel-rapl:\d+:\d+$/)) {
      const subCounter = raplCounter(probes, `${zone}/${sub}`, counter.name)
      if (subCounter !== undefined) counters.push(subCounter)
    }
  }
  return counters.length === 0 ? undefined : { at: attempt(() => probes.now(), 0), counters }
}

/**
 * Watts between two RAPL samples. A counter that went down wrapped at its range.
 * @param before - the earlier sample.
 * @param after - the later sample.
 * @returns the summed package watts and one part per subzone, or null without a window or a package zone in both.
 */
export function raplPower(before: RaplSample, after: RaplSample): PowerReading | null {
  const seconds = (after.at - before.at) / 1000
  if (seconds <= 0) return null
  const measured = after.counters.flatMap((counter) => {
    const earlier = before.counters.find(entry => entry.dir === counter.dir)
    if (earlier === undefined) return []
    const delta = counter.energy - earlier.energy
    return [{ counter, watts: (delta < 0 ? delta + counter.range : delta) / 1e6 / seconds }]
  })
  const packages = measured.filter(entry => entry.counter.parent === undefined)
  if (packages.length === 0) return null
  const parts: PowerPart[] = measured.flatMap(({ counter, watts }) => counter.parent === undefined
    ? []
    : [{ name: packages.length > 1 ? `${counter.parent} ${counter.name}` : counter.name, watts }])
  return { scope: 'package', total: packages.reduce((sum, entry) => sum + entry.watts, 0), parts }
}

/** Linux sampler settings. */
export interface LinuxSamplerOptions {
  readonly logger: SamplerLogger
  readonly probes?: Partial<LinuxProbes>
}

/** Reads `/proc` and `/sys`, keeps the last RAPL counters for the next sample, and logs its sources once per change. */
export class LinuxSampler implements PlatformSampler {
  private readonly probes: LinuxProbes
  private previousRapl: RaplSample | undefined
  private logged: string | undefined

  /** @param options - logger and probe overrides. */
  constructor(private readonly options: LinuxSamplerOptions) {
    this.probes = { ...NODE_LINUX_PROBES, ...options.probes }
  }

  /**
   * Read memory, the control group limit, temperatures, and power. Power is
   * measured from the previous sample's counters when they are recent, else
   * across {@link RAPL_WINDOW_MS}.
   * @returns the reading; never rejects.
   */
  async read(): Promise<PlatformReading> {
    const { probes } = this
    const power = await this.power()
    const memory = readMemory(probes)
    const cgroup = readCgroupLimit(probes)
    const temperature = readTemperatures(probes)
    const sources: LinuxSources = { platform: 'linux', cgroup: cgroup.version, temperature: temperature.source, power: power === null ? 'none' : 'rapl' }
    this.log(sources, memory.estimate, temperature.sensors.length)
    return { memory: { ...memory, limit: cgroup.limit }, power, temperature: temperature.sensors, sources }
  }

  private async power(): Promise<PowerReading | null> {
    const { probes } = this
    let current = readRapl(probes)
    let base = this.previousRapl
    if (current !== undefined && (base === undefined || current.at - base.at > CPU_BASELINE_MAX_AGE_MS)) {
      base = current
      await probes.sleep(RAPL_WINDOW_MS)
      current = readRapl(probes)
    }
    this.previousRapl = current
    return base === undefined || current === undefined ? null : raplPower(base, current)
  }

  private log(sources: LinuxSources, estimate: MemoryReading['estimate'], sensors: number): void {
    const line = `memory ${estimate ?? 'meminfo'}, memory limit cgroup ${sources.cgroup}, `
      + `temperature ${sources.temperature} (${sensors} sensors), power ${sources.power}`
    if (line === this.logged) return
    this.logged = line
    this.options.logger.info(`sysmon: Linux sources: ${line}`)
  }
}
