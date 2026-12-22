import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { longFetch } from '../src/long-fetch.ts'

interface Seen { method: string | undefined; url: string | undefined; headers: IncomingHttpHeaders; body: string }

const servers: Server[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => { resolve() })
  })))
})

/** A real HTTP server on a free port that records each request before `answer` replies. */
async function serve(answer: (response: ServerResponse) => void): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => { body += chunk.toString() })
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, headers: request.headers, body })
      answer(response)
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen }
}

const never = new AbortController().signal

describe('longFetch', () => {
  it('sends the method, headers, and body on a connection of its own, not through fetch, and answers the whole body', async () => {
    const { url, seen } = await serve((response) => {
      response.writeHead(202, { 'content-type': 'application/json' })
      response.write('{"ok":')
      response.end('true}')
    })
    const answer = await longFetch(`${url}/v1/x?y=1`, { method: 'POST', headers: { authorization: 'Bearer t' }, body: '{"字":1}', signal: never })
    expect([answer.status, answer.headers.get('content-type'), await answer.json()]).toEqual([202, 'application/json', { ok: true }])
    expect(seen).toMatchObject([{ method: 'POST', url: '/v1/x?y=1', body: '{"字":1}', headers: { 'authorization': 'Bearer t', 'content-length': '9', 'connection': 'close' } }])
    // Node's fetch, which gives up after 300 s without response headers, always sends this header.
    expect(seen[0]!.headers).not.toHaveProperty('sec-fetch-mode')
    await fetch(url)
    expect(seen[1]!.headers).toHaveProperty('sec-fetch-mode')
  })

  it('answers an empty body, with no content type, without following a redirect', async () => {
    const { url, seen } = await serve((response) => { response.writeHead(302, { location: '/elsewhere' }).end() })
    const answer = await longFetch(url, { method: 'GET', headers: {}, signal: never })
    expect([answer.status, answer.headers.get('content-type'), await answer.text()]).toEqual([302, null, ''])
    expect(seen).toHaveLength(1)
  })

  it('waits until its signal aborts and sends nothing again', async () => {
    const { url, seen } = await serve(() => {})
    const caller = new AbortController()
    const pending = longFetch(url, { method: 'POST', headers: {}, body: '{}', signal: caller.signal })
    await vi.waitFor(() => { expect(seen).toHaveLength(1) })
    caller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(seen).toHaveLength(1)
  })

  it('rejects with the connection\'s error: refused, or cut in the middle of the answer', async () => {
    const { url } = await serve((response) => {
      response.writeHead(200, { 'content-length': '100' })
      response.write('half', () => { response.destroy() })
    })
    await expect(longFetch(url, { method: 'POST', headers: {}, signal: never })).rejects.toMatchObject({ code: 'ECONNRESET' })
    await expect(longFetch('http://127.0.0.1:1/', { method: 'GET', headers: {}, signal: never })).rejects.toMatchObject({ code: 'ECONNREFUSED' })
  })

  it('speaks TLS to an https address', async () => {
    const { url } = await serve(() => {})
    // A plain-HTTP server closes or garbles the handshake; an http request would have hung waiting for its answer.
    await expect(longFetch(url.replace('http:', 'https:'), { method: 'GET', headers: {}, signal: AbortSignal.timeout(5000) })).rejects.toMatchObject({ code: expect.stringMatching(/^(ERR_SSL_|ECONNRESET|EPROTO)/) as string })
  })

  it('uses the global fetch a test put in place', async () => {
    const stub = vi.fn(() => Promise.resolve(new Response('stub')))
    vi.stubGlobal('fetch', stub)
    expect(await (await longFetch('http://svc.test/', { method: 'GET', headers: {}, signal: never })).text()).toBe('stub')
    expect(stub).toHaveBeenCalledOnce()
  })
})
