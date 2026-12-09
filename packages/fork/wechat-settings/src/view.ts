/**
 * What the Settings pages read from the Host routes, shared by both halves of this package (no Node imports: the browser
 * half reads this file too). The wire types belong to the services that answer the routes, `@deepseek-ai/dsh-wechat/view`
 * and `@deepseek-ai/dsh-presence/view`, and are re-exported type-only; a bundled page may not import another plugin's
 * values, so the few constants the page reads are declared here and a test keeps them equal to the services'.
 */

import type { LoginPhase } from '@deepseek-ai/dsh-wechat/view'

export type { ChannelLink, LoginQr, LoginSnapshot, WechatAction, WechatAnswer, WechatView } from '@deepseek-ai/dsh-wechat/view'
export type { PresenceAction, PresenceAnswer, PresenceView } from '@deepseek-ai/dsh-presence/view'

/** Document-relative form of the WeChat route the browser fetches; `WECHAT_ROUTE` of `@deepseek-ai/dsh-wechat/view`. */
export const WECHAT_ROUTE = 'api/wechat'
/** Document-relative form of the family WeChat route the browser fetches; `WECHAT_GUEST_ROUTE` of `@deepseek-ai/dsh-wechat-guest/view`. */
export const WECHAT_GUEST_ROUTE = 'api/wechat-guest'
/** Document-relative form of the quiet-hours route the browser fetches; `PRESENCE_ROUTE` of `@deepseek-ai/dsh-presence/view`. */
export const PRESENCE_ROUTE = 'api/presence'
/** Login phases that still need polling; `LOGIN_OPEN` of `@deepseek-ai/dsh-wechat/view`. */
export const LOGIN_OPEN: readonly LoginPhase[] = ['waiting', 'scanned', 'needs-code']
/** The number WeChat shows: digits only, as many as it has used; `VERIFY_CODE_PATTERN` of `@deepseek-ai/dsh-wechat/view`. */
export const VERIFY_CODE_PATTERN = /^\d{1,8}$/
/** A clock time as the owner types it: `HH:MM`, 24-hour; `CLOCK_PATTERN` of `@deepseek-ai/dsh-presence/view`. */
export const CLOCK_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/u
