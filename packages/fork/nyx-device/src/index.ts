/**
 * Device links for remote computer use. A desktop companion opens `nyx/attach`, says who it is, declares the Sessions
 * it serves, and carries native CUA connections for the Agents of those Sessions: each connection's request lines go
 * down the stream, its reply lines come back up, and the device pipes them into the official native helper. The CUA
 * provider of the `nyx` preset (`@deepseek-ai/dsh-nyx-device/cua`) opens those connections through
 * {@link NyxDeviceHub.openChannel}. A link that drops ends every connection it carried; nothing is queued or replayed
 * into a later link.
 * @module @deepseek-ai/dsh-nyx-device
 */

import type { Context } from '@deepseek-ai/cordis'
import { NativeError, type NativeChannel, type NativeClientConfig } from '@deepseek-ai/dsh-cua/native-client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { Remote, RemoteError, TypertRemoteService, type RemoteStream, type RemoteUplinkWindow } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import { lineBudget } from './budget.ts'
import { DeviceLink } from './link.ts'
import { DownlinkQueue } from './queue.ts'
import type { NyxChannelAgent, NyxDeviceInfo, NyxDeviceView, NyxDownlink, NyxUplink, NyxWindowTarget } from './types.ts'
import { parseUplink } from './wire.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    nyxDevices: NyxDeviceHub
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The device broke the link protocol: a first item other than `hello`, or an invalid item. */
    'nyx/protocol': { readonly reason: string }
    /** A newer link of the same device replaced this one. */
    'nyx/replaced': { readonly deviceId: string }
    /** No uplink item arrived within the deadline. */
    'nyx/heartbeat-timeout': { readonly deadlineMs: number }
  }
}

/** Link timing and flow control. */
export interface Config {
  /** How often the device sends `heartbeat`, in milliseconds. */
  heartbeatMs: number
  /** Silence after which the Host drops a link, in milliseconds. */
  deadlineMs: number
  /** Longest `line` of one uplink `channel-data` item in UTF-8 bytes; the stream's uplink capacity can lower it. */
  maxLineBytes: number
  /** Uplink `channel-data` items the device may have unacknowledged. */
  window: number
}

/** Deepest subagent chain walked to find a bound ancestor. */
const MAX_CHAIN = 32

/**
 * The Session chain an Agent can be served through: its own Session, then each parent of a subagent.
 * @param agents - the live Agents.
 * @param agent - the Agent.
 * @returns Session ids from the Agent upward.
 */
function sessionChain(agents: Pick<Context['agents'], 'get'>, agent: NyxChannelAgent): SessionId[] {
  const chain: SessionId[] = [agent.id]
  let current: NyxChannelAgent | undefined = agent
  while (current !== undefined && chain.length < MAX_CHAIN) {
    const header = current.session.header
    if (header.origin !== 'subagent' || header.parentSession === undefined) break
    chain.push(header.parentSession)
    current = agents.get(header.parentSession)
  }
  return chain
}

/** The device link hub: `nyx/attach`, `nyx/devices`, and the channel factory the `nyx` preset's CUA provider uses. */
export class NyxDeviceHub extends TypertRemoteService {
  static inject = ['agents']

  /** Loader validation of {@link Config}. */
  static Config: z<Partial<Config>, Config> = z.object({
    heartbeatMs: z.natural().min(1000).default(10_000).description('How often the device sends a heartbeat (ms).'),
    deadlineMs: z.natural().min(2000).default(30_000).description('Silence after which a link is dropped (ms).'),
    maxLineBytes: z.natural().min(1024).default(65_536).description('Longest line piece of one uplink item (UTF-8 bytes); the stream capacity can lower it.'),
    window: z.natural().min(1).max(64).default(4).description('Uplink line items a device may have unacknowledged.'),
  })

  private readonly links = new Map<string, DeviceLink>()

