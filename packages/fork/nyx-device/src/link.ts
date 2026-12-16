/** One generation of a device link: its device, bindings, targets, open channels, and downlink. */
import { randomUUID } from 'node:crypto'
import { NativeError, type NativeClientConfig } from '@deepseek-ai/dsh-cua/native-client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { RemoteNativeChannel } from './channel.ts'
import type { DownlinkQueue } from './queue.ts'
import type { NyxDeviceCapabilities, NyxDeviceInfo, NyxDeviceView, NyxUplink, NyxWindowTarget } from './types.ts'

/** Logger shape the link writes to. */
export type LinkLog = (level: 'info' | 'debug' | 'warn', message: string) => void

/** A device link generation; the hub owns it from `hello` until the link ends. */
export class DeviceLink {
  /** This link's generation; a re-attach of the device gets a new one. */
  readonly generation = `g-${randomUUID()}`
  /** When the device's `hello` was accepted, in epoch milliseconds. */
  readonly attachedAt = Date.now()
  /** When the latest uplink item after `hello` arrived, in epoch milliseconds. */
  lastSeenAt = this.attachedAt
  private sessionIds: ReadonlySet<SessionId> = new Set()
  private targets: readonly NyxWindowTarget[] = []
  private readonly channels = new Map<string, RemoteNativeChannel>()
  private received = 0
  private ended = false

  /**
   * @param device - who the device is.
   * @param capabilities - what it offers.
   * @param downlink - the stream the link writes to.
   * @param log - the hub's logger.
   */
  constructor(readonly device: NyxDeviceInfo, readonly capabilities: NyxDeviceCapabilities,
    private readonly downlink: DownlinkQueue, private readonly log: LinkLog) {}

  /** Whether the link ended; an ended link opens no channel. */
  get closed(): boolean { return this.ended }

  /**
   * Whether the device declared that it serves a Session.
   * @param sessionId - the Session.
   * @returns true when the latest `sessions` item lists it.
   */
  serves(sessionId: SessionId): boolean { return this.sessionIds.has(sessionId) }

  /**
   * Apply one uplink item after `hello`.
   * @param frame - the validated item.
   */
  handle(frame: Exclude<NyxUplink, { type: 'hello' }>): void {
    this.lastSeenAt = Date.now()
    switch (frame.type) {
      case 'sessions':
        this.sessionIds = new Set(frame.sessionIds)
        this.log('info', `device ${this.device.id} serves ${frame.sessionIds.length} Session(s)`)
        return
      case 'targets':
        this.targets = frame.targets
        this.log('debug', `device ${this.device.id} published ${frame.targets.length} target(s)`)
        return
      case 'heartbeat':
        this.downlink.push({ type: 'heartbeat', seq: frame.seq })
        return
      case 'channel-ready':
        this.channels.get(frame.channel)?.ready()
        return
      case 'channel-data':
        this.received += 1
        this.channels.get(frame.channel)?.receive(frame.line, frame.more === true)
        this.downlink.push({ type: 'ack', count: this.received })
        return
      case 'channel-closed':
        this.channels.get(frame.channel)?.closedByDevice(frame.reason)
        return
    }
  }

  /**
   * Open a native connection on the device for an Agent.
   * @param sessionId - the Session the device serves.
   * @param agentSessionId - the Session of the Agent that uses the channel.
   * @param config - native bounds.
   * @returns the channel; its lines travel on this link only.
   */
  open(sessionId: SessionId, agentSessionId: SessionId, config: NativeClientConfig): RemoteNativeChannel {
    if (this.ended) throw new NativeError('DEVICE_OFFLINE', `Device ${this.device.name} is no longer connected`)
    const id = `c-${randomUUID()}`
    const channel = new RemoteNativeChannel(id, {
      // The queue drops items once the link's downlink ended.
      send: (item) => { this.downlink.push(item) },
      release: (key) => { this.channels.delete(key) },
      log: this.log,
    }, config)
    this.channels.set(id, channel)
    channel.open(sessionId, agentSessionId)
    this.log('info', `channel ${id} opened on device ${this.device.id} (generation ${this.generation}) for Session ${agentSessionId}`)
    return channel
  }

  /**
   * End the link: every channel of this generation fails with `error` and nothing it carried is replayed later.
   * @param error - why the link ended, as the Agents' native clients will read it.
   */
  end(error: NativeError): void {
    if (this.ended) return
    this.ended = true
    for (const channel of [...this.channels.values()]) channel.lost(error)
    this.channels.clear()
  }

  /**
   * End the link's downlink with an error, which the Gateway sends as the stream's error frame.
   * @param error - why the stream ends.
   */
  detach(error: unknown): void { this.downlink.fail(error) }

  /**
   * The windows this link offers a Session: those bound for it, or for no particular Session.
   * @param sessionId - the Session the link serves.
   * @returns the published windows the Session may use.
   */
  windowsFor(sessionId: SessionId): readonly NyxWindowTarget[] {
    return this.targets.filter(target => target.sessionId === undefined || target.sessionId === sessionId)
  }

  /**
   * Describe the link for `nyx/devices`.
   * @returns the link as `nyx/devices` lists it.
   */
  view(): NyxDeviceView {
    return {
      device: this.device, capabilities: this.capabilities, generation: this.generation, attachedAt: this.attachedAt,
      lastSeenAt: this.lastSeenAt, sessionIds: [...this.sessionIds], targets: this.targets, channels: this.channels.size,
    }
  }
}
