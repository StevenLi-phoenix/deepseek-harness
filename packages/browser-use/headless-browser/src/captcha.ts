/**
 * What a CAPTCHA on a page is doing, read from the frames its widget draws:
 * hCaptcha, reCAPTCHA, and Cloudflare Turnstile each put their checkbox and
 * their challenge in frames of their own host, so the frame's address says
 * which part it is, its owner element says where it is and whether it shows,
 * and the response field the widget fills in the embedding document says
 * whether it passed.
 *
 * Why this exists. A model answers a CAPTCHA one look and one click per turn,
 * and hCaptcha closes a challenge left unanswered for about 120 seconds
 * without a pass: the overlay goes away and the page (an iCIMS "Next") waits
 * for a token that never comes. In the recordings every iCIMS page that stayed
 * on its spinner had its challenge close 119 to 124 seconds after it opened,
 * with no token, while the two that passed did so in 59 and 87 seconds. A
 * Turnstile check on Workable shows itself a few seconds after Submit and is
 * invisible to an element read, because it draws in a closed shadow root. So
 * a call reports what it can see: the part showing and its box, how long it
 * has been showing, a pass, or a challenge that closed with no pass.
 *
 * @module @deepseek-ai/dsh-headless-browser/captcha
 */

import type { Frame, Page } from 'playwright-core'

/** The CAPTCHA services a page embeds, as a result names them. */
export type CaptchaProvider = 'hcaptcha' | 'recaptcha' | 'turnstile'

/** Which frame of a widget: its checkbox (or invisible anchor), or the challenge a person answers. */
export type CaptchaPart = 'widget' | 'challenge'

/**
 * What a CAPTCHA is doing: `showing` waits for an answer, `passed` has its token, and `closed` was seen showing on this
 * page and went away with no token, so the page will not go on.
 */
export type CaptchaState = 'showing' | 'passed' | 'closed'

/** One CAPTCHA on a page as a result reports it. */
export interface CaptchaView {
  readonly provider: CaptchaProvider
  readonly state: CaptchaState
  /** For `showing`: [x0, y0, x1, y1] of the part to answer, in viewport CSS pixels, as a snapshot region takes it. */
  readonly box?: readonly [number, number, number, number]
  /** For `showing`: whole seconds since a call first saw it showing. */
  readonly seconds?: number
}

/** A widget frame's facts, measured by {@link frameFacts} in the document that embeds it. */
export interface FrameFacts {
  /** The frame element is rendered: not hidden, not transparent, not moved off the page, and at least a few pixels big. */
  readonly shown: boolean
  /** The embedding document holds a non-empty response token for this provider. */
  readonly token: boolean
}

/** Smallest side, in CSS pixels, of a frame a person could answer; widgets park hidden frames at 0 or 1 pixel. */
export const MIN_CAPTCHA_SIDE = 8

/**
 * Name the CAPTCHA part a frame address belongs to.
 * @param url - the frame's URL.
 * @returns the provider and part, or undefined for any other frame.
 */
export function captchaPartOf(url: string): { readonly provider: CaptchaProvider; readonly part: CaptchaPart } | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  const host = parsed.hostname
  if (host === 'hcaptcha.com' || host.endsWith('.hcaptcha.com')) {
    const frame = new URLSearchParams(parsed.hash.slice(1)).get('frame')
    if (frame === 'challenge') return { provider: 'hcaptcha', part: 'challenge' }
    if (frame?.startsWith('checkbox') === true) return { provider: 'hcaptcha', part: 'widget' }
    return undefined
  }
  // Turnstile draws one frame: the check itself, which a page shows only when it wants a person.
  if (host === 'challenges.cloudflare.com') return { provider: 'turnstile', part: 'challenge' }
  const google = host === 'www.google.com' || host === 'google.com' || host === 'www.recaptcha.net' || host === 'recaptcha.net'
  if (google && parsed.pathname.includes('/recaptcha/')) {
    if (parsed.pathname.endsWith('/bframe')) return { provider: 'recaptcha', part: 'challenge' }
    if (parsed.pathname.endsWith('/anchor')) return { provider: 'recaptcha', part: 'widget' }
  }
  return undefined
}

/**
 * Measure a widget frame's element in the document that embeds it. Runs inside the page; Playwright serialises it, so
 * it may use nothing from this module.
 * @param element - the frame element.
 * @param args - the provider and the smallest side that counts as shown.
 * @param args.provider - the CAPTCHA provider.
 * @param args.minSide - the smallest side, in CSS pixels, of a shown frame.
 * @returns whether it shows and whether the document holds a token.
 */
