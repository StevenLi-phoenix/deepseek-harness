/**
 * The Wake-on-LAN packet a paused digest helper is sent, with the UDP socket replaced so every outcome of the send can
 * be reached: an invalid MAC, an error on the socket, a failed send, and a send that uses the default address and port.
 */
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeSocket extends EventEmitter {
  bind: (ready: () => void) => void
  setBroadcast: (on: boolean) => void
  send: (packet: Buffer, port: number, address: string, done: (error: Error | null) => void) => void
  close: () => void
}

const sockets: FakeSocket[] = []
let sendError: Error | null = null

vi.mock('node:dgram', () => ({
  createSocket: () => {
    const socket = Object.assign(new EventEmitter(), {
      bind: (ready: () => void) => { queueMicrotask(ready) },
      setBroadcast: vi.fn(),
      send: vi.fn((_packet: Buffer, _port: number, _address: string, done: (error: Error | null) => void) => { done(sendError) }),
      close: vi.fn(),
    }) as FakeSocket
    sockets.push(socket)
    return socket
  },
}))

const { PageDigest } = await import('../src/digest.ts')

const CALL = { url: 'https://a.test/', prompt: 'rows', page: 'row', from: 0, total: 3 }
const down = vi.fn<typeof fetch>().mockRejectedValue(new Error('connect refused'))
const lines: string[] = []
const log = {
  info: (format: string, ...args: unknown[]) => { lines.push(`info ${format} ${args.map(String).join(' ')}`) },
  warn: (format: string, ...args: unknown[]) => { lines.push(`warn ${format} ${args.map(String).join(' ')}`) },
}

/** Fail one call so the helper pauses and wakes. */
async function failOnce(wakeOnLan: { mac: string; broadcast?: string; port?: number }): Promise<void> {
  const digest = new PageDigest({ baseURL: 'http://helper.test/v1', model: 'm', wakeOnLan }, () => undefined, log, () => 1_000, down)
  await digest.digest(CALL, new AbortController().signal)
  await new Promise(resolve => setTimeout(resolve, 0))
}

beforeEach(() => {
  sockets.length = 0
  lines.length = 0
  sendError = null
})

describe('Wake-on-LAN of a paused helper', () => {
  it('sends the packet to the default broadcast address and port, then closes the socket', async () => {
    await failOnce({ mac: 'd8:43:ae:a3:0b:1f' })
    expect(sockets).toHaveLength(1)
    expect(sockets[0]!.send).toHaveBeenCalledWith(expect.any(Buffer), 9, '255.255.255.255', expect.any(Function))
    expect(sockets[0]!.close).toHaveBeenCalledTimes(1)
    expect(lines).toContain('info tool-web: web_fetch digest sent a wake packet to %s 255.255.255.255')
  })

  it('sends it to the configured broadcast address and port', async () => {
    await failOnce({ mac: 'd8-43-ae-a3-0b-1f', broadcast: '10.0.0.255', port: 7 })
    expect(sockets[0]!.send).toHaveBeenCalledWith(expect.any(Buffer), 7, '10.0.0.255', expect.any(Function))
    expect(lines).toContain('info tool-web: web_fetch digest sent a wake packet to %s 10.0.0.255')
  })

  it('logs a send that fails and still closes the socket', async () => {
    sendError = new Error('network unreachable')
    await failOnce({ mac: 'd8:43:ae:a3:0b:1f' })
    expect(lines).toContain('warn tool-web: web_fetch digest wake failed: %s network unreachable')
    expect(sockets[0]!.close).toHaveBeenCalledTimes(1)
  })

  it('logs an error on the socket and closes it', async () => {
    await failOnce({ mac: 'd8:43:ae:a3:0b:1f' })
    sockets[0]!.emit('error', new Error('bind failed'))
    expect(lines).toContain('warn tool-web: web_fetch digest wake failed: %s bind failed')
    expect(sockets[0]!.close).toHaveBeenCalledTimes(2)
  })

  it('skips the packet and says why when the MAC is not six hex octets', async () => {
    await failOnce({ mac: 'not-a-mac' })
    expect(sockets).toHaveLength(0)
    expect(lines).toContain('warn tool-web: web_fetch digest wake skipped: %s invalid MAC address not-a-mac')
  })
})
