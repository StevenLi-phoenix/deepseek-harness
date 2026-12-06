/**
 * Reading what a page's CAPTCHA is doing: which frame address is which part,
 * how the parts of one provider fold into one view, and how a page remembers
 * when a challenge began showing so a later look reports its seconds or that
 * it closed with no pass. The page here is a stand-in with the frames a
 * Playwright page lists; captcha.browser.spec.ts drives Chromium.
 */

import { describe, expect, it } from 'vitest'
import type { Page } from 'playwright-core'
import { CaptchaWatch, captchaPartOf, viewsOf, type CaptchaProvider, type FrameFacts } from '../src/captcha.ts'

const HCAPTCHA = 'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html'

describe('captchaPartOf', () => {
  it('names each provider\'s challenge and checkbox frames by their address', () => {
    expect(captchaPartOf(`${HCAPTCHA}#frame=challenge&id=0y8x&host=careers.example`)).toEqual({ provider: 'hcaptcha', part: 'challenge' })
    expect(captchaPartOf(`${HCAPTCHA}#frame=checkbox-invisible&id=0y8x`)).toEqual({ provider: 'hcaptcha', part: 'widget' })
    expect(captchaPartOf(`${HCAPTCHA}#frame=checkbox&id=0y8x`)).toEqual({ provider: 'hcaptcha', part: 'widget' })
    expect(captchaPartOf('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/x/0x4AAA/auto/normal'))
      .toEqual({ provider: 'turnstile', part: 'challenge' })
    expect(captchaPartOf('https://www.google.com/recaptcha/api2/bframe?hl=en&k=key')).toEqual({ provider: 'recaptcha', part: 'challenge' })
    expect(captchaPartOf('https://www.recaptcha.net/recaptcha/enterprise/anchor?k=key')).toEqual({ provider: 'recaptcha', part: 'widget' })
  })

  it('leaves every other frame out', () => {
    expect(captchaPartOf(`${HCAPTCHA}#frame=hsw`)).toBeUndefined()
    expect(captchaPartOf(HCAPTCHA)).toBeUndefined()
    expect(captchaPartOf('https://www.google.com/recaptcha/api2/webworker.js')).toBeUndefined()
    expect(captchaPartOf('https://www.google.com/maps/embed')).toBeUndefined()
    expect(captchaPartOf('https://careers-garmin.icims.com/jobs/17783/login')).toBeUndefined()
    expect(captchaPartOf('https://hcaptcha.com.evil.example/#frame=challenge')).toBeUndefined()
    expect(captchaPartOf('about:blank')).toBeUndefined()
    expect(captchaPartOf('not a url')).toBeUndefined()
  })
})

const shown: FrameFacts = { shown: true, token: false }
const hidden: FrameFacts = { shown: false, token: false }
const passed: FrameFacts = { shown: false, token: true }

describe('viewsOf', () => {
  it('reports a showing challenge with its box and seconds counted from the first look that saw it', () => {
    const since = new Map<CaptchaProvider, number>()
    const parts = [
      { provider: 'hcaptcha', part: 'widget', facts: hidden },
      { provider: 'hcaptcha', part: 'challenge', facts: shown, box: [440, 38, 840, 638] },
    ] as const
    expect(viewsOf(parts, since, 10_000)).toEqual([{ provider: 'hcaptcha', state: 'showing', box: [440, 38, 840, 638], seconds: 0 }])
    expect(viewsOf(parts, since, 131_900)).toEqual([{ provider: 'hcaptcha', state: 'showing', box: [440, 38, 840, 638], seconds: 121 }])
  })

  it('prefers a showing challenge to a showing checkbox, and reports a checkbox when it is all that shows', () => {
    const both = [
      { provider: 'recaptcha', part: 'widget', facts: shown, box: [10, 10, 310, 88] },
      { provider: 'recaptcha', part: 'challenge', facts: shown, box: [20, 100, 420, 680] },
    ] as const
    expect(viewsOf(both, new Map(), 0)).toEqual([{ provider: 'recaptcha', state: 'showing', box: [20, 100, 420, 680], seconds: 0 }])
    const checkbox = [{ provider: 'recaptcha', part: 'widget', facts: shown, box: [10, 10, 310, 88] }] as const
    expect(viewsOf(checkbox, new Map(), 0)).toEqual([{ provider: 'recaptcha', state: 'showing', box: [10, 10, 310, 88], seconds: 0 }])
  })

  it('reports a challenge seen showing that went away with no token as closed, and a token as passed', () => {
    const since = new Map<CaptchaProvider, number>([['hcaptcha', 0]])
    expect(viewsOf([{ provider: 'hcaptcha', part: 'challenge', facts: hidden }], since, 120_000)).toEqual([{ provider: 'hcaptcha', state: 'closed' }])
    // A frame that went away entirely still leaves the provider closed.
    expect(viewsOf([], since, 121_000)).toEqual([{ provider: 'hcaptcha', state: 'closed' }])
    expect(viewsOf([{ provider: 'hcaptcha', part: 'widget', facts: passed }], since, 122_000)).toEqual([{ provider: 'hcaptcha', state: 'passed' }])
    expect(since.has('hcaptcha')).toBe(false)
  })

  it('says nothing of a widget that never showed and holds no token, as iCIMS keeps an invisible hCaptcha on every page', () => {
    expect(viewsOf([{ provider: 'hcaptcha', part: 'widget', facts: hidden }], new Map(), 0)).toEqual([])
    expect(viewsOf([{ provider: 'turnstile', part: 'challenge', facts: shown }], new Map(), 0)).toEqual([])
  })
})

