/** Durable guest channel state: the tables of an iLink channel, in a storage domain of their own. */
import { defineDomain } from '@deepseek-ai/dsh-storage-domain'
import { wechatTables } from '@deepseek-ai/dsh-wechat/ilink'

/**
 * Guest channel storage, apart from the owner's `wechat` domain. `cursors` is keyed by bot id, `windows` by
 * `<botId>/<userId>`, `chats` and `activity` by the bound user's id, `sessions` by Session id, and `outbox` and `sent`
 * by zero-padded `seq`.
 */
export const wechatGuestDomain = defineDomain({
  name: 'wechat_guest',
  version: 1,
  tables: wechatTables(),
})
