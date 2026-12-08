// @vitest-environment jsdom

/**
 * The recorder start inside a page: it records the top document once, sends
 * batches through the binding when a batch fills, on its timer, and when the
 * page hides, and does nothing without the bundle or the binding. jsdom has no
 * rrweb, so the test supplies one that hands the test its emit function.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startAudit } from '../src/audit.ts'

const OPTIONS = { binding: '__auditTest', flushMs: 1_000, flushEvents: 3 }

let emit: ((event: unknown) => void) | undefined
let sent: { stream: string; startedAt: number; events: unknown[] }[] = []

beforeEach(() => {
  vi.useFakeTimers()
  emit = undefined
  sent = []
  Object.assign(globalThis, {
    rrwebRecord: { record: (options: { emit: (event: unknown) => void }) => { emit = (event) => { options.emit(event) } } },
    __auditTest: (payload: string) => { sent.push(JSON.parse(payload) as (typeof sent)[number]) },
  })
})

afterEach(() => {
  vi.useRealTimers()
  for (const key of ['rrwebRecord', '__auditTest', '__dshAuditStarted']) Reflect.deleteProperty(globalThis, key)
})

describe('starting the recorder in a page', () => {
  it('sends a batch when it fills, on the timer, and when the page hides, under one stream id', () => {
    startAudit(OPTIONS)
    for (const index of [1, 2, 3]) emit?.({ index })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.events).toEqual([{ index: 1 }, { index: 2 }, { index: 3 }])
    emit?.({ index: 4 })
    vi.advanceTimersByTime(1_000)
    expect(sent[1]?.events).toEqual([{ index: 4 }])
    vi.advanceTimersByTime(1_000)
    expect(sent).toHaveLength(2)
    emit?.({ index: 5 })
    dispatchEvent(new Event('pagehide'))
    expect(sent[2]?.events).toEqual([{ index: 5 }])
    emit?.({ index: 6 })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sent).toHaveLength(3)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sent[3]?.events).toEqual([{ index: 6 }])
    expect(new Set(sent.map(batch => batch.stream)).size).toBe(1)
    expect(sent[0]?.stream).toMatch(/^[a-z0-9]{1,32}$/u)
    Reflect.deleteProperty(document, 'visibilityState')
  })

  it('starts once per document, and not without the bundle or the binding', () => {
    startAudit(OPTIONS)
    const first = emit
    startAudit(OPTIONS)
    expect(emit).toBe(first)
    Reflect.deleteProperty(globalThis, '__dshAuditStarted')
    Reflect.deleteProperty(globalThis, '__auditTest')
    emit = undefined
    startAudit(OPTIONS)
    expect(emit).toBeUndefined()
    Reflect.deleteProperty(globalThis, 'rrwebRecord')
    Object.assign(globalThis, { __auditTest: () => {} })
    startAudit(OPTIONS)
    expect(emit).toBeUndefined()
  })

  it('with lateBinding starts without the binding, holds events until it appears, and then sends them', () => {
    Reflect.deleteProperty(globalThis, '__auditTest')
    startAudit({ ...OPTIONS, lateBinding: true })
    expect(emit).toBeDefined()
    for (const index of [1, 2, 3]) emit?.({ index })
    vi.advanceTimersByTime(1_000)
    expect(sent).toEqual([])
    Object.assign(globalThis, { __auditTest: (payload: string) => { sent.push(JSON.parse(payload) as (typeof sent)[number]) } })
    emit?.({ index: 4 })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.events).toEqual([{ index: 1 }, { index: 2 }, { index: 3 }, { index: 4 }])
  })

  it('masks password fields and records committed values by default, and every input as typed when told to', () => {
    const seen: unknown[] = []
    Object.assign(globalThis, { rrwebRecord: { record: (options: unknown) => { seen.push(options) } } })
    startAudit(OPTIONS)
    Reflect.deleteProperty(globalThis, '__dshAuditStarted')
    startAudit({ ...OPTIONS, recordTypedText: true })
    expect(seen).toMatchObject([
      { maskInputOptions: { password: true }, sampling: { input: 'last' } },
      { maskInputOptions: { password: false }, sampling: { input: 'all' } },
    ])
  })

  it('leaves an embedded page to the recorder of the top document', () => {
    const top = Object.getOwnPropertyDescriptor(window, 'top')
    Object.defineProperty(window, 'top', { configurable: true, get: () => ({}) })
    try {
      startAudit(OPTIONS)
      expect(emit).toBeUndefined()
    } finally {
      if (top !== undefined) Object.defineProperty(window, 'top', top)
    }
  })
})
