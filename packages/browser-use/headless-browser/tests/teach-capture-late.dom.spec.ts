// @vitest-environment jsdom

/**
 * The teach capture with `lateBinding`, as a browser that never enables the Runtime domain runs it: it starts before
 * its binding exists, drops what it sends until the binding appears, and sends once it does.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startTeachCapture, type CapturedAct, type CapturedCursor, type TeachCaptureOptions } from '../src/teach-capture.ts'

const OPTIONS: TeachCaptureOptions = {
  binding: '__teachLate',
  lateBinding: true,
  hoverDwellMs: 350,
  hoverMoveEps: 8,
  dragMinPx: 8,
  cursorSampleMs: 50,
  cursorFlushMs: 700,
  cursorBatch: 3,
  wheelSettleMs: 300,
  effectMs: 700,
}

const sent: (CapturedAct | CapturedCursor)[] = []

beforeEach(() => { vi.useFakeTimers() })

afterEach(() => {
  vi.useRealTimers()
  for (const key of ['__teachLate', '__dshTeachStarted']) Reflect.deleteProperty(globalThis, key)
})

describe('a capture that starts before its binding', () => {
  it('starts without the binding, sends nothing until it appears, and sends after', () => {
    startTeachCapture(OPTIONS)
    expect(Reflect.get(globalThis, '__dshTeachStarted')).toBe(true)
    document.body.innerHTML = '<button id="a" type="button">A</button>'
    const button = document.getElementById('a')
    button?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
    vi.advanceTimersByTime(700)
    expect(sent).toEqual([])
    Object.assign(globalThis, { __teachLate: (payload: string) => { sent.push(JSON.parse(payload) as CapturedAct) } })
    button?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
    vi.advanceTimersByTime(700)
    expect(sent.filter(message => message.kind === 'act')).toHaveLength(1)
  })
})