  /**
   * @param ctx - Host with the Agent registry.
   * @param config - validated link settings.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'nyxDevices', { namespace: 'nyx' })
    ctx.effect(() => () => {
      for (const link of this.links.values()) link.end(new NativeError('DEVICE_OFFLINE', 'The device hub stopped'))
      this.links.clear()
    }, 'nyx-device.links')
  }

  /**
   * Hold one device link for as long as the stream lives. The first uplink item must be `hello`; the Host answers
   * `welcome` with the link's generation, timing, and flow-control window. A second link of the same device id replaces
   * this one, which then ends with `nyx/replaced`; silence longer than `deadlineMs` ends it with
   * `nyx/heartbeat-timeout`, and an invalid item with `nyx/protocol`.
   * @param signal - stream cancellation: the device's cancel or a closed socket.
   * @returns the downlink: `welcome`, heartbeat answers, acknowledgements, and channel requests.
   */
  @Remote({ mode: 'stream' })
  attach(signal: AbortSignal): RemoteStream<NyxDownlink, NyxUplink> {
    const invocation = this.ctx.invocation
    if (invocation === undefined) {
      throw /* plain-error: a programming error, since the Gateway always opens attach with an invocation */ new Error('nyx attach requires a Remote invocation')
    }
    return this.serve(invocation.uplink(), signal, invocation.uplinkWindow)
  }

  /**
   * The online devices with their bound Sessions and published windows.
   * @returns one row per device link.
   */
  @Remote('devices')
  devices(): NyxDeviceView[] {
    return [...this.links.values()].map(link => link.view())
  }

  /**
   * The device that serves an Agent, as {@link openChannel} would pick it, with the windows bound for its Session.
   * @param agent - the Agent.
   * @returns the device and its windows, or undefined when no connected device serves the Agent.
   */
  boundWindows(agent: NyxChannelAgent): { device: NyxDeviceInfo; windows: readonly NyxWindowTarget[] } | undefined {
    const served = this.serving(agent)
    return served && { device: served.link.device, windows: served.link.windowsFor(served.sessionId) }
  }

  private serving(agent: NyxChannelAgent): { link: DeviceLink; sessionId: SessionId } | undefined {
    const newest = [...this.links.values()].sort((a, b) => b.attachedAt - a.attachedAt)
    for (const sessionId of sessionChain(this.ctx.agents, agent)) {
      const link = newest.find(candidate => candidate.serves(sessionId))
      if (link !== undefined) return { link, sessionId }
    }
    return undefined
  }

  /**
   * Open a native connection for an Agent on the device that serves its Session, or the nearest ancestor Session of a
   * subagent. Fails at once, queueing nothing, when no device can take it.
   * @param agent - the Agent whose tool call opens the connection; undefined outside a tool call.
   * @param config - native bounds.
   * @returns the connection.
   * @throws NativeError `DEVICE_OFFLINE` when no device is connected, `DEVICE_NOT_BOUND` when none serves the Session.
   */
  openChannel(agent: NyxChannelAgent | undefined, config: NativeClientConfig): NativeChannel {
    if (this.links.size === 0) {
      throw new NativeError('DEVICE_OFFLINE', 'No Nyx device is connected; ask the owner to open Nyx on their Mac')
    }
    if (agent === undefined) {
      throw new NativeError('DEVICE_NOT_BOUND', 'Remote computer use runs only inside an Agent tool call')
    }
    const served = this.serving(agent)
    if (served !== undefined) return served.link.open(served.sessionId, agent.id, config)
    throw new NativeError('DEVICE_NOT_BOUND', 'No connected Nyx device serves this Session; ask the owner to bind it in Nyx')
  }

  private async *serve(uplink: AsyncIterable<unknown>, signal: AbortSignal,
    capacity: RemoteUplinkWindow | undefined): AsyncGenerator<NyxDownlink> {
    const downlink = new DownlinkQueue()
    const iterator = uplink[Symbol.asyncIterator]()
    const state: { link?: DeviceLink } = {}
    const pump = this.pump(iterator, downlink, state, capacity)
    try {
      yield* downlink.drain(signal)
    } finally {
      downlink.end()
      await iterator.return?.()
      await pump
      const link = state.link
      if (link !== undefined) this.drop(link, 'DEVICE_LINK_LOST', 'The device link ended; acquire fresh application handles')
    }
  }

