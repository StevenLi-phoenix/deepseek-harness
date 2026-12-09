/**
 * WeChat (iLink bot) channel for one person who is not the owner: a bot bound to that person's own WeChat, one chat
 * Session in a preset of its own, and the `wechat-guest` relay channel that sends its answers back.
 */

import { isAbsolute, join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
// Type-only: the connection service's Context merge (ctx.connection), which serves the Settings route.
import type {} from '@deepseek-ai/dsh-client-connection'
// Type-only: ctx.eventBus, whose auto-archive sweep leaves the current chat Session alone.
import type {} from '@deepseek-ai/dsh-event-bus'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { UNFINISHED_WARNING, type RelayAnswer, type RelayChannel, type RelayDelivery } from '@deepseek-ai/dsh-owner-relay'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-session-title'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { assertTimeZone, BackgroundWork, errorText, joinRelay } from '@deepseek-ai/dsh-service-kit'
import { AccountLink, ChatTurns, LongPoll, Outbox, ReplyWindow, TypingIndicator, WechatSettings } from '@deepseek-ai/dsh-wechat'
import type { ChannelStatus } from '@deepseek-ai/dsh-wechat/view'
import z from '@deepseek-ai/schemastery'
import { GuestChats } from './chat.ts'
import { GuestMessages } from './inbound.ts'
import { wechatGuestDomain } from './storage.ts'
import { WECHAT_GUEST_PATH } from './view.ts'
import { RESTART_CUT_REPLY, UNFINISHED_REPLY, WECHAT_GUEST_RELAY_CHANNEL } from './texts.ts'

export { WECHAT_GUEST_PATH, WECHAT_GUEST_ROUTE } from './view.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The guest WeChat channel. */
    wechatGuest: WechatGuestChannel
  }
}

/** Log prefix of every line this channel and its building blocks write. */
const LABEL = 'wechat-guest'

/** How to bind a bot, for the log lines about a missing or stale account. */
const BIND_HINT = 'have the guest scan the code in Settings → Family WeChat'

/** How the guest chat Session is created. */
export interface ChatConfig {
  /** Absolute directory the chat Sessions work in; created before every forwarded message. Nothing is written to it. */
  workspacePath: string
  /** Agent preset of a new chat Session; the bundle defines `wechat-guest`, which reaches nothing of the owner's. */
  agentPreset: string
  /** Permission preset applied when a chat Session is created. */
  permissionPreset: string
  /** Session title. */
  title: string
  /** IANA time zone of the guest, sent with every prompt and shown in digests and on the Settings page. */
  timeZone: string
}

/** Channel configuration. */
export interface Config {
  /** Account file the Settings page's login writes; defaults to `<DSH_HOME>/wechat-guest/account.json`. */
  accountFile?: string
  /** Chat Session settings. */
  chat: ChatConfig
  /** Code points per WeChat message; longer texts are split. */
  maxMessageChars: number
  /** Messages one text may be split into; the last is cut beyond that. */
  maxReplyParts: number
  /** Messages the bot may send per message of the guest. */
  repliesPerToken: number
  /** How long a message of the guest keeps its reply window open, in milliseconds. */
  contextTtlMs: number
  /** Undelivered texts kept for the next window; the oldest are dropped first. */
  outboxLimit: number
  /** Account file re-check period while no usable account exists, in milliseconds. */
  accountPollMs: number
  /** Long-poll deadline until the server suggests another, in milliseconds. */
  longPollTimeoutMs: number
  /** Deadline of one send, in milliseconds. */
  requestTimeoutMs: number
  /** WeChat CDN base for picture downloads; a server-provided `full_url` must share its origin. */
  cdnBaseUrl: string
  /** Largest picture downloaded, in bytes. */
  maxMediaBytes: number
  /** Deadline of one picture download, in milliseconds. */
  mediaTimeoutMs: number
}

