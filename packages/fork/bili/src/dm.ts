/**
 * The account's DM channel (`bili-dm`) of `ctx.ownerRelay`: the final answer of each turn the
 * owner's own Bilibili messages started goes back to the owner through bili-svc's Reply Gate
 * (`POST /v1/reply/dm`), and the answer of the daily share's turn goes through
 * `POST /v1/share/owner`, the one message the account starts. Whatever bili-svc does not send
 * (held, blocked, or no answer) goes to WeChat with the reason, labelled for the owner's chat
 * Session as the account's. Turns nothing started (the owner in the Web UI, a reminder) keep their
 * answer in the Session.
 */
// Type-only: the ctx.ownerNotifier contract and the relay's channel contract.
import type { OwnerNotifier } from '@deepseek-ai/dsh-event-bus'
import type { RelayAnswer, RelayChannel, RelayDecision, RelayDelivery } from '@deepseek-ai/dsh-owner-relay'
import { errorText } from '@deepseek-ai/dsh-service-kit'
import { BiliTransportError, type RemoteBiliClient } from './client.ts'
import { FALLBACK_TITLE, REPLY_CHARS, SHARE_FALLBACK_TITLE, codePoints, splitMessage } from './text.ts'
import type { ShareOutcome } from './view.ts'

/** Name of the account's channel in `ctx.ownerRelay`. */
export const BILI_RELAY_CHANNEL = 'bili-dm'
/** How the owner's WeChat chat Session reads an answer of the account that came to WeChat instead. */
export const BILI_FALLBACK_LABEL = 'the Bilibili account\'s Session (its answer could not go out as a Bilibili message)'
/** Who sent a message to the owner's main agent (`bili_tell_main_agent`), as the main agent reads it. */
export const BILI_AGENT_ORIGIN = 'the Bilibili account\'s Session (the agent that lives on its own Bilibili account and reads public Bilibili content)'

/** bili-svc's answer to one reply, or why there was none. */
export interface DmOutcome {
  /** `sent`, `held` or `blocked` by the Reply Gate, or `failed` (refused before it, or the outcome is unknown). */
  readonly status: 'sent' | 'held' | 'blocked' | 'failed'
  /** One line for the log and the WeChat fallback. */
  readonly detail: string
}

/** What a marked turn is: the answer to the owner's messages, the daily share, or a scouting wake (its answer is kept). */
export type TurnKind = 'reply' | 'share' | 'scout'

/** What the channel needs of the account. */
export interface DmChannelHost {
  /** Send one reply to the owner's main account through bili-svc's Reply Gate. */
  replyOwner(text: string): Promise<DmOutcome>
  /** Send one part of the daily share to the owner's main account (`POST /v1/share/owner`). */
  shareOwner(text: string): Promise<DmOutcome>
  /** Whether the Session's share is still the running one; false once it was given up (its turn ran past the limit). */
  shareCurrent(sessionId: string): boolean
  /** The daily share's turn is over: how it went, why, and what reached the owner. */
  shareSettled(sessionId: string, outcome: ShareOutcome, detail: string, text?: string): Promise<void>
  /**
   * A scouting wake's turn ended.
   * @param sessionId - the account's Session.
   * @param completed - whether the turn completed; a stopped or failed turn did not.
   */
  scoutEnded(sessionId: string, completed: boolean): Promise<void>
  /** Keep a delivery alive until the account's teardown drains it; its outcome stays the relay's. */
  hold<T>(work: Promise<T>): Promise<T>
  /** The WeChat notifier, read per use. */
  notifier(): Pick<OwnerNotifier, 'send'> | undefined
  logger: { info(message: string): void; warn(message: string): void }
}

/** How a log line names the way a turn ended. */
function endedText(answer: RelayAnswer): string {
  return answer.detail === undefined ? answer.outcome : `${answer.outcome}: ${answer.detail}`
}

/**
 * The DM channel. The account marks a Session before it prompts it with the owner's messages; the
 * relay calls `onTurnEnd` when a turn ends, which takes that mark for the turn, and then `deliver`.
 */
