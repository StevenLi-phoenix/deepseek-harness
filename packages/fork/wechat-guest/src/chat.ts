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
import { ChatRecords, type WechatAccount } from '@deepseek-ai/dsh-wechat/ilink'
import type { ChatConfig } from './index.ts'
import type { wechatGuestDomain } from './storage.ts'
import { WECHAT_GUEST_RELAY_CHANNEL } from './texts.ts'

/** Chat Sessions remembered for `ownsSession`; the oldest are forgotten first. */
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
export class GuestChats extends ChatRecords {
  /** @param deps - Host services, storage, and the chat settings. */
  constructor(private readonly deps: GuestChatsDeps) {
    super(deps)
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
   * Whether a remembered chat Session was created for this user.
   * @param sessionId - Session to check.
   * @param userId - the bound user's id.
   * @returns false for a Session of another user and for one that is not remembered.
   */
  isUsersSession(sessionId: string, userId: string): boolean {
    return this.deps.domain()?.table('sessions').get(sessionId)?.ownerUserId === userId
  }

  /**
   * Forget everything the channel holds for any user other than the bound one: their chat Sessions (the relay claim is
   * released, so a turn still running there is never delivered), reply windows, activity, and the quote cache, and
   * every queued text, since the outbox carries no user and its texts came from those Sessions. A user who scans again
   * (the same stable WeChat user id, such as after a login expiry) keeps all of it. Run it before anything is sent
   * to the bound user. The purge protects the next user from the previous one's answers (#66, audit of #67).
   * @param domain - the open storage domain.
   * @param userId - the bound user's id.
   * @returns how many chat Sessions of other users were forgotten, or undefined when nothing belonged to another user.
   */
  async retireOtherUsers(domain: Domain<typeof wechatGuestDomain>, userId: string): Promise<number | undefined> {
    const foreign = (id: string): boolean => id !== userId
    const foreignWindow = (key: string): boolean => !key.endsWith(`/${userId}`)
    const holdsOthers = (): boolean => [...domain.table('sessions').entries()].some(([, row]) => foreign(row.ownerUserId))
      || [...domain.table('chats').keys()].some(foreign)
      || [...domain.table('activity').keys()].some(foreign)
      || [...domain.table('windows').keys()].some(foreignWindow)
    const { ctx } = this.deps
    // Checked inside the serialized section, so a second caller that waited behind the first finds nothing left to do
    // and cannot clear texts queued for the bound user in between.
    return this.deps.background.serialize(async () => {
      if (!holdsOthers()) return undefined
      const relay = ctx.get('ownerRelay')
      let sessions = 0
      for (const [id] of [...domain.table('sessions').entries()].filter(([, entry]) => foreign(entry.ownerUserId))) {
        await domain.table('sessions').delete(id)
        relay?.release(id)
        sessions += 1
      }
      for (const key of [...domain.table('chats').keys()].filter(foreign)) await domain.table('chats').delete(key)
      for (const key of [...domain.table('activity').keys()].filter(foreign)) await domain.table('activity').delete(key)
      for (const key of [...domain.table('windows').keys()].filter(foreignWindow)) await domain.table('windows').delete(key)
      const queued = domain.table('outbox').size
      for (const key of [...domain.table('outbox').keys()]) await domain.table('outbox').delete(key)
      for (const key of [...domain.table('sent').keys()]) await domain.table('sent').delete(key)
      ctx.logger.info(`wechat-guest: the bound user changed; forgot ${sessions} chat Session(s) of the previous user and ${queued} queued text(s)`)
      return sessions
    })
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
