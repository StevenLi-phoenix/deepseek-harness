/** Flow-control arithmetic of a device link. */
import type { RemoteUplinkWindow } from '@deepseek-ai/dsh-typert-protocol'

/** Room for the envelope of one uplink item beyond its `line`. */
const FRAME_OVERHEAD = 1024

/**
 * The line budget that keeps `window` unacknowledged items, with every quote of a line escaped, inside the stream's
 * uplink capacity.
 * @param config - configured bounds.
 * @param config.maxLineBytes - configured longest line.
 * @param config.window - unacknowledged items a device may have.
 * @param capacity - the carrier's uplink capacity, when it has one.
 * @returns the longest `line` of one item, in UTF-8 bytes.
 */
export function lineBudget(config: { readonly maxLineBytes: number; readonly window: number },
  capacity: RemoteUplinkWindow | undefined): number {
  if (capacity === undefined) return config.maxLineBytes
  const perItem = Math.floor(capacity.maxBytes / (config.window + 2)) - capacity.frameOverheadBytes - FRAME_OVERHEAD
  return Math.max(1024, Math.min(config.maxLineBytes, Math.floor(perItem / 2)))
}
