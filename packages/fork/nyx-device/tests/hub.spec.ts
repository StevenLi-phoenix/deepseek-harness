/** Device links: handshake, bindings, channels, heartbeats, replacement, and no replay across generations. */
import { NativeClient, NativeError } from '@deepseek-ai/dsh-cua/native-client'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RemoteNativeChannel } from '../src/channel.ts'
import { lineBudget } from '../src/budget.ts'
import { DownlinkQueue } from '../src/queue.ts'
import { attach, attachDevice, bind, collect, fakeAgent, hello, mountHub, NATIVE } from './helpers.ts'

const disposals: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.useRealTimers()
  for (const dispose of disposals.splice(0).toReversed()) await dispose()
})

async function setup(...args: Parameters<typeof mountHub>) {
  const mounted = await mountHub(...args)
  disposals.push(() => mounted.ctx.fiber.dispose())
  return mounted
}

const owner = { subprocess: { spawn: () => { throw new Error('no subprocess on a remote channel') } } }

describe('the link handshake', () => {
  it('answers hello with a fresh generation and the link rules, and lists the device', async () => {
    const { ctx, hub } = await setup()
    const device = await attachDevice(ctx)
    const { generation, ...rules } = device.welcome.type === 'welcome' ? device.welcome : { generation: '' }
    expect(generation).toMatch(/^g-/)
    expect(rules).toEqual({ type: 'welcome', heartbeatMs: 10_000, deadlineMs: 30_000, maxLineBytes: 65_536, window: 4 })
    await bind(device, 's-1')
    const window = { deviceId: 'mac-1', bundleId: 'com.apple.TextEdit', appName: 'TextEdit', pid: 42, pidStartedAt: 1.5,
      windowId: '7', title: 'Notes', bounds: { x: 0, y: 0, width: 640, height: 480 }, scale: 2, availability: 'available' as const }
    device.send({ type: 'targets', targets: [{ ...window, sessionId: 's-1' }, { ...window, windowId: '8', sessionId: 's-2' },
      { ...window, windowId: '9', bundleId: '', appName: 'Preview' }] })
    device.send({ type: 'heartbeat', seq: 1 })
    expect(await device.next()).toEqual({ type: 'heartbeat', seq: 1 })
    expect(hub.devices()).toEqual([expect.objectContaining({
      device: hello().device, capabilities: hello().capabilities, generation: device.welcome.type === 'welcome' && device.welcome.generation,
      sessionIds: ['s-1'], channels: 0, targets: [expect.objectContaining({ windowId: '7', title: 'Notes', appName: 'TextEdit' }),
        expect.objectContaining({ windowId: '8' }), expect.objectContaining({ windowId: '9' })],
    })])
    // A Session sees the windows bound for it and the unassigned ones; a Session no device serves sees none.
    expect(hub.boundWindows(fakeAgent('s-1'))?.windows.map(target => target.windowId)).toEqual(['7', '9'])
    expect(hub.boundWindows(fakeAgent('s-1'))?.device).toEqual(hello().device)
    expect(hub.boundWindows(fakeAgent('s-3'))).toBeUndefined()
    device.end()
    expect(await device.ending()).toBeUndefined()
    expect(hub.devices()).toEqual([])
  })

  it.each([
    [{ type: 'heartbeat', seq: 1 }, 'The first uplink item must be hello, not heartbeat'],
    [{ type: 'hello', protocol: 2 }, 'Invalid uplink item: protocol'],
    ['not an object', 'Invalid uplink item: item'],
  ])('ends the link with nyx/protocol when the first item is %j', async (item, message) => {
    const { ctx } = await setup()
    const device = attach(ctx)
    device.send(item)
    const error = await device.ending()
    expect(error).toBeInstanceOf(RemoteError)
    expect(error).toMatchObject({ code: 'nyx/protocol' })
    expect((error as Error).message).toContain(message)
  })

  it('refuses a second hello and an invalid item after the handshake', async () => {
    const { ctx, hub } = await setup()
    const first = await attachDevice(ctx)
    first.send(hello())
    expect(await first.ending()).toMatchObject({ code: 'nyx/protocol', details: { reason: 'second hello' } })
    const second = await attachDevice(ctx, 'mac-2')
    second.send({ type: 'channel-data', channel: 'c-1' })
    expect(await second.ending()).toMatchObject({ code: 'nyx/protocol', details: { reason: 'line: Invalid input: expected string, received undefined' } })
    expect(hub.devices()).toEqual([])
  })

  it('ends with the carrier\'s error when the uplink fails, and when the device cancels', async () => {
    const { ctx, hub } = await setup()
    const failing = await attachDevice(ctx)
    const failure = new Error('uplink overflow')
    failing.error(failure)
    expect(await failing.ending()).toBe(failure)
    const cancelled = await attachDevice(ctx)
    cancelled.abort()
    expect(await cancelled.ending()).toBeUndefined()
    expect(hub.devices()).toEqual([])
  })

  it('needs a Remote invocation', async () => {
    const { hub } = await setup()
    expect(() => hub.attach(new AbortController().signal)).toThrow('nyx attach requires a Remote invocation')
  })

  it('fits the line budget to the stream\'s uplink capacity', async () => {
    expect(lineBudget({ maxLineBytes: 65_536, window: 4 }, undefined)).toBe(65_536)
    expect(lineBudget({ maxLineBytes: 65_536, window: 4 }, { maxBytes: 262_144, frameOverheadBytes: 64 })).toBe(21_301)
    expect(lineBudget({ maxLineBytes: 8192, window: 4 }, { maxBytes: 262_144, frameOverheadBytes: 64 })).toBe(8192)
    expect(lineBudget({ maxLineBytes: 65_536, window: 4 }, { maxBytes: 4096, frameOverheadBytes: 64 })).toBe(1024)
    const { ctx } = await setup()
    const device = await attachDevice(ctx, 'mac-1', { maxBytes: 262_144, frameOverheadBytes: 64 })
    expect(device.welcome).toMatchObject({ maxLineBytes: 21_301 })
  })
})

