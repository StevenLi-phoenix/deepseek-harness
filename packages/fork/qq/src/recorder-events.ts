/** The recorder's notices to the server's event stream: the listeners, and the per-group message events merged over a short window. */

import type { RecorderEvent } from './protocol.ts'
import { cursorOf } from './refs.ts'
import { errorText, type RecorderLogger } from './recorder-env.ts'

/** Per-group `messages` events are merged over this window. */
const EVENT_COALESCE_MS = 500

/** The event stream's source. */
export class RecorderEvents {
  private readonly listeners = new Set<(event: RecorderEvent) => void>()
  private readonly pending = new Map<string, { count: number; last: number }>()
  private timer: NodeJS.Timeout | undefined

  /** @param logger - receives a debug line when a listener throws. */
  constructor(private readonly logger: RecorderLogger) {}

  /**
   * Listen to the recorder's notices.
   * @param listener - called with each event.
   * @returns the unsubscribe function.
   */
  subscribe(listener: (event: RecorderEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Send an event to every listener; a throwing listener is logged and skipped.
   * @param event - the notice.
   */
  emit(event: RecorderEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error: unknown) {
        this.logger.debug(`qq-recorder: an event listener threw: ${errorText(error)}`)
      }
    }
  }

  /**
   * Note a recorded message; the group's `messages` event goes out once per merge window.
   * @param groupId - the group the message belongs to.
   * @param rowId - its row id, which becomes the event's last cursor.
   */
  noteMessage(groupId: string, rowId: number): void {
    const entry = this.pending.get(groupId) ?? { count: 0, last: 0 }
    entry.count += 1
    entry.last = rowId
    this.pending.set(groupId, entry)
    if (this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      for (const [id, pending] of this.pending) this.emit({ type: 'messages', groupId: id, count: pending.count, lastCursor: cursorOf(pending.last) })
      this.pending.clear()
    }, EVENT_COALESCE_MS)
    this.timer.unref()
  }

  /** Drop the merge window's timer; what is pending is not sent. */
  stopTimer(): void {
    clearTimeout(this.timer)
  }

  /** Forget every listener. */
  clear(): void {
    this.listeners.clear()
  }
}
