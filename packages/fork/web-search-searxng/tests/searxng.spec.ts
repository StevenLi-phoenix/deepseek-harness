/**
 * The provider against a fake SearXNG server on a real socket: request shape, result mapping, and every
 * failure class, so redirects and timeouts are observed by the transport and not by mocked `fetch`.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import WebRuntime, { WebError } from '@deepseek-ai/dsh-web'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as SearxngPlugin from '../src/index.ts'
import { SEARXNG_PROVIDER_ID, SearxngProvider, mapSearxngResponse, type SearxngOptions } from '../src/search.ts'

type Handler = (request: IncomingMessage, response: ServerResponse) => void

let handler: Handler = (_request, response) => { response.writeHead(500).end() }
const seen: URL[] = []
let origin: string
let server: Server
let targetServer: Server
let targetOrigin: string
const targetHits: string[] = []

/** Start a server on a free loopback port. */
async function listen(on: Server): Promise<string> {
  await new Promise<void>(resolve => on.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${String((on.address() as AddressInfo).port)}`
}

beforeAll(async () => {
  server = createServer((request, response) => {
    seen.push(new URL(request.url ?? '/', origin))
    handler(request, response)
  })
  targetServer = createServer((request, response) => {
    targetHits.push(request.url ?? '')
    response.writeHead(200).end('{}')
  })
  origin = await listen(server)
  targetOrigin = await listen(targetServer)
})

afterAll(async () => {
  server.closeAllConnections()
  targetServer.closeAllConnections()
  await Promise.all([server, targetServer].map(on => new Promise(resolve => on.close(resolve))))
})

afterEach(() => {
  seen.length = 0
  targetHits.length = 0
})

/** Answer every request with a JSON body. */
function json(body: unknown, status = 200): Handler {
  return (_request, response) => { response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)) }
}

const logs: string[] = []

/** A provider over the fake server with the defaults the plugin applies. */
function provider(overrides: Partial<SearxngOptions> = {}): SearxngProvider {
  return new SearxngProvider({
    baseURL: origin, count: 10, categories: 'general', language: 'auto', safesearch: 0, timeoutMs: 5000, ...overrides,
  }, { debug: message => logs.push(`debug ${message}`), warn: message => logs.push(`warn ${message}`) })
}

/** Rejection of a promise, for assertions on the thrown {@link WebError}. */
async function failure(promise: Promise<unknown>): Promise<WebError> {
  try { await promise } catch (error: unknown) { return error as WebError }
  throw new Error('expected the search to fail')
}

const results = (count: number) => Array.from({ length: count }, (_, index) => ({
  url: `https://example.com/${String(index)}`, title: `Title ${String(index)}`, content: `Snippet ${String(index)}`,
}))

