/**
 * The Session keeps only its active context resident: it asks data that
 * supports cold payloads to release everything off the surface and older than
 * the recent tail, swaps the same entries of its own log, and schedules passes
 * after load, after a compaction, and as the log grows.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import type { SessionDataService } from '@deepseek-ai/dsh-session-data'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import { checkSessionLog, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import type { ColdPayloadRequest, ColdPayloadResult } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'cold-test': { kind: 'cold-test' } & ContextFormed
  }
}

/** Array data with a cold-payload pass that swaps in shallow frozen copies and records each request. */
class ColdArrayData extends ArraySessionData {
  readonly requests: ColdPayloadRequest[] = []

  releaseColdPayloads(request: ColdPayloadRequest): Promise<ColdPayloadResult> {
    this.requests.push(request)
    const pairs: (readonly [SessionEvent, SessionEvent])[] = []
    for (let seq = 0; seq < request.residentFrom; seq++) {
      const original = this.events[seq]
      if (original === undefined || request.keep(SessionSeq(seq))) continue
      const replacement = Object.freeze({ ...original })
      this.events[seq] = replacement
      pairs.push([original, replacement])
    }
    this.eventsSnapshot = undefined
    request.swap(pairs)
    return Promise.resolve({ released: pairs.length, jsonBytes: 0, storedBytes: 0 })
  }
}

const id = brandString<SessionId>('cold-session')

function message(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'cold-test' } })
}

/** A new Session over `data` with `count` surface messages. */
function grow(session: Session, count: number): void {
  for (let index = 0; index < count; index++) session.append('user/message', message(`m${index}`), { surfaceOp: 'append' })
}

/** Stored events of a Session with `count` messages whose first `shadowed` are replaced by one summary. */
function storedLog(count: number, shadowed: number): SessionEvent[] {
  const source = Session.fromData(new ArraySessionData(checkSessionLog(id, undefined, [], undefined, 'snapshot'), memoryData()), { mode: 'create' })
  grow(source, count)
  source.append('user/message', message('summary'), {
    surfaceOp: { op: 'replace', startSeq: SessionSeq(0), endSeq: SessionSeq(shadowed - 1) },
    sourceEventSeqs: Array.from({ length: shadowed }, (_, seq) => SessionSeq(seq)),
  })
  return [...source.snapshotEvents()]
}

/** The memory sessionData service the data binds: an unloaded instance on a scratch context. */
function memoryData(): SessionDataService {
  const ctx = new Context()
  return new PersistedSessionDataService(ctx)
}

function restore(events: readonly SessionEvent[]): { data: ColdArrayData; session: Session } {
  const data = new ColdArrayData(checkSessionLog(id, undefined, [...events], undefined, 'snapshot'), memoryData())
  return { data, session: Session.fromData(data, { mode: 'restore' }) }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('Session cold payloads', () => {
  it('releases what is off the surface and older than the tail, and swaps its own log', async () => {
    const { data, session } = restore(storedLog(3500, 2000))
    const messages = session.deriveMessages()

    const result = await session.releaseColdPayloads()

    const request = data.requests[0]
    expect(request?.residentFrom).toBe(session.seq - 1000)
    expect(request?.keep(SessionSeq(3500))).toBe(true)
    expect(request?.keep(SessionSeq(1999))).toBe(false)
    expect(request?.keep(SessionSeq(2000))).toBe(true)
    // Shadowed messages 0..1999 are released; the surface messages before the tail stay.
    expect(result?.released).toBe(2000)
    for (const seq of [0, 1999]) {
      expect(session.eventAt(SessionSeq(seq))).toBe(data.eventAt(SessionSeq(seq)))
    }
    expect(session.deriveMessages()).toEqual(messages)
    // Appends after a pass still land on both logs.
    grow(session, 1)
    expect(session.deriveMessages().at(-1)).toMatchObject({ content: [{ text: 'm0' }] })
  })

  it('swaps only entries that still hold the original, and survives a failed scheduled pass', async () => {
    vi.useFakeTimers()
    const { data, session } = restore(storedLog(2100, 2000))
    const stranger = Object.freeze({ ...(await session.readEvents(SessionLogOffset(0), SessionLogOffset(1)))[0] }) as SessionEvent
    const original = (await session.readEvents(SessionLogOffset(0), SessionLogOffset(1)))[0] as SessionEvent
    const release = data.releaseColdPayloads.bind(data)
    data.releaseColdPayloads = (request) => {
      request.swap([[stranger, original]])
      return Promise.reject(new Error('pass failed'))
    }
    await expect(session.releaseColdPayloads()).rejects.toThrow('pass failed')
    expect(session.eventAt(SessionSeq(0))).toBe(original)
    await vi.advanceTimersByTimeAsync(60_000)
    data.releaseColdPayloads = release
    expect((await session.releaseColdPayloads())?.released).toBe(1102)
  })

  it('returns undefined and schedules nothing when the data keeps no cold payloads', async () => {
    vi.useFakeTimers()
    const session = Session.fromData(new ArraySessionData(checkSessionLog(id, undefined, storedLog(2100, 2000), undefined, 'snapshot'), memoryData()), { mode: 'restore' })
    expect(vi.getTimerCount()).toBe(0)
    expect(await session.releaseColdPayloads()).toBeUndefined()
  })

  it('runs a pass five seconds after load, after a compaction, and after a thousand appends', async () => {
    vi.useFakeTimers()
    const { data, session } = restore(storedLog(2100, 2000))
    expect(data.requests).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(data.requests).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(data.requests).toHaveLength(1)

    grow(session, 999)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(data.requests).toHaveLength(1)
    grow(session, 1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(data.requests).toHaveLength(2)

    const shadow = session.surface.nodes.slice(-3)
    const first = shadow[0]
    const last = shadow.at(-1)
    if (first === undefined || last === undefined) throw new Error('expected surface nodes')
    session.append('user/message', message('second summary'), {
      surfaceOp: { op: 'replace', startSeq: first, endSeq: last },
      sourceEventSeqs: [...shadow],
    })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(data.requests).toHaveLength(3)
  })

  it('leaves a short Session alone', async () => {
    vi.useFakeTimers()
    const { data, session } = restore(storedLog(100, 50))
    grow(session, 100)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(data.requests).toHaveLength(0)
  })
})
