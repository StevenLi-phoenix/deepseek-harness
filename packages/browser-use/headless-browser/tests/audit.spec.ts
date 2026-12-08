/**
 * The audit log over a fake tab channel and a temporary directory: what an
 * install sends, how batches become streams on disk, how actions are noted
 * and split into segments, a stream's size cap, an idle Session starting
 * another audit, deleting one, and what a damaged file leaves out.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CDPSession } from 'playwright-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AUDIT_BINDING,
  AUDIT_WORLD,
  AuditLog,
  auditSource,
  cdpAuditChannel,
  eventsOf,
  readRecordBundle,
  SESSION_IDLE_MS,
  type AuditChannel,
} from '../src/audit.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

/** A tab channel the test sends batches through. */
class FakeChannel implements AuditChannel {
  readonly installed: string[] = []
  #listener: ((payload: string) => void) | undefined
  async install(source: string): Promise<void> { this.installed.push(source) }
  onBatch(listener: (payload: string) => void): void { this.#listener = listener }
  send(payload: unknown): void { this.#listener?.(typeof payload === 'string' ? payload : JSON.stringify(payload)) }
}

function setup(options: { readonly maxStreamBytes?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-audit-'))
  roots.push(dir)
  let now = 1_000_000
  let reads = 0
  const infos: unknown[][] = []
  const warnings: unknown[][] = []
  const make = (): AuditLog => new AuditLog({
    dir,
    log: { info: (...args: unknown[]) => { infos.push(args) }, warn: (...args: unknown[]) => { warnings.push(args) } },
    source: async () => { reads += 1; return 'recorder' },
    now: () => now,
    ...options,
  })
  return {
    dir,
    infos,
    warnings,
    make,
    log: make(),
    reads: () => reads,
    at: (time: number) => { now = time },
  }
}

const meta = (href: string, timestamp: number) => ({ type: 4, data: { href, width: 800, height: 600 }, timestamp })
const full = (timestamp: number) => ({ type: 2, data: {}, timestamp })

describe('recording a tab', () => {
  it('installs the shipped recorder with the late-binding option when asked, and without it otherwise', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-audit-'))
    roots.push(dir)
    const log = { info: () => {}, warn: () => {} }
    const [plain, late] = [new FakeChannel(), new FakeChannel()]
    await new AuditLog({ dir, log }).attach('t1', plain)
    await new AuditLog({ dir, log, lateBinding: true }).attach('t1', late)
    expect(plain.installed[0]).not.toContain('"lateBinding"')
    expect(late.installed[0]).toContain('"lateBinding":true')
  })

  it('installs the recorder once read, and keeps each document as a stream of its own', async () => {
    const { log, reads, infos, dir } = setup()
    const first = new FakeChannel()
    const second = new FakeChannel()
    await log.attach('t1', first)
    await log.attach('t2', second)
    expect(first.installed).toEqual(['recorder'])
    expect(reads()).toBe(1)
    expect(infos).toContainEqual(['headless-browser: recording tab %s for the audit', 't1'])
    first.send({ stream: 'abc', startedAt: 999_000, events: [meta('https://shop.example.com/cart', 1), full(2)] })
    first.send({ stream: 'abc', startedAt: 999_000, events: [{ type: 3, timestamp: 3 }] })
    await log.flush()
    expect(JSON.parse(readFileSync(join(dir, 'streams', 'abc.json'), 'utf8'))).toMatchObject({
      id: 'abc', tab: 't1', startedAt: 999_000, url: 'https://shop.example.com/cart', truncated: false,
    })
    expect(eventsOf(readFileSync(join(dir, 'streams', 'abc.jsonl'), 'utf8')).map(event => (event as { type: number }).type)).toEqual([4, 2, 3])
  })

  it('drops a batch that is not one, and keeps recording', async () => {
    const { log, warnings } = setup()
    const channel = new FakeChannel()
    await log.attach('t1', channel)
    channel.send('{not json')
    channel.send({ stream: '../escape', startedAt: 1, events: [] })
    channel.send({ stream: 'abc', startedAt: 'soon', events: [] })
    channel.send({ stream: 'abc', startedAt: 1, events: 'none' })
    channel.send('null')
    expect(warnings).toHaveLength(5)
    expect(warnings[0]).toEqual(['headless-browser: tab %s sent an audit batch that is not one; it was dropped', 't1'])
  })

  it('stops a stream at its size cap and marks it truncated', async () => {
    const { log, warnings, dir } = setup({ maxStreamBytes: 120 })
    const channel = new FakeChannel()
    await log.attach('t1', channel)
    channel.send({ stream: 'big', startedAt: 1, events: [meta('https://a.example/', 1)] })
    channel.send({ stream: 'big', startedAt: 1, events: [{ type: 3, data: 'x'.repeat(80) }] })
    channel.send({ stream: 'big', startedAt: 1, events: [{ type: 3 }] })
    await log.flush()
    expect(JSON.parse(readFileSync(join(dir, 'streams', 'big.json'), 'utf8'))).toMatchObject({ truncated: true })
    expect(eventsOf(readFileSync(join(dir, 'streams', 'big.jsonl'), 'utf8'))).toHaveLength(1)
    expect(warnings).toEqual([['headless-browser: the audit stream %s of tab %s reached %d bytes and stopped', 'big', 't1', 120]])
  })
})

describe('audits', () => {
  it('notes actions per Session, splits them into segments by stream, and lists the sites they went through', async () => {
    const bench = setup()
    const { log } = bench
    const tab1 = new FakeChannel()
    const tab2 = new FakeChannel()
    await log.attach('t1', tab1)
    await log.attach('t2', tab2)
    bench.at(1_000_100)
    // The first action on a tab comes just before its recorder reports the document it started on.
    log.note({ owner: 'session-a', tool: 'headless_browser_open', label: 'Open https://shop.example.com/', tab: 't1' })
    tab1.send({ stream: 's1', startedAt: 1_000_150, events: [meta('https://shop.example.com/', 1_000_150), full(1_000_150)] })
    bench.at(1_000_200)
    log.note({ owner: 'session-a', tool: 'headless_browser_click', label: 'Click #checkout', tab: 't1' })
    tab1.send({ stream: 's2', startedAt: 1_000_300, events: [meta('https://pay.example.com/', 1_000_300), full(1_000_300)] })
    bench.at(1_000_400)
    log.note({ owner: 'session-a', tool: 'headless_browser_type', label: 'Type into #card', tab: 't1' })
    bench.at(1_000_500)
    log.note({ owner: 'session-a', tool: 'headless_browser_read', label: 'read', tab: 't2' })
    tab2.send({ stream: 's3', startedAt: 1_000_450, events: [meta('about:blank', 1_000_450), full(1_000_450)] })
    bench.at(1_000_600)
    log.note({ owner: 'session-a', tool: 'headless_browser_read', label: 'read', tab: 't3' })
    log.note({ owner: 'session-b', tool: 'headless_browser_tabs', label: 'tabs', tab: 't1' })

    const audits = await log.list()
    expect(audits).toHaveLength(2)
    const a = audits.find(audit => audit.owner === 'session-a')
    expect(a).toMatchObject({ actions: 5, segments: 3, journey: ['shop.example.com', 'pay.example.com', 'about:blank'] })
    const payload = await log.read(a?.id ?? '')
    expect(payload?.segments.map(segment => [segment.stream, segment.actions.map(action => action.label)])).toEqual([
      ['s1', ['Open https://shop.example.com/', 'Click #checkout']],
      ['s2', ['Type into #card']],
      ['s3', ['read']],
    ])
    expect(payload?.segments[0]).toMatchObject({ tStart: 1_000_100, tEnd: 1_000_200, url: 'https://shop.example.com/' })
    expect(Object.keys(payload?.streams ?? {}).sort()).toEqual(['s1', 's2', 's3'])
    expect(payload?.streams['s1']?.events).toHaveLength(2)
    expect(await log.read('missing')).toBeUndefined()
  })

  it('starts another audit after a Session was idle, and another run does not take this run\'s streams', async () => {
    const bench = setup()
    const channel = new FakeChannel()
    await bench.log.attach('t1', channel)
    channel.send({ stream: 's1', startedAt: 1, events: [full(1)] })
    bench.log.note({ owner: 'browser', tool: 'headless_browser_open', label: 'Open', tab: 't1' })
    bench.at(1_000_000 + SESSION_IDLE_MS)
    bench.log.note({ owner: 'browser', tool: 'headless_browser_read', label: 'read', tab: 't1' })
    expect((await bench.log.list()).map(audit => audit.actions)).toEqual([1, 1])
    const restarted = bench.make()
    restarted.note({ owner: 'browser', tool: 'headless_browser_read', label: 'read', tab: 't1' })
    const audits = await restarted.list()
    expect(audits).toHaveLength(3)
    expect(audits.map(audit => audit.segments)).toEqual(expect.arrayContaining([0, 1, 1]))
  })

  it('deletes an audit and the streams no other audit shows, and starts a fresh audit for the Session after', async () => {
    const bench = setup()
    const channel = new FakeChannel()
    await bench.log.attach('t1', channel)
    channel.send({ stream: 'shared', startedAt: 1, events: [full(1)] })
    bench.log.note({ owner: 'a', tool: 'headless_browser_read', label: 'read', tab: 't1' })
    bench.log.note({ owner: 'b', tool: 'headless_browser_read', label: 'read', tab: 't1' })
    bench.at(1_000_010)
    channel.send({ stream: 'own', startedAt: 1_000_005, events: [full(1_000_005)] })
    bench.log.note({ owner: 'a', tool: 'headless_browser_click', label: 'Click', tab: 't1' })
    const target = (await bench.log.list()).find(audit => audit.owner === 'a')
    expect(await bench.log.remove(target?.id ?? '')).toBe(true)
    expect(await bench.log.remove('missing')).toBe(false)
    expect(() => readFileSync(join(bench.dir, 'streams', 'own.jsonl'))).toThrow()
    expect(readFileSync(join(bench.dir, 'streams', 'shared.jsonl'), 'utf8')).not.toBe('')
    bench.log.note({ owner: 'a', tool: 'headless_browser_read', label: 'read', tab: 't1' })
    const audits = await bench.log.list()
    expect(audits.map(audit => [audit.owner, audit.actions]).sort()).toEqual([['a', 1], ['b', 1]])
    expect(bench.infos).toContainEqual(['headless-browser: deleted audit %s', target?.id])
  })

  it('leaves out a damaged file and a stream with no events, and logs a write that failed', async () => {
    const bench = setup()
    const channel = new FakeChannel()
    await bench.log.attach('t1', channel)
    channel.send({ stream: 'cut', startedAt: 1, events: [full(1)] })
    bench.log.note({ owner: 'a', tool: 'headless_browser_read', label: 'read', tab: 't1' })
    await bench.log.flush()
    writeFileSync(join(bench.dir, 'streams', 'cut.jsonl'), `${JSON.stringify([full(1)])}\n{"cut`)
    writeFileSync(join(bench.dir, 'streams', 'ghost.json'), JSON.stringify({ id: 'ghost', run: 'other', tab: 't1', startedAt: 0, url: '', truncated: false }))
    writeFileSync(join(bench.dir, 'sessions', 'broken.json'), '{')
    const [audit] = await bench.log.list()
    expect(bench.warnings).toContainEqual(['headless-browser: the audit file %s cannot be read, so it is left out: %s', 'broken.json', expect.any(String)])
    expect((await bench.log.read(audit?.id ?? ''))?.streams['cut']?.events).toHaveLength(1)
    rmSync(join(bench.dir, 'streams', 'cut.jsonl'))
    expect((await bench.log.read(audit?.id ?? ''))?.streams['cut']?.events).toEqual([])
    rmSync(join(bench.dir, 'sessions'), { recursive: true })
    writeFileSync(join(bench.dir, 'sessions'), 'a file where the directory was')
    bench.log.note({ owner: 'a', tool: 'headless_browser_read', label: 'read', tab: 't1' })
    await bench.log.flush()
    expect(bench.warnings).toContainEqual(['headless-browser: writing the audit failed: %s', expect.any(String)])
  })

  it('lists nothing before anything was recorded', async () => {
    expect(await setup().log.list()).toEqual([])
    expect(eventsOf('')).toEqual([])
    expect(eventsOf('{"not":"a batch"}\n')).toEqual([])
  })
})

describe('the recorder script and a tab channel', () => {
  it('ships the rrweb record bundle and starts it with the binding', async () => {
    const bundle = await readRecordBundle()
    expect(bundle).toContain('rrwebRecord')
    const source = auditSource('BUNDLE')
    expect(source.startsWith('BUNDLE\n;(')).toBe(true)
    expect(source).toContain(`"binding":"${AUDIT_BINDING}"`)
  })

  it('installs through the tab CDP session in the audit world and hears only the audit binding', async () => {
    const send = vi.fn().mockResolvedValue({})
    const on = vi.fn()
    const cdp: Partial<CDPSession> = { send, on }
    const channel = cdpAuditChannel(cdp as CDPSession)
    const heard: string[] = []
    channel.onBatch((payload) => { heard.push(payload) })
    await channel.install('SOURCE')
    expect(send.mock.calls).toEqual([
      ['Runtime.enable'],
      ['Page.enable'],
      ['Runtime.addBinding', { name: AUDIT_BINDING, executionContextName: AUDIT_WORLD }],
      ['Page.addScriptToEvaluateOnNewDocument', { source: 'SOURCE', worldName: AUDIT_WORLD, runImmediately: true }],
    ])
    expect(on.mock.calls[0]?.[0]).toBe('Runtime.bindingCalled')
    const listener = on.mock.calls[0]?.[1] as (event: { name: string; payload: string }) => void
    listener({ name: 'other', payload: 'no' })
    listener({ name: AUDIT_BINDING, payload: 'yes' })
    expect(heard).toEqual(['yes'])
  })

  it('never enables the Runtime domain when quiet, and adds the binding after the world exists and at each main-frame commit', async () => {
    const send = vi.fn().mockResolvedValue({})
    const on = vi.fn()
    const cdp: Partial<CDPSession> = { send, on }
    const channel = cdpAuditChannel(cdp as CDPSession, true)
    channel.onBatch(() => {})
    await channel.install('SOURCE')
    expect(send.mock.calls).toEqual([
      ['Page.enable'],
      ['Page.addScriptToEvaluateOnNewDocument', { source: 'SOURCE', worldName: AUDIT_WORLD, runImmediately: true }],
      ['Runtime.addBinding', { name: AUDIT_BINDING, executionContextName: AUDIT_WORLD }],
    ])
    const committed = on.mock.calls.find(call => call[0] === 'Page.frameNavigated')?.[1] as (event: { frame: { parentId?: string } }) => void
    committed({ frame: { parentId: 'top' } })
    expect(send).toHaveBeenCalledTimes(3)
    committed({ frame: {} })
    expect(send).toHaveBeenCalledTimes(4)
    expect(send.mock.calls[3]).toEqual(['Runtime.addBinding', { name: AUDIT_BINDING, executionContextName: AUDIT_WORLD }])
    send.mockRejectedValueOnce(new Error('Target closed'))
    committed({ frame: {} })
    await Promise.resolve()
  })

  it('puts the late-binding option in the recorder script only when asked', () => {
    expect(auditSource('BUNDLE')).not.toContain('"lateBinding"')
    expect(auditSource('BUNDLE', false, true)).toContain('"lateBinding":true')
  })
})