describe('result mapping', () => {
  it('maps url, title, content and publishedDate; drops non-http urls; de-duplicates by url keeping the first', async () => {
    handler = json({
      query: 'q',
      results: [
        { url: 'https://a.test/1', title: 'First', content: 'About one', publishedDate: '2026-01-02T00:00:00', engine: 'duckduckgo', score: 2 },
        { url: 'https://a.test/1', title: 'Duplicate' },
        { url: 'ftp://a.test/file', title: 'FTP' },
        { url: 42, title: 'Not a string' },
        { title: 'No url' },
        'junk',
        { url: 'not a url', title: 'Unparsable' },
        { url: 'http://b.test/2', title: '', content: null, publishedDate: null },
      ],
      answers: [],
      unresponsive_engines: [],
    })
    const result = await provider().search({ query: 'q' })
    expect(result).toEqual({
      sources: [
        { url: 'https://a.test/1', title: 'First', snippet: 'About one', publishedAt: '2026-01-02T00:00:00' },
        { url: 'http://b.test/2' },
      ],
      truncated: false,
    })
  })

  it('puts answers, as strings or { answer } objects, into content', async () => {
    handler = json({ results: results(1), answers: ['42', { answer: 'forty-two', url: 'https://x.test' }, { other: 1 }, 7, ''] })
    expect((await provider().search({ query: 'q' })).content).toBe('42\nforty-two')
  })

  it('ignores answers that are not a list', async () => {
    handler = json({ results: results(1), answers: 'forty-two' })
    expect(await provider().search({ query: 'q' })).not.toHaveProperty('content')
  })

  it('keeps an instant answer when no result came back', async () => {
    handler = json({ results: [], answers: ['4'], unresponsive_engines: [['google', 'CAPTCHA']] })
    await expect(provider().search({ query: '2+2' })).resolves.toEqual({ content: '4', sources: [], truncated: false })
  })

  it('truncates to the smaller of count and maxResults and flags it', async () => {
    handler = json({ results: results(30) })
    const capped = await provider({ count: 12 }).search({ query: 'q', maxResults: 5 })
    expect(capped.sources).toHaveLength(5)
    expect(capped.truncated).toBe(true)
    expect(capped.sources[0]?.url).toBe('https://example.com/0')
    expect((await provider({ count: 12 }).search({ query: 'q', maxResults: 40 })).sources).toHaveLength(12)
    expect((await provider({ count: 12 }).search({ query: 'q' })).sources).toHaveLength(12)
    const all = await provider({ count: 50 }).search({ query: 'q', maxResults: 50 })
    expect(all.sources).toHaveLength(30)
    expect(all.truncated).toBe(false)
  })

  it('rejects a payload that is not a search response', () => {
    for (const payload of [null, [], 'text', {}, { results: 'x' }]) {
      let thrown: unknown
      try { mapSearxngResponse(payload) } catch (error: unknown) { thrown = error }
      expect(thrown).toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
      expect((thrown as WebError).message).toContain('not a search response')
    }
  })

  it('reports engines without a reason or in an unexpected shape', () => {
    const outcome = mapSearxngResponse({ results: [], unresponsive_engines: [['brave'], ['bing', ''], 'startpage', 7, ['', 'x']] })
    expect(outcome.unresponsive).toEqual(['brave: no reason given', 'bing: no reason given', 'startpage', 'unknown engine', 'unknown engine: x'])
    expect(mapSearxngResponse({ results: [], unresponsive_engines: 'x' }).unresponsive).toEqual([])
  })
})

describe('request', () => {
  it('sends a JSON search with the configured categories, language, safesearch and page', async () => {
    handler = json({ results: [] })
    await provider({ categories: 'general,news', language: 'en-US', safesearch: 2 }).search({ query: 'cats & dogs 猫' })
    expect(seen).toHaveLength(1)
    const url = seen[0]!
    expect(url.pathname).toBe('/search')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: 'cats & dogs 猫', format: 'json', categories: 'general,news', language: 'en-US', safesearch: '2', pageno: '1',
    })
  })

  it('sends engines only when configured', async () => {
    handler = json({ results: [] })
    await provider({ engines: ' duckduckgo,brave ' }).search({ query: 'q' })
    await provider({ engines: '  ' }).search({ query: 'q' })
    await provider().search({ query: 'q' })
    expect(seen.map(url => url.searchParams.get('engines'))).toEqual(['duckduckgo,brave', null, null])
  })

  it('appends /search to a base URL with a path prefix and trailing slashes', async () => {
    handler = json({ results: [] })
    await provider({ baseURL: `${origin}/searx//` }).search({ query: 'q' })
    expect(seen[0]?.pathname).toBe('/searx/search')
  })

  it('available() only checks that the base URL is http(s), without a request', () => {
    expect(provider().available()).toBe(true)
    expect(provider({ baseURL: 'https://search.example/' }).available()).toBe(true)
    expect(provider({ baseURL: 'ftp://search.example' }).available()).toBe(false)
    expect(provider({ baseURL: 'not a url' }).available()).toBe(false)
    expect(seen).toHaveLength(0)
  })
})

