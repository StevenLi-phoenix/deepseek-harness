import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  CPU_HWMON_CHIPS, LinuxSampler, NODE_LINUX_PROBES, RAPL_WINDOW_MS, parseMeminfo, raplPower, readCgroupLimit, readMemory, readRapl,
  readTemperatures, type LinuxProbes,
} from '../src/linux.ts'
import { CPU_BASELINE_MAX_AGE_MS } from '../src/sampler.ts'

/** A file that exists but only root may read, as RAPL's `energy_uj` on current kernels. */
const DENIED: unique symbol = Symbol('denied')

type Tree = Record<string, string | typeof DENIED>

/** Probes over an in-memory tree; a directory lists the next segment of every path under it. */
function probes(tree: Tree, overrides: Partial<LinuxProbes> = {}): LinuxProbes {
  return {
    read: (path) => {
      const value = tree[path]
      if (value === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
      if (value === DENIED) throw Object.assign(new Error(`EACCES: ${path}`), { code: 'EACCES' })
      return value
    },
    list: (dir) => {
      const prefix = `${dir}/`
      const names = new Set(Object.keys(tree).filter(path => path.startsWith(prefix)).map(path => path.slice(prefix.length).split('/')[0]!))
      if (names.size === 0) throw Object.assign(new Error(`ENOENT: ${dir}`), { code: 'ENOENT' })
      return [...names]
    },
    totalmem: () => 8 * 1024 ** 3,
    freemem: () => 3 * 1024 ** 3,
    now: () => 1_000_000,
    sleep: () => Promise.resolve(),
    ...overrides,
  }
}

/** `/proc/meminfo` on the container host, as measured. */
const MEMINFO = [
  'MemTotal:        7486160 kB',
  'MemFree:         3422088 kB',
  'MemAvailable:    4189348 kB',
  'Buffers:          102400 kB',
  'Cached:           512000 kB',
  'SwapTotal:       4194300 kB',
  'SwapFree:        4094300 kB',
  'Active(anon):     700000 kB',
  'HugePages_Total:       0',
  '',
].join('\n')

const KiB = 1024

/** The container host: cgroup v2 namespace root with the 5 GiB limit, coretemp and three other chips, no RAPL. */
const CONTAINER: Tree = {
  '/proc/meminfo': MEMINFO,
  '/proc/self/cgroup': '0::/\n',
  '/sys/fs/cgroup/memory.max': '5368709120\n',
  '/sys/fs/cgroup/memory.current': '2850652160\n',
  '/sys/class/hwmon/hwmon0/name': 'acpitz\n',
  '/sys/class/hwmon/hwmon0/temp1_input': '27800\n',
  '/sys/class/hwmon/hwmon1/name': 'pch_skylake\n',
  '/sys/class/hwmon/hwmon1/temp1_input': '39000\n',
  '/sys/class/hwmon/hwmon2/name': 'dell_smm\n',
  '/sys/class/hwmon/hwmon2/temp1_input': '35000\n',
  '/sys/class/hwmon/hwmon3/name': 'coretemp\n',
  '/sys/class/hwmon/hwmon3/temp1_input': '52000\n',
  '/sys/class/hwmon/hwmon3/temp1_label': 'Package id 0\n',
  '/sys/class/hwmon/hwmon3/temp2_input': '48000\n',
  '/sys/class/hwmon/hwmon3/temp2_label': 'Core 0\n',
  '/sys/class/hwmon/hwmon3/temp3_input': '50000\n',
  '/sys/class/hwmon/hwmon3/temp3_label': 'Core 1\n',
  '/sys/class/hwmon/hwmon3/temp4_input': '51000\n',
  '/sys/class/hwmon/hwmon3/temp4_label': 'Core 2\n',
  '/sys/class/hwmon/hwmon3/temp5_input': '49000\n',
  '/sys/class/hwmon/hwmon3/temp5_label': 'Core 3\n',
  '/sys/class/thermal/thermal_zone0/type': 'acpitz\n',
  '/sys/class/thermal/thermal_zone0/temp': '27800\n',
}

/** RAPL on a single-package Intel host, counters at `energy` microjoules. */
function rapl(energy: { pkg: number; core: number; dram: number }, mode: 'readable' | 'root-only' = 'readable'): Tree {
  const value = (n: number) => mode === 'readable' ? `${n}\n` : DENIED
  return {
    '/sys/class/powercap/intel-rapl:0/name': 'package-0\n',
    '/sys/class/powercap/intel-rapl:0/energy_uj': value(energy.pkg),
    '/sys/class/powercap/intel-rapl:0/max_energy_range_uj': '262143328850\n',
    '/sys/class/powercap/intel-rapl:0/intel-rapl:0:0/name': 'core\n',
    '/sys/class/powercap/intel-rapl:0/intel-rapl:0:0/energy_uj': value(energy.core),
    '/sys/class/powercap/intel-rapl:0/intel-rapl:0:0/max_energy_range_uj': '262143328850\n',
    '/sys/class/powercap/intel-rapl:0/intel-rapl:0:1/name': 'dram\n',
    '/sys/class/powercap/intel-rapl:0/intel-rapl:0:1/energy_uj': value(energy.dram),
    '/sys/class/powercap/intel-rapl:0/intel-rapl:0:1/max_energy_range_uj': '262143328850\n',
    '/sys/class/powercap/intel-rapl-mmio:0/name': 'package-0\n',
  }
}

describe('readMemory', () => {
  it('counts MemTotal − MemAvailable as used, exactly, with swap', () => {
    expect(parseMeminfo(MEMINFO).get('HugePages_Total')).toBe(0)
    expect(parseMeminfo(MEMINFO).get('Active(anon)')).toBe(700000 * KiB)
    expect(readMemory(probes(CONTAINER))).toEqual({
      total: 7486160 * KiB,
      used: (7486160 - 4189348) * KiB,
      swapTotal: 4194300 * KiB,
      swapUsed: 100000 * KiB,
      estimate: null,
    })
  })

  it('estimates from free, buffers, and cache on a kernel without MemAvailable, and has no swap figures without them', () => {
    const old = MEMINFO.split('\n').filter(line => !/^(MemAvailable|Swap)/.test(line)).join('\n')
    expect(readMemory(probes({ '/proc/meminfo': old }))).toEqual({
      total: 7486160 * KiB,
      used: (7486160 - 3422088 - 102400 - 512000) * KiB,
      swapTotal: null,
      swapUsed: null,
      estimate: 'no-mem-available',
    })
    expect(readMemory(probes({ '/proc/meminfo': 'MemTotal: 1000 kB\n' })).used).toBe(1000 * KiB)
  })

  it('falls back to Node\'s figures when /proc/meminfo cannot be read or names no total', () => {
    const fallback = { total: 8 * 1024 ** 3, used: 5 * 1024 ** 3, swapTotal: null, swapUsed: null, estimate: 'meminfo-unreadable' }
    expect(readMemory(probes({ '/proc/meminfo': DENIED }))).toEqual(fallback)
    expect(readMemory(probes({ '/proc/meminfo': 'garbage' }))).toEqual(fallback)
    const boom = (): never => { throw new Error('no') }
    expect(readMemory(probes({}, { totalmem: boom, freemem: boom }))).toMatchObject({ total: 0, used: 0 })
  })
})

describe('readCgroupLimit', () => {
  it('reads the container\'s cgroup v2 limit at the namespace root', () => {
    expect(readCgroupLimit(probes(CONTAINER))).toEqual({ version: 'v2', limit: { used: 2850652160, max: 5368709120 } })
  })

  it('has no limit when memory.max is max, at every level up to the root', () => {
    const tree: Tree = {
      '/proc/self/cgroup': '0::/system.slice/dsh.service\n',
      '/sys/fs/cgroup/system.slice/dsh.service/memory.max': 'max\n',
      '/sys/fs/cgroup/system.slice/dsh.service/memory.current': '100\n',
      '/sys/fs/cgroup/system.slice/memory.max': 'max\n',
    }
    expect(readCgroupLimit(probes(tree))).toEqual({ version: 'v2', limit: null })
  })

  it('takes the nearest ancestor that sets a limit, and no limit when its usage is unreadable', () => {
    const tree: Tree = {
      '/proc/self/cgroup': '0::/user.slice/user-1000.slice/session-2.scope\n',
      '/sys/fs/cgroup/user.slice/user-1000.slice/session-2.scope/memory.max': 'max\n',
      '/sys/fs/cgroup/user.slice/user-1000.slice/memory.max': '2147483648\n',
      '/sys/fs/cgroup/user.slice/user-1000.slice/memory.current': '1073741824\n',
    }
    expect(readCgroupLimit(probes(tree))).toEqual({ version: 'v2', limit: { used: 1073741824, max: 2147483648 } })
    const unreadable: Tree = { ...tree, '/sys/fs/cgroup/user.slice/user-1000.slice/memory.current': DENIED }
    expect(readCgroupLimit(probes(unreadable))).toEqual({ version: 'v2', limit: null })
  })

  it('reads cgroup v1 at the process path or, in a container, the controller root; its huge limit is none', () => {
    const v1: Tree = {
      '/proc/self/cgroup': '12:cpu,cpuacct:/docker/abc\n4:memory:/docker/abc\n0::/\n',
      '/sys/fs/cgroup/memory/memory.limit_in_bytes': '1073741824\n',
      '/sys/fs/cgroup/memory/memory.usage_in_bytes': '536870912\n',
    }
    expect(readCgroupLimit(probes(v1))).toEqual({ version: 'v1', limit: { used: 536870912, max: 1073741824 } })
    const own: Tree = {
      '/proc/self/cgroup': '4:memory:/user.slice\n',
      '/sys/fs/cgroup/memory/user.slice/memory.limit_in_bytes': '9223372036854771712\n',
      '/sys/fs/cgroup/memory/user.slice/memory.usage_in_bytes': '1\n',
    }
    expect(readCgroupLimit(probes(own))).toEqual({ version: 'v1', limit: null })
    expect(readCgroupLimit(probes({ '/proc/self/cgroup': '4:memory:\n' }))).toEqual({ version: 'none', limit: null })
  })

  it('reports none without cgroup files or when /proc/self/cgroup cannot be read', () => {
    expect(readCgroupLimit(probes({ '/proc/self/cgroup': '0::/\n' }))).toEqual({ version: 'none', limit: null })
    expect(readCgroupLimit(probes({ '/proc/self/cgroup': '0::\n' }))).toEqual({ version: 'none', limit: null })
    expect(readCgroupLimit(probes({ '/proc/self/cgroup': DENIED }))).toEqual({ version: 'none', limit: null })
  })
})

describe('readTemperatures', () => {
  it('shows only the CPU chip\'s labelled sensors when one is present', () => {
    expect(CPU_HWMON_CHIPS.has('coretemp')).toBe(true)
    expect(readTemperatures(probes(CONTAINER))).toEqual({
      source: 'hwmon',
      sensors: [
        { name: 'Package id 0', celsius: 52 },
        { name: 'Core 0', celsius: 48 },
        { name: 'Core 1', celsius: 50 },
        { name: 'Core 2', celsius: 51 },
        { name: 'Core 3', celsius: 49 },
      ],
    })
  })

  it('names unlabelled sensors by chip and index, in numeric order, and drops absent or unreadable readings', () => {
    const tree: Tree = {
      '/sys/class/hwmon/hwmon10/name': 'nvme\n',
      '/sys/class/hwmon/hwmon10/temp1_input': '41850\n',
      '/sys/class/hwmon/hwmon2/name': 'acpitz\n',
      '/sys/class/hwmon/hwmon2/temp10_input': '30000\n',
      '/sys/class/hwmon/hwmon2/temp2_input': '28000\n',
      '/sys/class/hwmon/hwmon2/temp2_label': '\n',
      '/sys/class/hwmon/hwmon2/temp3_input': '0\n',
      '/sys/class/hwmon/hwmon2/temp4_input': '-273000\n',
      '/sys/class/hwmon/hwmon2/temp5_input': '255000\n',
      '/sys/class/hwmon/hwmon2/temp6_input': 'N/A\n',
      '/sys/class/hwmon/hwmon2/temp7_input': DENIED,
      '/sys/class/hwmon/hwmon3/temp1_input': '33000\n',
      '/sys/class/hwmon/hwmon4/name': 'coretemp\n',
      '/sys/class/hwmon/hwmon4/temp1_input': '0\n',
      '/sys/class/hwmon/hwmon4/temp1_label': 'Package id 0\n',
      '/sys/class/hwmon/hwmon4/fan1_input': '1200\n',
    }
    expect(readTemperatures(probes(tree))).toEqual({
      source: 'hwmon',
      sensors: [
        { name: 'acpitz temp2', celsius: 28 },
        { name: 'acpitz temp10', celsius: 30 },
        { name: 'hwmon3 temp1', celsius: 33 },
        { name: 'nvme temp1', celsius: 41.85 },
      ],
    })
  })

  it('falls back to thermal zones named by type, and to none', () => {
    const zones: Tree = {
      '/sys/class/thermal/thermal_zone1/type': 'x86_pkg_temp\n',
      '/sys/class/thermal/thermal_zone1/temp': '45000\n',
      '/sys/class/thermal/thermal_zone0/type': DENIED,
      '/sys/class/thermal/thermal_zone0/temp': '27800\n',
      '/sys/class/thermal/thermal_zone2/temp': DENIED,
      '/sys/class/thermal/cooling_device0/type': 'Processor\n',
    }
    expect(readTemperatures(probes(zones))).toEqual({
      source: 'thermal',
      sensors: [{ name: 'thermal_zone0', celsius: 27.8 }, { name: 'x86_pkg_temp', celsius: 45 }],
    })
    expect(readTemperatures(probes({}))).toEqual({ source: 'none', sensors: [] })
  })
})

describe('RAPL', () => {
  it('reads only readable package zones and their subzones', () => {
    const sample = readRapl(probes(rapl({ pkg: 1_000_000, core: 600_000, dram: 100_000 })))
    expect(sample?.counters.map(counter => [counter.dir, counter.name, counter.parent])).toEqual([
      ['intel-rapl:0', 'package-0', undefined],
      ['intel-rapl:0/intel-rapl:0:0', 'core', 'package-0'],
      ['intel-rapl:0/intel-rapl:0:1', 'dram', 'package-0'],
    ])
    expect(readRapl(probes(rapl({ pkg: 1, core: 1, dram: 1 }, 'root-only')))).toBeUndefined()
    const psys: Tree = { '/sys/class/powercap/intel-rapl:1/name': 'psys\n', '/sys/class/powercap/intel-rapl:1/energy_uj': '1\n', '/sys/class/powercap/intel-rapl:1/max_energy_range_uj': '9\n' }
    expect(readRapl(probes(psys))).toBeUndefined()
    const partial: Tree = { ...rapl({ pkg: 1, core: 1, dram: 1 }), '/sys/class/powercap/intel-rapl:0/intel-rapl:0:1/energy_uj': DENIED }
    expect(readRapl(probes(partial))?.counters).toHaveLength(2)
    expect(readRapl(probes(rapl({ pkg: 1, core: 1, dram: 1 }), { now: () => { throw new Error('clock') } }))?.at).toBe(0)
  })

  it('turns two samples into watts, unwrapping a counter that wrapped, and names parts by package when there are two', () => {
    const at = (time: number, pkg: number, core: number, pkg1?: number) => ({
      at: time,
      counters: [
        { dir: 'intel-rapl:0', name: 'package-0', parent: undefined, energy: pkg, range: 10_000_000 },
        { dir: 'intel-rapl:0/intel-rapl:0:0', name: 'core', parent: 'package-0', energy: core, range: 10_000_000 },
        ...pkg1 === undefined ? [] : [
          { dir: 'intel-rapl:1', name: 'package-1', parent: undefined, energy: pkg1, range: 10_000_000 },
          { dir: 'intel-rapl:1/intel-rapl:1:0', name: 'core', parent: 'package-1', energy: pkg1, range: 10_000_000 },
        ],
      ],
    })
    expect(raplPower(at(0, 1_000_000, 500_000), at(500, 7_000_000, 2_500_000))).toEqual({ scope: 'package', total: 12, parts: [{ name: 'core', watts: 4 }] })
    // 9.5 J to the wrap at 10 J, then 0.5 J: 1 J over 1 s.
    expect(raplPower(at(0, 9_500_000, 0), at(1000, 500_000, 0))?.total).toBe(1)
    expect(raplPower(at(0, 0, 0, 0), at(1000, 1_000_000, 0, 2_000_000))).toEqual({
      scope: 'package',
      total: 3,
      parts: [{ name: 'package-0 core', watts: 0 }, { name: 'package-1 core', watts: 2 }],
    })
    expect(raplPower(at(0, 0, 0), at(0, 1, 1))).toBeNull()
    expect(raplPower({ at: 0, counters: [] }, at(1000, 1, 1))).toBeNull()
  })
})

describe('NODE_LINUX_PROBES', () => {
  it('reads files, lists directories, tells the time, and waits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-sysmon-linux-'))
    try {
      writeFileSync(join(dir, 'name'), 'coretemp\n')
      expect(NODE_LINUX_PROBES.read(join(dir, 'name'))).toBe('coretemp\n')
      expect(NODE_LINUX_PROBES.list(dir)).toEqual(['name'])
      expect(() => NODE_LINUX_PROBES.read(join(dir, 'missing'))).toThrow()
      const before = Date.now()
      await NODE_LINUX_PROBES.sleep(1)
      expect(NODE_LINUX_PROBES.now()).toBeGreaterThanOrEqual(before)
      expect(NODE_LINUX_PROBES.totalmem()).toBeGreaterThan(0)
      expect(NODE_LINUX_PROBES.freemem()).toBeGreaterThan(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('LinuxSampler', () => {
  function logger() {
    return { info: vi.fn<(message: string) => void>(), warn: vi.fn<(message: string) => void>() }
  }

  it('reads the container: exact memory, its 5 GiB limit, coretemp, and no power; logs its sources once', async () => {
    const log = logger()
    const sampler = new LinuxSampler({ logger: log, probes: probes(CONTAINER) })
    const reading = await sampler.read()
    expect(reading).toEqual({
      memory: {
        total: 7486160 * KiB, used: (7486160 - 4189348) * KiB, swapTotal: 4194300 * KiB, swapUsed: 100000 * KiB, estimate: null,
        limit: { used: 2850652160, max: 5368709120 },
      },
      power: null,
      temperature: readTemperatures(probes(CONTAINER)).sensors,
      sources: { platform: 'linux', cgroup: 'v2', temperature: 'hwmon', power: 'none' },
    })
    expect(reading.temperature[0]).toEqual({ name: 'Package id 0', celsius: 52 })
    await sampler.read()
    expect(log.info.mock.calls).toEqual([['sysmon: Linux sources: memory meminfo, memory limit cgroup v2, temperature hwmon (5 sensors), power none']])
  })

  it('reads nothing on a host without any of the files, and logs the change when they appear', async () => {
    const tree: Tree = {}
    const log = logger()
    const sampler = new LinuxSampler({ logger: log, probes: probes(tree) })
    expect(await sampler.read()).toEqual({
      memory: { total: 8 * 1024 ** 3, used: 5 * 1024 ** 3, swapTotal: null, swapUsed: null, estimate: 'meminfo-unreadable', limit: null },
      power: null,
      temperature: [],
      sources: { platform: 'linux', cgroup: 'none', temperature: 'none', power: 'none' },
    })
    Object.assign(tree, CONTAINER)
    await sampler.read()
    expect(log.info.mock.calls.map(call => call[0])).toEqual([
      'sysmon: Linux sources: memory meminfo-unreadable, memory limit cgroup none, temperature none (0 sensors), power none',
      'sysmon: Linux sources: memory meminfo, memory limit cgroup v2, temperature hwmon (5 sensors), power none',
    ])
  })

  it('measures RAPL power over a window on the first sample, then from the previous sample while it is recent', async () => {
    let now = 1_000_000
    let energy = 0
    const tree: Tree = { ...CONTAINER }
    const setEnergy = (value: number) => { energy = value; Object.assign(tree, rapl({ pkg: energy, core: energy / 2, dram: 0 })) }
    setEnergy(0)
    // Each window adds 3 J to the package over 500 ms: 6 W.
    const sleep = vi.fn((ms: number) => { now += ms; setEnergy(energy + 3_000_000); return Promise.resolve() })
    const sampler = new LinuxSampler({ logger: logger(), probes: probes(tree, { now: () => now, sleep }) })
    const first = await sampler.read()
    expect(sleep).toHaveBeenCalledWith(RAPL_WINDOW_MS)
    expect(first.power).toEqual({ scope: 'package', total: 6, parts: [{ name: 'core', watts: 3 }, { name: 'dram', watts: 0 }] })
    expect(first.sources).toMatchObject({ power: 'rapl' })
    now += 5000
    setEnergy(energy + 10_000_000)
    expect((await sampler.read()).power?.total).toBe(2)
    expect(sleep).toHaveBeenCalledTimes(1)
    now += CPU_BASELINE_MAX_AGE_MS + 1
    expect((await sampler.read()).power?.total).toBe(6)
    expect(sleep).toHaveBeenCalledTimes(2)
  })

  it('has no power when RAPL counters are root-only or disappear', async () => {
    const tree: Tree = { ...CONTAINER, ...rapl({ pkg: 1, core: 1, dram: 1 }, 'root-only') }
    const sampler = new LinuxSampler({ logger: logger(), probes: probes(tree) })
    expect((await sampler.read()).power).toBeNull()
    Object.assign(tree, rapl({ pkg: 1, core: 1, dram: 1 }))
    const vanish = new LinuxSampler({
      logger: logger(),
      probes: probes(tree, { sleep: () => { Object.assign(tree, rapl({ pkg: 1, core: 1, dram: 1 }, 'root-only')); return Promise.resolve() } }),
    })
    expect((await vanish.read()).power).toBeNull()
  })
})