describe('heartbeats', () => {
  it('drops a link that stays silent past the deadline, before and after hello', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { ctx, hub } = await setup({ deadlineMs: 2000 })
    const silent = attach(ctx)
    const silentEnding = silent.ending()
    await vi.advanceTimersByTimeAsync(2000)
    expect(await silentEnding).toMatchObject({ code: 'nyx/heartbeat-timeout', details: { deadlineMs: 2000 } })

    const device = await attachDevice(ctx)
    await vi.advanceTimersByTimeAsync(1500)
    device.send({ type: 'heartbeat', seq: 1 })
    expect(await device.next()).toEqual({ type: 'heartbeat', seq: 1 })
    await vi.advanceTimersByTimeAsync(1500)
    expect(hub.devices()).toHaveLength(1)
    const ending = device.ending()
    await vi.advanceTimersByTimeAsync(500)
    expect(await ending).toMatchObject({ code: 'nyx/heartbeat-timeout' })
    expect(hub.devices()).toEqual([])
  })
})

describe('channels', () => {
  it('fails at once with DEVICE_OFFLINE or DEVICE_NOT_BOUND, queueing nothing', async () => {
    const { ctx, hub } = await setup()
    expect(() => hub.openChannel(fakeAgent('s-1'), NATIVE)).toThrow(expect.objectContaining({ code: 'DEVICE_OFFLINE' }))
    const device = await attachDevice(ctx)
    expect(() => hub.openChannel(fakeAgent('s-1'), NATIVE)).toThrow(expect.objectContaining({ code: 'DEVICE_NOT_BOUND' }))
    await bind(device, 's-1')
    device.send({ type: 'heartbeat', seq: 1 })
    await device.next()
    expect(() => hub.openChannel(undefined, NATIVE)).toThrow(expect.objectContaining({ code: 'DEVICE_NOT_BOUND' }))
    expect(() => hub.openChannel(fakeAgent('s-2'), NATIVE)).toThrow(NativeError)
    device.send({ type: 'heartbeat', seq: 2 })
    expect(await device.next()).toEqual({ type: 'heartbeat', seq: 2 })
  })

  it('serves a subagent through the nearest bound ancestor and names both Sessions', async () => {
    const root = fakeAgent('s-root')
    const child = fakeAgent('s-child', 's-root')
    const grandchild = fakeAgent('s-grandchild', 's-child')
    const orphan = fakeAgent('s-orphan', 's-gone')
    const { ctx, hub } = await setup({}, [root, child, grandchild, orphan])
    const device = await attachDevice(ctx)
    await bind(device, 's-root')
    const channel = hub.openChannel(grandchild, NATIVE)
    expect(await device.next()).toMatchObject({ type: 'channel-open', sessionId: 's-root', agentSessionId: 's-grandchild' })
    expect(() => hub.openChannel(orphan, NATIVE)).toThrow(expect.objectContaining({ code: 'DEVICE_NOT_BOUND' }))
    channel.close()
  })

  it('picks the newest device when two serve the Session', async () => {
    const { ctx, hub } = await setup()
    const older = await attachDevice(ctx, 'mac-old')
    await bind(older, 's-1')
    older.send({ type: 'heartbeat', seq: 1 })
    await older.next()
    await new Promise(resolve => setTimeout(resolve, 5))
    const newer = await attachDevice(ctx, 'mac-new')
    await bind(newer, 's-1')
    newer.send({ type: 'heartbeat', seq: 1 })
    await newer.next()
    hub.openChannel(fakeAgent('s-1'), NATIVE).close()
    expect(await newer.next()).toMatchObject({ type: 'channel-open' })
  })

  it('relays request lines after channel-ready, reply lines and their pieces back, and acknowledges each uplink line', async () => {
    const { ctx, hub } = await setup()
    const device = await attachDevice(ctx)
    await bind(device, 's-1')
    const channel = hub.openChannel(fakeAgent('s-1'), NATIVE)
    const open = await device.next()
    const id = open.type === 'channel-open' ? open.channel : ''
    expect(id).toMatch(/^c-/)
    expect(open).toEqual({ type: 'channel-open', channel: id, sessionId: 's-1', agentSessionId: 's-1', config: {
      maxRequestBytes: NATIVE.maxRequestBytes, maxResponseBytes: NATIVE.maxResponseBytes, axTimeoutMs: 3000, textEventIntervalMs: 0.25,
      maxClickHoldMs: 5000, screenshotTimeoutMs: 5000, timeoutMs: 30_000, graceMs: 3000, recentActivityWindowMs: 'off' } })
    const out = collect(channel.stdout)
    // Written before the device is ready, a request waits; a line split across writes is sent whole.
    channel.stdin.write('{"id":"1","method":"getCap')
    channel.stdin.write(Buffer.from('abilities","params":{}}\n{"type":"cancel","id":"1"}\n'))
    device.send({ type: 'channel-ready', channel: id })
    device.send({ type: 'channel-ready', channel: id })
    expect(await device.next()).toEqual({ type: 'channel-data', channel: id, line: '{"id":"1","method":"getCapabilities","params":{}}' })
    expect(await device.next()).toEqual({ type: 'channel-data', channel: id, line: '{"type":"cancel","id":"1"}' })
    device.send({ type: 'channel-data', channel: id, line: '{"id":"1",', more: true })
    device.send({ type: 'channel-data', channel: id, line: '"result":{}}' })
    expect(await device.ack(2)).toEqual([])
    // Lines for a channel the link does not know are counted and dropped.
    device.send({ type: 'channel-data', channel: 'c-unknown', line: '{}' })
    device.send({ type: 'channel-ready', channel: 'c-unknown' })
    device.send({ type: 'channel-closed', channel: 'c-unknown' })
    expect(await device.ack(3)).toEqual([])
    channel.stdin.write('{"id":"2","method":"listApps","params":{}}\n')
    expect(await device.next()).toEqual({ type: 'channel-data', channel: id, line: '{"id":"2","method":"listApps","params":{}}' })
    expect(hub.devices()[0]?.channels).toBe(1)
    channel.close()
    channel.close()
    expect(await device.next()).toEqual({ type: 'channel-close', channel: id })
    // After close the channel takes no writes, and late reply lines are dropped.
    const refused = await new Promise<unknown>((resolve) => { channel.stdin.write('x\n', resolve) })
    expect(refused).toMatchObject({ code: 'NATIVE_CLOSED' })
    device.send({ type: 'channel-data', channel: id, line: '{"late":true}' })
    device.send({ type: 'channel-closed', channel: id })
    await channel.waitForClose()
    await channel.done
    expect(await out.ended).toBeUndefined()
    expect(out.text()).toBe('{"id":"1","result":{}}\n')
    expect(hub.devices()[0]?.channels).toBe(0)
    // A closed channel ignores a late link loss and a repeated device close.
    const remote = channel as RemoteNativeChannel
    remote.lost(new NativeError('DEVICE_LINK_LOST', 'late'))
    remote.closedByDevice(undefined)
  })

  it('ends a channel the device closes, with its reason for the native client', async () => {
    const { ctx, hub } = await setup()
    const device = await attachDevice(ctx)
    await bind(device, 's-1')
    const channel = hub.openChannel(fakeAgent('s-1'), NATIVE)
    const open = await device.next()
    const id = open.type === 'channel-open' ? open.channel : ''
    const out = collect(channel.stdout)
    device.send({ type: 'channel-ready', channel: id })
    device.send({ type: 'channel-closed', channel: id, reason: 'WINDOW_SCOPE_SUSPENDED: the owner pressed Stop' })
    expect(await out.ended).toMatchObject({ code: 'DEVICE_CHANNEL_CLOSED', message: 'DEVICE_CHANNEL_CLOSED: WINDOW_SCOPE_SUSPENDED: the owner pressed Stop' })
    await channel.done
    const second = hub.openChannel(fakeAgent('s-1'), NATIVE)
    const reopened = await device.next()
    const other = reopened.type === 'channel-open' ? reopened.channel : ''
    const secondOut = collect(second.stdout)
    device.send({ type: 'channel-closed', channel: other })
    const ended = await secondOut.ended
    expect(ended).toMatchObject({ code: 'DEVICE_CHANNEL_CLOSED' })
    expect((ended as Error).message).toContain('acquire fresh application handles')
    // A Host close that the device never confirms ends after the cleanup grace.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const third = hub.openChannel(fakeAgent('s-1'), NATIVE)
    third.stdin.end()
    await vi.advanceTimersByTimeAsync(NATIVE.graceMs)
    await third.waitForClose()
  })

  it('fails a channel whose device never readies it, sends data too early, or exceeds the response limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { ctx, hub } = await setup()
    const device = await attachDevice(ctx)
    await bind(device, 's-1')
    const slow = hub.openChannel(fakeAgent('s-1'), NATIVE)
    const slowOut = collect(slow.stdout)
    const slowOpen = await device.next()
    await vi.advanceTimersByTimeAsync(NATIVE.connectTimeoutMs)
    expect(await slowOut.ended).toMatchObject({ code: 'NATIVE_CONNECT_TIMEOUT' })
    expect(await device.next()).toEqual({ type: 'channel-close', channel: slowOpen.type === 'channel-open' && slowOpen.channel })

    const early = hub.openChannel(fakeAgent('s-1'), NATIVE)
    const earlyOut = collect(early.stdout)
    const earlyOpen = await device.next()
    const earlyId = earlyOpen.type === 'channel-open' ? earlyOpen.channel : ''
    device.send({ type: 'channel-data', channel: earlyId, line: '{}' })
    expect(await earlyOut.ended).toMatchObject({ code: 'NATIVE_PROTOCOL' })
    expect(await device.next()).toEqual({ type: 'channel-close', channel: earlyId })

    const big = hub.openChannel(fakeAgent('s-1'), NATIVE)
    const bigOut = collect(big.stdout)
    const bigOpen = await device.next()
    const bigId = bigOpen.type === 'channel-open' ? bigOpen.channel : ''
    device.send({ type: 'channel-ready', channel: bigId })
    device.send({ type: 'channel-data', channel: bigId, line: 'x'.repeat(NATIVE.maxResponseBytes), more: true })
    device.send({ type: 'channel-data', channel: bigId, line: 'x' })
    expect(await bigOut.ended).toMatchObject({ code: 'NATIVE_RESPONSE_LIMIT' })
  })

  it('carries the official native client: a request and its reply, and a native refusal', async () => {
    const { ctx, hub } = await setup()
    const device = await attachDevice(ctx)
    await bind(device, 's-1')
    const client = new NativeClient(owner, NATIVE, (_owner, native) => hub.openChannel(fakeAgent('s-1'), native))
    const open = await device.next()
    const id = open.type === 'channel-open' ? open.channel : ''
    device.send({ type: 'channel-ready', channel: id })
    const reply = client.request('getCapabilities', {}, new AbortController().signal)
    const request = await device.next()
    expect(request).toMatchObject({ type: 'channel-data', channel: id })
    const sent = JSON.parse(request.type === 'channel-data' ? request.line : '{}') as { id: string; method: string }
    expect(sent).toMatchObject({ method: 'getCapabilities', params: {} })
    device.send({ type: 'channel-data', channel: id, line: JSON.stringify({ id: sent.id, result: { accessibility: true } }) })
    await expect(reply).resolves.toEqual({ accessibility: true })
    const refused = client.request('getState', {}, new AbortController().signal)
    const next = await device.next()
    const ask = next.type === 'channel-data' ? JSON.parse(next.line) as { id: string } : { id: '' }
    device.send({ type: 'channel-data', channel: id, line: JSON.stringify({ id: ask.id, error: { code: 'WINDOW_REQUIRED', message: 'Pass windowId' } }) })
    await expect(refused).rejects.toMatchObject({ code: 'WINDOW_REQUIRED' })
    const disposed = client.dispose()
    expect(await device.next()).toEqual({ type: 'channel-close', channel: id })
    device.send({ type: 'channel-closed', channel: id })
    await disposed
  })
})

