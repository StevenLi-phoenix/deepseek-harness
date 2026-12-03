import { describe, expect, it } from 'vitest'
import type { SysmonSnapshot } from '../src/snapshot.ts'
import { parseSnapshot } from '../src/client/sysmon.ts'

const SNAPSHOT: SysmonSnapshot = {
  sampledAt: 1_000,
  uptime: 600,
  cpu: { usage: 0.5, cores: 10, load: [1, 2, 3] },
  memory: { total: 100, used: 50, swapTotal: 10, swapUsed: 1, approximate: false },
  power: null,
  temperature: null,
  disks: [],
  skippedMounts: [],
  sources: { macmon: 'missing' },
}

describe('parseSnapshot', () => {
  it('accepts the route answer and refuses anything else', () => {
    expect(parseSnapshot(JSON.parse(JSON.stringify(SNAPSHOT)))).toEqual(SNAPSHOT)
    for (const body of [null, 'x', {}, { ...SNAPSHOT, disks: 'none' }, { ...SNAPSHOT, sampledAt: '1' }]) {
      expect(() => parseSnapshot(body)).toThrow('unexpected system status answer')
    }
  })
})
