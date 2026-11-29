/**
 * `web_fetch` page digest: with `fetchDigest` configured and a `prompt`, the page's text goes to a helper model on an
 * OpenAI-compatible endpoint and only its answer returns; any failure returns the page text and pauses the helper.
 */
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createSocket } from 'node:dgram'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { createScope } from '@deepseek-ai/dsh-scope'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { SessionId } from '@deepseek-ai/dsh-session'
import WebRuntime from '@deepseek-ai/dsh-web'
import type { WebFetchProvider } from '@deepseek-ai/dsh-web'
import { DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import * as ToolWeb from '@deepseek-ai/dsh-tool-web'
import { DIGEST_SYSTEM_PROMPT, PageDigest, magicPacket } from '@deepseek-ai/dsh-tool-web'

const SELECTION: ModelSelection = { provider: 'test', model: 'test' }
const PAGE = '<h1>Careers</h1><ul><li><a href="https://jobs.example.test/1">SWE New Grad</a> NYC, posted 2026-11-20</li>'
  + '<li><a href="https://jobs.example.test/2">Data Intern</a> SF, posted 2026-11-25</li></ul>'

interface Seen {
  auth: string | undefined
  body: { model: string; max_tokens: number; temperature: number; messages: Array<{ role: string; content: string }> }
}
let helper: Server
let helperURL: string
let seen: Seen[]
let respond: (res: ServerResponse) => void

beforeEach(async () => {
  seen = []
  respond = (res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: '1. SWE New Grad — NYC — https://jobs.example.test/1 — 2026-11-20' } }] })) }
  helper = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      seen.push({ auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString()) as Seen['body'] })
      respond(res)
    })
  })
  await new Promise<void>(resolve => helper.listen(0, '127.0.0.1', resolve))
  helperURL = `http://127.0.0.1:${String((helper.address() as AddressInfo).port)}/v1`
})

afterEach(async () => {
  helper.closeAllConnections()
  await new Promise<void>(resolve => helper.close(() => { resolve() }))
})

function pageProvider(content = PAGE, kind: 'html' | 'text' = 'html'): WebFetchProvider {
  return { id: 'stub-fetch', available: () => true, fetch: (request: { url: string }) => Promise.resolve({ url: request.url, statusCode: 200, body: { kind, content }, truncated: false }) }
}

async function mount(config: ToolWeb.Config, provider = pageProvider()) {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot([{ source: 'process', values: { DIGEST_KEY: 'digest-key' } }]))
  await ctx.plugin(WebRuntime, { fetchProvider: 'stub-fetch' })
  ctx.web.registerFetchProvider(provider)
  const fiber = await ctx.plugin(ToolWeb, config)
  const agent = { id: brandString<SessionId>('digest'), session: { requestContext: () => undefined } } as Agent
  await ctx.plugin(Object.assign((inner: Context) => { createScope(inner, agent) }, { inject: ['tools'] }))
  let counter = 0
  const call = async (args: unknown): Promise<ToolExecutionResult & { text: string }> => {
    const toolSet = await ctx.tools.resolve({ agent, modelSelection: SELECTION, signal: new AbortController().signal })
    try {
      const out = await executeToolFixture(ctx, { signal: new AbortController().signal, callId: brandString<ToolCallId>(`call-${String(++counter)}`), name: 'web_fetch', arguments: args, agent, toolSet })
      return { ...out, text: out.content.map(block => block.type === 'text' ? block.text : '').join('') }
    } finally { toolSet.dispose() }
  }
  const schema = () => JSON.stringify(ctx.tools.definitions().find(tool => tool.name === 'web_fetch')?.parameters)
  return { fiber, call, schema }
}

