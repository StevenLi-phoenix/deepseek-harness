/**
 * The guest chat Session: the bound user's current one is reused while it resolves, and a new one is created in the
 * guest preset when there is none, the stored one is gone, or the user asked for `/new`. Every chat Session the
 * channel created is remembered and claimed with `ctx.ownerRelay`, so a turn still running in an earlier one is
 * answered too.
 */

import type { Context } from '@deepseek-ai/cordis'
import { type BackgroundWork, forgetOldest, openPresetSession, unavailableReason } from '@deepseek-ai/dsh-service-kit'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { WechatAccount } from '@deepseek-ai/dsh-wechat/ilink'
import type { ChatConfig } from './index.ts'
import type { wechatGuestDomain } from './storage.ts'
import { WECHAT_GUEST_RELAY_CHANNEL } from './texts.ts'

/** Chat Sessions remembered for {@link GuestChats.ownsSession}; the oldest are forgotten first. */
const MAX_REMEMBERED_SESSIONS = 50

/** What {@link GuestChats} needs of the channel. */
export interface GuestChatsDeps {
  /** Host services: `ctx.sessionController`, `ctx.permissionPresets`, `ctx.sessionTitle`, and `ctx.ownerRelay` when mounted. */
  readonly ctx: Context
  /** The storage domain, once open. */
  readonly ready: Promise<Domain<typeof wechatGuestDomain>>
  /** Serializes every storage change. */
  readonly background: BackgroundWork
  readonly chat: ChatConfig
  /** The storage domain once it opened. */
  domain(): Domain<typeof wechatGuestDomain> | undefined
}

/** The bound user's chat Sessions. */
export class GuestChats {
  /** @param deps - Host services, storage, and the chat settings. */
  constructor(private readonly deps: GuestChatsDeps) {}

  /**
   * Whether this is the bound user's current chat Session (not an earlier one `/new` replaced).
   * @param sessionId - Session to check.
   * @returns true for the Session the next message goes to.
   */
  isCurrentChat(sessionId: string): boolean {
    const chats = this.deps.domain()?.table('chats')
    return chats !== undefined && [...chats.entries()].some(([, chat]) => chat.sessionId === sessionId)
  }

  /**
   * Whether this channel created a Session and still remembers it.
   * @param sessionId - Session to check.
   * @returns true for the current and earlier chat Sessions.
   */
  ownsSession(sessionId: string): boolean {
    return this.deps.domain()?.table('sessions').get(sessionId) !== undefined
  }

  /**
   * Every remembered chat Session, once storage is open, for the relay to claim.
   * @returns their ids.
   */
  async remembered(): Promise<readonly string[]> {
    const domain = await this.deps.ready
    return [...domain.table('sessions').keys()]
  }

  /**
   * The bound user's chat Session: the stored one while it resolves, otherwise a new one in the guest preset.
   * @param domain - the open storage domain.
   * @param account - the bound account, whose user the Session belongs to.
   * @returns the Session to prompt.
   * @throws when the Session cannot be resolved or created.
   */
  async chatSession(domain: Domain<typeof wechatGuestDomain>, account: WechatAccount): Promise<SessionId> {
    const { ctx, chat } = this.deps
    const userId = account.ownerUserId
    const stored = domain.table('chats').get(userId)
    if (stored !== undefined) {
      const sessionId = stored.sessionId as SessionId
      const unavailable = await unavailableReason(ctx, sessionId)
      if (unavailable === undefined) return sessionId
      ctx.logger.info(`wechat-guest: chat Session ${sessionId} is unavailable (${unavailable}); starting a new one`)
    }
    const createdId = await openPresetSession(ctx, chat, chat.title)
    const now = Date.now()
    const relay = ctx.get('ownerRelay')
    // Claimed before the first prompt, so the relay follows the Session's first turn.
    relay?.claim(createdId, WECHAT_GUEST_RELAY_CHANNEL)
    await this.deps.background.serialize(async () => {
      const sessions = domain.table('sessions')
      await sessions.put(createdId, { ownerUserId: userId, createdAt: now })
      await domain.table('chats').put(userId, { sessionId: createdId, createdAt: now })
      await forgetOldest(sessions, MAX_REMEMBERED_SESSIONS, (id) => { relay?.release(id) })
    })
    ctx.logger.info(`wechat-guest: created chat Session ${createdId} in ${chat.workspacePath} (${chat.agentPreset}, ${chat.permissionPreset})`)
    return createdId
  }

  /**
   * `/new`: forget the current chat Session, so the next message starts a new one. The earlier Session stays
   * remembered and claimed, so a turn it is still running is answered.
   * @param domain - the open storage domain.
   * @param account - the bound account.
   * @returns settlement once the row is gone.
   */
  async startNewChat(domain: Domain<typeof wechatGuestDomain>, account: WechatAccount): Promise<void> {
    await this.deps.background.serialize(async () => {
      const chat = domain.table('chats').get(account.ownerUserId)
      if (chat === undefined) return
      await domain.table('chats').delete(account.ownerUserId)
      this.deps.ctx.logger.info(`wechat-guest: /new retired chat Session ${chat.sessionId}`)
    })
  }
}
