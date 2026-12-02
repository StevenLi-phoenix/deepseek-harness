// @vitest-environment jsdom

/**
 * Whether leaving a page would ask "Leave site?": only after a user gesture,
 * and only when a beforeunload handler cancels the event or sets a message.
 * jsdom tracks no user activation, so the test supplies it.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { LeaveRefusedError, wouldPromptOnLeave } from '../src/leave.ts'

const handlers: EventListener[] = []

function activate(active: boolean): void {
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { hasBeenActive: active } })
}

function onLeave(handler: (event: Event) => void): void {
  handlers.push(handler)
  addEventListener('beforeunload', handler)
}

afterEach(() => {
  for (const handler of handlers.splice(0)) removeEventListener('beforeunload', handler)
  Reflect.deleteProperty(navigator, 'userActivation')
  Reflect.deleteProperty(document, 'createEvent')
})

describe('leaving a page', () => {
  it('never asks before a user gesture, or without a handler that objects', () => {
    onLeave((event) => { event.preventDefault() })
    expect(wouldPromptOnLeave()).toBe(false)
    activate(false)
    expect(wouldPromptOnLeave()).toBe(false)
    handlers.splice(0).forEach((handler) => { removeEventListener('beforeunload', handler) })
    activate(true)
    expect(wouldPromptOnLeave()).toBe(false)
  })

  it('asks when a handler cancels the event or sets a message', () => {
    activate(true)
    onLeave((event) => { event.preventDefault() })
    expect(wouldPromptOnLeave()).toBe(true)
    handlers.splice(0).forEach((handler) => { removeEventListener('beforeunload', handler) })
    // jsdom keeps returnValue a boolean; a browser's BeforeUnloadEvent keeps the message a handler sets.
    const withMessage = (): Event => {
      const event = new Event('beforeunload', { cancelable: true })
      Object.defineProperty(event, 'returnValue', { value: '', writable: true })
      Object.defineProperty(event, 'initEvent', { value: () => {} })
      return event
    }
    Object.defineProperty(document, 'createEvent', { configurable: true, value: withMessage })
    onLeave((event) => { Reflect.set(event, 'returnValue', 'You have unsaved changes') })
    expect(wouldPromptOnLeave()).toBe(true)
  })

  it('falls back to a plain cancelable event where the browser has no BeforeUnloadEvent', () => {
    activate(true)
    Object.defineProperty(document, 'createEvent', { configurable: true, value: () => { throw new Error('NotSupportedError') } })
    onLeave((event) => { event.preventDefault() })
    expect(wouldPromptOnLeave()).toBe(true)
  })

  it('names the refusal and the way past it', () => {
    expect(new LeaveRefusedError().message).toMatch(/Leave site\?.*pass force/u)
  })
})
