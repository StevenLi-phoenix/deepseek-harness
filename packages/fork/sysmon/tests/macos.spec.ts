import { describe, expect, it, vi } from 'vitest'
import type { ExecFile } from '../src/macmon.ts'
import { HOMEBREW_MACMON, MacosSampler, type MacosProbes } from '../src/macos.ts'

/** A real line from `macmon pipe -s 1 -i 500` on the Mac mini, as dsh-runtime. */
const SAMPLE = JSON.stringify({
  cpu_power: 2.16, gpu_power: 0.06, ane_power: 0, all_power: 2.22, sys_power: 7.78,
  memory: { ram_total: 17179869184, ram_usage: 11585126400, swap_total: 2147483648, swap_usage: 757071872 },
  temp: { cpu_temp_avg: 49.6, gpu_temp_avg: 44.8 },
})

const GiB = 1024 ** 3

function harness(overrides: Partial<MacosProbes> = {}) {
  const exec = vi.fn<ExecFile>(() => Promise.resolve({ stdout: SAMPLE }))
  const logger = { info: vi.fn<(message: string) => void>(), warn: vi.fn<(message: string) => void>() }
  const probes: Partial<MacosProbes> = {
    exec,
    exists: () => false,
    homedir: () => '/Users/dsh-runtime',
    totalmem: () => 16 * GiB,
    freemem: () => 2 * GiB,
    ...overrides,
  }
  return { exec, logger, probes }
}

const missing = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })

describe('MacosSampler', () => {
  it('reads power, temperature, and exact memory from macmon', async () => {
    const { logger, probes, exec } = harness()
    expect(await new MacosSampler({ logger, probes }).read()).toEqual({
      memory: { total: 17179869184, used: 11585126400, swapTotal: 2147483648, swapUsed: 757071872, estimate: null, limit: null },
      power: { scope: 'system', total: 7.78, parts: [{ name: 'CPU', watts: 2.16 }, { name: 'GPU', watts: 0.06 }, { name: 'ANE', watts: 0 }] },
      temperature: [{ name: 'CPU', celsius: 49.6 }, { name: 'GPU', celsius: 44.8 }],
      sources: { platform: 'macos', macmon: 'ok' },
    })
    expect(exec).toHaveBeenCalledWith(HOMEBREW_MACMON, ['pipe', '-s', '1', '-i', '500'], expect.any(Object))
    expect(logger.info).not.toHaveBeenCalled()
  })

  it('keeps only the die temperatures macmon gave, and none in a virtual machine', async () => {
    const gpuless = JSON.stringify({ sys_power: 5, memory: { ram_total: 8, ram_usage: 4 }, temp: { cpu_temp_avg: 40, gpu_temp_avg: null } })
    const vm = JSON.stringify({
      sys_power: 0, all_power: 0, memory: { ram_total: 8, ram_usage: 4 }, temp: { cpu_temp_avg: null, gpu_temp_avg: 30 },
    })
    const exec = vi.fn<ExecFile>().mockResolvedValueOnce({ stdout: gpuless }).mockResolvedValueOnce({ stdout: vm })
    const { logger, probes } = harness({ exec })
    const sampler = new MacosSampler({ logger, probes })
    expect((await sampler.read()).temperature).toEqual([{ name: 'CPU', celsius: 40 }])
    expect(await sampler.read()).toMatchObject({ power: null, temperature: [{ name: 'GPU', celsius: 30 }] })
  })

  it('estimates memory from free pages and has no power without macmon; logs the state once per change', async () => {
    const exec = vi.fn<ExecFile>(() => Promise.reject(missing))
    const { logger, probes } = harness({ exec })
    const sampler = new MacosSampler({ logger, probes })
    const first = await sampler.read()
    await sampler.read()
    expect(first).toEqual({
      memory: { total: 16 * GiB, used: 14 * GiB, swapTotal: null, swapUsed: null, estimate: 'no-macmon', limit: null },
      power: null,
      temperature: [],
      sources: { platform: 'macos', macmon: 'missing' },
    })
    expect(logger.info.mock.calls.map(call => call[0])).toEqual([
      `sysmon: macmon not found at ${HOMEBREW_MACMON}; power and temperature are not shown (brew install macmon)`,
    ])
    exec.mockResolvedValueOnce({ stdout: 'garbage' })
    expect((await sampler.read()).sources).toEqual({ platform: 'macos', macmon: 'failed' })
    expect(logger.warn).toHaveBeenLastCalledWith(`sysmon: macmon at ${HOMEBREW_MACMON} gave no reading (unparseable output); power and temperature are not shown`)
    exec.mockResolvedValueOnce({ stdout: SAMPLE })
    expect((await sampler.read()).sources).toEqual({ platform: 'macos', macmon: 'ok' })
    expect(logger.info).toHaveBeenLastCalledWith(`sysmon: macmon at ${HOMEBREW_MACMON} reads again`)
  })

  it('never rejects, even when every probe throws', async () => {
    const boom = (): never => { throw new Error('probe failed') }
    const { logger } = harness()
    const sampler = new MacosSampler({ logger, probes: { exec: boom, exists: boom, homedir: boom, totalmem: boom, freemem: boom } })
    expect(await sampler.read()).toEqual({
      memory: { total: 0, used: 0, swapTotal: null, swapUsed: null, estimate: 'no-macmon', limit: null },
      power: null,
      temperature: [],
      sources: { platform: 'macos', macmon: 'failed' },
    })
  })

  it('prefers the configured macmon, then the one in the home bin, then Homebrew', () => {
    const { logger, probes } = harness()
    const at = (exists: boolean, macmonPath?: string) => new MacosSampler({
      macmonPath, logger, probes: { ...probes, exists: path => exists && path === '/Users/dsh-runtime/bin/macmon' },
    }).macmonPath()
    expect(at(true)).toBe('/Users/dsh-runtime/bin/macmon')
    expect(at(false)).toBe(HOMEBREW_MACMON)
    expect(at(true, '/opt/tools/macmon')).toBe('/opt/tools/macmon')
  })
})
