/** A device driven by the test: an uplink the test pushes to and the downlink the hub answers on. */
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { NativeClientConfig } from '@deepseek-ai/dsh-cua/native-client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { PeerId, RemoteInvocation, RemoteUplinkWindow } from '@deepseek-ai/dsh-typert-protocol'
import NyxDeviceHub, { type Config, type NyxDownlink, type NyxHelloFrame } from '../src/index.ts'

/** A typed uplink whose return interrupts a pending read, matching the Gateway's invocation cleanup. */
export function inputChannel<T>() {
  let controller!: ReadableStreamDefaultController<T>
  const stream = new ReadableStream<T>({ start(value) { controller = value } })
  const reader = stream.getReader()
  const source: AsyncIterable<T> = {
    [Symbol.asyncIterator]: () => ({
      async next() {
        const result = await reader.read()
        return result.done ? { done: true, value: undefined } : { done: false, value: result.value }
      },
      async return() { await reader.cancel(); return { done: true, value: undefined } },
    }),
  }
  return {
    source,
    push: (value: T) => { controller.enqueue(value) },
    end: () => { controller.close() },
    error: (error: unknown) => { controller.error(error) },
  }
}

/** Native bounds as the CUA provider passes them. */
export const NATIVE: NativeClientConfig = {
  helperPath: 'nyx-device:remote', cwd: '/', timeoutMs: 30_000, connectTimeoutMs: 5000, screenshotTimeoutMs: 5000,
  axTimeoutMs: 3000, maxRequestBytes: 1024 * 1024, maxResponseBytes: 4096, graceMs: 3000, textEventIntervalMs: 0.25,
  maxClickHoldMs: 5000,
}

/** A minimal Agent: its Session id and, for a subagent, its parent. */
export function fakeAgent(id: string, parent?: string): Agent {
  const header = parent === undefined ? { origin: 'user' } : { origin: 'subagent', parentSession: parent }
  return { id: id as SessionId, session: { header } } as unknown as Agent
}

/** A hello item for a device id. */
export function hello(id = 'mac-1'): NyxHelloFrame {
  return { type: 'hello', protocol: 1, device: { id, name: 'MacBook Pro', os: 'macOS 27.2.1', app: '0.1.0' },
    capabilities: { cua: { runtime: 'dsh-cua-native', protocol: 1 }, record: true } }
}

/**
 * Mount the hub beside a stub Agent registry.
 * @param config - hub settings.
 * @param agents - Agents the registry knows.
 * @returns the root context and the hub.
 */
export async function mountHub(config: Partial<Config> = {}, agents: Agent[] = []) {
  const ctx = new Context()
  const byId = new Map(agents.map(agent => [agent.id, agent]))
  ctx.provide('agents', { get: (id: SessionId) => byId.get(id) } as never)
  await ctx.plugin(NyxDeviceHub, NyxDeviceHub.Config(config))
  return { ctx, hub: ctx.nyxDevices, register: (agent: Agent) => { byId.set(agent.id, agent) } }
}

/**
 * Open `nyx/attach` as the Gateway would.
 * @param ctx - the composition.
 * @param uplinkWindow - the carrier's uplink capacity.
 * @returns the test's side of the link.
 */
export function attach(ctx: Context, uplinkWindow?: RemoteUplinkWindow) {
  const input = inputChannel<unknown>()
  const abort = new AbortController()
  const signal = abort.signal
  const invocation: RemoteInvocation = {
    request: { namespace: 'nyx', method: 'attach', args: {} }, service: 'nyxDevices', signal,
    peer: { id: 'peer' as PeerId, ctx, principal: { kind: 'owner' }, interactions: 'none', signal, dispose: async () => {} },
    uplink: <In>() => input.source as AsyncIterable<In>,
    uplinkWindow,
  }
  const downlink = ctx.extend({ invocation }).nyxDevices.attach(signal)[Symbol.asyncIterator]()
  const acks: number[] = []
  return {
    send: (item: unknown) => { input.push(item) },
    end: () => { input.end() },
    error: (error: unknown) => { input.error(error) },
    abort: () => { abort.abort() },
    /** The next downlink item other than an acknowledgement; fails the test when the stream ended instead. */
    async next(): Promise<NyxDownlink> {
      for (;;) {
        const result = await downlink.next()
        if (result.done === true) throw new Error('downlink ended')
        if (result.value.type === 'ack') acks.push(result.value.count)
        else return result.value
      }
    },
    /** Acknowledged counts read so far, in order. */
    acks,
    /** Read until the Host acknowledged `count` uplink lines; returns the items read on the way. */
    async ack(count: number): Promise<NyxDownlink[]> {
      const seen: NyxDownlink[] = []
      while (acks.at(-1) !== count) {
        const result = await downlink.next()
        if (result.done === true) throw new Error('downlink ended')
        if (result.value.type === 'ack') acks.push(result.value.count)
        else seen.push(result.value)
      }
      return seen
    },
    /** How the downlink ends: undefined when plainly, else the error. */
    async ending(): Promise<unknown> {
      try {
        for (;;) if ((await downlink.next()).done === true) return undefined
      } catch (error) { return error }
    },
    close: () => downlink.return?.(),
  }
}

/** Attach a device and read its welcome. */
export async function attachDevice(ctx: Context, id = 'mac-1', uplinkWindow?: RemoteUplinkWindow) {
  const link = attach(ctx, uplinkWindow)
  link.send(hello(id))
  const welcome = await link.next()
  if (welcome.type !== 'welcome') throw new Error(`expected welcome, got ${welcome.type}`)
  return { ...link, welcome }
}

let syncSeq = 1000
/**
 * Declare the Sessions a device serves and wait until the hub applied them.
 * @param device - the attached device.
 * @param sessionIds - the Sessions.
 */
export async function bind(device: Awaited<ReturnType<typeof attachDevice>>, ...sessionIds: string[]): Promise<void> {
  device.send({ type: 'sessions', sessionIds })
  const seq = ++syncSeq
  device.send({ type: 'heartbeat', seq })
  const answer = await device.next()
  if (answer.type !== 'heartbeat' || answer.seq !== seq) throw new Error(`expected heartbeat ${seq}, got ${JSON.stringify(answer)}`)
}

/** Collect a readable's text until it ends or errors. */
export function collect(stream: NodeJS.ReadableStream): { text: () => string; ended: Promise<unknown> } {
  let text = ''
  stream.on('data', (chunk: Buffer | string) => { text += chunk.toString() })
  const ended = new Promise<unknown>((resolve) => {
    stream.on('end', () => { resolve(undefined) })
    stream.on('error', (error) => { resolve(error) })
  })
  return { text: () => text, ended }
}