export class DmChannel implements RelayChannel {
  readonly name = BILI_RELAY_CHANNEL
  readonly fallbackLabel = BILI_FALLBACK_LABEL
  /** Sessions whose next or running turn answers the owner's messages or is the daily share, marked before the prompt. */
  private readonly owed = new Map<string, TurnKind>()
  /** Sessions whose marked turn just ended, from `onTurnEnd` to the `deliver` that follows it in the same tick. */
  private readonly ended = new Map<string, TurnKind>()

  /** @param host - the account's reply sending, teardown hold, notifier, and logger. */
  constructor(private readonly host: DmChannelHost) {}

  /**
   * Mark a Session's next turn as the answer to the owner's messages, before its prompt.
   * @param sessionId - the account's Session.
   */
  expectReply(sessionId: string): void {
    this.owed.set(sessionId, 'reply')
  }

  /**
   * Mark a Session's next turn as the daily share, before its prompt.
   * @param sessionId - the account's Session.
   */
  expectShare(sessionId: string): void {
    this.owed.set(sessionId, 'share')
  }

  /**
   * Mark a Session's next turn as a scouting wake, before its prompt; its answer stays in the Session.
   * @param sessionId - the account's Session.
   */
  expectScout(sessionId: string): void {
    this.owed.set(sessionId, 'scout')
  }

  /**
   * What the Session's next or running turn is.
   * @param sessionId - the account's Session.
   * @returns the mark, or undefined for a turn the account did not start (the owner in the Web UI).
   */
  turnKind(sessionId: string): TurnKind | undefined {
    return this.owed.get(sessionId)
  }

  /**
   * Forget a mark whose prompt failed.
   * @param sessionId - the account's Session.
   */
  dropReply(sessionId: string): void {
    this.owed.delete(sessionId)
  }

  /**
   * A turn ended: it takes the mark, whether or not the relay delivers anything, so a later turn
   * the owner's messages did not start (the owner in the Web UI) never inherits it.
   * @param sessionId - the account's Session.
   * @param ended - the relay's decision for the turn.
   */
  onTurnEnd(sessionId: string, ended: RelayDecision['kind']): void {
    const owed = this.owed.get(sessionId)
    this.owed.delete(sessionId)
    this.ended.delete(sessionId)
    if (owed !== undefined && ended === 'answer') this.ended.set(sessionId, owed)
    else if (owed === 'scout') {
      this.host.logger.info(`bili: Session ${sessionId} ended a scouting turn (${ended}); nothing is sent`)
      this.host.hold(this.host.scoutEnded(sessionId, ended !== 'stopped')).catch((error: unknown) => {
        this.host.logger.warn(`bili: recording the scouting wake's end failed: ${errorText(error)}`)
      })
    } else if (owed === 'share') {
      // NO_REPLY or an empty answer: nothing worth sending today; a stop by the owner ends it too.
      const outcome: ShareOutcome = ended === 'stopped' ? 'failed' : 'silent'
      const detail = ended === 'stopped' ? 'the owner stopped the turn' : ended === 'silent' ? 'the account answered NO_REPLY' : 'the turn ended without an answer'
      this.host.hold(this.host.shareSettled(sessionId, outcome, detail)).catch((error: unknown) => {
        this.host.logger.warn(`bili: recording the share's outcome failed: ${errorText(error)}`)
      })
    }
  }

  /**
   * Send a turn's answer to the owner as replies through bili-svc: at most two messages of 500
   * characters; whatever the Gate does not send goes to WeChat with the reason.
   * @param answer - the answer the relay decided on.
   * @returns `kept` for a turn the owner's messages did not start, else `sent`.
   * @throws when part of the answer reached neither Bilibili nor WeChat.
   */
  deliver(answer: RelayAnswer): Promise<RelayDelivery> {
    // Taken at once: the relay calls deliver in the same tick as onTurnEnd, before the next prompt can mark the Session.
    const owed = this.ended.get(answer.sessionId)
    this.ended.delete(answer.sessionId)
    if (owed === 'scout') return this.host.hold(this.scout(answer))
    return this.host.hold(owed === 'share' ? this.share(answer) : this.send(answer, owed === 'reply'))
  }

