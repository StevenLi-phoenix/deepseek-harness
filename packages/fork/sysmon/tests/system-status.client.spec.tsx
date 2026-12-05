// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SysmonSnapshot } from '../src/snapshot.ts'
import { createResourceStore, type ResourceState } from '@deepseek-ai/dsh-settings-kit/client'
import { SystemStatusSection, type SystemStatusProps } from '../src/client/SystemStatus.tsx'
import { zh } from '../src/client/locales.ts'

const t = makeTranslate(zh) as SystemStatusProps['t']
const GiB = 1024 ** 3

const SNAPSHOT: SysmonSnapshot = {
  sampledAt: new Date(2026, 9, 23, 6, 5, 9).getTime(),
  uptime: { service: 3_700, host: 90_061 },
  cpu: { usage: 0.64, cores: 10, load: [2.5, 1.875, 1.2] },
  memory: { total: 16 * GiB, used: 10.8 * GiB, swapTotal: 2 * GiB, swapUsed: 0.7 * GiB, estimate: null, limit: null },
  power: { scope: 'system', total: 7.78, parts: [{ name: 'CPU', watts: 2.16 }, { name: 'GPU', watts: 0.06 }, { name: 'ANE', watts: 0 }] },
  temperature: [{ name: 'CPU', celsius: 49.6 }, { name: 'GPU', celsius: 44.8 }],
  disks: [
    { mount: '/System/Volumes/Data', label: 'Internal', total: 228 * GiB, used: 209 * GiB, free: 19 * GiB, otherMounts: [] },
    { mount: '/Volumes/MiniSSD', label: 'MiniSSD', total: 3600 * GiB, used: 3500 * GiB, free: 100 * GiB, otherMounts: [] },
  ],
  skippedMounts: [],
  sources: { platform: 'macos', macmon: 'ok' },
}

/** The Linux container host as measured: 5 GiB cgroup limit, coretemp, no RAPL, one volume on the host disk. */
const LINUX: SysmonSnapshot = {
  sampledAt: SNAPSHOT.sampledAt,
  uptime: { service: 30 * 60, host: 21 * 86_400 + 22 * 3600 },
  cpu: { usage: 0.12, cores: 8, load: [0.5, 0.4, 0.3] },
  memory: {
    total: 7486160 * 1024, used: 3296812 * 1024, swapTotal: 0, swapUsed: 0, estimate: null, limit: { used: 2850652160, max: 5368709120 },
  },
  power: null,
  temperature: [{ name: 'Package id 0', celsius: 52 }, { name: 'Core 0', celsius: 48 }, { name: 'Core 1', celsius: 50 }],
  disks: [{ mount: '/Users/dsh-runtime', label: 'Server disk (DSH data)', total: 107 * GiB, used: 68.1 * GiB, free: 38.9 * GiB, otherMounts: [] }],
  skippedMounts: [],
  sources: { platform: 'linux', cgroup: 'v2', temperature: 'hwmon', power: 'none' },
}

