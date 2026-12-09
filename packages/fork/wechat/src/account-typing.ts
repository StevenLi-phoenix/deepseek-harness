/** The typing line of a channel's bound user, fetched and sent over that channel's own account and reply window. */

import type { Context } from '@deepseek-ai/cordis'
import type { AccountLink } from './link.ts'
import { TypingIndicator } from './typing.ts'
import type { ReplyWindow } from './window.ts'

/** What {@link accountTyping} needs of the channel; the account and window are read when typing starts, after construction. */
export interface AccountTypingDeps {
  /** Log prefix naming the channel, such as `wechat`. */
  readonly label: string
  readonly logger: Pick<Context['logger'], 'info' | 'warn'>
  /** Aborts a ticket fetch when the channel stops. */
  readonly signal: AbortSignal
  link(): Pick<AccountLink, 'client' | 'usableAccount'>
  window(): Pick<ReplyWindow, 'stored'>
}

/**
 * The typing indicator of a channel's bound user: a ticket from `ilink/bot/getconfig` with the latest reply token, and
 * statuses through `ilink/bot/sendtyping`. A failure is logged once per streak and never reaches a reply.
 * @param deps - label, log, stop signal, and the channel's account link and reply window.
 * @returns the indicator.
 */
export function accountTyping(deps: AccountTypingDeps): TypingIndicator {
  const { label, logger, signal } = deps
  return new TypingIndicator({
    fetchTicket: async () => {
      const link = deps.link()
      const account = link.usableAccount()
      const { typingTicket } = await link.client(account).getConfig(account.ownerUserId, deps.window().stored()?.token, signal)
      if (typingTicket === undefined) throw new Error('the server gave no typing ticket')
      return typingTicket
    },
    // No channel signal: the cancel must still go out while the channel stops; the request deadline bounds it.
    send: async (ticket, status) => {
      const link = deps.link()
      const account = link.usableAccount()
      await link.client(account).sendTyping(account.ownerUserId, ticket, status)
    },
    warn: (message) => { logger.warn(`${label}: typing unavailable: ${message}; replies are unaffected`) },
    fetched: () => { logger.info(`${label}: typing ticket fetched`) },
  })
}
