/**
 * Wire types of the `nyx` Remote namespace: the device link a desktop companion opens with `nyx/attach`, and the
 * device list `nyx/devices` answers.
 * @module @deepseek-ai/dsh-nyx-device/types
 */

import type { SessionId } from '@deepseek-ai/dsh-session'

/** The device that opened a link: a stable id the device keeps across restarts, and display facts. */
export interface NyxDeviceInfo {
  /** Stable device identity, 1-128 characters; a second link with the same id replaces the first. */
  readonly id: string
  /** Display name, such as the computer's name. */
  readonly name: string
  /** Operating system and version, for display. */
  readonly os: string
  /** Version of the device application, for display. */
  readonly app: string
}

/** What the device can do. */
export interface NyxDeviceCapabilities {
  /** The native computer-use runtime the device pipes channels into; absent when it offers none. */
  readonly cua?: {
    readonly runtime: 'dsh-cua-native'
    readonly protocol: 1
  } | undefined
  /** Whether the device can record a bound window. */
  readonly record?: boolean | undefined
}

/** Whether a bound window can be observed and operated now. */
export type NyxWindowAvailability = 'available' | 'minimized' | 'hidden' | 'offscreen' | 'closed' | 'protected'

/** Window frame in the device's screen points. */
export interface NyxWindowBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** One window the owner bound on the device. */
export interface NyxWindowTarget {
  readonly deviceId: string
  /** Bundle identifier; empty when the device does not know it. */
  readonly bundleId: string
  /** The application's display name, such as `TextEdit`. */
  readonly appName: string
  readonly pid: number
  /** Process start time as the device reports it; with `pid` it names one process lifetime. */
  readonly pidStartedAt: number
  /** Native window number, as the CUA tool's `windowId` takes it. */
  readonly windowId: string
  readonly title: string
  readonly bounds: NyxWindowBounds
  /** Backing scale factor of the window's screen. */
  readonly scale: number
  readonly availability: NyxWindowAvailability
  /** The Session the owner bound the window for, when the binding names one. */
  readonly sessionId?: SessionId | undefined
}

/** First uplink item of every link: who the device is. Anything else first ends the link. */
export interface NyxHelloFrame {
  readonly type: 'hello'
  readonly protocol: 1
  readonly device: NyxDeviceInfo
  readonly capabilities: NyxDeviceCapabilities
}

/** The Sessions the device serves. Each frame replaces the previous set; an empty list unbinds the device. */
export interface NyxSessionsFrame {
  readonly type: 'sessions'
  readonly sessionIds: readonly SessionId[]
}

/** The device's bound windows. Each frame replaces the previous list. */
export interface NyxTargetsFrame {
  readonly type: 'targets'
  readonly targets: readonly NyxWindowTarget[]
}

/** Liveness, every `heartbeatMs`; the Host answers with the same `seq`. */
export interface NyxHeartbeatFrame {
  readonly type: 'heartbeat'
  readonly seq: number
}

/** The device connected the channel to its native helper and the helper answered `ready`. */
export interface NyxChannelReadyFrame {
  readonly type: 'channel-ready'
  readonly channel: string
}

/**
 * One native reply line, or a piece of one. A line longer than `welcome.maxLineBytes` UTF-8 bytes travels as pieces:
 * every piece but the last carries `more: true`, and the Host joins them in order. `line` never contains the newline
 * that ends the line on the native socket.
 */
export interface NyxChannelDataUplink {
  readonly type: 'channel-data'
  readonly channel: string
  readonly line: string
  readonly more?: boolean | undefined
}

/** The device closed the channel's native connection, or never opened it; `reason` says why. */
export interface NyxChannelClosedFrame {
  readonly type: 'channel-closed'
  readonly channel: string
  readonly reason?: string | undefined
}

/** Every item the device sends on a link. */
export type NyxUplink =
  | NyxHelloFrame
  | NyxSessionsFrame
  | NyxTargetsFrame
  | NyxHeartbeatFrame
  | NyxChannelReadyFrame
  | NyxChannelDataUplink
  | NyxChannelClosedFrame

/** The Host's answer to `hello`: the link generation and the rules of this link. */
export interface NyxWelcomeFrame {
  readonly type: 'welcome'
  /** Identity of this link; a reconnect gets a new one, and nothing of an older generation carries over. */
  readonly generation: string
  /** How often the device sends `heartbeat`. */
  readonly heartbeatMs: number
  /** Silence after which either side drops the link. */
  readonly deadlineMs: number
  /** Longest `line` of one uplink `channel-data` item, in UTF-8 bytes; longer lines travel as pieces. */
  readonly maxLineBytes: number
  /** Uplink `channel-data` items the device may send before the Host acknowledges them (`ack`). */
  readonly window: number
}

/** Answer to an uplink `heartbeat`. */
export interface NyxHeartbeatAck {
  readonly type: 'heartbeat'
  readonly seq: number
}

/** How many uplink `channel-data` items the Host has consumed on this link in all; it opens the device's window. */
export interface NyxAckFrame {
  readonly type: 'ack'
  readonly count: number
}

/** Configuration the device sends unchanged in the native helper's `hello`. */
export interface NyxNativeHelloConfig {
  readonly maxRequestBytes: number
  readonly maxResponseBytes: number
  readonly axTimeoutMs: number
  readonly textEventIntervalMs: number
  readonly maxClickHoldMs: number
  readonly screenshotTimeoutMs: number
  readonly timeoutMs: number
  readonly graceMs: number
  /** Window activity watches are off on remote channels. */
  readonly recentActivityWindowMs: 'off'
}

/** Open one native connection for an Agent. */
export interface NyxChannelOpenFrame {
  readonly type: 'channel-open'
  readonly channel: string
  /** The Session the device declared that this channel serves (the Agent's own, or the ancestor a subagent inherits). */
  readonly sessionId: SessionId
  /** The Session of the Agent that uses the channel. */
  readonly agentSessionId: SessionId
  readonly config: NyxNativeHelloConfig
}

/** One native request or control line, whole and without its newline. */
export interface NyxChannelDataDownlink {
  readonly type: 'channel-data'
  readonly channel: string
  readonly line: string
}

/** Close one native connection; the device answers `channel-closed`. */
export interface NyxChannelCloseFrame {
  readonly type: 'channel-close'
  readonly channel: string
}

/** Every item the Host sends on a link. */
export type NyxDownlink =
  | NyxWelcomeFrame
  | NyxHeartbeatAck
  | NyxAckFrame
  | NyxChannelOpenFrame
  | NyxChannelDataDownlink
  | NyxChannelCloseFrame

/** One online device as `nyx/devices` lists it. */
export interface NyxDeviceView {
  readonly device: NyxDeviceInfo
  readonly capabilities: NyxDeviceCapabilities
  readonly generation: string
  /** Unix epoch milliseconds of the link's `hello`. */
  readonly attachedAt: number
  /** Unix epoch milliseconds of the link's latest uplink item. */
  readonly lastSeenAt: number
  readonly sessionIds: readonly SessionId[]
  readonly targets: readonly NyxWindowTarget[]
  /** Native connections open on the link. */
  readonly channels: number
}

/** What the hub reads of an Agent to find the device serving it: its Session and, for a subagent, the parent Session. */
export interface NyxChannelAgent {
  /** The Agent's Session. */
  readonly id: SessionId
  /** The Session header. */
  readonly session: {
    readonly header: {
      /** `subagent` for a subagent Session. */
      readonly origin?: string
      /** A subagent's parent Session. */
      readonly parentSession?: SessionId
    }
  }
}