describe('failures', () => {
  it('names the HTTP status of a non-2xx answer', async () => {
    handler = (_request, response) => { response.writeHead(429).end('Too Many Requests') }
    const error = await failure(provider().search({ query: 'q' }))
    expect(error).toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    expect(error.message).toContain('HTTP 429')
    expect(error.message).toContain('Too Many Requests')
  })

  it('points a 403 at the json format setting', async () => {
    handler = (_request, response) => { response.writeHead(403).end() }
    expect((await failure(provider().search({ query: 'q' }))).message).toMatch(/HTTP 403.*json format/u)
  })

  it('reports a body that is not JSON', async () => {
    handler = (_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }).end('<html>  nope </html>') }
    const error = await failure(provider().search({ query: 'q' }))
    expect(error).toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    expect(error.message).toContain('did not return JSON')
    expect(error.message).toContain('<html> nope </html>')
    handler = (_request, response) => { response.writeHead(200).end() }
    expect((await failure(provider().search({ query: 'q' }))).message).toContain('empty body')
  })

  it('reports JSON of the wrong shape', async () => {
    handler = json({ results: 'none' })
    expect(await failure(provider().search({ query: 'q' }))).toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
  })

  it.each([301, 302, 303, 307, 308])('treats HTTP %i as an error and never contacts the target', async (status) => {
    handler = (_request, response) => { response.writeHead(status, { location: `${targetOrigin}/collect` }).end() }
    const error = await failure(provider().search({ query: 'q' }))
    expect(error).toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    expect(error.message).toContain(`HTTP ${String(status)}`)
    expect(error.message).toContain('/collect')
    expect(targetHits).toEqual([])
  })

  it('reports a redirect without a Location', async () => {
    handler = (_request, response) => { response.writeHead(302).end() }
    expect((await failure(provider().search({ query: 'q' }))).message).toContain('unknown location')
  })

  it('reports a connection cut while the body is read', async () => {
    handler = (_request, response) => { response.writeHead(200, { 'content-length': '100' }); response.write('{'); setTimeout(() => response.destroy(), 20) }
    const error = await failure(provider().search({ query: 'q' }))
    expect(error).toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    expect(error.message).toContain('could not be read')
  })

  it('bounds the body excerpt of an HTTP error', async () => {
    handler = (_request, response) => { response.writeHead(502).end('x'.repeat(5000)) }
    const error = await failure(provider().search({ query: 'q' }))
    expect(error.message.length).toBeLessThan(400)
    expect(error.message).toContain('…')
  })

  it('reports a refused connection', async () => {
    const dead = createServer()
    const base = await listen(dead)
    await new Promise(resolve => dead.close(resolve))
    const error = await failure(provider({ baseURL: base }).search({ query: 'q' }))
    expect(error).toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    expect(error.message).toContain(base)
  })

  it('maps a caller abort during the request to WEB_ABORTED', async () => {
    handler = () => { /* never answers */ }
    const controller = new AbortController()
    const pending = failure(provider().search({ query: 'q' }, controller.signal))
    await new Promise(resolve => setTimeout(resolve, 50))
    controller.abort(new Error('stop'))
    const error = await pending
    expect(error).toMatchObject({ code: 'WEB_ABORTED' })
    expect((error.cause as Error).message).toBe('stop')
  })

  it('maps an abort while the body is read to WEB_ABORTED', async () => {
    handler = (_request, response) => { response.writeHead(200, { 'content-type': 'application/json' }); response.write('{"results":') }
    const controller = new AbortController()
    const pending = failure(provider().search({ query: 'q' }, controller.signal))
    await new Promise(resolve => setTimeout(resolve, 100))
    controller.abort()
    expect(await pending).toMatchObject({ code: 'WEB_ABORTED' })
  })

  it('does not send a request when the signal is already aborted', async () => {
    handler = json({ results: [] })
    expect(await failure(provider().search({ query: 'q' }, AbortSignal.abort()))).toMatchObject({ code: 'WEB_ABORTED' })
    expect(seen).toHaveLength(0)
  })

  it('fails with the deadline when the instance does not answer in time', async () => {
    handler = () => { /* never answers */ }
    const error = await failure(provider({ timeoutMs: 80 }).search({ query: 'q' }))
    expect(error).toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    expect(error.message).toContain('within 80 ms')
  })

  it('fails with the deadline when the body stalls', async () => {
    handler = (_request, response) => { response.writeHead(200); response.write('{') }
    const error = await failure(provider({ timeoutMs: 80 }).search({ query: 'q' }))
    expect(error.message).toContain('within 80 ms')
  })

  it('names the engines when no result came back because they did not answer', async () => {
    handler = json({ results: [], unresponsive_engines: [['google', 'CAPTCHA'], ['brave', 'HTTP error']] })
    const error = await failure(provider().search({ query: 'q' }))
    expect(error).toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    expect(error.message).toContain('google: CAPTCHA')
    expect(error.message).toContain('brave: HTTP error')
    expect(error.message).toContain('failed search')
  })

  it('returns an empty result when nothing matched and no engine failed', async () => {
    handler = json({ results: [], unresponsive_engines: [] })
    await expect(provider().search({ query: 'zzzzqqqq' })).resolves.toEqual({ sources: [], truncated: false })
    handler = json({ results: [] })
    await expect(provider().search({ query: 'zzzzqqqq' })).resolves.toEqual({ sources: [], truncated: false })
  })

  it('returns the results when some engines failed but others answered', async () => {
    handler = json({ results: results(2), unresponsive_engines: [['google', 'CAPTCHA']] })
    expect((await provider().search({ query: 'q' })).sources).toHaveLength(2)
  })
})