/** Fail at load on configuration that cannot work. */
function assertConfig(config: Config): void {
  if (config.accountFile !== undefined && !isAbsolute(config.accountFile)) {
    throw new Error('wechat-guest: accountFile must be an absolute path')
  }
  if (!isAbsolute(config.chat.workspacePath)) throw new Error('wechat-guest: chat.workspacePath must be an absolute path')
  if (config.chat.title.trim() === '') throw new Error('wechat-guest: chat.title must be non-empty')
  const cdn = URL.parse(config.cdnBaseUrl)
  const loopback = cdn !== null && ['127.0.0.1', 'localhost', '[::1]'].includes(cdn.hostname)
  if (cdn === null || !(cdn.protocol === 'https:' || (cdn.protocol === 'http:' && loopback))) {
    throw new Error('wechat-guest: cdnBaseUrl must be an HTTPS URL (HTTP only on loopback)')
  }
  assertTimeZone('wechat-guest: chat.timeZone', config.chat.timeZone)
}

/**
 * The text the guest reads for a relayed answer: the answer as written, except that the warning owner-relay puts under
 * the answer of an unfinished turn (its outcome and failure reason) becomes a plain line asking to send again.
 * @param answer - the relayed answer.
 * @returns the text to deliver.
 */
export function guestAnswerText(answer: RelayAnswer): string {
  if (answer.outcome === 'completed') return answer.text
  const cut = answer.text.lastIndexOf(UNFINISHED_WARNING)
  const body = (cut < 0 ? answer.text : answer.text.slice(0, cut)).trim()
  return body === '' ? UNFINISHED_REPLY : `${body}\n\n${UNFINISHED_REPLY}`
}

/**
 * WeChat channel for one guest: someone other than the owner who bound a bot with their own WeChat on the Settings
 * page. It long-polls that bot, forwards the guest's messages (marked as not the owner's) into the guest's chat
 * Session, and delivers each turn's final answer that `ctx.ownerRelay` hands its `wechat-guest` channel. The account,
 * storage, and Settings route are its own, apart from the owner's `wechat` channel; the reply window and outbox work
 * as there, without quiet hours.
 */
export class WechatGuestChannel extends Service {
  static inject = ['storageDomain', 'sessionController', 'permissionPresets', 'sessionTitle']
  /** Configuration schema. */
  static Config: z<Config> = z.object({
    accountFile: z.string(),
    chat: z.object({
      workspacePath: z.string().default('/Users/dsh-runtime/wechat-guest'),
      agentPreset: z.string().default('wechat-guest'),
      permissionPreset: z.string().default('danger-full-access'),
      title: z.string().default('家人微信'),
      timeZone: z.string().default('Asia/Shanghai'),
    }),
    maxMessageChars: z.natural().min(100).max(4000).default(2000),
    maxReplyParts: z.natural().min(1).default(3),
    repliesPerToken: z.natural().min(1).default(10),
    contextTtlMs: z.natural().min(60_000).default(84_600_000),
    outboxLimit: z.natural().min(1).default(30),
    accountPollMs: z.natural().min(1000).default(30_000),
    longPollTimeoutMs: z.natural().min(1000).default(35_000),
    requestTimeoutMs: z.natural().min(1000).default(15_000),
    cdnBaseUrl: z.string().default('https://novac2c.cdn.weixin.qq.com/c2c'),
    maxMediaBytes: z.natural().min(1024).max(20 * 1024 * 1024).default(20 * 1024 * 1024),
    mediaTimeoutMs: z.natural().min(1000).default(60_000),
  })

  private readonly ready: Promise<Domain<typeof wechatGuestDomain>>
  private readonly abort = new AbortController()
  private readonly background = new BackgroundWork(
    /* v8 ignore next -- the only tracked work is AccountLink's online notice, which logs its own failure and never rejects. */
    (error: unknown) => { this.ctx.logger.warn(`${LABEL}: background work failed: ${errorText(error)}`) },
  )
  private domain: Domain<typeof wechatGuestDomain> | undefined
  private loop: Promise<void> | undefined
  private stopping = false
  /** The guest's "typing" line while the chat Session works. */
  private readonly typing: TypingIndicator
  private readonly link: AccountLink
  private readonly window: ReplyWindow
  private readonly turns: ChatTurns
  private readonly outbox: Outbox
  private readonly chats: GuestChats
  private readonly poll: LongPoll