  /** A scouting wake's answer goes nowhere: it stays in the Session. */
  private async scout(answer: RelayAnswer): Promise<RelayDelivery> {
    this.host.logger.info(`bili: Session ${answer.sessionId} ended a scouting turn (${endedText(answer)}); its answer stays in the Session`)
    await this.host.scoutEnded(answer.sessionId, answer.outcome === 'completed')
    return 'kept'
  }

  /**
   * Send the daily share's answer through `POST /v1/share/owner`; a turn that did not complete sends
   * nothing (the owner never asked for its failure notice), and what bili-svc does not send goes to WeChat.
   */
  private async share(answer: RelayAnswer): Promise<RelayDelivery> {
    const { sessionId } = answer
    if (answer.outcome !== 'completed') {
      this.host.logger.warn(`bili: Session ${sessionId} ended the share turn ${endedText(answer)}; nothing is sent`)
      await this.host.shareSettled(sessionId, 'failed', `the turn ended ${endedText(answer)}`)
      return 'kept'
    }
    if (!this.host.shareCurrent(sessionId)) {
      this.host.logger.warn(`bili: Session ${sessionId} ended a share turn that was already given up as failed; nothing is sent, its answer stays in the Session`)
      return 'kept'
    }
    this.host.logger.info(`bili: Session ${sessionId} ended the share turn; sending ${answer.text.length} chars to the owner through bili-svc`)
    const sent = await this.sendParts(answer.text, part => this.host.shareOwner(part))
    if (!sent.complete) {
      const why = `原因：${sent.detail}`
      await this.fallback('share', sent.rest, why, () => this.host.shareSettled(sessionId, 'failed', `bili-svc did not send it (${sent.detail}) and no ownerNotifier is mounted`))
      await this.host.shareSettled(sessionId, 'wechat', sent.detail, answer.text)
      return 'sent'
    }
    this.host.logger.info(`bili: sent the share to the owner as ${sent.parts} Bilibili message(s) through bili-svc`)
    await this.host.shareSettled(sessionId, 'sent', `${sent.parts} Bilibili message(s)`, answer.text)
    return 'sent'
  }

  /** Send one answer, or keep it in the Session. */
  private async send(answer: RelayAnswer, owed: boolean): Promise<RelayDelivery> {
    const { sessionId } = answer
    const ended = endedText(answer)
    if (!owed) {
      this.host.logger.info(`bili: Session ${sessionId} ended a turn the owner's messages did not start (${ended}); its answer stays in the Session`)
      return 'kept'
    }
    this.host.logger.info(`bili: Session ${sessionId} ended a reply turn (${ended}); sending ${answer.text.length} chars to the owner through bili-svc`)
    const sent = await this.sendParts(answer.text, part => this.host.replyOwner(part))
    if (!sent.complete) {
      await this.fallback('reply', sent.rest, `原因：${sent.detail}`)
      return 'sent'
    }
    this.host.logger.info(`bili: sent the turn's answer to the owner as ${sent.parts} Bilibili message(s) through bili-svc`)
    return 'sent'
  }

  /**
   * Send an answer as at most two Bilibili messages, stopping at the first that bili-svc does not send.
   * @param text - the answer.
   * @param send - one part through the door of this turn.
   * @returns how many parts went out, or the parts that did not and why.
   */
  private async sendParts(
    text: string, send: (part: string) => Promise<DmOutcome>,
  ): Promise<{ complete: true; parts: number } | { complete: false; rest: string; detail: string }> {
    const parts = splitMessage(text, REPLY_CHARS, 2)
    for (const [index, part] of parts.entries()) {
      const outcome = await send(part)
      if (outcome.status !== 'sent') return { complete: false, rest: parts.slice(index).join('\n\n'), detail: outcome.detail }
    }
    return { complete: true, parts: parts.length }
  }

