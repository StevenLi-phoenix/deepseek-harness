/**
 * WeChat, quiet-hours, and family WeChat settings pages, browser half: three `settings.section` entries, "WeChat" (微信,
 * order 52) over the Host route `api/wechat`, "Quiet hours" (勿扰, order 53) over `api/presence`, and "Family WeChat"
 * (家人微信, order 54) over `api/wechat-guest`. They register like the upstream pages, so they follow the settings
 * shell's lifetime and appear after the built-in sections.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { registerPresence } from './presence/index.ts'
import { registerWechat, registerWechatGuest } from './wechat/index.ts'

export type { WechatInjected, WechatProps, WechatKey } from './wechat/index.ts'
export type { PresenceInjected, PresenceProps, PresenceKey } from './presence/index.ts'

/** Required services: the slot registry and locale. */
export const inject = ['slots', 'locale']

/**
 * Register the three sections.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  registerWechat(ctx)
  registerPresence(ctx)
  registerWechatGuest(ctx)
}
