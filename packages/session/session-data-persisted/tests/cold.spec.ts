/**
 * Cold payloads: events outside the active context keep their envelope in
 * memory and decode their payload on access, with the same JSON value.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { buildSessionHeader, checkSessionLog, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { ColdPayloadRequest, SessionStateDefinition } from '@deepseek-ai/dsh-session-data'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ColdPayloadStore, coldPayloadOptions } from '../src/cold.ts'
import { PersistedSessionData } from '../src/data.ts'
import PersistedSessionDataService from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

/** A plugin record carrying `size` characters of text. */
function record(seq: number, size: number): SessionEvent {
  const value = {
    type: 'plugin:test/blob',
    seq: SessionSeq(seq),
    time: seq,
    data: { index: seq, text: `${seq}:${'x'.repeat(size)}`, nested: { list: [seq, { deep: true }] } },
    ignorable: true,
  }
  // A plugin record is not one of the typed event shapes; the JSON round trip gives it the log's element type.
  return JSON.parse(JSON.stringify(value)) as SessionEvent
}

/** Every event's JSON, to compare before and after a pass. */
const json = (events: readonly SessionEvent[]): string[] => events.map(event => JSON.stringify(event))

/** A request that keeps `keep` and the events from `residentFrom`, recording the swapped pairs. */
function request(residentFrom: number, keep: readonly number[] = []) {
  const swapped: (readonly [SessionEvent, SessionEvent])[] = []
  const value: ColdPayloadRequest = {
    residentFrom: SessionLogOffset(residentFrom),
    keep: seq => keep.includes(seq),
    swap: (pairs) => { swapped.push(...pairs) },
  }
  return { value, swapped }
}

const options = (overrides: Partial<ReturnType<typeof coldPayloadOptions>> = {}) => ({
  ...coldPayloadOptions({}), minBytes: 100, ...overrides,
})