  /**
   * @param ctx - Host services owning storage, Sessions, presets, and titles.
   * @param config - Account file, chat Session settings, and delivery limits.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'wechatGuest')
    assertConfig(config)
    const accountFile = config.accountFile ?? join(resolveDshHome(undefined, process.env), 'wechat-guest', 'account.json')
    this.ready = ctx.storageDomain.open(wechatGuestDomain)
    this.typing = new TypingIndicator({
      fetchTicket: async () => {
        const account = this.link.usableAccount()
        const window = this.window.stored()
        const { typingTicket } = await this.link.client(account).getConfig(account.ownerUserId, window?.token, this.abort.signal)
        if (typingTicket === undefined) throw new Error('the server gave no typing ticket')
        return typingTicket
      },
      // No channel signal: the cancel must still go out while the channel stops; the request deadline bounds it.
      send: async (ticket, status) => {
        const account = this.link.usableAccount()
        await this.link.client(account).sendTyping(account.ownerUserId, ticket, status)
      },
      warn: (message) => { this.ctx.logger.warn(`${LABEL}: typing unavailable: ${message}; replies are unaffected`) },
      fetched: () => { this.ctx.logger.info(`${LABEL}: typing ticket fetched`) },
    })

    const { ready, background, typing } = this
    const { logger } = ctx
    const label = LABEL
    const signal = this.abort.signal
    const domain = (): Domain<typeof wechatGuestDomain> | undefined => this.domain
    const stopping = (): boolean => this.stopping
    const link = new AccountLink({ label, bindHint: BIND_HINT, accountFile, config, logger, signal, background, typing })
    const window = new ReplyWindow({ label, link, config, logger, signal, domain })
    const turns = new ChatTurns(typing)
    // Nothing is held for sleep here: quiet hours are the owner's, and no presence is passed.
    const outbox = new Outbox({
      label, ready, link, window, background, logger, domain, stopping,
      config: { ...config, awakeAfterMessageMs: 0 },
      presence: () => undefined,
    })
    const chats = new GuestChats({ ctx, ready, background, chat: config.chat, domain })
    const inbound = new GuestMessages({ ctx, window, outbox, chats, turns, background, config, signal, stopping })
    this.link = link
    this.window = window
    this.turns = turns
    this.outbox = outbox
    this.chats = chats
    this.poll = new LongPoll({ label, link, config, logger, signal, stopping, handleMessage: (...args) => inbound.handleMessage(...args) })

    ctx.effect(async () => {
      const domain = await this.ready
      this.domain = domain
      const cleanup = ctx.effect(() => async () => {
        this.stopping = true
        this.turns.clearTypingGrace()
        // A running chat turn dies with the process; say so while the reply window is still usable.
        const running = this.turns.running()
        if (running.length > 0) await this.window.sendRestartNotice(running, RESTART_CUT_REPLY)
        await this.typing.stop()
        await this.link.notifyLifecycle('stop')
        this.abort.abort(new Error(`${LABEL} is stopping`))
        await this.loop
        await this.background.drain()
        await domain.close()
      }, 'wechatGuest.lifecycle()')
      this.loop = this.poll.run(domain)
      return cleanup
    }, 'wechatGuest.init()')

    // The relay delivers the chat Sessions' answers here whenever it is mounted; the channel works without it.
    ctx.plugin({
      name: 'wechat-guest-owner-relay',
      inject: ['ownerRelay'],
      apply: (child: Context) => {
        child.effect(() => this.joinRelay(child), 'wechatGuest.ownerRelay()')
      },
    })

    // The event bus's auto-archive sweep leaves the guest's current chat Session alone; the channel works without the bus.
    ctx.plugin({
      name: 'wechat-guest-archive-protection',
      inject: ['eventBus'],
      apply: (child: Context) => {
        child.effect(
          () => child.eventBus.protectSessions(LABEL, session => this.chats.isCurrentChat(session.id)),
          'wechatGuest.archiveProtection()',
        )
      },
    })

    // The Settings route mounts whenever the connection service is present; the channel works without it.
    ctx.plugin({
      name: 'wechat-guest-settings-route',
      inject: ['connection'],
      apply: (child: Context) => {
        const settings = new WechatSettings({
          label: LABEL,
          path: WECHAT_GUEST_PATH,
          accountFile,
          timeZone: config.chat.timeZone,
          channel: this,
          logger: child.logger,
        })
        const connection = child.connection
        child.effect(() => connection.fetch.register(settings.route()), 'wechatGuest.settings()')
        child.effect(() => () => { settings.dispose() }, 'wechatGuest.settings.logins()')
      },
    })
  }

  /**
   * Register the `wechat-guest` channel and claim every stored chat Session once storage is open. The channel has no
   * fallback label: an answer that cannot go out waits in the outbox and never becomes a note for the owner.
   * @returns a disposer that unregisters the channel, which releases its claims.
   */
  private joinRelay(child: Context): () => void {
    const channel: RelayChannel = {
      name: WECHAT_GUEST_RELAY_CHANNEL,
      deliver: answer => this.background.hold(this.relayAnswer(answer)),
      onTurnStart: (sessionId) => { this.turns.start(sessionId) },
      onTurnEnd: (sessionId) => { this.turns.end(sessionId) },
      // Typing clears after the reply went out, so the chat never looks idle before the answer shows.
      onTurnSettled: () => { this.turns.settleTyping() },
    }
    return joinRelay(this.ctx, child.ownerRelay, channel, this.chats.remembered(), LABEL)
  }