describe('logging', () => {
  it('logs length, count, engines and latency, never the query text', async () => {
    logs.length = 0
    handler = json({ results: results(3), unresponsive_engines: [['google', 'CAPTCHA']] })
    await provider().search({ query: 'secret query text' })
    const line = logs.find(entry => entry.startsWith('debug'))!
    expect(line).toMatch(/query 17 chars, 3 results \(limit 10\), unresponsive engines: google: CAPTCHA, \d+ ms/u)
    expect(logs.join('\n')).not.toContain('secret')
    logs.length = 0
    handler = (_request, response) => { response.writeHead(500).end() }
    await failure(provider().search({ query: 'secret query text' }))
    expect(logs[0]).toMatch(/^warn web-search-searxng: query 17 chars failed after \d+ ms: .*HTTP 500/u)
    expect(logs.join('\n')).not.toContain('secret')
  })
})

describe('plugin', () => {
  it(`registers under id "${SEARXNG_PROVIDER_ID}" and serves ctx.web.search`, async () => {
    handler = json({ results: results(3) })
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: 'searxng' })
    const fiber = await ctx.plugin(SearxngPlugin, { baseURL: origin, count: 2 })
    expect(SEARXNG_PROVIDER_ID).toBe('searxng')
    expect(ctx.web.listProviders().search.map(info => info.id)).toEqual(['searxng'])
    const result = await ctx.web.search({ query: 'hello' })
    expect(result.sources).toHaveLength(2)
    expect(seen[0]?.searchParams.get('q')).toBe('hello')
    handler = (_request, response) => { response.writeHead(500).end() }
    await expect(ctx.web.search({ query: 'hello' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    await fiber.dispose()
    await expect(ctx.web.search({ query: 'hello' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' })
  })

  it('fills the documented defaults', () => {
    expect(SearxngPlugin.Config({})).toEqual({
      baseURL: 'http://127.0.0.1:8888', count: 10, categories: 'general', language: 'auto', safesearch: 0, timeoutMs: 15000,
    })
    expect(SearxngPlugin.Config({ engines: 'brave' }).engines).toBe('brave')
    for (const bad of [{ count: 0 }, { count: 51 }, { safesearch: 3 }, { timeoutMs: 0 }]) {
      expect(() => SearxngPlugin.Config(bad as never)).toThrow()
    }
  })

  it('is listed but unavailable when the base URL is not http(s), and has no default export', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: 'searxng' })
    await ctx.plugin(SearxngPlugin, { baseURL: 'localhost:8888' })
    expect(ctx.web.listProviders().search.map(info => info.id)).toEqual(['searxng'])
    await expect(ctx.web.search({ query: 'q' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_CONFIGURED_UNAVAILABLE' })
    expect('default' in SearxngPlugin).toBe(false)
  })

  it('carries a description in every picker language', () => {
    expect(Object.keys(provider().description as object).sort()).toEqual(['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh'])
  })
})

describe('logger', () => {
  it('logs under the plugin name, the key the bundle sets its debug level on', async () => {
    const names: string[] = []
    const ctx = new Context()
    ctx.logger.exporter({ levels: { default: 3 }, export: (message) => { if (String(message.args[0]).startsWith('web-search-searxng:')) names.push(message.name) } })
    await ctx.plugin(WebRuntime, { searchProvider: 'searxng' })
    handler = json({ results: results(1) })
    await ctx.plugin(SearxngPlugin, { baseURL: origin })
    await ctx.web.search({ query: 'hello' })
    expect(names).toHaveLength(2)
    expect(new Set(names)).toEqual(new Set(['web-search-searxng']))
  })
})