describe('ColdPayloadStore', () => {
  it('replaces old large payloads with equal frozen events and leaves kept, recent and small ones resident', async () => {
    const log = [record(0, 500), record(1, 500), record(2, 0), record(3, 5), record(4, 500), record(5, 500)]
    const before = json(log)
    const originals = [...log]
    const store = new ColdPayloadStore(options())
    const onSwap = vi.fn()
    const { value, swapped } = request(5, [1])

    const result = await store.release(log, value, onSwap)

    expect(result.released).toBe(2)
    expect(result.jsonBytes).toBeGreaterThan(1000)
    expect(result.storedBytes).toBeGreaterThan(0)
    expect(swapped.map(([original]) => original.seq)).toEqual([0, 4])
    expect(swapped.every(([original, replacement]) => log[original.seq] === replacement)).toBe(true)
    expect(onSwap).toHaveBeenCalled()
    // Kept, small, short and recent events are the same objects.
    for (const seq of [1, 2, 3, 5]) expect(log[seq]).toBe(originals[seq])
    expect(json(log)).toEqual(before)
    for (const seq of [0, 4]) {
      const event = log[seq] as SessionEvent
      expect(store.isCold(event)).toBe(true)
      expect(Object.keys(event)).toEqual(Object.keys(originals[seq] as SessionEvent))
      expect(Object.isFrozen(event)).toBe(true)
      expect(Object.isFrozen(event.data)).toBe(true)
      expect(Object.isFrozen((event.data as { nested: { list: unknown[] } }).nested.list[1])).toBe(true)
      expect(event.data).toEqual((originals[seq] as SessionEvent).data)
      expect(event.data).toBe(event.data)
    }
    expect(store.stats()).toMatchObject({ events: 2 })
  })

  it('releases nothing again on a second pass and nothing at all when switched off', async () => {
    const log = [record(0, 500), record(1, 500), record(2, 500)]
    const store = new ColdPayloadStore(options())
    expect((await store.release(log, request(2).value, () => {})).released).toBe(2)
    expect((await store.release(log, request(2).value, () => {})).released).toBe(0)

    const off = [record(0, 500), record(1, 500)]
    const kept = [...off]
    expect((await new ColdPayloadStore(options({ enabled: false })).release(off, request(2).value, () => {})).released).toBe(0)
    expect(off).toEqual(kept)
    expect(coldPayloadOptions({ DSH_COLD_PAYLOADS: '0' }).enabled).toBe(false)
    expect(coldPayloadOptions({ DSH_COLD_PAYLOAD_MIN_BYTES: '4096' }).minBytes).toBe(4096)
    expect(coldPayloadOptions({ DSH_COLD_PAYLOAD_MIN_BYTES: 'many' }).minBytes).toBe(1024)
  })

  it('joins a running pass and skips an entry that changed while its block was compressed', async () => {
    const log = [record(0, 500), record(1, 500), record(2, 500)]
    const store = new ColdPayloadStore(options())
    const first = store.release(log, request(3).value, () => {})
    const second = store.release(log, request(3).value, () => {})
    expect(second).toBe(first)
    const other = record(1, 500)
    log[1] = other
    const result = await first
    expect(result.released).toBe(2)
    expect(log[1]).toBe(other)
  })

  it('swaps nothing when every entry of a block changed while it was compressed', async () => {
    const log = [record(0, 500)]
    const other = record(0, 500)
    const pass = new ColdPayloadStore(options()).release(log, request(1).value, () => {})
    log[0] = other
    expect((await pass).released).toBe(0)
    expect(log[0]).toBe(other)
  })

  it('splits blocks by count and keeps only the most recent decoded blocks', async () => {
    const log = Array.from({ length: 6 }, (_, seq) => record(seq, 500))
    const store = new ColdPayloadStore(options({ blockEvents: 2, decodedBlocks: 1 }))
    await store.release(log, request(6).value, () => {})
    expect(store.takeDecodes()).toBe(0)
    void (log[0] as SessionEvent).data
    void (log[1] as SessionEvent).data
    expect(store.takeDecodes()).toBe(1)
    void (log[2] as SessionEvent).data
    expect(store.takeDecodes()).toBe(1)
    // Block 0 is no longer held strongly; without a collection its WeakRef may still answer.
    expect((log[0] as SessionEvent).data).toEqual(record(0, 500).data)
    expect(store.takeDecodes()).toBeLessThanOrEqual(1)
  })

  it('keeps a getter-backed event and a payload-less event as they are', async () => {
    const getter = Object.freeze(Object.defineProperty({ ...record(0, 500) }, 'data', {
      enumerable: true, get: () => ({ text: 'y'.repeat(500) }),
    }))
    const bare = { ...record(1, 0) }
    Reflect.deleteProperty(bare, 'data')
    Object.freeze(bare)
    const log = [getter, bare]
    expect((await new ColdPayloadStore(options()).release(log, request(2).value, () => {})).released).toBe(0)
    expect(log[0]).toBe(getter)
    expect(log[1]).toBe(bare)
  })
})

