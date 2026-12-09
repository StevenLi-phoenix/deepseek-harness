/**
 * The guest channel's Settings route, as constants only (no Node imports: the browser half,
 * `@deepseek-ai/dsh-wechat-settings`, checks its own copy against these through the `./view` subpath). The route answers
 * and accepts the wire types of `@deepseek-ai/dsh-wechat/view`.
 */

/** Absolute Host registration path of the Settings route. */
export const WECHAT_GUEST_PATH = '/api/wechat-guest'
/** Document-relative form the browser fetches. */
export const WECHAT_GUEST_ROUTE = WECHAT_GUEST_PATH.slice(1)
