import { describe, expect, it } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SysmonSnapshot } from '../src/snapshot.ts'
import {
  clock, cpuCard, formatBytes, formatCelsius, formatPercent, formatWatts, memoryCard, powerCard, statusLine,
  storageRows, uptimeLines, usageLevel, type Translate,
} from '../src/client/cards.ts'
import { en, zh } from '../src/client/locales.ts'

const t = makeTranslate(zh) as Translate
const tEn = makeTranslate(en) as Translate
const GiB = 1024 ** 3

/** The Mac mini as dsh-runtime sees it, with macmon installed. */
const SNAPSHOT: SysmonSnapshot = {
  sampledAt: new Date(2026, 9, 23, 6, 5, 9).getTime(),
  uptime: { service: 3 * 3600 + 7 * 60, host: 6 * 86_400 + 21 * 3600 + 5 * 60 },
  cpu: { usage: 0.374, cores: 10, load: [2.5, 1.875, 1.2] },
  memory: { total: 17179869184, used: 11585126400, swapTotal: 2147483648, swapUsed: 757071872, estimate: null, limit: null },
  power: { scope: 'system', total: 7.78, parts: [{ name: 'CPU', watts: 2.16 }, { name: 'GPU', watts: 0.06 }, { name: 'ANE', watts: 0 }] },
  temperature: [{ name: 'CPU', celsius: 49.6 }, { name: 'GPU', celsius: 44.8 }],
  disks: [
    { mount: '/System/Volumes/Data', label: 'Internal', total: 228 * GiB, used: 209.2 * GiB, free: 18.8 * GiB, otherMounts: [] },
    { mount: '/Volumes/MiniSSD', label: 'MiniSSD', total: 3.6 * 1024 * GiB, used: 0.13 * 1024 * GiB, free: 3.47 * 1024 * GiB, otherMounts: [] },
  ],
  skippedMounts: [],
  sources: { platform: 'macos', macmon: 'ok' },
}

/** The Linux container host: 5 GiB cgroup limit, coretemp, no RAPL, the volume on the host disk. */
const LINUX: SysmonSnapshot = {
  ...SNAPSHOT,
  uptime: { service: 30 * 60, host: 21 * 86_400 + 22 * 3600 },
  cpu: { usage: 0.12, cores: 8, load: [0.5, 0.4, 0.3] },
  memory: {
    total: 7486160 * 1024, used: 3296812 * 1024, swapTotal: 0, swapUsed: 0, estimate: null, limit: { used: 2850652160, max: 5368709120 },
  },
  power: null,
  temperature: [{ name: 'Package id 0', celsius: 52 }, { name: 'Core 0', celsius: 48 }, { name: 'Core 1', celsius: 53.4 }],
  disks: [{ mount: '/Users/dsh-runtime', label: 'Server disk (DSH data)', total: 107 * GiB, used: 68.1 * GiB, free: 38.9 * GiB, otherMounts: [] }],
  sources: { platform: 'linux', cgroup: 'v2', temperature: 'hwmon', power: 'none' },
}

describe('formatting', () => {
  it('formats sizes in binary units with one decimal below 100', () => {
    expect([0, 512, 1536, 17179869184, 11585126400, 245 * GiB, 4 * 1024 ** 4, 3.62 * 1024 ** 4].map(formatBytes))
      .toEqual(['0 B', '512 B', '1.5 KB', '16 GB', '10.8 GB', '245 GB', '4 TB', '3.6 TB'])
  })

  it('formats percent, watts, degrees, and clock time', () => {
    expect([0.374, 0, 1, 1.4, -0.2, Number.NaN].map(formatPercent)).toEqual(['37%', '0%', '100%', '100%', '0%', '0%'])
    expect([7.78, 0.06, 0, 25.4, null].map(watts => formatWatts(watts, t))).toEqual(['7.8 W', '0.1 W', '0 W', '25 W', '—'])
    expect([49.6, null].map(celsius => formatCelsius(celsius, t))).toEqual(['50 °C', '—'])
    expect(clock(SNAPSHOT.sampledAt)).toBe('06:05:09')
  })

  it('turns bars amber from 85% used and red from 95%', () => {
    expect([0, 0.849, 0.85, 0.949, 0.95, 1].map(usageLevel)).toEqual(['normal', 'normal', 'warn', 'warn', 'critical', 'critical'])
  })
})