export function frameFacts(element: Element, args: { readonly provider: string; readonly minSide: number }): FrameFacts {
  const rect = element.getBoundingClientRect()
  const view = element.ownerDocument.defaultView
  const onPage = view === null || (rect.right > 0 && rect.bottom > 0 && rect.left < view.innerWidth && rect.top < view.innerHeight)
  const shown = rect.width >= args.minSide && rect.height >= args.minSide && onPage
    && element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  // The field each provider fills with its token; hCaptcha also writes it on its checkbox frame. Inline callbacks only:
  // a named inner function would carry a bundler's name helper the page does not have.
  const fields: Readonly<Record<string, string>> = { hcaptcha: 'h-captcha-response', recaptcha: 'g-recaptcha-response' }
  const field = fields[args.provider] ?? 'cf-turnstile-response'
  const token = (args.provider === 'hcaptcha' && (element.getAttribute('data-hcaptcha-response') ?? '') !== '')
    || [...element.ownerDocument.querySelectorAll(`[name="${field}"]`)]
      .some(found => (found instanceof HTMLTextAreaElement || found instanceof HTMLInputElement) && found.value.trim() !== '')
  return { shown, token }
}

/** One CAPTCHA frame a probe found, with its facts and its box in the viewport. */
interface FoundPart {
  readonly provider: CaptchaProvider
  readonly part: CaptchaPart
  readonly facts: FrameFacts
  readonly box?: readonly [number, number, number, number]
}

/** When each provider was first seen showing on a page's current document. */
interface PageMemory {
  url: string
  readonly since: Map<CaptchaProvider, number>
}

/**
 * Remembers, per page, when each CAPTCHA was first seen showing, so a later look can say how long it has been showing
 * or that it closed with no pass. A navigation to another URL forgets it.
 */
export class CaptchaWatch {
  readonly #pages = new WeakMap<Page, PageMemory>()

  /**
   * Read the CAPTCHAs on a page.
   * @param page - the tab's page.
   * @param now - the current time in milliseconds.
   * @returns the CAPTCHAs that show, passed, or closed with no pass; empty when the page has none of those.
   */
  async look(page: Page, now = Date.now()): Promise<CaptchaView[]> {
    const parts = await findParts(page)
    let memory = this.#pages.get(page)
    if (memory === undefined || memory.url !== page.url()) {
      memory = { url: page.url(), since: new Map() }
      this.#pages.set(page, memory)
    }
    return viewsOf(parts, memory.since, now)
  }
}

/**
 * Turn the frames found on a page into what each provider is doing, and note in `since` when a provider began showing.
 * @param parts - the CAPTCHA frames on the page.
 * @param since - when each provider was first seen showing; updated in place.
 * @param now - the current time in milliseconds.
 * @returns one view per provider that shows, passed, or was seen showing and closed with no pass.
 */
export function viewsOf(parts: readonly FoundPart[], since: Map<CaptchaProvider, number>, now: number): CaptchaView[] {
  const providers = new Set<CaptchaProvider>([...parts.map(part => part.provider), ...since.keys()])
  const views: CaptchaView[] = []
  for (const provider of providers) {
    const own = parts.filter(part => part.provider === provider)
    if (own.some(part => part.facts.token)) {
      since.delete(provider)
      views.push({ provider, state: 'passed' })
      continue
    }
    // A challenge that shows is what to answer; otherwise a checkbox that shows is.
    const showing = own.find(part => part.part === 'challenge' && part.facts.shown && part.box !== undefined)
      ?? own.find(part => part.facts.shown && part.box !== undefined)
    if (showing?.box !== undefined) {
      const first = since.get(provider) ?? now
      since.set(provider, first)
      views.push({ provider, state: 'showing', box: showing.box, seconds: Math.floor((now - first) / 1000) })
      continue
    }
    if (since.has(provider)) views.push({ provider, state: 'closed' })
  }
  return views
}

/**
 * Find the CAPTCHA frames of a page, nested ones included, with each one's facts and viewport box. A frame that went
 * away while it was measured is left out.
 * @param page - the tab's page.
 * @returns the frames found.
 */
async function findParts(page: Page): Promise<FoundPart[]> {
  const found: FoundPart[] = []
  for (const frame of page.frames()) {
    const part = captchaPartOf(frame.url())
    if (part === undefined) continue
    const measured = await measure(frame, part.provider).catch(() => undefined)
    if (measured !== undefined) found.push({ ...part, ...measured })
  }
  return found
}

/**
 * Measure one CAPTCHA frame from the document that embeds it.
 * @param frame - the CAPTCHA's frame.
 * @param provider - its provider.
 * @returns its facts and, when it shows, its box in viewport CSS pixels.
 */
async function measure(frame: Frame, provider: CaptchaProvider): Promise<Pick<FoundPart, 'facts' | 'box'>> {
  const element = await frame.frameElement()
  try {
    const facts = await element.evaluate(frameFacts, { provider, minSide: MIN_CAPTCHA_SIDE })
    if (!facts.shown) return { facts }
    const box = await element.boundingBox()
    if (box === null) return { facts: { ...facts, shown: false } }
    const corners = [box.x, box.y, box.x + box.width, box.y + box.height].map(Math.round) as [number, number, number, number]
    return { facts, box: corners }
  } finally {
    await element.dispose()
  }
}