/** A frame element stand-in: what the in-page measure returns, where its box is, and whether it was released. */
interface FakeElement {
  readonly facts?: FrameFacts
  readonly fails?: boolean
  readonly box?: { x: number; y: number; width: number; height: number } | null
  disposed?: boolean
}

/** A page stand-in listing frames by address, each with its element. */
function pageWith(url: () => string, frames: () => ReadonlyArray<readonly [string, FakeElement | 'detached']>): Page {
  return {
    url,
    frames: () => frames().map(([address, element]) => ({
      url: () => address,
      frameElement: async () => {
        if (element === 'detached') throw new Error('Frame was detached')
        return {
          evaluate: async () => {
            if (element.fails === true) throw new Error('Execution context was destroyed')
            return element.facts
          },
          boundingBox: async () => element.box,
          dispose: async () => { element.disposed = true },
        }
      },
    })),
  } as never
}

describe('CaptchaWatch', () => {
  it('reads the frames of a page, measures only CAPTCHA frames, and releases every element it measured', async () => {
    const challenge: FakeElement = { facts: shown, box: { x: 440.4, y: 37.6, width: 400, height: 600 } }
    const checkbox: FakeElement = { facts: hidden }
    const page = pageWith(() => 'https://careers.example/login', () => [
      ['https://careers.example/login', 'detached'],
      [`${HCAPTCHA}#frame=checkbox-invisible`, checkbox],
      [`${HCAPTCHA}#frame=challenge`, challenge],
    ])
    expect(await new CaptchaWatch().look(page, 5_000)).toEqual([{ provider: 'hcaptcha', state: 'showing', box: [440, 38, 840, 638], seconds: 0 }])
    expect(challenge.disposed).toBe(true)
    expect(checkbox.disposed).toBe(true)
  })

  it('leaves out a frame that detached or whose document went away while it was measured, and one with no box', async () => {
    const page = pageWith(() => 'https://careers.example/login', () => [
      [`${HCAPTCHA}#frame=challenge`, 'detached'],
      ['https://challenges.cloudflare.com/turnstile/if/x', { fails: true }],
      ['https://www.google.com/recaptcha/api2/bframe', { facts: shown, box: null }],
    ])
    expect(await new CaptchaWatch().look(page, 0)).toEqual([])
  })

  it('remembers a showing challenge per page until the page moves to another URL', async () => {
    let url = 'https://careers.example/login'
    let frames: Array<readonly [string, FakeElement]> = [[`${HCAPTCHA}#frame=challenge`, { facts: shown, box: { x: 0, y: 0, width: 400, height: 600 } }]]
    const page = pageWith(() => url, () => frames)
    const watch = new CaptchaWatch()
    expect(await watch.look(page, 0)).toMatchObject([{ state: 'showing', seconds: 0 }])
    expect(await watch.look(page, 61_000)).toMatchObject([{ state: 'showing', seconds: 61 }])
    frames = [[`${HCAPTCHA}#frame=challenge`, { facts: hidden }]]
    expect(await watch.look(page, 120_000)).toEqual([{ provider: 'hcaptcha', state: 'closed' }])
    url = 'https://careers.example/login?retry=1'
    expect(await watch.look(page, 130_000)).toEqual([])
  })
})
