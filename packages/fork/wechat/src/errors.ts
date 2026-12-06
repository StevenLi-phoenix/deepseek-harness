/** Failure text for logs, the owner, and the Settings page. */

import type { WechatAccount } from './login.ts'

/**
 * Text with the account's bot token replaced, for logs and the Settings page.
 * @param text - the text to clean.
 * @param account - the account whose token is removed.
 * @returns the text with every copy of the token replaced by `***`.
 */
export function redact(text: string, account: WechatAccount): string {
  return text.replaceAll(account.botToken, '***')
}
