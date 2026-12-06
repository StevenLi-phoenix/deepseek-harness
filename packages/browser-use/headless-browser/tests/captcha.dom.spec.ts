// @vitest-environment jsdom

/**
 * Measuring a CAPTCHA frame in the document that embeds it: whether it is
 * drawn where a person can answer it, and whether the document holds the
 * provider's token. jsdom has no layout and no checkVisibility, so this spec
 * gives each frame element its box and visibility; the Chromium pass is in
 * captcha.browser.spec.ts.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { frameFacts, MIN_CAPTCHA_SIDE } from '../src/captcha.ts'

afterEach(() => { document.body.innerHTML = '' })

/** A frame element at a box, drawn or not. */
function frameAt(box: { left: number; top: number; width: number; height: number }, visible = true): HTMLIFrameElement {
  const frame = document.createElement('iframe')
  Object.defineProperty(frame, 'getBoundingClientRect', {
    value: () => ({ ...box, x: box.left, y: box.top, right: box.left + box.width, bottom: box.top + box.height }),
  })
  Object.defineProperty(frame, 'checkVisibility', { value: () => visible })
  document.body.append(frame)
  return frame
}

const args = (provider: string) => ({ provider, minSide: MIN_CAPTCHA_SIDE })

describe('frameFacts', () => {
  it('counts a drawn frame of answerable size inside the viewport as shown', () => {
    expect(frameFacts(frameAt({ left: 440, top: 38, width: 400, height: 600 }), args('hcaptcha'))).toEqual({ shown: true, token: false })
  })

  it('judges a frame in a document with no window by its size and visibility alone', () => {
    const detached = document.implementation.createHTMLDocument('detached').createElement('iframe')
    Object.defineProperty(detached, 'getBoundingClientRect', { value: () => ({ left: -500, top: -500, right: -100, bottom: -100, width: 400, height: 400 }) })
    Object.defineProperty(detached, 'checkVisibility', { value: () => true })
    expect(frameFacts(detached, args('turnstile'))).toEqual({ shown: true, token: false })
  })

  it('does not count a frame that is hidden, parked off the page, or too small to answer', () => {
    expect(frameFacts(frameAt({ left: 440, top: 38, width: 400, height: 600 }, false), args('hcaptcha')).shown).toBe(false)
    expect(frameFacts(frameAt({ left: 0, top: -10_000, width: 400, height: 600 }), args('hcaptcha')).shown).toBe(false)
    expect(frameFacts(frameAt({ left: 5_000, top: 10, width: 400, height: 600 }), args('hcaptcha')).shown).toBe(false)
    expect(frameFacts(frameAt({ left: 10, top: 10, width: 1, height: 1 }), args('turnstile')).shown).toBe(false)
  })

  it('reads hCaptcha\'s token from the checkbox frame\'s attribute or from its response field', () => {
    const frame = frameAt({ left: 0, top: 0, width: 1, height: 1 })
    expect(frameFacts(frame, args('hcaptcha')).token).toBe(false)
    frame.setAttribute('data-hcaptcha-response', 'P1_token')
    expect(frameFacts(frame, args('hcaptcha')).token).toBe(true)
    frame.setAttribute('data-hcaptcha-response', '')
    const response = document.createElement('textarea')
    response.name = 'h-captcha-response'
    response.value = 'P1_token'
    document.body.append(response)
    expect(frameFacts(frame, args('hcaptcha')).token).toBe(true)
  })

  it('reads reCAPTCHA\'s and Turnstile\'s tokens from their response fields, ignoring blank ones and other elements', () => {
    const frame = frameAt({ left: 0, top: 0, width: 300, height: 80 })
    const recaptcha = document.createElement('textarea')
    recaptcha.name = 'g-recaptcha-response'
    recaptcha.value = '  '
    const turnstile = document.createElement('input')
    turnstile.type = 'hidden'
    turnstile.name = 'cf-turnstile-response'
    const stray = document.createElement('div')
    stray.setAttribute('name', 'cf-turnstile-response')
    document.body.append(recaptcha, turnstile, stray)
    expect(frameFacts(frame, args('recaptcha')).token).toBe(false)
    expect(frameFacts(frame, args('turnstile')).token).toBe(false)
    recaptcha.value = '03AFcWeA'
    turnstile.value = '0.Zx'
    expect(frameFacts(frame, args('recaptcha')).token).toBe(true)
    expect(frameFacts(frame, args('turnstile')).token).toBe(true)
  })
})
