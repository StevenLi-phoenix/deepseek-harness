/** The downlink of one link: items wait here until the Gateway reads them; the link ends it, plainly or with an error. */
import type { NyxDownlink } from './types.ts'

/** Single-consumer queue of downlink items. */
export class DownlinkQueue {
  private readonly items: NyxDownlink[] = []
  private finished = false
  private failure: { error: unknown } | undefined
  private wake: (() => void) | undefined

  /** Whether the link ended its downlink. */
  get closed(): boolean { return this.finished }

  /**
   * Queue one item; ignored once the queue has ended. A waiting acknowledgement absorbs the next one, so a burst of
   * uplink lines costs one `ack` item.
   * @param item - the item to send.
   */
  push(item: NyxDownlink): void {
    if (this.finished) return
    const last = this.items.at(-1)
    if (item.type === 'ack' && last?.type === 'ack') this.items[this.items.length - 1] = item
    else this.items.push(item)
    this.signal()
  }

  /** End the downlink after the queued items. Idempotent. */
  end(): void {
    if (this.finished) return
    this.finished = true
    this.signal()
  }

  /**
   * End the downlink with an error after the queued items; the Gateway sends it as the stream's error frame.
   * @param error - the reason the link ended.
   */
  fail(error: unknown): void {
    if (this.finished) return
    this.failure = { error }
    this.end()
  }

  /**
   * Read the items until the queue ends or `signal` aborts.
   * @param signal - the stream's cancellation.
   * @yields each queued item in order.
   * @returns the generator of queued items, which throws the failure after the items queued before it.
   */
  async *drain(signal: AbortSignal): AsyncGenerator<NyxDownlink> {
    const abort = (): void => { this.signal() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      while (!signal.aborted) {
        const item = this.items.shift()
        if (item !== undefined) {
          yield item
          continue
        }
        if (this.finished) {
          if (this.failure !== undefined) throw this.failure.error
          return
        }
        await new Promise<void>((resolve) => { this.wake = resolve })
      }
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  private signal(): void {
    const wake = this.wake
    this.wake = undefined
    wake?.()
  }
}
