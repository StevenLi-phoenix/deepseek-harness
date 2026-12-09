/** A channel's part of the Settings view: the long-poll's health, the chat's latest traffic, the reply window, and the outbox. */

import type { AccountLink } from './link.ts'
import type { Outbox } from './outbox.ts'
import type { ChannelStatus, DeliveryView } from './view.ts'
import type { ReplyWindow } from './window.ts'

/** What {@link channelStatus} reads. */
export interface ChannelStatusParts {
  readonly link: Pick<AccountLink, 'status'>
  readonly window: Pick<ReplyWindow, 'activity' | 'status'>
  readonly outbox: Pick<Outbox, 'rows'>
  /** The outbox's configured limit. */
  readonly outboxLimit: number
  /** How the chat Session's words reach the user, and how often `wechat_send` ran. */
  readonly delivery: DeliveryView
}

/**
 * Compose a channel's status for the Settings route.
 * @param parts - the channel's account link, reply window, outbox, its limit, and its delivery.
 * @returns the status; it holds times, counts, and codes, never a token or a message text.
 */
export function channelStatus(parts: ChannelStatusParts): ChannelStatus {
  const activity = parts.window.activity()
  const rows = parts.outbox.rows()
  return {
    channel: {
      ...parts.link.status(),
      lastInboundAt: activity?.ownerAt ?? null,
      lastOutboundAt: activity?.sentAt ?? null,
      lastOutboundKind: activity?.sent ?? null,
    },
    window: parts.window.status(),
    outbox: { count: rows.length, limit: parts.outboxLimit, oldestAt: rows[0]?.queuedAt ?? null },
    delivery: parts.delivery,
  }
}