describe('PersistedSessionData.releaseColdPayloads', () => {
  async function data(events: SessionEvent[]): Promise<{ ctx: Context; data: PersistedSessionData; info: ReturnType<typeof vi.fn> }> {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    const info = vi.fn()
    vi.spyOn(ctx.logger, 'info').mockImplementation(info)
    const log = checkSessionLog(brandString<SessionId>('cold'), undefined, events, undefined, 'snapshot')
    const service = new PersistedSessionDataService(ctx)
    return { ctx, data: new PersistedSessionData(log, service), info }
  }

  it('swaps cold events into every read and keeps folds and snapshots equal', async () => {
    const events = Array.from({ length: 40 }, (_, seq) => record(seq, seq % 5 === 0 ? 0 : 2000))
    const { ctx, data: persisted, info } = await data(events)
    const before = json(persisted.snapshotEvents())
    const count: SessionStateDefinition<'blob-chars', number> = {
      key: 'blob-chars',
      init: () => 0,
      apply: (state, event) => state + ((event.data as { text?: string }).text?.length ?? 0),
    }
    const service = ctx.get('sessionData') as PersistedSessionDataService
    try {
      await service.register(count)
    } catch {
      // a service mounted on a bare context has no loaded fiber to hold the registration; the state is still served
    }
    const total = service.getState(persisted, 'blob-chars')?.value as number
    const stale = persisted.snapshotEvents()

    const result = await persisted.releaseColdPayloads(request(30, [3]).value)

    expect(result.released).toBe(23)
    const after = persisted.snapshotEvents()
    expect(after).not.toBe(stale)
    expect(json(after)).toEqual(before)
    expect(json(await persisted.readEvents())).toEqual(before)
    expect(persisted.eventAt(SessionSeq(3))).toBe(stale[3])
    expect(persisted.eventAt(SessionSeq(1))).not.toBe(stale[1])
    // A definition first evaluated after the pass reads cold payloads.
    expect(service.getState(persisted, 'blob-chars')?.value).toBe(total)
    expect(info).toHaveBeenCalledWith(expect.stringContaining('moved 23 event payloads outside the active context'))
  })

  it('logs a failed pass and returns zero counts', async () => {
    for (const failure of [new Error('swap broke'), 'swap broke']) {
      const { ctx, data: persisted } = await data(Array.from({ length: 4 }, (_, seq) => record(seq, 2000)))
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      const result = await persisted.releaseColdPayloads({
        ...request(4).value,
        swap: () => { throw failure },
      })
      expect(result).toEqual({ released: 0, jsonBytes: 0, storedBytes: 0 })
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('cold payload pass failed: swap broke'))
    }
  })

  it('logs decodes without releases and stays quiet when nothing happened', async () => {
    const { data: persisted, info } = await data(Array.from({ length: 6 }, (_, seq) => record(seq, 2000)))
    await persisted.releaseColdPayloads(request(6).value)
    info.mockClear()
    expect((await persisted.releaseColdPayloads(request(6).value)).released).toBe(0)
    expect(info).not.toHaveBeenCalled()
    void persisted.eventAt(SessionSeq(0))?.data
    await persisted.releaseColdPayloads(request(6).value)
    expect(info).toHaveBeenCalledWith(expect.stringContaining('1 cold blocks decoded for reads since the previous pass'))
  })

  it('does nothing once closed', async () => {
    const { data: persisted, info } = await data(Array.from({ length: 4 }, (_, seq) => record(seq, 2000)))
    await persisted.close()
    expect(await persisted.releaseColdPayloads(request(4).value)).toEqual({ released: 0, jsonBytes: 0, storedBytes: 0 })
    expect(info).not.toHaveBeenCalled()
  })
})

describe('cold payloads with the JSONL backend', () => {
  it('forks, appends and reopens a Session whose old payloads are cold, with every stored event unchanged', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-cold-payloads-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(JsonlPersistence, { root })
    await ctx.plugin(PersistedSessionDataService)
    const parentId = brandString<SessionId>('cold-fork')
    const childId = brandString<SessionId>('cold-fork-child')
    const created = await ctx.sessionData.create(buildSessionHeader(parentId), {
      seed: Array.from({ length: 30 }, (_, seq) => record(seq, seq % 5 === 0 ? 0 : 2000)),
    })
    await created.flush()
    const before = json(created.snapshotEvents())
    if (!(created instanceof PersistedSessionData)) throw new Error('expected persisted data')
    expect((await created.releaseColdPayloads(request(25).value)).released).toBe(20)

    const child = await created.fork(childId, { at: SessionSeq(28) })
    await child.flush()
    await child.close()
    created.append([Object.freeze(record(30, 2000))])
    await created.flush()
    await created.close()

    const reopenedChild = await ctx.sessionData.open(childId, { mode: 'read' })
    expect(json(await reopenedChild.readEvents(SessionLogOffset(0), SessionLogOffset(29)))).toEqual(before.slice(0, 29))
    const reopenedParent = await ctx.sessionData.open(parentId, { mode: 'read' })
    const stored = json(await reopenedParent.readEvents(SessionLogOffset(0), SessionLogOffset(31)))
    expect(stored.slice(0, 30)).toEqual(before)
    expect(stored[30]).toBe(JSON.stringify(record(30, 2000)))
  })
})
