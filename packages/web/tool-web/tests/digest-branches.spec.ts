/**
 * Edge cases of the `web_fetch` page digest that a live helper does not reach: entity and markup compaction, a helper
 * that answers badly or not at all, paging arithmetic, and a prompt that is too long.
 */
import { describe, expect, it, vi } from 'vitest'
import { compactPage, PageDigest } from '../src/digest.ts'
import type { ResolvedDigestConfig } from '../src/digest.ts'
import { digestFetchResult, formatFetchOutput, pageFetchResult, parseFetchArgs } from '../src/fetch.ts'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'

const log = { info: vi.fn(), warn: vi.fn() }
const CALL = { url: 'https://a.test/', prompt: 'rows', page: 'row', from: 0, total: 3 }

/** The URL a transport call was given. */
const urlOf = (input: Parameters<typeof fetch>[0]): string => typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

const answer = (content: string, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, ...init })

/** A digest whose transport is `fetchImpl`, with the clock fixed at `now`. */
function digestOver(fetchImpl: typeof fetch, config: Partial<ResolvedDigestConfig> = {}, now = () => 1_000): PageDigest {
  return new PageDigest({ baseURL: 'http://helper.test/v1/', model: 'm', ...config }, () => undefined, log, now, fetchImpl)
}

const textResult = (content: string, extra: Partial<WebFetchResult> = {}): WebFetchResult =>
  ({ url: 'https://a.test/', statusCode: 200, body: { kind: 'text', content }, truncated: false, ...extra })

describe('compactPage', () => {
  it('decodes decimal, hexadecimal and named entities, and leaves an out-of-range or unknown one as written', () => {
    expect(compactPage('<p>&#65;&#x42;&AMP;&bogus;&#0;&#x110000;</p>')).toBe('\nAB&&bogus;&#0;&#x110000;\n')
  })

  it('keeps a link whose label is empty as its bare target, and drops a table row without cells', () => {
    expect(compactPage('<a href="https://j.test/1"></a> <table><tr></tr><tr><td>x</td></tr></table>')).toBe('https://j.test/1\n\nx\n\n')
  })
})

describe('PageDigest transport', () => {
  it('uses the default input size when none is configured', () => {
    expect(digestOver(vi.fn<typeof fetch>()).maxInputChars).toBe(120_000)
    expect(digestOver(vi.fn<typeof fetch>(), { maxInputChars: 50 }).maxInputChars).toBe(50)
  })

  it('names a failure whose answer body cannot be read', async () => {
    const broken = Object.assign(new Response(null, { status: 502 }), { text: () => Promise.reject(new Error('reset')) })
    const out = await digestOver(vi.fn<typeof fetch>().mockResolvedValue(broken)).digest(CALL, new AbortController().signal)
    expect(out).toMatchObject({ ok: false, reason: 'HTTP 502' })
  })

  it('reports a request that timed out with its budget, and a failure that is not an Error as text', async () => {
    const timeout = Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' })
    const timedOut = digestOver(vi.fn<typeof fetch>().mockRejectedValue(timeout), { timeoutMs: 700 })
    const slow = await timedOut.digest(CALL, new AbortController().signal)
    expect(slow).toMatchObject({ ok: false, reason: 'no answer within 700 ms' })
    const odd = await digestOver(vi.fn<typeof fetch>().mockRejectedValue('socket gone')).digest(CALL, new AbortController().signal)
    expect(odd).toMatchObject({ ok: false, reason: 'socket gone' })
  })

  it('does not retry a short page the helper refuses as too long', async () => {
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('too long', { status: 400 }))
    const out = await digestOver(refused).digest(CALL, new AbortController().signal)
    expect(out).toMatchObject({ ok: false, reason: 'the helper refused the request (HTTP 400)' })
    expect(refused).toHaveBeenCalledTimes(1)
  })
})