  /**
   * Send what could not go out as a Bilibili message to WeChat, ending with a line that says why.
   * @param kind - the turn's door, which words the log line and titles the message.
   * @param text - what did not go out.
   * @param why - the reason line.
   * @param missing - runs before the throw when no notifier is mounted.
   */
  private async fallback(kind: 'reply' | 'share', text: string, why: string, missing?: () => Promise<void>): Promise<void> {
    this.host.logger.warn(`bili: the ${kind === 'share' ? 'share' : 'answer'} goes to WeChat instead of a Bilibili message: ${why}`)
    const notifier = this.host.notifier()
    if (notifier === undefined) {
      await missing?.()
      throw new Error('no ownerNotifier is mounted')
    }
    await notifier.send({ title: kind === 'share' ? SHARE_FALLBACK_TITLE : FALLBACK_TITLE, body: `${text}\n\n${why}`, origin: BILI_FALLBACK_LABEL })
  }
}

/** What the sends to the owner need of the account. */
export interface OwnerSendHost {
  /** The agent's bili-svc client. */
  readonly client: Pick<RemoteBiliClient, 'replyDm' | 'shareOwner'>
  /** The owner's main account, or undefined while unset (nothing is sent). */
  ownerMid(): number | undefined
  /** Aborted when the account stops. */
  readonly signal: AbortSignal
  logger: { info(message: string): void; warn(message: string): void }
}

/** What differs between the two doors to the owner: the wording of their log lines and of what a non-`sent` answer means. */
const OWNER_DOORS = {
  reply: { noun: 'reply', gate: 'bili-svc\'s Reply Gate', unsent: '' },
  share: { noun: 'share', gate: 'bili-svc', unsent: ' (a daily cap, the brake, or a rule)' },
} as const

/**
 * One message to the owner through bili-svc, answered the same way by both doors.
 * @param host - the client, the owner account, the stop signal, and the logger.
 * @param kind - `reply` for the Reply Gate (`POST /v1/reply/dm`), `share` for the daily share (`POST /v1/share/owner`).
 * @param text - one message, at most 500 characters.
 * @returns bili-svc's answer, or `failed` with the reason.
 */
async function sendToOwner(host: OwnerSendHost, kind: keyof typeof OWNER_DOORS, text: string): Promise<DmOutcome> {
  const ownerMid = host.ownerMid()
  if (ownerMid === undefined) return { status: 'failed', detail: 'no owner account is configured' }
  const { noun, gate, unsent } = OWNER_DOORS[kind]
  const message = text.trim()
  try {
    const answer = await (kind === 'reply' ? host.client.replyDm(ownerMid, message, host.signal) : host.client.shareOwner(ownerMid, message, host.signal))
    const id = answer.id === undefined ? '' : ` (${answer.id})`
    host.logger.info(`bili: ${gate} answered ${answer.status}${id} to a ${codePoints(message)}-char ${noun} to the owner`)
    return { status: answer.status, detail: answer.status === 'sent' ? 'sent' : `${gate} answered ${answer.status}${id}${unsent}` }
  } catch (error: unknown) {
    const unknown = error instanceof BiliTransportError
    host.logger.warn(`bili: the ${noun} to the owner ${unknown ? 'has an unknown outcome' : 'was refused'}: ${errorText(error)}`)
    return { status: 'failed', detail: unknown ? `the outcome at bili-svc is unknown (${errorText(error)})` : errorText(error) }
  }
}

/**
 * One reply to the owner through bili-svc's Reply Gate (`POST /v1/reply/dm`). Anything but `sent` goes to WeChat.
 * @param host - the client, the owner account, the stop signal, and the logger.
 * @param text - one message, at most 500 characters.
 * @returns bili-svc's answer, or `failed` with the reason.
 */
export function replyOwner(host: OwnerSendHost, text: string): Promise<DmOutcome> {
  return sendToOwner(host, 'reply', text)
}

/**
 * One part of the daily share to the owner through bili-svc (`POST /v1/share/owner`). Anything but `sent` goes to WeChat.
 * @param host - the client, the owner account, the stop signal, and the logger.
 * @param text - one message, at most 500 characters.
 * @returns bili-svc's answer, or `failed` with the reason.
 */
export function shareOwner(host: OwnerSendHost, text: string): Promise<DmOutcome> {
  return sendToOwner(host, 'share', text)
}
