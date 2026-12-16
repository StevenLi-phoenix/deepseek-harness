/** One Agent's native connection, carried over a device link instead of a local socket. */
import { PassThrough, Writable } from 'node:stream'
import { NativeError, type NativeChannel, type NativeClientConfig } from '@deepseek-ai/dsh-cua/native-client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { NyxDownlink, NyxNativeHelloConfig } from './types.ts'

/** What a channel needs from the link that carries it. */
export interface ChannelCarrier {
  /** Queue one downlink item of this link. */
  send(item: NyxDownlink): void
  /** Forget a finished channel. */
  release(channel: string): void
  /** Log one line about this channel. */
  log(level: 'info' | 'debug' | 'warn', message: string): void
}

type State = 'opening' | 'ready' | 'closing' | 'closed'

/**
 * The native hello configuration a device passes to its helper for one channel.
 * @param config - the CUA provider's native bounds.
 * @returns the fields the helper's protocol-1 hello accepts, with activity watches off.
 */
export function helloConfig(config: NativeClientConfig): NyxNativeHelloConfig {
  const { maxRequestBytes, maxResponseBytes, axTimeoutMs, textEventIntervalMs, maxClickHoldMs, screenshotTimeoutMs, timeoutMs,
    graceMs } = config
  return { maxRequestBytes, maxResponseBytes, axTimeoutMs, textEventIntervalMs, maxClickHoldMs, screenshotTimeoutMs, timeoutMs,
    graceMs, recentActivityWindowMs: 'off' }
}

/**
 * A {@link NativeChannel} whose request lines leave as downlink `channel-data` items and whose reply lines arrive as
 * uplink ones. Lines written before the device reports `channel-ready` wait for it; nothing outlives the channel's
 * link, so a new link never sees an older link's lines.
 */
export class RemoteNativeChannel implements NativeChannel {
  readonly stdin: Writable
  readonly stdout = new PassThrough()
  readonly done: Promise<void>
  private state: State = 'opening'
  private readonly finished = Promise.withResolvers<void>()
  private readonly waiting: string[] = []
  private pending = ''
  private partial = ''
  private partialBytes = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  /**
   * @param id - channel identity on its link.
   * @param carrier - the link that carries it.
   * @param config - native bounds: connection deadline, cleanup grace, and response size.
   */
  constructor(readonly id: string, private readonly carrier: ChannelCarrier, private readonly config: NativeClientConfig) {
    this.stdin = new Writable({
      decodeStrings: false,
      write: (chunk: Buffer | string, _encoding, callback) => {
        if (this.state === 'closing' || this.state === 'closed') {
          callback(new NativeError('NATIVE_CLOSED', 'Native connection is closing'))
          return
        }
        this.accept(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
        callback()
      },
      final: (callback) => { this.close(); callback() },
    })
    // Consumers attach after construction; a failure still settles `done`.
    this.stdin.on('error', () => {})
    this.stdout.on('error', () => {})
    this.done = this.finished.promise
    this.timer = setTimeout(() => {
      this.fail(new NativeError('NATIVE_CONNECT_TIMEOUT', `The device did not open the native connection within ${config.connectTimeoutMs}ms`))
    }, config.connectTimeoutMs)
  }

  /**
   * Announce the channel to the device.
   * @param sessionId - the Session the device serves.
   * @param agentSessionId - the Session of the Agent using the channel.
   */
  open(sessionId: SessionId, agentSessionId: SessionId): void {
    this.carrier.send({ type: 'channel-open', channel: this.id, sessionId, agentSessionId, config: helloConfig(this.config) })
  }

  /** The device connected its helper: send the lines that waited. */
  ready(): void {
    if (this.state !== 'opening') return
    clearTimeout(this.timer)
    this.state = 'ready'
    for (const line of this.waiting.splice(0)) this.carrier.send({ type: 'channel-data', channel: this.id, line })
    this.carrier.log('debug', `channel ${this.id} ready`)
  }

  /**
   * One reply line, or a piece of one, from the device.
   * @param line - the text, without its newline.
   * @param more - true for every piece but a line's last.
   */
  receive(line: string, more: boolean): void {
    if (this.state === 'closing' || this.state === 'closed') return
    if (this.state === 'opening') {
      this.fail(new NativeError('NATIVE_PROTOCOL', 'The device sent native data before the connection was ready'))
      return
    }
    this.partialBytes += Buffer.byteLength(line)
    if (this.partialBytes > this.config.maxResponseBytes) {
      this.fail(new NativeError('NATIVE_RESPONSE_LIMIT', 'Helper response exceeded the configured byte limit'))
      return
    }
    this.partial += line
    if (more) return
    const whole = this.partial
    this.partial = ''
    this.partialBytes = 0
    this.stdout.write(`${whole}\n`)
  }

  /**
   * The device closed the native connection.
   * @param reason - the device's reason, if it gave one.
   */
  closedByDevice(reason: string | undefined): void {
    if (this.state === 'closing') {
      this.finish()
      return
    }
    if (this.state === 'closed') return
    this.carrier.log('info', `channel ${this.id} closed by the device${reason === undefined ? '' : `: ${reason}`}`)
    this.fail(new NativeError('DEVICE_CHANNEL_CLOSED', reason ?? 'The device closed the native connection; acquire fresh application handles'), false)
  }

  /**
   * The link that carries the channel ended: the Agent's handles are void, and nothing it sent is replayed.
   * @param error - why the link ended.
   */
  lost(error: NativeError): void {
    this.fail(error, false)
  }

  /** Close the connection; the device's `channel-closed` or the cleanup grace ends it. */
  close(): void {
    if (this.state === 'closing' || this.state === 'closed') return
    clearTimeout(this.timer)
    this.state = 'closing'
    this.waiting.length = 0
    this.carrier.send({ type: 'channel-close', channel: this.id })
    this.timer = setTimeout(() => {
      this.carrier.log('warn', `channel ${this.id}: the device did not confirm the close within ${this.config.graceMs}ms`)
      this.finish()
    }, this.config.graceMs)
  }

  waitForClose(): Promise<void> { return this.finished.promise }

  private accept(chunk: string): void {
    this.pending += chunk
    let newline = this.pending.indexOf('\n')
    while (newline >= 0) {
      const line = this.pending.slice(0, newline)
      this.pending = this.pending.slice(newline + 1)
      if (this.state === 'ready') this.carrier.send({ type: 'channel-data', channel: this.id, line })
      else this.waiting.push(line)
      newline = this.pending.indexOf('\n')
    }
  }

  /**
   * End the channel with an error the native client reads from stdout.
   * @param error - the failure.
   * @param notify - whether to tell the device to close its side.
   */
  private fail(error: NativeError, notify = true): void {
    if (this.state === 'closed') return
    if (notify && this.state !== 'closing') this.carrier.send({ type: 'channel-close', channel: this.id })
    this.stdout.destroy(error)
    this.finish()
  }

  /** Settle the channel; every caller checks first that it is not closed yet. */
  private finish(): void {
    this.state = 'closed'
    clearTimeout(this.timer)
    this.waiting.length = 0
    this.carrier.release(this.id)
    if (!this.stdout.destroyed) this.stdout.end()
    this.stdin.destroy()
    // After the stdout error or end reaches the native client, so it reports this channel's own failure.
    setImmediate(() => { this.finished.resolve() })
  }
}
