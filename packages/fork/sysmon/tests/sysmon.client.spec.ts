import { describe, expect, it } from 'vitest'
import type { SysmonSnapshot } from '../src/snapshot.ts'
import { parseSnapshot } from '../src/client/sysmon.ts'

const SNAPSHOT: SysmonSnapshot = {
  sampledAt: 1_000,
  uptime: { service: 60, host: 600 },
  cpu: { usage: 0.5, cores: 10, load: [1, 2, 3] },
  memory: { total: 100, used: 50, swapTotal: 10, swapUsed: 1, estimate: null, limit: null },
  power: null,
  temperature: [],
  disks: [],
  skippedMounts: [],
  sources: { platform: 'macos', macmon: 'missing' },
}

describe('parseSnapshot', () => {
  it('accepts the route answer of either platform and refuses anything else', () => {
    expect(parseSnapshot(JSON.parse(JSON.stringify(SNAPSHOT)))).toEqual(SNAPSHOT)
    const linux = { ...SNAPSHOT, sources: { platform: 'linux', cgroup: 'none', temperature: 'none', power: 'none' } }
    expect(parseSnapshot(linux)).toEqual(linux)
    // The answer of a Host from before the platform samplers: a number uptime, a temperature object, no platform.
    const previous = { ...SNAPSHOT, uptime: 600, temperature: null, sources: { macmon: 'ok' } }
    for (const body of [
      null, 'x', {}, previous, { ...SNAPSHOT, uptime: 600 }, { ...SNAPSHOT, temperature: null }, { ...SNAPSHOT, sources: null },
      { ...SNAPSHOT, sources: { platform: 'win32' } }, { ...SNAPSHOT, disks: 'none' }, { ...SNAPSHOT, sampledAt: '1' },
      { ...SNAPSHOT, cpu: 1 }, { ...SNAPSHOT, memory: 1 },
    ]) {
      expect(() => parseSnapshot(body)).toThrow('unexpected system status answer')
    }
  })
})