describe('PageDigest health check', () => {
  const health = { healthURL: 'http://helper.test/health', healthTimeoutMs: 40 }

  it('says a host that did not answer in time is not reachable within the budget', async () => {
    const timeout = Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' })
    const out = await digestOver(vi.fn<typeof fetch>().mockRejectedValue(timeout), health).digest(CALL, new AbortController().signal)
    expect(out).toMatchObject({ ok: false, reason: 'helper host not reachable within 40 ms' })
  })

  it('names a refusal that is not an Error, and rethrows the abort of the caller', async () => {
    const odd = await digestOver(vi.fn<typeof fetch>().mockRejectedValue('no route'), health).digest(CALL, new AbortController().signal)
    expect(odd).toMatchObject({ ok: false, reason: 'helper host not reachable (no route)' })
    const controller = new AbortController()
    const aborting = vi.fn<typeof fetch>().mockImplementation(() => { controller.abort(new Error('stop')); return Promise.reject(new Error('aborted')) })
    await expect(digestOver(aborting, health).digest(CALL, controller.signal)).rejects.toThrow('aborted')
  })

  it('does not pause after an answer, and checks again once the answer is old', async () => {
    let now = 1_000
    const transport = vi.fn<typeof fetch>().mockImplementation(async url =>
      urlOf(url).endsWith('/health') ? new Response(null, { status: 200 }) : answer('ok'))
    const digest = digestOver(transport, health, () => now)
    await digest.digest(CALL, new AbortController().signal)
    await digest.digest(CALL, new AbortController().signal)
    expect(transport.mock.calls.filter(([url]) => urlOf(url).endsWith('/health'))).toHaveLength(1)
    now += 31_000
    await digest.digest(CALL, new AbortController().signal)
    expect(transport.mock.calls.filter(([url]) => urlOf(url).endsWith('/health'))).toHaveLength(2)
  })
})

describe('parseFetchArgs', () => {
  it('refuses a prompt longer than 2000 characters', () => {
    expect(() => parseFetchArgs({ url: 'https://a.test/', prompt: 'x'.repeat(2001) })).toThrow(/prompt must be at most 2000 characters/)
    expect(parseFetchArgs({ url: 'https://a.test/', prompt: 'x'.repeat(2000) })).toMatchObject({ prompt: 'x'.repeat(2000) })
  })
})

describe('pageFetchResult and formatFetchOutput', () => {
  it('reads from the offset to the end when the header leaves no room for the page', () => {
    const value = pageFetchResult(textResult('0123456789'), 4, 100)
    expect(value).toMatchObject({ start: 4, totalChars: 10, body: { content: '456789' } })
    expect(value.next).toBeUndefined()
  })

  it('counts the rest from the offset alone when a continuation names no total', () => {
    const out = formatFetchOutput({ ...textResult('abcdef'), next: 4 }, 2_000)
    expect(out).toContain('Content continues: 0 more characters')
    expect(out).toContain('start: 4')
  })
})

describe('digestFetchResult', () => {
  const signal = new AbortController().signal

  it('returns the page text with a note when the page has no text, without asking the helper', async () => {
    const transport = vi.fn<typeof fetch>()
    const out = await digestFetchResult(textResult('   \n'), { prompt: 'rows' }, digestOver(transport), 10_000, signal)
    expect(out.body).toMatchObject({ kind: 'text' })
    expect(out.body.content).toContain('No digest (the page has no text); the page text follows.')
    expect(transport).not.toHaveBeenCalled()
  })

  it('says the page is longer than the helper could read when the fetch was cut short', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(answer('1. row'))
    const out = await digestFetchResult(textResult('row 1\nrow 2\n', { truncated: true }), { prompt: 'rows' }, digestOver(transport), 10_000, signal)
    expect(out.body.content).toContain('The page is longer than the helper could read')
    expect(out.truncated).toBe(false)
  })

  it('puts the note of a failed digest in front of a text page, and in a paragraph in front of an HTML page', async () => {
    const down = vi.fn<typeof fetch>().mockResolvedValue(new Response('busy', { status: 503 }))
    const text = await digestFetchResult(textResult('row 1'), { prompt: 'rows' }, digestOver(down), 10_000, signal)
    expect(text.body.content).toBe('No digest (HTTP 503); the page text follows.\n\nrow 1')
    const html = await digestFetchResult({ ...textResult(''), body: { kind: 'html', content: '<p>row 1</p>' } }, { prompt: 'rows' }, digestOver(down), 10_000, signal)
    expect(html.body.content).toBe('<p>No digest (HTTP 503); the page text follows.</p>\n<p>row 1</p>')
  })
})