  /**
   * Deliver a chat Session's answer that the relay handed over: sent now through the open reply window, or queued
   * for the guest's next message.
   * @returns `sent` once delivered or queued, `kept` for a Session this channel does not remember.
   */
  private async relayAnswer(answer: RelayAnswer): Promise<RelayDelivery> {
    await this.ready
    if (!this.chats.ownsSession(answer.sessionId)) {
      this.ctx.logger.info(`${LABEL}: Session ${answer.sessionId} is not a guest chat; its answer stays in the Session`)
      return 'kept'
    }
    if (answer.outcome !== 'completed') {
      this.ctx.logger.warn(`${LABEL}: chat Session ${answer.sessionId} ended a turn ${answer.outcome}${answer.detail === undefined ? '' : ` (${answer.detail})`}; the guest is asked to send again`)
    }
    const report = await this.outbox.deliver(guestAnswerText(answer), 'reply')
    const queued = report.queued.length === 0 ? '' : `; ${report.queued.length} queued (${[...new Set(report.queued)].join(', ')})`
    this.ctx.logger.info(`${LABEL}: relayed the answer of Session ${answer.sessionId}: ${report.sent}/${report.parts} message(s) sent${queued}`)
    return 'sent'
  }

  /**
   * Health, reply window, and outbox, for the Settings route. Delivery is always the final answer only.
   * @returns the channel's part of the Settings view.
   */
  status(): ChannelStatus {
    const activity = this.window.activity()
    const rows = this.outbox.rows()
    return {
      channel: {
        ...this.link.status(),
        lastInboundAt: activity?.ownerAt ?? null,
        lastOutboundAt: activity?.sentAt ?? null,
        lastOutboundKind: activity?.sent ?? null,
      },
      window: this.window.status(),
      outbox: { count: rows.length, limit: this.config.outboxLimit, oldestAt: rows[0]?.queuedAt ?? null },
      delivery: { mode: 'text', toolSends: 0, repeatsSkipped: 0 },
    }
  }

  /**
   * Read the account file again now instead of at the next check; the Settings route calls it after it wrote or moved
   * the file.
   * @param reason - what changed, for the log.
   */
  reloadAccount(reason: string): void {
    this.poll.reloadAccount(reason)
  }
}

export default WechatGuestChannel