describe('cards', () => {
  it('says how long the service and, separately, the host have been up', () => {
    expect(uptimeLines(SNAPSHOT, t)).toEqual({ service: '服务已运行 3 小时 7 分', host: '主机已开机 6 天 21 小时' })
    expect(uptimeLines(LINUX, tEn)).toEqual({ service: 'Service up 30 min', host: 'Host up 21 d 22 h' })
  })

  it('builds the CPU card, and says it is measuring without a usage yet', () => {
    expect(cpuCard(SNAPSHOT, t)).toEqual({ value: '37%', meter: { ratio: 0.374, level: 'normal' }, cores: '10 核', details: ['负载 2.50 / 1.88 / 1.20'] })
    expect(cpuCard({ ...SNAPSHOT, cpu: { ...SNAPSHOT.cpu, usage: null } }, t))
      .toMatchObject({ value: '—', meter: null, details: ['正在测量', '负载 2.50 / 1.88 / 1.20'] })
  })

  it('builds the Memory card with swap, colours it by use, and names how an estimate was made', () => {
    expect(memoryCard(SNAPSHOT, t)).toEqual({
      value: '10.8 GB', total: '/ 16 GB', meter: { ratio: 11585126400 / 17179869184, level: 'normal' }, details: ['交换 722 MB / 2 GB'], limit: null,
    })
    const full = { ...SNAPSHOT, memory: { ...SNAPSHOT.memory, used: 16.5 * GiB } }
    expect(memoryCard(full, t).meter?.level).toBe('critical')
    const estimated = (estimate: SysmonSnapshot['memory']['estimate']) =>
      memoryCard({ ...SNAPSHOT, memory: { total: 16 * GiB, used: 15.8 * GiB, swapTotal: null, swapUsed: null, estimate, limit: null } }, t)
    expect(estimated('no-macmon')).toMatchObject({ meter: { level: 'normal' }, details: ['近似值：没有 macmon，按空闲页估算'] })
    expect(estimated('no-mem-available').details).toEqual(['近似值：内核未提供 MemAvailable，按空闲与缓存估算'])
    expect(estimated('meminfo-unreadable').details).toEqual(['近似值：读不到 /proc/meminfo，按空闲内存估算'])
    const empty = { ...SNAPSHOT, memory: { ...SNAPSHOT.memory, total: 0, swapTotal: 0 } }
    expect(memoryCard(empty, t)).toMatchObject({ meter: null, details: [] })
  })

  it('adds the service\'s memory limit row on Linux, exact and without an estimate note', () => {
    expect(memoryCard(LINUX, t)).toEqual({
      value: '3.1 GB',
      total: '/ 7.1 GB',
      meter: { ratio: 3296812 / 7486160, level: 'normal' },
      details: [],
      limit: { label: '服务内存上限', percent: '53%', meter: { ratio: 2850652160 / 5368709120, level: 'normal' }, detail: '已用 2.7 GB / 5 GB' },
    })
    const tight = { ...LINUX, memory: { ...LINUX.memory, limit: { used: 4.9 * GiB, max: 5 * GiB } } }
    expect(memoryCard(tight, tEn).limit).toMatchObject({ label: 'Service memory limit', percent: '98%', meter: { level: 'critical' }, detail: '4.9 GB of 5 GB used' })
  })

  it('builds the Power card with its parts and temperatures, and names what the total measures', () => {
    expect(powerCard(SNAPSHOT, t)).toEqual({
      title: '功耗', meta: '整机', value: '7.8 W', details: ['CPU 2.2 W · GPU 0.1 W · ANE 0 W', 'CPU 50 °C · GPU 45 °C'], notice: null,
    })
    const rapl = { ...LINUX, power: { scope: 'package', total: 12, parts: [{ name: 'core', watts: 4 }, { name: 'dram', watts: null }] } } as const
    expect(powerCard(rapl, tEn)).toEqual({
      title: 'Power', meta: 'CPU packages', value: '12 W', details: ['core 4 W · dram —', 'Package id 0 52 °C · Core 0 48 °C · Core 1 53 °C'], notice: null,
    })
    expect(powerCard({ ...rapl, power: { ...rapl.power, parts: [] }, temperature: [] }, tEn)).toMatchObject({ value: '12 W', details: [] })
  })

  it('shows the hottest temperature with the others on a host with sensors and no power reading', () => {
    expect(powerCard(LINUX, t)).toEqual({
      title: '温度', meta: 'Core 1', value: '53 °C', details: ['Package id 0 52 °C · Core 0 48 °C'], notice: null,
    })
    expect(powerCard({ ...LINUX, temperature: [{ name: 'acpitz', celsius: 27.8 }] }, tEn)).toEqual({
      title: 'Temperature', meta: 'acpitz', value: '28 °C', details: [], notice: null,
    })
    // A Mac whose macmon reads temperatures but no power (a virtual machine) gets the same card.
    expect(powerCard({ ...SNAPSHOT, power: null, temperature: [{ name: 'CPU', celsius: 40 }] }, t)).toMatchObject({ title: '温度', value: '40 °C' })
  })

  it('says plainly when there is no sensor, and names macmon only on macOS', () => {
    expect(powerCard({ ...LINUX, temperature: [] }, t))
      .toEqual({ title: '功耗', meta: null, value: null, details: [], notice: { kind: 'none', text: '这台主机没有可读的功耗或温度传感器' } })
    expect(powerCard({ ...SNAPSHOT, power: null, temperature: [], sources: { platform: 'macos', macmon: 'missing' } }, t))
      .toEqual({ title: '功耗', meta: null, value: null, details: [], notice: { kind: 'missing', text: '安装 macmon 后显示功耗与温度：' } })
    expect(powerCard({ ...SNAPSHOT, power: null, temperature: [], sources: { platform: 'macos', macmon: 'failed' } }, tEn).notice)
      .toEqual({ kind: 'failed', text: 'macmon gave no reading this time; power and temperature are unavailable.' })
    expect(powerCard({ ...SNAPSHOT, power: null, temperature: [] }, tEn).notice)
      .toEqual({ kind: 'none', text: 'This host exposes no power or temperature sensors.' })
  })

  it('builds one Storage row per volume with its threshold colour, then the skipped mounts', () => {
    const rows = storageRows({ ...SNAPSHOT, skippedMounts: [{ mount: '/Volumes/Backup', label: 'Backup', reason: 'not found' }] }, t)
    expect(rows).toEqual([
      {
        key: '/System/Volumes/Data', label: 'Internal', mount: '/System/Volumes/Data', percent: '92%',
        meter: { ratio: 209.2 / 228, level: 'warn' }, details: ['已用 209 GB / 228 GB', '剩余 18.8 GB'],
      },
      {
        key: '/Volumes/MiniSSD', label: 'MiniSSD', mount: '/Volumes/MiniSSD', percent: '4%',
        meter: { ratio: 0.13 / 3.6, level: 'normal' }, details: ['已用 133 GB / 3.6 TB', '剩余 3.5 TB'],
      },
      { key: '/Volumes/Backup', label: 'Backup', mount: '/Volumes/Backup', percent: '', meter: null, details: ['读不到（未挂载）'] },
    ])
    const full = { ...SNAPSHOT, disks: [{ mount: '/', label: 'Root', total: 100, used: 96, free: 4, otherMounts: [] }] }
    expect(storageRows(full, t)[0]?.meter?.level).toBe('critical')
    expect(storageRows({ ...SNAPSHOT, disks: [{ mount: '/', label: 'Root', total: 0, used: 0, free: 0, otherMounts: [] }] }, t)[0]?.percent).toBe('0%')
  })

  it('names every mount point of a volume configured twice on one row', () => {
    const shared = { ...LINUX, disks: [{ ...LINUX.disks[0]!, mount: '/', label: 'System disk', otherMounts: ['/Users/dsh-runtime'] }] }
    expect(storageRows(shared, t)).toMatchObject([{ key: '/', label: 'System disk', mount: '/ · /Users/dsh-runtime', percent: '64%' }])
  })

  it('says whether the reading is live, stale, or not there yet', () => {
    const base = { data: null, checkedAt: null, stale: false, refreshing: true, busy: {}, notice: null }
    expect(statusLine(base, t)).toEqual({ text: '正在读取…', tone: 'loading' })
    expect(statusLine({ ...base, stale: true }, t)).toEqual({ text: '暂时读不到系统状态，稍后自动重试。', tone: 'stale' })
    expect(statusLine({ ...base, data: SNAPSHOT }, t)).toEqual({ text: '06:05:09 更新', tone: 'live' })
    expect(statusLine({ ...base, data: SNAPSHOT, stale: true }, tEn)).toEqual({ text: 'Not refreshing · showing 06:05:09', tone: 'stale' })
  })
})
