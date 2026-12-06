/**
 * The QQ section's reading: the poll periods, the section's state type, and the check of the route's answer. The store,
 * the loader (one status request at a time, the last answer kept through failures, the "fresh code" action), and the
 * poller are `@deepseek-ai/dsh-settings-kit`'s.
 */

import type { ResourceState } from '@deepseek-ai/dsh-settings-kit/client'
import type { QqPanel } from '../view.ts'

export type { QqPanel, QqRefreshAnswer } from '../view.ts'

/** How often the open section refreshes while something needs attention: short, because a scan should show up within seconds. */
export const POLL_INTERVAL_MS = 3000
/** How often it refreshes while QQ is connected: nothing changes then, and every read reaches the account's host. */
export const CALM_POLL_INTERVAL_MS = 60_000

/**
 * What the section renders. `busy.code` is a fresh QR code asked for and pending; the `declined` notice is a request for
 * one that did not go through, cleared by the next request.
 */
export type QqState = ResourceState<QqPanel, 'declined'>

/**
 * Check a route answer's outer shape. The Host half of this package wrote the body, so its fields are this
 * package's own contract.
 * @param body - the parsed JSON body.
 * @returns the panel.
 */
export function parsePanel(body: unknown): QqPanel {
  const fields = typeof body === 'object' && body !== null ? body as Partial<Record<keyof QqPanel, unknown>> : {}
  if (typeof fields.at !== 'number' || typeof fields.connection !== 'object' || fields.connection === null
    || typeof fields.login !== 'object' || fields.login === null) {
    throw new Error('unexpected QQ answer')
  }
  return body as QqPanel
}
