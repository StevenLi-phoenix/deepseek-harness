/** The chat Sessions a channel's storage remembers: the current one of each user, and every one the channel created. */

import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { wechatDomain } from './storage.ts'

/** What {@link ChatRecords} reads. */
export interface ChatRecordsDeps {
  /** The storage domain, once open. */
  readonly ready: Promise<Domain<typeof wechatDomain>>
  /** The storage domain once it opened. */
  domain(): Domain<typeof wechatDomain> | undefined
}

/** Lookups over a channel's `chats` and `sessions` tables; the owner channel's and the guest channel's chat Sessions extend it. */
export class ChatRecords {
  /** @param records - the channel's storage. */
  constructor(private readonly records: ChatRecordsDeps) {}

  /**
   * Whether this is a user's current chat Session (not an earlier one a new chat replaced).
   * @param sessionId - Session to check.
   * @returns true for the Session a user's chat currently runs in.
   */
  isCurrentChat(sessionId: string): boolean {
    const chats = this.records.domain()?.table('chats')
    return chats !== undefined && [...chats.entries()].some(([, chat]) => chat.sessionId === sessionId)
  }

  /**
   * Whether the channel created a Session: true for every chat Session it remembers.
   * @param sessionId - Session to check.
   * @returns true for the current and earlier chat Sessions.
   */
  ownsSession(sessionId: string): boolean {
    return this.records.domain()?.table('sessions').get(sessionId) !== undefined
  }

  /**
   * Every remembered chat Session, once storage is open.
   * @returns their ids, which the channel claims with `ctx.ownerRelay`.
   */
  async remembered(): Promise<string[]> {
    const domain = await this.records.ready
    return [...domain.table('sessions').keys()]
  }
}
