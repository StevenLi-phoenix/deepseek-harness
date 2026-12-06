import { describe, expect, it, vi } from 'vitest'
import { PLATFORM_MOUNTS, createSampler, resolve, samplerPlatform } from '../src/resolve.ts'

function logger() {
  return { info: vi.fn<(message: string) => void>(), warn: vi.fn<(message: string) => void>() }
}

describe('resolve', () => {
  it('picks the sampler by platform and fails loud on one it cannot read', () => {
    expect(samplerPlatform('darwin')).toBe('macos')
    expect(samplerPlatform('linux')).toBe('linux')
    expect(() => samplerPlatform('win32')).toThrow('sysmon: no system sampler for platform win32; this package reads macOS and Linux')
  })

  it('shows the platform\'s own volumes when mounts is unset, and the configured ones otherwise', () => {
    expect(resolve({ cacheMs: 2000 }, 'darwin')).toEqual({ platform: 'macos', macmonPath: undefined, mounts: PLATFORM_MOUNTS.macos, cacheMs: 2000 })
    expect(PLATFORM_MOUNTS.macos.map(({ mount }) => mount)).toEqual(['/System/Volumes/Data', '/Volumes/MiniSSD'])
    expect(resolve({ cacheMs: 2000 }, 'linux')).toEqual({ platform: 'linux', ignoredMacmonPath: undefined, mounts: [{ mount: '/', label: 'System disk' }], cacheMs: 2000 })
    const mounts = [{ mount: '/Users/dsh-runtime', label: 'Server disk (DSH data)' }]
    expect(resolve({ mounts, macmonPath: '/Users/dsh-runtime/bin/macmon', cacheMs: 5 }, 'linux'))
      .toEqual({ platform: 'linux', ignoredMacmonPath: '/Users/dsh-runtime/bin/macmon', mounts, cacheMs: 5 })
    expect(resolve({ mounts, macmonPath: '/opt/tools/macmon', cacheMs: 5 }, 'darwin')).toMatchObject({ platform: 'macos', macmonPath: '/opt/tools/macmon', mounts })
  })

  it('refuses relative paths, which would be looked up on PATH or the working directory', () => {
    expect(() => resolve({ macmonPath: 'macmon', cacheMs: 0 }, 'darwin')).toThrow('sysmon: macmonPath must be an absolute path')
    expect(() => resolve({ mounts: [{ mount: 'Volumes/x', label: 'x' }], cacheMs: 0 }, 'linux')).toThrow('sysmon: mount "Volumes/x" must be an absolute path')
  })
})

describe('createSampler', () => {
  it('builds the macOS sampler over macmon and names its volumes in the log', async () => {
    const log = logger()
    const sampler = createSampler({ platform: 'macos', macmonPath: '/nonexistent/sysmon-test/macmon', mounts: [], cacheMs: 0 }, log)
    expect((await sampler.sample()).sources).toEqual({ platform: 'macos', macmon: 'missing' })
    expect(log.info).toHaveBeenCalledWith('sysmon: macos sampler, volumes none, snapshots cached 0 ms')
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('builds the Linux sampler and warns about a macmonPath carried over from macOS', async () => {
    const log = logger()
    const sampler = createSampler({ platform: 'linux', ignoredMacmonPath: '/Users/dsh-runtime/bin/macmon', mounts: [{ mount: '/', label: 'System disk' }], cacheMs: 0 }, log)
    expect((await sampler.sample()).sources.platform).toBe('linux')
    expect(log.warn).toHaveBeenCalledWith('sysmon: macmonPath /Users/dsh-runtime/bin/macmon is ignored on Linux; remove it from the sysmon row')
    expect(log.info).toHaveBeenCalledWith('sysmon: linux sampler, volumes /, snapshots cached 0 ms')
    const quiet = logger()
    createSampler({ platform: 'linux', ignoredMacmonPath: undefined, mounts: [], cacheMs: 0 }, quiet)
    expect(quiet.warn).not.toHaveBeenCalled()
  })
})
