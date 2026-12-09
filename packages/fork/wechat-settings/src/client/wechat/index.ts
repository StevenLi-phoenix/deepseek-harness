/**
 * WeChat channel plugins, browser half: two Settings sections over the same component, "WeChat" (微信, order 52) over the
 * owner channel's Host route (`api/wechat`) and "Family WeChat" (家人微信, order 54) over the guest channel's
 * (`api/wechat-guest`). Both routes answer and accept the same wire types. The sections register into
 * `settings.section` like the upstream pages, so they follow the settings shell's lifetime and appear after the
 * built-in sections.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the settings shell's SlotMap merge (the 'settings.section' entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { WECHAT_GUEST_ROUTE, WECHAT_ROUTE, type WechatAction } from '../../view.ts'
import { WechatLoader, WechatRefused, createWechatStore, parseAnswer } from './wechat.ts'
import { WechatSection, type WechatInjected } from './WechatSection.tsx'
import { guestDe, guestEn, guestEs, guestFr, guestJa, guestPt, guestRu, guestZh } from './guest-locales.ts'
import { de, en, es, fr, ja, pt, ru, zh } from './locales.ts'

export type { WechatInjected, WechatProps } from './WechatSection.tsx'
export type { WechatKey } from './locales.ts'

/**
 * One request to a route; the sign-in cookie rides along.
 * @param route - the section's document-relative route, so a served mount keeps working.
 * @param action - the action to post; omitted for a status read.
 */
async function request(route: string, action?: WechatAction) {
  const init: RequestInit = action === undefined
    ? { credentials: 'same-origin', cache: 'no-store' }
    : { credentials: 'same-origin', cache: 'no-store', method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(action) }
  const response = await fetch(route, init)
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: unknown }
    throw new WechatRefused(typeof body.error === 'string' ? body.error : `HTTP ${response.status}`, response.status)
  }
  return parseAnswer(await response.json())
}

/**
 * The injected face of one section over a store and loader of its own, posting to `route`.
 * @param route - the section's document-relative route.
 * @returns stable functions for the registration's lifetime, so the section's polling effects never restart on re-render.
 */
function sectionFace(route: string): WechatInjected {
  const store = createWechatStore()
  const loader = new WechatLoader(store, () => request(route), action => request(route, action))
  return {
    hooks: { wechat: store },
    refresh: () => { void loader.refresh() },
    startLogin: () => { void loader.startLogin() },
    pollLogin: () => { void loader.pollLogin() },
    submitCode: (code) => { void loader.submitCode(code) },
    cancelLogin: () => { void loader.cancelLogin() },
    dismissLogin: () => { loader.dismissLogin() },
    unbind: () => { void loader.unbind() },
  }
}

/**
 * Register the owner's WeChat section: after System status (40) and the Bilibili account (45).
 * @param ctx - client root context with the slot registry and locale.
 */
export function registerWechat(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register('wechat', { zh, en, ja, es, fr, de, ru, pt }), 'wechat: dictionaries')
  const t = ctx.locale.bind('wechat')
  const injected = sectionFace(WECHAT_ROUTE)
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'wechat', order: 52, label: () => t('nav'), locale: 'wechat', inject: () => injected,
  }, WechatSection))
}

/**
 * Register the family WeChat section, after Quiet hours (53).
 * @param ctx - client root context with the slot registry and locale.
 */
export function registerWechatGuest(ctx: ClientContext): void {
  const dictionaries = { zh: guestZh, en: guestEn, ja: guestJa, es: guestEs, fr: guestFr, de: guestDe, ru: guestRu, pt: guestPt }
  ctx.effect(() => ctx.locale.register('wechat-guest', dictionaries), 'wechat-guest: dictionaries')
  const t = ctx.locale.bind('wechat-guest')
  const injected = sectionFace(WECHAT_GUEST_ROUTE)
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'wechat-guest', order: 54, label: () => t('nav'), locale: 'wechat-guest', inject: () => injected,
  }, WechatSection))
}
