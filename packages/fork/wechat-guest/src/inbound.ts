/**
 * The bound user's messages. Each one opens a reply window and releases the outbox; then a command (`/new`, `/help`)
 * is answered, or the text and its pictures are forwarded to the guest chat Session as a prompt that is not the
 * owner's.
 */

import { mkdirSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller'
import { type BackgroundWork, errorText } from '@deepseek-ai/dsh-service-kit'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { untrustedRequestId } from '@deepseek-ai/dsh-turn-taint/origin'
import {
  downloadMedia, inboundText, mediaSpec, MESSAGE_TYPE_USER, windowKey,
  type ChatTurns, type Outbox, type ReplyWindow, type WechatAccount, type WeixinMessage,
} from '@deepseek-ai/dsh-wechat/ilink'
import type { GuestChats } from './chat.ts'
import type { Config } from './index.ts'
import type { wechatGuestDomain } from './storage.ts'
import { attachmentNote, FORWARD_FAILED_REPLY, HELP_COMMAND, HELP_REPLY, NEW_CHAT_COMMAND, NEW_CHAT_REPLY } from './texts.ts'

/** Origin of the guest's prompts in their untrusted request id, which turn-taint and time-gap read. */
const PROMPT_ORIGIN = 'wechat-guest'

/** Picture types a prompt image part accepts. */
const PROMPT_IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** One picture ready to go to the model as an image part. */
interface PromptImage {
  readonly mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
  readonly data: string
  readonly name: string
}

/** The pictures of one message, and what the model cannot get. */
interface Received {
  readonly images: readonly PromptImage[]
  /** Pictures that could not be downloaded or are of a type a prompt does not take. */
  readonly unseen: number
  /** Files and videos, which the guest preset has no tool to open and which are never downloaded. */
  readonly other: number
}

/** What {@link GuestMessages} needs of the channel. */
export interface GuestMessagesDeps {
  /** Host services: `ctx.sessionController` and `ctx.ownerRelay`. */
  readonly ctx: Context
  readonly window: Pick<ReplyWindow, 'putWindow' | 'recallSent' | 'recordActivity'>
  readonly outbox: Pick<Outbox, 'deliver' | 'flushOutbox'>
  readonly chats: Pick<GuestChats, 'chatSession' | 'startNewChat'>
  /** The typing line while the chat works. */
  readonly turns: Pick<ChatTurns, 'armTypingGrace' | 'settleTyping' | 'startTyping'>
  /** Serializes every storage change. */
  readonly background: BackgroundWork
  readonly config: Pick<Config, 'cdnBaseUrl' | 'chat' | 'maxMediaBytes' | 'mediaTimeoutMs'>
  /** Aborts when the channel stops. */
  readonly signal: AbortSignal
  /** Whether the channel is stopping. */
  stopping(): boolean
}

/** Handles each message the long-poll fetched. */
export class GuestMessages {
  /** @param deps - Host services, the reply window, the delivery path, the chat Sessions, and the typing line. */
  constructor(private readonly deps: GuestMessagesDeps) {}

  /**
   * Accept one message of the bound user: open a reply window, flush the outbox, then answer a command or forward the text.
   * @param domain - the open storage domain.
   * @param account - the account the long-poll used.
   * @param message - the fetched message; one of another type or from another user is dropped.
   */
  async handleMessage(domain: Domain<typeof wechatGuestDomain>, account: WechatAccount, message: WeixinMessage): Promise<void> {
    const { ctx, window, outbox, chats, turns } = this.deps
    if (message.message_type !== MESSAGE_TYPE_USER) {
      ctx.logger.debug(`wechat-guest: ignored a message of type ${message.message_type ?? 'unknown'}`)
      return
    }
    if (message.from_user_id !== account.ownerUserId) {
      ctx.logger.info(`wechat-guest: dropped a message from ${message.from_user_id ?? 'an unknown user'}, who is not the bound user`)
      return
    }
    const text = inboundText(message, at => window.recallSent(domain, at))
    ctx.logger.info(`wechat-guest: message from the bound user (${text.length} chars)`)
    const token = message.context_token ?? ''
    await this.deps.background.serialize(async () => {
      await window.recordActivity(domain, account.ownerUserId, { ownerAt: Date.now() })
      if (token === '') {
        ctx.logger.warn('wechat-guest: message carries no context_token; replies wait in the outbox')
      } else {
        await window.putWindow(domain, windowKey(account), { token, receivedAt: Date.now(), used: 0, exhausted: false })
      }
      await outbox.flushOutbox(domain)
    })
    if (text === '') return
    const command = text.trim().toLowerCase()
    if (command === NEW_CHAT_COMMAND) {
      await chats.startNewChat(domain, account)
      await outbox.deliver(NEW_CHAT_REPLY, 'notice')
      return
    }
    if (command === HELP_COMMAND) {
      await outbox.deliver(HELP_REPLY, 'notice')
      return
    }
    // Typing starts before pictures download, so the user sees the message was taken up.
    turns.startTyping()
    try {
      await this.forward(domain, account, text, await this.receive(message))
      turns.armTypingGrace()
    } catch (error: unknown) {
      if (this.deps.stopping()) return
      turns.settleTyping()
      ctx.logger.warn(`wechat-guest: forwarding the message failed: ${errorText(error)}`)
      await outbox.deliver(FORWARD_FAILED_REPLY, 'notice')
    }
  }

  /** Download each picture of a message; files and videos are counted, not fetched. */
  private async receive(message: WeixinMessage): Promise<Received> {
    const { ctx, config } = this.deps
    const images: PromptImage[] = []
    let unseen = 0
    let other = 0
    /* v8 ignore next -- the text came from item_list, so it is set. */
    for (const item of message.item_list ?? []) {
      const spec = mediaSpec(item)
      if (spec === undefined) continue
      if (spec.kind !== 'image') {
        other += 1
        continue
      }
      try {
        const media = await downloadMedia(item, {
          cdnBaseUrl: config.cdnBaseUrl,
          maxBytes: config.maxMediaBytes,
          timeoutMs: config.mediaTimeoutMs,
          signal: this.deps.signal,
        })
        if (!PROMPT_IMAGE_TYPES.has(media.mediaType)) {
          ctx.logger.info(`wechat-guest: a picture of type ${media.mediaType} cannot go to the model`)
          unseen += 1
          continue
        }
        images.push({ mediaType: media.mediaType as PromptImage['mediaType'], data: media.data.toString('base64'), name: media.name })
        ctx.logger.info(`wechat-guest: received a ${media.mediaType} picture (${media.data.length} bytes)`)
      } catch (error: unknown) {
        if (this.deps.stopping()) throw error
        ctx.logger.warn(`wechat-guest: could not receive a picture: ${errorText(error)}`)
        unseen += 1
      }
    }
    return { images, unseen, other }
  }

  /**
   * Prompt the chat Session with one message: the text, a note on its attachments, and the pictures as image parts.
   * A Session that refuses image parts (a text-only model) gets the text and a note that the pictures could not be shown.
   */
  private async forward(domain: Domain<typeof wechatGuestDomain>, account: WechatAccount, text: string, received: Received): Promise<void> {
    const { ctx, chats, config } = this.deps
    mkdirSync(config.chat.workspacePath, { recursive: true })
    const sessionId = await chats.chatSession(domain, account)
    const prompt = (attach: boolean): Promise<unknown> => {
      const note = attachmentNote({
        attached: attach ? received.images.length : 0,
        unseen: received.unseen + (attach ? 0 : received.images.length),
        other: received.other,
      })
      return ctx.sessionController.prompt({
        // Marked as not the owner's words: turn-taint and time-gap read the origin from the request id.
        requestId: untrustedRequestId(PROMPT_ORIGIN) as SessionRequestId,
        sessionId,
        // Steer, not queue: a picture sent right after a word joins the turn already answering that word.
        mode: 'steer',
        content: [
          { type: 'text', text: note === '' ? text : `${text}\n\n${note}` },
          ...attach ? received.images.map(image => ({ type: 'image' as const, ...image })) : [],
        ],
        clientTimeZone: config.chat.timeZone,
      }, this.deps.signal)
    }
    const images = received.images.length
    try {
      await prompt(images > 0)
    } catch (error: unknown) {
      if (images === 0 || (error as { code?: unknown }).code !== 'session/attachment-invalid') throw error
      ctx.logger.warn(`wechat-guest: Session ${sessionId} refused the image parts (${errorText(error)}); forwarding the text only`)
      await prompt(false)
    }
    ctx.logger.info(`wechat-guest: forwarded ${text.length} chars${images > 0 ? ` and ${images} picture(s)` : ''} to Session ${sessionId}`)
    // The answer comes back only through the relay; without it the user would wait in silence.
    if (ctx.get('ownerRelay') === undefined) ctx.logger.warn('wechat-guest: no ownerRelay is mounted, so the answer will not reach WeChat')
  }
}