describe('web_fetch page digest', () => {
  it('sends the page text and the prompt to the helper and returns only its answer, under the untrusted-content header', async () => {
    const { fiber, call, schema } = await mount({ fetchDigest: { baseURL: helperURL, model: 'qwen3-4b-digest', apiKeyEnv: 'DIGEST_KEY', maxOutputTokens: 300 } })
    expect(schema()).toContain('"prompt"')
    const out = await call({ url: 'https://jobs.example.test/', prompt: 'postings from the last 14 days with URL and date' })
    expect(out.isError).toBeFalsy()
    expect(seen).toHaveLength(1)
    expect(seen[0]!.auth).toBe('Bearer digest-key')
    expect(seen[0]!.body).toMatchObject({ model: 'qwen3-4b-digest', max_tokens: 300, temperature: 0 })
    expect(seen[0]!.body.messages[0]).toEqual({ role: 'system', content: DIGEST_SYSTEM_PROMPT })
    const user = seen[0]!.body.messages[1]!.content
    expect(user).toContain('Request: postings from the last 14 days with URL and date')
    // The helper reads the converted text, not markup.
    expect(user).toContain('[SWE New Grad](https://jobs.example.test/1)')
    expect(user).not.toContain('<li>')
    expect(out.text).toContain('Fetched https://jobs.example.test/ (HTTP 200)')
    expect(out.text).toContain('Digest of the page for: postings from the last 14 days with URL and date')
    expect(out.text).toContain('https://jobs.example.test/1 — 2026-11-20')
    expect(out.text).not.toContain('Data Intern')
    await fiber.dispose()
  })

  it('returns the page text as before when the call has no prompt, or an empty one', async () => {
    const { fiber, call } = await mount({ fetchDigest: { baseURL: helperURL, model: 'm' } })
    for (const args of [{ url: 'https://jobs.example.test/' }, { url: 'https://jobs.example.test/', prompt: '  ' }]) {
      const out = await call(args)
      expect(out.text).toContain('Data Intern')
      expect(out.text).not.toContain('Digest of the page')
    }
    expect(seen).toHaveLength(0)
    await fiber.dispose()
  })

  it('offers no prompt parameter without fetchDigest', async () => {
    const { fiber, schema } = await mount({})
    expect(schema()).not.toContain('"prompt"')
    await fiber.dispose()
  })

  it('reads a long page in windows and says where the next one starts', async () => {
    const text = Array.from({ length: 200 }, (_, row) => `row ${String(row).padStart(3, '0')}\n`).join('')
    const { fiber, call } = await mount({ fetchDigest: { baseURL: helperURL, model: 'm', maxInputChars: 500 } }, pageProvider(text, 'text'))
    const first = await call({ url: 'https://a.test/list', prompt: 'rows' })
    expect(seen[0]!.body.messages[1]!.content).toContain('(page text characters 0-500 of 1600)')
    expect(first.text).toContain('start: 500 for the rest')
    const last = await call({ url: 'https://a.test/list', prompt: 'rows', start: 1500 })
    expect(seen[1]!.body.messages[1]!.content).toContain('(page text characters 1500-1600 of 1600)')
    expect(last.text).not.toContain('for the rest')
    await fiber.dispose()
  })

  it.each([
    ['an HTTP error', (res: ServerResponse) => { res.writeHead(503); res.end('busy') }, 'HTTP 503'],
    ['an empty answer', (res: ServerResponse) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: ' ' } }] })) }, 'empty answer'],
  ])('returns the page text with a note after %s, then skips the helper while it is paused', async (_name, reply, reason) => {
    respond = reply
    const { fiber, call } = await mount({ fetchDigest: { baseURL: helperURL, model: 'm' } })
    const out = await call({ url: 'https://jobs.example.test/', prompt: 'postings' })
    expect(out.isError).toBeFalsy()
    expect(out.text).toContain(`No digest (${reason}); the page text follows.`)
    expect(out.text).toContain('Data Intern')
    const again = await call({ url: 'https://jobs.example.test/', prompt: 'postings' })
    expect(again.text).toContain('No digest (helper paused after a recent failure); the page text follows.')
    expect(seen).toHaveLength(1)
    await fiber.dispose()
  })

  it('rejects an invalid fetchDigest at load', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(WebRuntime, {})
    await expect(ctx.plugin(ToolWeb, { fetchDigest: { baseURL: 'ftp://x', model: 'm' } })).rejects.toThrow(/fetchDigest.baseURL/)
    await expect(ctx.plugin(ToolWeb, { fetchDigest: { baseURL: helperURL, model: 'm', timeoutMs: 0 } })).rejects.toThrow(/fetchDigest.timeoutMs must be a positive integer/)
  })
})

describe('PageDigest', () => {
  const log = { info: () => {}, warn: () => {} }

  it('pauses after a failure for retryAfterMs, wakes the host once per pause, and resumes after it', async () => {
    const wake = createSocket('udp4')
    const packets: Buffer[] = []
    wake.on('message', (message) => { packets.push(message) })
    await new Promise<void>(resolve => wake.bind(0, '127.0.0.1', resolve))
    let now = 1_000
    const down = new PageDigest({ baseURL: 'http://127.0.0.1:1/v1', model: 'm', retryAfterMs: 60_000, wakeOnLan: { mac: 'd8:43:ae:a3:0b:1f', broadcast: '127.0.0.1', port: (wake.address()).port } },
      () => undefined, log, () => now)
    const signal = new AbortController().signal
    const first = await down.digest({ url: 'u', prompt: 'p', page: 'x', note: '' }, signal)
    expect(first.ok).toBe(false)
    expect(down.paused()).toBe(true)
    await expect(down.digest({ url: 'u', prompt: 'p', page: 'x', note: '' }, signal)).resolves.toMatchObject({ ok: false, reason: 'helper paused after a recent failure' })
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(packets).toHaveLength(1)
    expect(packets[0]).toEqual(magicPacket('d8:43:ae:a3:0b:1f'))
    now += 60_001
    expect(down.paused()).toBe(false)
    wake.close()
  })

  it('stops on the caller’s abort instead of pausing', async () => {
    respond = () => { /* never answers */ }
    const digest = new PageDigest({ baseURL: helperURL, model: 'm' }, () => undefined, log)
    const controller = new AbortController()
    const pending = digest.digest({ url: 'u', prompt: 'p', page: 'x', note: '' }, controller.signal)
    setTimeout(() => { controller.abort() }, 50)
    await expect(pending).rejects.toThrow()
    expect(digest.paused()).toBe(false)
  })

  it('builds a magic packet of six 0xFF bytes and sixteen copies of the MAC, and refuses a bad MAC', () => {
    const packet = magicPacket('d8-43-ae-a3-0b-1f')
    expect(packet).toHaveLength(102)
    expect(packet.subarray(0, 6)).toEqual(Buffer.alloc(6, 0xff))
    expect(packet.subarray(96)).toEqual(Buffer.from([0xd8, 0x43, 0xae, 0xa3, 0x0b, 0x1f]))
    expect(() => magicPacket('d8:43:ae')).toThrow(/invalid MAC/)
  })
})
