/**
 * The system status section's reading: the poll period and the check of the route's answer. The store, the loader
 * (one request at a time, the last snapshot kept through failures), and the poller are `@deepseek-ai/dsh-settings-kit`'s.
 */

import type { SysmonSnapshot } from '../snapshot.ts'

export type { SysmonSnapshot } from '../snapshot.ts'

/** How often the open section refreshes. */
export const POLL_INTERVAL_MS = 5000

/**
 * Check a route answer's outer shape. The Host half of this package wrote the
 * body, so its fields are this package's own contract.
 * @param body - the parsed JSON body.
 * @returns the snapshot.
 */
export function parseSnapshot(body: unknown): SysmonSnapshot {
  const fields = typeof body === 'object' && body !== null ? body as Partial<Record<keyof SysmonSnapshot, unknown>> : {}
  const sources = typeof fields.sources === 'object' && fields.sources !== null ? fields.sources as { platform?: unknown } : {}
  if (typeof fields.sampledAt !== 'number' || typeof fields.uptime !== 'object' || typeof fields.cpu !== 'object'
    || typeof fields.memory !== 'object' || !Array.isArray(fields.temperature) || !Array.isArray(fields.disks)
    || (sources.platform !== 'macos' && sources.platform !== 'linux')) {
    throw new Error('unexpected system status answer')
  }
  return body as SysmonSnapshot
}
