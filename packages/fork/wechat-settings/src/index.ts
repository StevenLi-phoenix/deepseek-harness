/**
 * WeChat, quiet-hours, and family WeChat settings pages, node half. The empty apply exists so the plugin appears in the
 * Loader and the browser half (exports["./client"], discovered from the package.json dsh.client declaration) is
 * delivered. The Host routes the pages talk to, `/api/wechat`, `/api/presence`, and `/api/wechat-guest`, are served by
 * `@deepseek-ai/dsh-wechat`, `@deepseek-ai/dsh-presence`, and `@deepseek-ai/dsh-wechat-guest`: they need the live
 * channels and the presence service, which a package with a browser face may not import at runtime.
 */

/** Host plugin body — no host-side behavior for this surface plugin. */
export function apply(): void {}
