/**
 * The per-tab console and network log over a scripted page: what it keeps,
 * redacts, and forgets when the tab moves to another site, and how a read
 * filters, bounds, and clears what it lists.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_LOG_CHARS, MAX_LOG_ENTRIES, PageLog, type LogMessage, type LogPage, type LogRequest, type LogResponse } from '../src/page-log.ts'

type Listener = (value: never) => void

/** A page whose events a test fires by hand. */
class ScriptedPage implements LogPage {
  readonly frame = {}
  address = 'https://shop.example.com/'
  readonly #listeners = new Map<string, Set<Listener>>()

  url(): string { return this.address }
  mainFrame(): object { return this.frame }

  on(event: string, listener: Listener): this {
    const set = this.#listeners.get(event) ?? new Set()
    set.add(listener)
    this.#listeners.set(event, set)
    return this
  }

  off(event: string, listener: Listener): this {
    this.#listeners.get(event)?.delete(listener)
    return this
  }

  emit(event: 'console', value: LogMessage): void
  emit(event: 'pageerror', value: Error): void
  emit(event: 'request' | 'requestfailed', value: LogRequest): void
  emit(event: 'response', value: LogResponse): void
  emit(event: string, value: unknown): void {
    for (const listener of this.#listeners.get(event) ?? []) (listener as (value: unknown) => void)(value)
  }

  listening(): number {
    return [...this.#listeners.values()].reduce((sum, set) => sum + set.size, 0)
  }
}

function message(type: string, text: string, url = 'https://shop.example.com/app.js'): LogMessage {
  return { type: () => type, text: () => text, location: () => ({ url, lineNumber: 10, columnNumber: 5 }) }
}

function request(url: string, options: { readonly method?: string; readonly type?: string; readonly frame?: object | 'throws'; readonly failure?: string } = {}): LogRequest {
  return {
    url: () => url,
    method: () => options.method ?? 'GET',
    resourceType: () => options.type ?? 'fetch',
    isNavigationRequest: () => options.frame !== undefined,
    frame: () => {
      if (options.frame === 'throws') throw new Error('the frame is not attached yet')
      return options.frame ?? {}
    },
    failure: () => options.failure === undefined ? null : { errorText: options.failure },
  }
}

function response(of: LogRequest, status: number): LogResponse {
  return { status: () => status, request: () => of }
}

beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-01T12:34:56.789Z') }) })
afterEach(() => { vi.useRealTimers() })

describe('keeping a page\'s console', () => {
  it('keeps messages and exceptions, redacted, with their time, type, and source, and lists them oldest first', () => {
    const log = new PageLog()
    const page = new ScriptedPage()
    log.attach(page)
    page.emit('console', message('log', 'loaded https://api.example.com/v1?token=abcd'))
    page.emit('console', message('warning', 'inline', ''))
    const thrown = new Error('boom'); thrown.stack = 'TypeError: boom\n    at render (https://shop.example.com/app.js?sig=abcdef:3:7)'
    page.emit('pageerror', thrown)
    const bare = new Error('bare'); bare.stack = ''
    page.emit('pageerror', bare)
    const view = log.console(page, { limit: 100 })
    expect(view).toEqual({
      url: 'https://shop.example.com/',
      found: 4,
      shown: 4,
      text: [
        '[1] [12:34:56.789] [LOG] (https://shop.example.com/app.js:10:5)\nloaded https://api.example.com/v1?token=REDACTED',
        '[2] [12:34:56.789] [WARNING]\ninline',
        '[3] [12:34:56.789] [EXCEPTION]\nTypeError: boom\n    at render (https://shop.example.com/app.js?sig=REDACTED:3:7)',
        '[4] [12:34:56.789] [EXCEPTION]\nError: bare',
      ].join('\n'),
    })
  })

  it('filters by pattern, as an expression or as plain text, and by errors, and forgets the tab\'s messages on clear', () => {
    const log = new PageLog()
    const page = new ScriptedPage()
    log.attach(page)
    page.emit('console', message('log', 'MyApp ready'))
    page.emit('console', message('error', 'MyApp failed (code 7)'))
    page.emit('console', message('warning', 'other'))
    expect(log.console(page, { pattern: 'myapp|other', limit: 100 }).found).toBe(3)
    expect(log.console(page, { pattern: '(code', limit: 100 }).text).toContain('MyApp failed (code 7)')
    expect(log.console(page, { onlyErrors: true, limit: 100 }).found).toBe(1)
    expect(log.console(page, { pattern: 'MyApp', limit: 1, clear: true })).toMatchObject({ found: 2, shown: 1 })
    expect(log.console(page, { limit: 100 })).toMatchObject({ found: 0, shown: 0, text: '' })
  })

  it('cuts a long message, keeps the newest entries, and stops a read before it grows past its size', () => {
    const log = new PageLog()
    const page = new ScriptedPage()
    log.attach(page)
    page.emit('console', message('log', 'x'.repeat(5_000)))
    expect(log.console(page, { limit: 1, clear: true }).text.endsWith(`${'x'.repeat(100)}…`)).toBe(true)
    for (let index = 0; index < MAX_LOG_ENTRIES + 5; index += 1) page.emit('console', message('log', `m${String(index)} ${'y'.repeat(3_000)}`))
    const view = log.console(page, { limit: MAX_LOG_ENTRIES })
    expect(view.found).toBe(MAX_LOG_ENTRIES)
    expect(view.text.startsWith('[1] [12:34:56.789] [LOG] (https://shop.example.com/app.js:10:5)\nm5 ')).toBe(true)
    expect(view.shown).toBeLessThan(10)
    expect(view.text.length).toBeLessThanOrEqual(MAX_LOG_CHARS)
  })

  it('stops listening when detached, and reads an empty log for a page it never adopted', () => {
    const log = new PageLog()
    const page = new ScriptedPage()
    const detach = log.attach(page)
    expect(page.listening()).toBe(5)
    detach()
    expect(page.listening()).toBe(0)
    page.emit('console', message('log', 'after'))
    expect(log.console(page, { limit: 100 }).found).toBe(0)
    expect(log.network(new ScriptedPage(), { limit: 100 })).toEqual({ url: 'https://shop.example.com/', found: 0, shown: 0, text: '' })
  })
})

describe('keeping a page\'s requests', () => {
  it('lists each request with its method, redacted URL, status or failure, and kind', () => {
    const log = new PageLog()
    const page = new ScriptedPage()
    log.attach(page)
    const document = request('https://shop.example.com/', { type: 'document', frame: page.frame })
    const api = request('https://shop.example.com/api/cart?session_id=abc123', { method: 'POST' })
    const broken = request('https://cdn.example.com/a.js', { type: 'script', failure: 'net::ERR_NAME_NOT_RESOLVED' })
    const odd = request('https://cdn.example.com/b.js', { type: 'script' })
    const waiting = request('https://shop.example.com/api/poll')
    for (const sent of [document, api, broken, odd, waiting]) page.emit('request', sent)
    page.emit('response', response(document, 200))
    page.emit('response', response(api, 201))
    page.emit('requestfailed', broken)
    page.emit('requestfailed', odd)
    page.emit('response', response(request('https://elsewhere.example.com/'), 200))
    page.emit('requestfailed', request('https://elsewhere.example.com/x'))
    expect(log.network(page, { limit: 100 }).text).toBe([
      '[1] GET https://shop.example.com/ → 200 (document)',
      '[2] POST https://shop.example.com/api/cart?session_id=REDACTED → 201 (fetch)',
      '[3] GET https://cdn.example.com/a.js → failed: net::ERR_NAME_NOT_RESOLVED (script)',
      '[4] GET https://cdn.example.com/b.js → failed: unknown reason (script)',
      '[5] GET https://shop.example.com/api/poll → pending (fetch)',
    ].join('\n'))
    expect(log.network(page, { urlPattern: '/api/', limit: 1, clear: true })).toMatchObject({ found: 2, shown: 1 })
    expect(log.network(page, { limit: 100 }).found).toBe(0)
  })

  it('starts both lists again when the main frame moves to another host, and keeps them for the same host or a frame', () => {
    const log = new PageLog()
    const page = new ScriptedPage()
    log.attach(page)
    page.emit('request', request('https://shop.example.com/', { frame: page.frame }))
    page.emit('console', message('log', 'shop'))
    page.emit('request', request('https://shop.example.com/cart', { frame: page.frame }))
    page.emit('request', request('https://ads.example.net/frame', { frame: {} }))
    page.emit('request', request('https://popup.example.org/', { frame: 'throws' }))
    expect(log.network(page, { limit: 100 }).found).toBe(4)
    expect(log.console(page, { limit: 100 }).found).toBe(1)
    page.emit('request', request('https://bank.example.org/login', { frame: page.frame }))
    expect(log.network(page, { limit: 100 }).text).toBe('[1] GET https://bank.example.org/login → pending (fetch)')
    expect(log.console(page, { limit: 100 }).found).toBe(0)
  })

  it('keeps the newest requests', () => {
    const log = new PageLog()
    const page = new ScriptedPage()
    log.attach(page)
    for (let index = 0; index < MAX_LOG_ENTRIES + 2; index += 1) page.emit('request', request(`https://shop.example.com/i/${String(index)}`))
    const view = log.network(page, { limit: 1 })
    expect(view.found).toBe(MAX_LOG_ENTRIES)
    expect(view.text).toBe('[1] GET https://shop.example.com/i/2 → pending (fetch)')
  })
})