describe('link generations', () => {
  it('replaces an older link of the same device, ending its channels, and replays nothing into the new one', async () => {
    const { ctx, hub } = await setup()
    const first = await attachDevice(ctx)
    await bind(first, 's-1')
    const client = new NativeClient(owner, NATIVE, (_owner, native) => hub.openChannel(fakeAgent('s-1'), native))
    const open = await first.next()
    const oldId = open.type === 'channel-open' ? open.channel : ''
    first.send({ type: 'channel-ready', channel: oldId })
    const pending = client.request('listApps', {}, new AbortController().signal)
    expect(await first.next()).toMatchObject({ type: 'channel-data', channel: oldId })

    const second = await attachDevice(ctx)
    expect(second.welcome).not.toEqual(first.welcome)
    expect(await first.ending()).toMatchObject({ code: 'nyx/replaced', details: { deviceId: 'mac-1' } })
    await expect(pending).rejects.toMatchObject({ code: 'DEVICE_LINK_REPLACED' })
    expect(client.disposed).toBe(true)
    // A late reply for the old generation's channel reaches nothing.
    second.send({ type: 'channel-data', channel: oldId, line: '{"id":"x","result":[]}' })
    expect(await second.ack(1)).toEqual([])
    // The new link starts unbound: the device declares its Sessions again before any channel opens.
    expect(() => hub.openChannel(fakeAgent('s-1'), NATIVE)).toThrow(expect.objectContaining({ code: 'DEVICE_NOT_BOUND' }))
    await bind(second, 's-1')
    const fresh = new NativeClient(owner, NATIVE, (_owner, native) => hub.openChannel(fakeAgent('s-1'), native))
    const reopened = await second.next()
    expect(reopened).toMatchObject({ type: 'channel-open', sessionId: 's-1' })
    const newId = reopened.type === 'channel-open' ? reopened.channel : ''
    expect(newId).not.toBe(oldId)
    second.send({ type: 'channel-ready', channel: newId })
    const listed = fresh.request('listApps', {}, new AbortController().signal)
    const request = await second.next()
    // The only request on the new link is the new one; the old generation's line never comes back.
    expect(request).toMatchObject({ type: 'channel-data', channel: newId })
    const ask = request.type === 'channel-data' ? JSON.parse(request.line) as { id: string; method: string } : { id: '', method: '' }
    expect(ask.method).toBe('listApps')
    second.send({ type: 'channel-data', channel: newId, line: JSON.stringify({ id: ask.id, result: [] }) })
    await expect(listed).resolves.toEqual([])
    expect(hub.devices()).toEqual([expect.objectContaining({ generation: second.welcome.type === 'welcome' && second.welcome.generation })])
    void fresh.dispose()
  })

  it('ends every channel when the link drops, and when the hub stops', async () => {
    const { ctx, hub } = await setup()
    const device = await attachDevice(ctx)
    await bind(device, 's-1')
    const channel = hub.openChannel(fakeAgent('s-1'), NATIVE)
    const out = collect(channel.stdout)
    await device.next()
    device.end()
    expect(await device.ending()).toBeUndefined()
    expect(await out.ended).toMatchObject({ code: 'DEVICE_LINK_LOST' })

    const again = await attachDevice(ctx)
    await bind(again, 's-1')
    const last = hub.openChannel(fakeAgent('s-1'), NATIVE)
    const lastOut = collect(last.stdout)
    await again.next()
    await ctx.fiber.dispose()
    expect(await lastOut.ended).toMatchObject({ code: 'DEVICE_OFFLINE' })
  })

  it('opens no channel on a link that already ended', async () => {
    const { ctx, hub } = await setup()
    const device = await attachDevice(ctx)
    await bind(device, 's-1')
    device.send({ type: 'heartbeat', seq: 1 })
    await device.next()
    const [view] = hub.devices()
    expect(view?.generation).toBeDefined()
    const links = Reflect.get(hub, 'links') as Map<string, { end: (error: NativeError) => void; open: (...args: unknown[]) => unknown }>
    const link = links.get('mac-1')!
    link.end(new NativeError('DEVICE_LINK_LOST', 'gone'))
    link.end(new NativeError('DEVICE_LINK_LOST', 'twice'))
    expect(() => link.open('s-1', 's-1', NATIVE)).toThrow(expect.objectContaining({ code: 'DEVICE_OFFLINE' }))
    device.end()
    expect(await device.ending()).toBeUndefined()
  })
})

describe('the downlink queue', () => {
  it('folds waiting acknowledgements into the newest and drops items after it ended', async () => {
    const queue = new DownlinkQueue()
    queue.push({ type: 'ack', count: 1 })
    queue.push({ type: 'ack', count: 2 })
    queue.push({ type: 'heartbeat', seq: 3 })
    queue.push({ type: 'ack', count: 4 })
    queue.end()
    queue.push({ type: 'ack', count: 5 })
    queue.fail(new Error('after the end'))
    const items = []
    for await (const item of queue.drain(new AbortController().signal)) items.push(item)
    expect(items).toEqual([{ type: 'ack', count: 2 }, { type: 'heartbeat', seq: 3 }, { type: 'ack', count: 4 }])
  })
})