  private async pump(iterator: AsyncIterator<unknown>, downlink: DownlinkQueue, state: { link?: DeviceLink },
    capacity: RemoteUplinkWindow | undefined): Promise<void> {
    const { deadlineMs } = this.config
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        this.ctx.logger.warn(`nyx: ${state.link === undefined ? 'a device' : `device ${state.link.device.id}`} sent nothing for ${deadlineMs}ms; dropping the link`)
        downlink.fail(new RemoteError('nyx/heartbeat-timeout', `No uplink item within ${deadlineMs}ms`, { deadlineMs }))
      }, deadlineMs)
    }
    try {
      arm()
      for (;;) {
        const next = await iterator.next()
        if (next.done === true || downlink.closed) break
        arm()
        const parsed = parseUplink(next.value)
        if (!parsed.ok) {
          this.ctx.logger.warn(`nyx: invalid uplink item: ${parsed.reason}`)
          downlink.fail(new RemoteError('nyx/protocol', `Invalid uplink item: ${parsed.reason}`, { reason: parsed.reason }))
          break
        }
        const frame = parsed.frame
        const link = state.link
        if (link === undefined) {
          if (frame.type !== 'hello') {
            downlink.fail(new RemoteError('nyx/protocol', `The first uplink item must be hello, not ${frame.type}`, { reason: `first item ${frame.type}` }))
            break
          }
          state.link = this.admit(frame, downlink, capacity)
          continue
        }
        if (frame.type === 'hello') {
          downlink.fail(new RemoteError('nyx/protocol', 'hello may be sent only once per link', { reason: 'second hello' }))
          break
        }
        link.handle(frame)
      }
    } catch (error) {
      // The Gateway ends the uplink with an error when the device breaks the carrier's limits.
      this.ctx.logger.warn(`nyx: uplink failed: ${String(error)}`)
      downlink.fail(error)
    } finally {
      clearTimeout(timer)
      downlink.end()
    }
  }

  private admit(hello: Extract<NyxUplink, { type: 'hello' }>, downlink: DownlinkQueue, capacity: RemoteUplinkWindow | undefined): DeviceLink {
    const log = (level: 'info' | 'debug' | 'warn', message: string): void => { this.ctx.logger[level](`nyx: ${message}`) }
    const link = new DeviceLink(hello.device, hello.capabilities, downlink, log)
    const previous = this.links.get(hello.device.id)
    if (previous !== undefined) {
      this.ctx.logger.info(`nyx: device ${hello.device.id} attached again; generation ${previous.generation} is replaced`)
      this.drop(previous, 'DEVICE_LINK_REPLACED', 'The device reconnected; acquire fresh application handles')
      previous.detach(new RemoteError('nyx/replaced', 'A newer link of this device replaced this one', { deviceId: hello.device.id }))
    }
    this.links.set(hello.device.id, link)
    const { heartbeatMs, deadlineMs, window } = this.config
    downlink.push({ type: 'welcome', generation: link.generation, heartbeatMs, deadlineMs, maxLineBytes: lineBudget(this.config, capacity), window })
    this.ctx.logger.info(`nyx: device ${hello.device.id} (${hello.device.name}, ${hello.device.os}, app ${hello.device.app}) attached as generation ${link.generation}`)
    return link
  }

  private drop(link: DeviceLink, code: string, message: string): void {
    if (this.links.get(link.device.id) === link) this.links.delete(link.device.id)
    if (link.closed) return
    link.end(new NativeError(code, message))
    this.ctx.logger.info(`nyx: device ${link.device.id} generation ${link.generation} ended (${code})`)
  }
}

export default NyxDeviceHub
