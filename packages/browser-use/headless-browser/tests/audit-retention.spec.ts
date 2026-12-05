/**
 * The audit retention over a fake tab channel and a temporary directory: age,
 * total size with the oldest deleted first, audits still being recorded kept,
 * a stream another audit shows kept, an earlier run's unused streams deleted,
 * other recordings bounded together with the audits, and what a failed pass
 * leaves. Also the recorder's password masking switch.
 */

import { existsSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AuditLog, auditSource, PRUNE_SPACING_MS, SESSION_IDLE_MS, type AuditChannel, type AuditRetention, type RetainedRecording } from '../src/audit.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

class FakeChannel implements AuditChannel {
  #listener: ((payload: string) => void) | undefined
  async install(): Promise<void> {}
  onBatch(listener: (payload: string) => void): void { this.#listener = listener }
  send(payload: unknown): void { this.#listener?.(JSON.stringify(payload)) }
}

/** Other recordings kept in memory. */
class FakeOthers {
  readonly items: RetainedRecording[] = []
  failing = false
  async entries(): Promise<readonly RetainedRecording[]> {
    if (this.failing) throw new Error('listing failed')
    return [...this.items]
  }
  async remove(id: string): Promise<void> {
    this.items.splice(this.items.findIndex(item => item.id === id), 1)
  }
}

const DAY = 86_400_000
const full = (timestamp: number, size = 0) => ({ type: 2, data: { pad: 'x'.repeat(size) }, timestamp })

function setup(retention?: AuditRetention, others?: FakeOthers) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-audit-retain-'))
  roots.push(dir)
  let now = 10 * DAY
  const infos: unknown[][] = []
  const warnings: unknown[][] = []
  const make = (): AuditLog => new AuditLog({
    dir,
    log: { info: (...args: unknown[]) => { infos.push(args) }, warn: (...args: unknown[]) => { warnings.push(args) } },
    source: async () => 'recorder',
    now: () => now,
    ...retention === undefined ? {} : { retention },
    ...others === undefined ? {} : { others },
  })
  const log = make()
  return { dir, infos, warnings, log, make, at: (time: number) => { now = time }, now: () => now }
}

/** Record one stream on a tab and note one action under a Session at the current time. */
async function audit(bench: ReturnType<typeof setup>, owner: string, stream: string, size = 0): Promise<void> {
  const channel = new FakeChannel()
  const tab = `tab-${stream}`
  await bench.log.attach(tab, channel)
  channel.send({ stream, startedAt: bench.now() - 1, events: [full(bench.now(), size)] })
  bench.log.note({ owner, tool: 'headless_browser_read', label: 'read', tab })
  await bench.log.flush()
}

const files = (dir: string, name: string): string[] => existsSync(join(dir, name)) ? readdirSync(join(dir, name)).sort() : []

describe('the audit retention', () => {
  it('deletes audits past the age when a new audit starts, and keeps the rest', async () => {
    const bench = setup({ maxAgeMs: 3 * DAY, maxBytes: 0 })
    await audit(bench, 'old', 'sold')
    bench.at(11 * DAY)
    await audit(bench, 'middle', 'smiddle')
    bench.at(14 * DAY)
    await audit(bench, 'new', 'snew')
    await bench.log.flush()
    expect((await bench.log.list()).map(entry => entry.owner).sort()).toEqual(['middle', 'new'])
    expect(files(bench.dir, 'streams')).toEqual(['smiddle.json', 'smiddle.jsonl', 'snew.json', 'snew.jsonl'])
    expect(bench.infos).toContainEqual([
      expect.stringContaining('the recording retention deleted'), 1, 1, 0, expect.any(Number), expect.any(Number),
    ])
  })

  it('deletes the oldest idle audits past the size, keeps those still being recorded, and warns when they alone are over', async () => {
    const bench = setup({ maxAgeMs: 0, maxBytes: 5_000 })
    await audit(bench, 'a', 'sa', 2_000)
    bench.at(10 * DAY + SESSION_IDLE_MS)
    await audit(bench, 'b', 'sb', 2_000)
    bench.at(10 * DAY + 2 * SESSION_IDLE_MS)
    await audit(bench, 'c', 'sc', 2_000)
    await bench.log.prune()
    expect((await bench.log.list()).map(entry => entry.owner).sort()).toEqual(['b', 'c'])
    // c and b are both recent: the cap is below what the one being recorded and its predecessor take.
    const tight = setup({ maxAgeMs: 0, maxBytes: 100 })
    await audit(tight, 'live', 'slive', 2_000)
    await tight.log.prune()
    expect((await tight.log.list()).map(entry => entry.owner)).toEqual(['live'])
    expect(tight.warnings).toContainEqual([expect.stringContaining('still being made'), expect.any(Number), 100])
  })

  it('keeps a stream another kept audit shows, and deletes an earlier run\'s unused stream and this run\'s unused old one', async () => {
    const bench = setup({ maxAgeMs: 3 * DAY, maxBytes: 0 })
    const channel = new FakeChannel()
    await bench.log.attach('t1', channel)
    channel.send({ stream: 'shared', startedAt: 1, events: [full(1)] })
    bench.log.note({ owner: 'old', tool: 'headless_browser_read', label: 'read', tab: 't1' })
    // This run's stream, on a tab no action touched, past the age.
    const quiet = new FakeChannel()
    await bench.log.attach('t2', quiet)
    quiet.send({ stream: 'unused', startedAt: 2, events: [full(2)] })
    bench.at(12 * DAY)
    bench.log.note({ owner: 'new', tool: 'headless_browser_read', label: 'read', tab: 't1' })
    await bench.log.flush()
    writeFileSync(join(bench.dir, 'streams', 'ghost.json'), JSON.stringify({ id: 'ghost', run: 'earlier', tab: 't9', startedAt: 12 * DAY, url: '', truncated: false }))
    writeFileSync(join(bench.dir, 'streams', 'stray.jsonl'), '[]\n')
    writeFileSync(join(bench.dir, 'streams', 'notes.txt'), 'not an audit file')
    bench.at(14 * DAY)
    await bench.log.prune()
    expect((await bench.log.list()).map(entry => entry.owner)).toEqual(['new'])
    expect(files(bench.dir, 'streams')).toEqual(['notes.txt', 'shared.json', 'shared.jsonl'])
  })

  it('bounds other recordings together with the audits, oldest first, and deletes them past the age', async () => {
    const others = new FakeOthers()
    const bench = setup({ maxAgeMs: 5 * DAY, maxBytes: 3_000 }, others)
    others.items.push({ id: 'ancient', endedAt: 1 * DAY, bytes: 10 }, { id: 'older', endedAt: 9 * DAY, bytes: 2_000 },
      { id: 'newer', endedAt: 10 * DAY + 5, bytes: 500 })
    bench.at(10 * DAY - SESSION_IDLE_MS)
    await audit(bench, 'a', 'sa', 1_000)
    bench.at(10 * DAY + 10)
    await bench.log.prune()
    expect(others.items.map(item => item.id)).toEqual(['newer'])
    expect((await bench.log.list()).map(entry => entry.owner)).toEqual(['a'])
  })

  it('leaves the files as they are and warns when a pass fails, and does nothing without a retention', async () => {
    const others = new FakeOthers()
    others.failing = true
    const bench = setup({ maxAgeMs: DAY, maxBytes: 0 }, others)
    await audit(bench, 'a', 'sa')
    expect(bench.warnings).toContainEqual(['headless-browser: applying the audit retention failed: %s', 'listing failed'])
    const plain = setup()
    await audit(plain, 'a', 'sa')
    plain.at(100 * DAY)
    await plain.log.prune()
    expect(await plain.log.list()).toHaveLength(1)
  })

  it('counts no bytes for a file it cannot size or an audit kept under another name', async () => {
    const bench = setup({ maxAgeMs: DAY, maxBytes: 0 })
    await audit(bench, 'a', 'sa')
    const [file] = files(bench.dir, 'sessions')
    renameSync(join(bench.dir, 'sessions', file ?? ''), join(bench.dir, 'sessions', 'renamed.json'))
    symlinkSync(join(bench.dir, 'missing'), join(bench.dir, 'streams', 'dangling.jsonl'))
    bench.at(20 * DAY)
    await bench.log.prune()
    expect(bench.warnings).toEqual([])
    expect(files(bench.dir, 'streams')).toEqual([])
  })

  it('queues one pass while another is waiting', async () => {
    const bench = setup({ maxAgeMs: DAY, maxBytes: 0 })
    const passes = [bench.log.prune(), bench.log.prune(), bench.log.prune()]
    await Promise.all(passes)
    expect(bench.warnings).toEqual([])
  })

  it('starts no pass that recording asks for within a minute of the last one', async () => {
    const bench = setup({ maxAgeMs: DAY, maxBytes: 0 })
    await audit(bench, 'a', 'sa')
    bench.at(30 * DAY)
    bench.log.requestPrune()
    await bench.log.flush()
    expect(await bench.log.list()).toHaveLength(0)
    await audit(bench, 'b', 'sb')
    bench.at(30 * DAY + PRUNE_SPACING_MS - 1)
    bench.log.requestPrune()
    bench.at(32 * DAY)
    await bench.log.flush()
    expect((await bench.log.list()).map(entry => entry.owner)).toEqual(['b'])
  })
})

describe('the recorder\'s password masking', () => {
  it('masks password fields unless told to record them as they are', () => {
    expect(auditSource('bundle')).toContain('"recordTypedText":false')
    expect(auditSource('bundle', true)).toContain('"recordTypedText":true')
  })
})