function mount(state: Partial<ResourceState<SysmonSnapshot>>) {
  const store = createResourceStore<SysmonSnapshot>()
  store.update((draft) => { Object.assign(draft, state) })
  const refresh = vi.fn()
  // The shell's global standard hooks are not read by this section.
  const props = { close: () => {}, useSysmon: bindSnapshotSelector(store), refresh, t } as SystemStatusProps
  const element = () => <SystemStatusSection {...props} />
  const view = render(element())
  return { store, refresh, view, rerender: () => { view.rerender(element()) } }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('SystemStatusSection', () => {
  it('ends with the All settings card for the sysmon entry, and renders without the card factory', () => {
    const store = createResourceStore<SysmonSnapshot>()
    store.update((draft) => { Object.assign(draft, { data: SNAPSHOT, checkedAt: 1 }) })
    const renderFactorySlot = vi.fn((_name: string, _props: object) => <div data-testid="plugin-config" />)
    const props = {
      close: () => {}, useSysmon: bindSnapshotSelector(store), refresh: vi.fn(), t, renderFactorySlot,
    } as SystemStatusProps
    const { container } = render(<SystemStatusSection {...props} />)
    expect(renderFactorySlot).toHaveBeenCalledWith('settings.plugin-config', { entries: ['sysmon'] })
    expect(container.querySelector('section')?.lastElementChild).toBe(screen.getByTestId('plugin-config'))
    cleanup()
    mount({ data: SNAPSHOT, checkedAt: 1 })
    expect(screen.queryByTestId('plugin-config')).toBeNull()
  })

  it('reads on opening, every 5 s while open, and stops when closed', () => {
    vi.useFakeTimers()
    const { refresh, view, store, rerender } = mount({})
    expect(screen.getByRole('status').textContent).toBe('正在读取…')
    expect(refresh).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(refresh).toHaveBeenCalledTimes(2)
    // A store update re-renders without restarting the poller.
    act(() => { store.update((draft) => { draft.data = SNAPSHOT }) })
    rerender()
    expect(refresh).toHaveBeenCalledTimes(2)
    view.unmount()
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('shows CPU, Memory, Power, one bar per volume, and the service and host uptimes on macOS', () => {
    mount({ data: SNAPSHOT, checkedAt: 1 })
    expect(screen.getByRole('status').textContent).toBe('06:05:09 更新')
    expect(screen.getByText('服务已运行 1 小时 1 分')).toBeTruthy()
    expect(screen.getByText('主机已开机 1 天 1 小时')).toBeTruthy()
    const cpu = screen.getByRole('region', { name: 'CPU' })
    expect(cpu.textContent).toContain('10 核')
    expect(cpu.textContent).toContain('64%')
    expect(screen.getByRole('region', { name: '内存' }).textContent).toContain('10.8 GB/ 16 GB')
    const power = screen.getByRole('region', { name: '功耗' })
    expect(power.textContent).toContain('整机')
    expect(power.textContent).toContain('7.8 W')
    expect(power.textContent).toContain('CPU 2.2 W · GPU 0.1 W · ANE 0 W')
    expect(power.textContent).toContain('CPU 50 °C · GPU 45 °C')
    const meters = screen.getAllByRole('meter')
    expect(meters.map(meter => [meter.getAttribute('aria-label'), meter.getAttribute('aria-valuenow')]))
      .toEqual([['CPU', '64'], ['内存', '68'], ['Internal', '92'], ['MiniSSD', '97']])
    expect(meters[2]!.firstElementChild!.className).toMatch(/warn/)
    expect(meters[3]!.firstElementChild!.className).toMatch(/critical/)
    expect(document.querySelector('[data-mount="/Volumes/MiniSSD"]')!.textContent).toContain('剩余 100 GB')
  })

  it('shows the Linux container: exact memory with the service limit, temperature without power, one disk, and no macmon', () => {
    const { view } = mount({ data: LINUX, checkedAt: 1 })
    expect(screen.getByText('服务已运行 30 分钟')).toBeTruthy()
    expect(screen.getByText('主机已开机 21 天 22 小时')).toBeTruthy()
    const memory = screen.getByRole('region', { name: '内存' })
    expect(memory.textContent).toContain('3.1 GB/ 7.1 GB')
    expect(memory.textContent).toContain('服务内存上限53%')
    expect(memory.textContent).toContain('已用 2.7 GB / 5 GB')
    expect(memory.textContent).not.toContain('近似值')
    expect(screen.queryByRole('region', { name: '功耗' })).toBeNull()
    const temperature = screen.getByRole('region', { name: '温度' })
    expect(temperature.textContent).toContain('Package id 0')
    expect(temperature.textContent).toContain('52 °C')
    expect(temperature.textContent).toContain('Core 0 48 °C · Core 1 50 °C')
    expect(screen.getAllByRole('meter').map(meter => [meter.getAttribute('aria-label'), meter.getAttribute('aria-valuenow')]))
      .toEqual([['CPU', '12'], ['内存', '44'], ['服务内存上限', '53'], ['Server disk (DSH data)', '64']])
    expect(document.querySelectorAll('[data-mount]')).toHaveLength(1)
    expect(view.container.textContent).not.toMatch(/macmon|brew/)
    // Three cards and the full-width storage card: the grid has no empty slot.
    expect(view.container.querySelectorAll('section[aria-labelledby]')).toHaveLength(4)
  })

  it('says plainly when a Linux host has no sensors', () => {
    const { view } = mount({ data: { ...LINUX, temperature: [], sources: { platform: 'linux', cgroup: 'v2', temperature: 'none', power: 'none' } }, checkedAt: 1 })
    const card = screen.getByRole('region', { name: '功耗' })
    expect(card.querySelector('[data-notice="none"]')!.textContent).toBe('这台主机没有可读的功耗或温度传感器')
    expect(card.querySelector('code')).toBeNull()
    expect(view.container.textContent).not.toMatch(/macmon|brew/)
  })

  it('tells how to install macmon on macOS instead of showing zero watts', () => {
    mount({ data: { ...SNAPSHOT, power: null, temperature: [], sources: { platform: 'macos', macmon: 'missing' } }, checkedAt: 1 })
    const power = screen.getByRole('region', { name: '功耗' })
    expect(power.textContent).toContain('安装 macmon 后显示功耗与温度：')
    expect(power.querySelector('code')!.textContent).toBe('brew install macmon')
    expect(power.textContent).not.toContain(' W')
  })

  it('keeps the last reading with a quiet stale line, and lists a volume it could not read', () => {
    const { view } = mount({
      data: { ...SNAPSHOT, skippedMounts: [{ mount: '/Volumes/Backup', label: 'Backup', reason: 'not found' }] }, checkedAt: 2, stale: true,
    })
    expect(screen.getByRole('status').textContent).toBe('未能刷新 · 显示 06:05:09 的数据')
    expect(view.container.querySelector('[data-stale]')).not.toBeNull()
    expect(screen.getByRole('region', { name: 'CPU' }).textContent).toContain('64%')
    expect(document.querySelector('[data-mount="/Volumes/Backup"]')!.textContent).toContain('读不到（未挂载）')
  })

  it('says the status is unavailable when the first read fails', () => {
    mount({ checkedAt: 1, stale: true })
    expect(screen.getByRole('status').textContent).toBe('暂时读不到系统状态，稍后自动重试。')
    expect(screen.queryAllByRole('meter')).toEqual([])
  })

  it('draws an empty bar without a CPU reading, names a failed macmon without the install command, and leaves out the storage card without volumes', () => {
    mount({
      data: { ...SNAPSHOT, cpu: { ...SNAPSHOT.cpu, usage: null }, power: null, temperature: [], disks: [], sources: { platform: 'macos', macmon: 'failed' } },
      checkedAt: 1,
    })
    const cpuMeter = screen.getByRole('meter', { name: 'CPU' })
    expect(cpuMeter.getAttribute('aria-valuenow')).toBe('0')
    expect(cpuMeter.firstElementChild).toBeNull()
    const power = screen.getByRole('region', { name: '功耗' })
    expect(power.querySelector('[data-notice="failed"]')).not.toBeNull()
    expect(power.querySelector('code')).toBeNull()
    expect(document.querySelector('[data-mount]')).toBeNull()
  })
})
