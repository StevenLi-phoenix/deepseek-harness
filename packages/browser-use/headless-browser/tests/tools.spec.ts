/**
 * The model-facing tools: which ones exist, what each one forwards to the
 * browser, and the refusals a call gets back instead of a page.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { assertSupportedJsonSchema, defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import type { CookieResult } from '../src/cookies.ts'
import { ActionRefusedError } from '../src/guard.ts'
import type { TabInfo } from '../src/input.ts'
import { KeepaliveError, type KeepaliveRequest, type KeepaliveStatus, type KeepaliveTools } from '../src/keepalive.ts'
import type { DownloadRecord } from '../src/downloads.ts'
import type { ActionOutcome } from '../src/session.ts'
import { SelectorMissError, type ReadRequest, type ReadResult } from '../src/read.ts'
import type { ScrollRequest, ScrollResult } from '../src/scroll.ts'
import { LEFT_CLICK, NoOpenTabError } from '../src/session.ts'
import { TabNotFoundError, type ClosedTab, type ListedTab } from '../src/tabs.ts'
import { TakeoverState } from '../src/takeover.ts'
import {
  attachmentImages,
  describeTarget,
  failure,
  registerBrowserTools,
  registerTool,
  renderJson,
  renderWithImages,
  withScheme,
  withoutBlankOptionals,
  type ImageStore,
  type ToolBrowser,
} from '../src/tools.ts'

/** The read result the fake browser answers with. */
const READ: ReadResult = {
  header: 'text of t1 (https://example.com/assignments): page 1 of 1, characters 1-12 of 12',
  text: '01 作业',
  total: 12,
  url: 'https://example.com/assignments',
}

/** The page-derived wrapper a read window arrives in. */
const READ_WRAPPED = {
  header: READ.header,
  text: { untrusted: 'https://example.com', content: READ.text },
  total: READ.total,
}

/** A click or type that landed on a visible element. */
const HIT: ActionOutcome = {
  url: 'https://example.com/next',
  target: { ref: 'a.next', index: 0, name: 'Next', score: 1 },
}

/** Two open tabs, as the close result reports them. */
const TABS: TabInfo[] = [
  { id: 't1', title: 'first', url: 'https://example.com/one', loading: false, active: false },
  { id: 't2', title: 'second', url: 'https://example.com/two', loading: false, active: true },
]

/** The scroll result the fake browser answers with. */
const SCROLLED: ScrollResult = {
  x: 400,
  y: 300,
  scrollX: 0,
  scrollY: 500,
  pageHeight: 3_000,
  viewportHeight: 600,
  atTop: false,
  atBottom: false,
}

/** The cookies one call reads, and the header a plain HTTP fetch would send. */
const COOKIES: CookieResult = {
  cookies: [{
    name: 'session',
    value: 'abc123',
    domain: '.example.com',
    path: '/',
    expires: 1_800_000_000,
    httpOnly: true,
    secure: true,
  }],
  toHeader: 'session=abc123',
}

/** One keepalive, as the fake store reports it. */
const KEPT: KeepaliveStatus = {
  id: 'k1',
  label: 'example.com',
  url: 'https://example.com/',
  everyMinutes: 30,
  state: 'ok',
  consecutiveFailures: 0,
  lastOkAt: '2026-01-01T00:00:00.000Z',
  lastCheckAt: '2026-01-01T00:00:00.000Z',
  lastAttemptAt: '2026-01-01T00:00:00.000Z',
  nextAttemptAt: '2026-01-01T00:30:00.000Z',
}

/**
 * The execution context a tool body receives; none of these tools reads it.
 * The executor mints its branded identity, so a direct body call passes none.
 */
const EXEC = {
  signal: new AbortController().signal,
  deferContext: () => {},
  concludeTurn: () => {},
} as never

/** A browser whose operations answer with fixed values unless a test replaces one. */
function fakeBrowser(overrides: Partial<ToolBrowser> = {}): ToolBrowser {
  return {
    open: async () => ({ url: 'https://example.com/', title: 'Example', tab: 't1' }),
    history: async () => ({ url: 'https://example.com/', title: 'Example', tab: 't1' }),
    listTabs: async () => [{ id: 't1', url: 'https://example.com/', title: 'Example', openedAt: '2026-01-01T00:00:00.000Z', lastNavigatedAt: '2026-01-01T00:00:01.000Z', active: true }],
    resumeTab: async () => ({ tab: 't1', url: 'https://example.com/', title: 'Example', hasForm: true }),
    cookies: async () => COOKIES,
    snapshot: async () => ({ path: '/tmp/page.png', url: 'https://example.com/' }),
    downloads: async () => [],
    read: async () => READ,
    click: async () => HIT,
    fill: async () => HIT,
    typeFocused: async () => ({ url: 'https://example.com/next' }),
    page: async () => ({}),
    scroll: async () => SCROLLED,
    scrollTo: async request => ({ ...SCROLLED, url: 'https://example.com/', target: { ref: request.selector ?? request.axId ?? '', index: 0, name: 'Pricing', score: 1 } }),
    closeTab: async (tabId?: string): Promise<ClosedTab> => ({
      closed: tabId ?? 't2',
      replaced: false,
      tabs: TABS.filter(tab => tab.id !== (tabId ?? 't2')),
    }),
    ...overrides,
  }
}

interface Bench {
  /** Registered definitions by tool name. */
  readonly definitions: Map<string, ToolDefinition>
  /** Control state the tools consult before acting on the page. */
  readonly takeover: TakeoverState
  /** The keepalive store the tool acts on. */
  readonly keepalives: KeepaliveTools
  /** Run one registered tool body and return its canonical value. */
  readonly call: (name: string, args: object) => Promise<unknown>
}

/** A keepalive store that answers with one fixed entry unless a test replaces an operation. */
function fakeKeepalives(overrides: Partial<KeepaliveTools> = {}): KeepaliveTools & { added: KeepaliveRequest[] } {
  const added: KeepaliveRequest[] = []
  return {
    added,
    add: async (request: KeepaliveRequest) => { added.push(request); return KEPT },
    remove: async () => {},
    list: async () => [KEPT],
    check: async () => ({ ...KEPT, state: 'recovering', consecutiveFailures: 1 }),
    ...overrides,
  }
}

/** Register the tools into a Context whose `tools` service records them, as the Host does. */
function bench(browser: ToolBrowser, keepalives: KeepaliveTools = fakeKeepalives(), images?: ImageStore): Bench {
  const definitions = new Map<string, ToolDefinition>()
  const ctx = new Context()
  ctx.provide('tools', {
    register(definition: ToolDefinition) {
      definitions.set(definition.name, definition)
      return () => { definitions.delete(definition.name) }
    },
  })
  const takeover = new TakeoverState()
  registerBrowserTools(ctx, {
    browser,
    takeover,
    keepalives,
    pageUrl: () => 'http://127.0.0.1:3081/headless-browser',
    ...images === undefined ? {} : { images },
  })
  return {
    keepalives,
    definitions,
    takeover,
    async call(name, args) {
      const definition = definitions.get(name)
      if (definition === undefined) throw new Error(`no tool named ${name}`)
      return await definition.execute(args, EXEC)
    },
  }
}

/** One tool definition, which registration must have added. */
function definitionOf(bench: Bench, name: string): ToolDefinition {
  const definition = bench.definitions.get(name)
  if (definition === undefined) throw new Error(`no tool named ${name}`)
  return definition
}

describe('tool registration', () => {
  it('registers the browser, tab, and control tools', () => {
    const tools = bench(fakeBrowser())
    expect([...tools.definitions.keys()]).toEqual([
      'headless_browser_open',
      'headless_browser_tabs',
      'headless_browser_resume',
      'headless_browser_snapshot',
      'headless_browser_downloads',
      'headless_browser_read',
      'headless_browser_click',
      'headless_browser_type',
      'headless_browser_scroll',
      'headless_browser_close',
      'headless_browser_hand_over',
      'headless_browser_hand_back',
      'headless_browser_cookies',
      'headless_browser_keepalive',
    ])
    for (const [name, definition] of tools.definitions) {
      expect(definition.description.length).toBeGreaterThan(20)
      expect(() => { assertSupportedJsonSchema(definition.output.schema) }).not.toThrow()
      // The keepalive tool's title needs its own `action`, so it is titled below.
      if (name === 'headless_browser_keepalive') continue
      expect(definition.presentCall?.({ url: 'https://example.com/', selector: '#rows', text: 'x', reason: 'sign in' }))
        .toMatchObject({ card: 'generic' })
    }
  })

  it('declares the read arguments as optional and the full-page flag as a boolean', () => {
    const tools = bench(fakeBrowser())
    const read = definitionOf(tools, 'headless_browser_read')
    expect(read.parameters).toMatchObject({
      type: 'object',
      properties: {
        tab: { type: 'string' },
        selector: { type: 'string' },
        offset: { type: 'integer' },
        limit: { type: 'integer' },
      },
    })
    expect(read.parameters).not.toHaveProperty('required')
    expect(definitionOf(tools, 'headless_browser_snapshot').parameters)
      .toMatchObject({ properties: { tab: { type: 'string' }, fullPage: { type: 'boolean' } } })
    expect(read.presentCall?.({ selector: '#rows' })).toMatchObject({ title: 'Read #rows', kind: 'read' })
    expect(read.presentCall?.({})).toMatchObject({ title: 'Read the page text', kind: 'read' })
  })

  it('declares the scroll distance, edge, and point, and the optional close tab', () => {
    const tools = bench(fakeBrowser())
    const scroll = definitionOf(tools, 'headless_browser_scroll')
    expect(scroll.parameters).toMatchObject({
      type: 'object',
      properties: {
        tab: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        deltaY: { type: 'number' },
        to: { type: 'string', enum: ['top', 'bottom'] },
      },
    })
    expect(scroll.parameters).not.toHaveProperty('required')
    const success = scroll.output.schema.oneOf?.[0]
    expect(success?.type).toBe('object')
    expect(success?.required).toEqual(expect.arrayContaining([
      'x', 'y', 'scrollX', 'scrollY', 'pageHeight', 'viewportHeight', 'atTop', 'atBottom',
    ]))
    const close = definitionOf(tools, 'headless_browser_close')
    expect(close.parameters).toMatchObject({ type: 'object', properties: { tab: { type: 'string' } } })
    expect(close.parameters).not.toHaveProperty('required')
  })
})

describe('reading through the tool', () => {
  it('returns the window and forwards the selector, offset, limit, and tab', async () => {
    const read = vi.fn(async (_request: ReadRequest, _tab?: string) => READ)
    const tools = bench(fakeBrowser({ read }))
    const value = await tools.call('headless_browser_read', { selector: '#rows', offset: 40, limit: 12, tab: 't2' })
    expect(read).toHaveBeenCalledWith({ selector: '#rows', offset: 40, limit: 12 }, 't2')
    expect(value).toEqual(READ_WRAPPED)
    const definition = definitionOf(tools, 'headless_browser_read')
    expect(definition.output.render({}, value as never)).toEqual([{ type: 'text', text: JSON.stringify(READ_WRAPPED) }])
  })

  it('reads the active tab and the whole body when the call names neither', async () => {
    const read = vi.fn(async () => READ)
    const tools = bench(fakeBrowser({ read }))
    await tools.call('headless_browser_read', {})
    expect(read).toHaveBeenCalledWith({}, undefined)
  })

  it('refuses to read while the user holds the page', async () => {
    const read = vi.fn(async () => READ)
    const tools = bench(fakeBrowser({ read }))
    tools.takeover.take('signing in')
    expect(await tools.call('headless_browser_read', {})).toEqual({
      error: 'the user holds the browser (signing in); call headless_browser_hand_back when they are done',
    })
    expect(read).not.toHaveBeenCalled()
  })

  it('keeps a refusal from the page state readable on its own', async () => {
    const missingTab = bench(fakeBrowser({ read: async () => { throw new TabNotFoundError('t9') } }))
    expect(await missingTab.call('headless_browser_read', { tab: 't9' })).toEqual({
      error: 'no tab named t9; use the active tab or open a new one',
    })
    const missed = bench(fakeBrowser({ read: async () => { throw new SelectorMissError('#missing') } }))
    expect(await missed.call('headless_browser_read', { selector: '#missing' })).toEqual({
      error: 'no element matches #missing; check the selector or read the whole page',
    })
  })

  it('names the action when a read fails for any other reason', async () => {
    const tools = bench(fakeBrowser({ read: async () => { throw new Error('Target page closed\ndetail') } }))
    expect(await tools.call('headless_browser_read', { tab: 't3' })).toEqual({
      error: 'reading t3 failed: Target page closed',
    })
  })
})

describe('screenshots through the tool', () => {
  it('forwards the full-page flag and the tab', async () => {
    const snapshot = vi.fn(async (_tab?: string, _fullPage?: boolean) => ({ path: '/tmp/page.png', url: 'https://example.com/' }))
    const tools = bench(fakeBrowser({ snapshot }))
    expect(await tools.call('headless_browser_snapshot', {})).toEqual({
      path: '/tmp/page.png',
      page: { untrusted: 'https://example.com', content: 'https://example.com/' },
    })
    expect(snapshot).toHaveBeenLastCalledWith(undefined, false, undefined, undefined)
    await tools.call('headless_browser_snapshot', { tab: 't2', fullPage: true })
    expect(snapshot).toHaveBeenLastCalledWith('t2', true, undefined, undefined)
    await tools.call('headless_browser_snapshot', { scale: 0.5 })
    expect(snapshot).toHaveBeenLastCalledWith(undefined, false, undefined, 0.5)
    await tools.call('headless_browser_snapshot', { scale: 1 })
    expect(snapshot).toHaveBeenLastCalledWith(undefined, false, undefined, undefined)
    for (const scale of [0.05, 1.5]) {
      expect(await tools.call('headless_browser_snapshot', { scale })).toEqual({ error: 'scale takes a number from 0.1 to 1' })
    }
    const definition = definitionOf(tools, 'headless_browser_snapshot')
    expect(definition.presentCall?.({ fullPage: true })).toMatchObject({ title: 'Screenshot the whole page' })
    expect(definition.presentCall?.({})).toMatchObject({ title: 'Screenshot the browser' })
    expect(definition.presentCall?.({ region: [0, 0, 10, 10] })).toMatchObject({ title: 'Zoom into part of the browser' })
  })

  it('reports the CAPTCHAs a screenshot found on the page', async () => {
    const snapshot = vi.fn(async () => ({ path: '/tmp/page.png', url: 'https://example.com/', captcha: [{ provider: 'turnstile', state: 'closed' }] as const }))
    const tools = bench(fakeBrowser({ snapshot }))
    expect(await tools.call('headless_browser_snapshot', {})).toEqual({
      path: '/tmp/page.png',
      page: { untrusted: 'https://example.com', content: 'https://example.com/' },
      captcha: [{ provider: 'turnstile', state: 'closed' }],
    })
  })

  it('returns the screenshot as an image the model sees, after its path and page, when an image store is given', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-hb-shot-'))
    try {
      const path = join(dir, 'page.png')
      writeFileSync(path, 'png bytes')
      const image = { attachmentId: 'a1', mediaType: 'image/png' as const, bytes: 9, width: 800, height: 600 }
      const images = vi.fn<ImageStore>(async () => image)
      const tools = bench(fakeBrowser({ snapshot: async () => ({ path, url: 'https://example.com/' }) }), fakeKeepalives(), images)
      const value = await tools.call('headless_browser_snapshot', {})
      expect(value).toEqual({ path, page: { untrusted: 'https://example.com', content: 'https://example.com/' }, image })
      expect(images).toHaveBeenCalledWith(Buffer.from('png bytes'), 'browser-screenshot.png')
      expect(definitionOf(tools, 'headless_browser_snapshot').output.render({}, value as never)).toEqual([
        { type: 'text', text: JSON.stringify({ path, page: { untrusted: 'https://example.com', content: 'https://example.com/' } }) },
        { type: 'text', text: 'The screenshot, untrusted page content:' },
        { type: 'image', attachment: image },
      ])
      // A scope with no attachment service stores nothing, so the result keeps its path alone.
      images.mockResolvedValueOnce(undefined)
      expect(await tools.call('headless_browser_snapshot', {})).toEqual({ path, page: { untrusted: 'https://example.com', content: 'https://example.com/' } })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stores a PNG through the scope\'s attachment service, read at each screenshot, and answers nothing without one', async () => {
    const ctx = new Context()
    const store = attachmentImages(ctx)
    expect(await store(Buffer.from('png'), 'shot.png')).toBeUndefined()
    const saveImage = vi.fn(async () => ({ attachmentId: 'a2', mediaType: 'image/webp', bytes: 3, width: 4, height: 5, originalDimensions: { width: 8, height: 10 } }))
    ctx.provide('attachments', { saveImage } as never)
    expect(await store(Buffer.from('png'), 'shot.png')).toEqual({ attachmentId: 'a2', mediaType: 'image/webp', bytes: 3, width: 4, height: 5 })
    expect(saveImage).toHaveBeenCalledWith({ data: Buffer.from('png'), mediaType: 'image/png', name: 'shot.png' })
  })

  it('renders each batch step\'s screenshot after the JSON, labelled with its step, and leaves other values whole', () => {
    const image = { attachmentId: 'a3', mediaType: 'image/png' as const, bytes: 1, width: 2, height: 3 }
    const batch = { results: [{ name: 'headless_browser_click', result: { clicked: '#go' } }, { name: 'headless_browser_snapshot', result: { path: '/s.png', image } }], stoppedAt: 1 }
    expect(renderWithImages({}, batch)).toEqual([
      { type: 'text', text: JSON.stringify({ results: [{ name: 'headless_browser_click', result: { clicked: '#go' } }, { name: 'headless_browser_snapshot', result: { path: '/s.png' } }], stoppedAt: 1 }) },
      { type: 'text', text: 'The screenshot of step 1 (headless_browser_snapshot), untrusted page content:' },
      { type: 'image', attachment: image },
    ])
    expect(renderWithImages({}, null)).toEqual([{ type: 'text', text: 'null' }])
    expect(renderWithImages({}, { error: 'no tab' })).toEqual([{ type: 'text', text: '{"error":"no tab"}' }])
  })

  it('captures a region drawn larger, reads an empty or all-zero region as none, and refuses a region it cannot use', async () => {
    const snapshot = vi.fn(async (_tab?: string, _fullPage?: boolean, region?: unknown) => ({
      path: '/tmp/zoom.png', url: 'https://example.com/', ...region === undefined ? {} : { scale: 2.5 },
    }))
    const tools = bench(fakeBrowser({ snapshot }))
    expect(await tools.call('headless_browser_snapshot', { region: [100, 40, 612, 200] })).toEqual({
      path: '/tmp/zoom.png', page: { untrusted: 'https://example.com', content: 'https://example.com/' }, scale: 2.5,
    })
    expect(snapshot).toHaveBeenLastCalledWith(undefined, false, { x0: 100, y0: 40, x1: 612, y1: 200 }, undefined)
    for (const region of [[], [0, 0, 0, 0]]) {
      await tools.call('headless_browser_snapshot', { region })
      expect(snapshot).toHaveBeenLastCalledWith(undefined, false, undefined, undefined)
    }
    expect(await tools.call('headless_browser_snapshot', { region: [1, 2, 3] })).toEqual({ error: 'region takes four numbers: [x0, y0, x1, y1]' })
    for (const region of [[-1, 0, 10, 10], [10, 0, 10, 10], [0, 20, 10, 10]]) {
      expect(await tools.call('headless_browser_snapshot', { region })).toEqual({
        error: 'region needs 0 <= x0 < x1 and 0 <= y0 < y1, the top-left corner first',
      })
    }
    expect(snapshot).toHaveBeenCalledTimes(3)
  })

  it('still answers while the user holds the page', async () => {
    const tools = bench(fakeBrowser())
    tools.takeover.take('paying')
    expect(await tools.call('headless_browser_snapshot', { fullPage: true }))
      .toEqual({ path: '/tmp/page.png', page: { untrusted: 'https://example.com', content: 'https://example.com/' } })
  })
})

/** One kept download, as the store reports it. */
const SAVED: DownloadRecord = {
  seq: 1,
  url: 'https://example.com/files/a.pdf',
  filename: 'a.pdf',
  path: '/tmp/downloads/1-abc-a.pdf',
  bytes: 13_264,
  savedAt: '2026-01-01T00:00:00.000Z',
}

describe('downloads through the tools', () => {
  it('lists the kept files, wraps the site-suggested name, and clamps limit and wait', async () => {
    const { path: _path, bytes: _bytes, ...unsaved } = SAVED
    const failed: DownloadRecord = { ...unsaved, seq: 2, error: 'too big' }
    const downloads = vi.fn(async (_limit: number, _waitMs: number): Promise<readonly DownloadRecord[]> => [SAVED, failed])
    const tools = bench(fakeBrowser({ downloads }))
    const listed = await tools.call('headless_browser_downloads', {}) as { downloads: Array<Record<string, unknown>> }
    expect(downloads).toHaveBeenLastCalledWith(10, 0)
    expect(listed.downloads[0]).toEqual({
      path: SAVED.path,
      bytes: 13_264,
      filename: { untrusted: 'https://example.com', content: 'a.pdf' },
      url: SAVED.url,
      savedAt: SAVED.savedAt,
    })
    expect(listed.downloads[1]).toMatchObject({ error: 'too big' })
    expect(listed.downloads[1]).not.toHaveProperty('path')
    await tools.call('headless_browser_downloads', { limit: 500, waitMs: 999_999 })
    expect(downloads).toHaveBeenLastCalledWith(20, 30_000)
    await tools.call('headless_browser_downloads', { limit: 0, waitMs: -5 })
    expect(downloads).toHaveBeenLastCalledWith(1, 0)
  })

  it('still lists while the user holds the page', async () => {
    const tools = bench(fakeBrowser())
    tools.takeover.take('paying')
    expect(await tools.call('headless_browser_downloads', {})).toEqual({ downloads: [] })
  })

  it('puts a file that open or click downloaded in the result', async () => {
    const open = vi.fn(async () => ({ url: 'about:blank', title: '', tab: 't1', downloads: [SAVED] }))
    const click = vi.fn(async () => ({ ...HIT, downloads: [SAVED] }))
    const tools = bench(fakeBrowser({ open, click }))
    expect(await tools.call('headless_browser_open', { url: SAVED.url })).toMatchObject({
      url: 'about:blank',
      downloads: [{ path: SAVED.path, filename: { content: 'a.pdf' } }],
    })
    expect(await tools.call('headless_browser_click', { selector: 'a.dl' })).toMatchObject({
      clicked: 'a.next',
      downloads: [{ path: SAVED.path }],
    })
  })
})

describe('closing tabs through the tool', () => {
  it('closes the active tab when no tab is named and returns the remaining tabs', async () => {
    const closeTab = vi.fn(async (): Promise<ClosedTab> => ({ closed: 't2', replaced: false, tabs: [TABS[0]!] }))
    const tools = bench(fakeBrowser({ closeTab }))
    const value = await tools.call('headless_browser_close', {})
    expect(closeTab).toHaveBeenCalledWith(undefined)
    expect(value).toEqual({ closed: 't2', replaced: false, tabs: [{ ...TABS[0], title: { untrusted: 'https://example.com', content: 'first' } }] })
  })

  it('closes the named tab and reports the blank replacement of the last one, its title as page data', async () => {
    const blank: TabInfo = { id: 't3', title: '', url: 'about:blank', loading: false, active: true }
    const closeTab = vi.fn(async (): Promise<ClosedTab> => ({ closed: 't2', replaced: true, tabs: [blank] }))
    const tools = bench(fakeBrowser({ closeTab }))
    expect(await tools.call('headless_browser_close', { tab: 't2' }))
      .toEqual({ closed: 't2', replaced: true, tabs: [{ ...blank, title: { untrusted: 'null', content: '' } }] })
    expect(closeTab).toHaveBeenCalledWith('t2')
  })

  it('reports that there is no tab to close instead of opening a browser', async () => {
    const closeTab = vi.fn(async (): Promise<ClosedTab> => { throw new NoOpenTabError() })
    const tools = bench(fakeBrowser({ closeTab }))
    expect(await tools.call('headless_browser_close', {})).toEqual({
      error: 'no tab is open; call headless_browser_open before closing one',
    })
  })

  it('refuses to close while the user holds the page', async () => {
    const closeTab = vi.fn(async (): Promise<ClosedTab> => ({ closed: 't2', replaced: false, tabs: [TABS[0]!] }))
    const tools = bench(fakeBrowser({ closeTab }))
    tools.takeover.take('finishing the checkout')
    expect(await tools.call('headless_browser_close', {})).toEqual({
      error: 'the user holds the browser (finishing the checkout); call headless_browser_hand_back when they are done',
    })
    expect(closeTab).not.toHaveBeenCalled()
  })

  it('names the action when a close fails for any other reason', async () => {
    const tools = bench(fakeBrowser({ closeTab: async () => { throw new Error('the page is gone') } }))
    expect(await tools.call('headless_browser_close', { tab: 't2' })).toEqual({
      error: 'closing tab t2 failed: the page is gone',
    })
  })
})

describe('scrolling through the tool', () => {
  it('passes a delta scroll and its tab to the browser', async () => {
    const scroll = vi.fn(async (_request: ScrollRequest, _tab?: string) => SCROLLED)
    const tools = bench(fakeBrowser({ scroll }))
    expect(await tools.call('headless_browser_scroll', { tab: 't2', deltaY: 500 })).toEqual(SCROLLED)
    expect(scroll).toHaveBeenCalledWith({ deltaY: 500 }, 't2')
  })

  it('passes an edge scroll with the element point to the browser', async () => {
    const scroll = vi.fn(async (_request: ScrollRequest, _tab?: string) => SCROLLED)
    const tools = bench(fakeBrowser({ scroll }))
    await tools.call('headless_browser_scroll', { x: 30, y: 40, to: 'bottom' })
    expect(scroll).toHaveBeenCalledWith({ x: 30, y: 40, to: 'bottom' }, undefined)
  })

  it('passes a zero distance through when the call names no edge', async () => {
    const scroll = vi.fn(async (_request: ScrollRequest, _tab?: string) => SCROLLED)
    const tools = bench(fakeBrowser({ scroll }))
    expect(await tools.call('headless_browser_scroll', { deltaY: 0 })).toEqual(SCROLLED)
    expect(scroll).toHaveBeenCalledWith({ deltaY: 0 }, undefined)
  })

  it('refuses a scroll request that names neither a distance, an edge, nor an element', async () => {
    const tools = bench(fakeBrowser())
    expect(await tools.call('headless_browser_scroll', {})).toEqual({
      error: 'give deltaY or deltaX (pixels to scroll), to ("top" or "bottom"), or a selector or axId to scroll into view',
    })
  })

  it('scrolls across by deltaX, alone, beside deltaY, or beside the edge a model must fill in', async () => {
    const scroll = vi.fn(async (_request: ScrollRequest, _tab?: string) => ({ ...SCROLLED, atLeft: false, atRight: true }))
    const tools = bench(fakeBrowser({ scroll }))
    expect(await tools.call('headless_browser_scroll', { deltaX: 300, deltaY: 0, to: 'top' })).toEqual({ ...SCROLLED, atLeft: false, atRight: true })
    expect(scroll).toHaveBeenLastCalledWith({ deltaX: 300 }, undefined)
    await tools.call('headless_browser_scroll', { deltaX: -300, deltaY: 200 })
    expect(scroll).toHaveBeenLastCalledWith({ deltaX: -300, deltaY: 200 }, undefined)
    await tools.call('headless_browser_scroll', { deltaX: 0, deltaY: 0 })
    expect(scroll).toHaveBeenLastCalledWith({ deltaX: 0, deltaY: 0 }, undefined)
    expect(await tools.call('headless_browser_scroll', { deltaX: -100_001 })).toEqual({ error: 'deltaX must be within ±100000 pixels' })
  })

  it('scrolls the element a selector or ref names into view, past the filler a model sends beside it', async () => {
    const scrollTo = vi.fn(async (_request: unknown, _tab?: string) => ({
      ...SCROLLED, url: 'https://example.com/', target: { ref: '.plan', index: 1, name: 'Pricing', score: 1, runnerUpScore: 0 },
    }))
    const tools = bench(fakeBrowser({ scrollTo }))
    expect(await tools.call('headless_browser_scroll', { selector: '.plan', to: 'top', deltaY: 0, deltaX: 0, x: 0, y: 0, tab: 't2' })).toEqual({
      ...SCROLLED, target: { index: 1, name: { untrusted: 'https://example.com', content: 'Pricing' }, score: 1, runnerUpScore: 0 },
    })
    expect(scrollTo).toHaveBeenLastCalledWith({ selector: '.plan' }, 't2')
    const plain = bench(fakeBrowser())
    expect(await plain.call('headless_browser_scroll', { axId: 'ref_7' })).toEqual(SCROLLED)
    expect(await plain.call('headless_browser_scroll', { selector: '.plan', axId: 'ref_7' })).toEqual({ error: 'give one of selector and axId, not both' })
    for (const args of [{ selector: '.plan', deltaY: 300 }, { axId: 'ref_7', x: 10, y: 10 }]) {
      expect(await plain.call('headless_browser_scroll', args)).toEqual({
        error: 'give selector or axId to scroll an element into view, or a distance or edge to scroll by, not both',
      })
    }
    const refused = bench(fakeBrowser({
      scrollTo: async () => {
        throw new ActionRefusedError({
          rule: 'visibility', url: 'https://example.com/', ref: '.ghost', name: { untrusted: 'https://example.com', content: 'Ghost' },
          reason: 'the element scored 0.00', hint: 'read the page', failing: ['display'],
        })
      },
    }))
    expect(await refused.call('headless_browser_scroll', { selector: '.ghost' })).toMatchObject({ blocked: { rule: 'visibility' } })
  })

  it('scrolls by a nonzero deltaY that arrives beside the edge a model must fill in', async () => {
    // Under strict tool schemas a model sends every argument, and `to` has no empty value, so
    // a 2026-11-26 Maverick Power run sent this exact call 226 times and was refused each time.
    const scroll = vi.fn(async (_request: ScrollRequest, _tab?: string) => SCROLLED)
    const tools = bench(fakeBrowser({ scroll }))
    expect(await tools.call('headless_browser_scroll', { deltaY: -2400, tab: 't7', to: 'top', x: 850, y: 530 })).toEqual(SCROLLED)
    expect(scroll).toHaveBeenCalledWith({ x: 850, y: 530, deltaY: -2400 }, 't7')
    await tools.call('headless_browser_scroll', { deltaY: 490, to: 'top' })
    expect(scroll).toHaveBeenLastCalledWith({ deltaY: 490 }, undefined)
  })

  it('refuses a half-named point, a negative point, and an oversized distance', async () => {
    const tools = bench(fakeBrowser())
    expect(await tools.call('headless_browser_scroll', { x: 10, deltaY: 100 })).toEqual({
      error: 'give both x and y, or neither',
    })
    expect(await tools.call('headless_browser_scroll', { x: -1, y: 10, deltaY: 100 })).toEqual({
      error: 'x and y must not be negative',
    })
    expect(await tools.call('headless_browser_scroll', { deltaY: 100_001 })).toEqual({
      error: 'deltaY must be within ±100000 pixels',
    })
  })

  it('refuses to scroll while the user holds the page', async () => {
    const scroll = vi.fn(async () => SCROLLED)
    const tools = bench(fakeBrowser({ scroll }))
    tools.takeover.take('reading the invoice')
    expect(await tools.call('headless_browser_scroll', { deltaY: 200 })).toEqual({
      error: 'the user holds the browser (reading the invoice); call headless_browser_hand_back when they are done',
    })
    expect(scroll).not.toHaveBeenCalled()
  })
})

describe('calls that fill every optional argument', () => {
  it('drops blank optional strings and keeps a required one as sent', () => {
    const schema = { type: 'object', properties: {}, required: ['text'] }
    expect(withoutBlankOptionals(schema, { text: '', tab: '', selector: ' ', x: 0, allowOrigin: false })).toEqual({ text: '', x: 0, allowOrigin: false })
    const untouched = { selector: '#a' }
    expect(withoutBlankOptionals(schema, untouched)).toBe(untouched)
  })

  it('clicks the selector when axId, tab, and the point are filler', async () => {
    const click = vi.fn(async (_request: unknown, _tab?: string) => HIT)
    const tools = bench(fakeBrowser({ click }))
    expect(await tools.call('headless_browser_click', { selector: 'a.next', axId: '', x: 0, y: 0, tab: '', allowOrigin: false })).toMatchObject({ clicked: 'a.next' })
    expect(await tools.call('headless_browser_click', { selector: 'a.next', axId: '', x: -1, y: -1, tab: 't3', allowOrigin: false })).toMatchObject({ clicked: 'a.next' })
    expect(await tools.call('headless_browser_click', { selector: '', axId: '', x: 378, y: 390, tab: 't4', allowOrigin: false })).toMatchObject({ clicked: 'a.next' })
    expect(click.mock.calls).toEqual([
      [{ selector: 'a.next', allowOrigin: false }, undefined, LEFT_CLICK],
      [{ selector: 'a.next', allowOrigin: false }, 't3', LEFT_CLICK],
      [{ point: { x: 378, y: 390 }, allowOrigin: false }, 't4', LEFT_CLICK],
    ])
  })

  it('names what clashes when a call gives two targets or none', async () => {
    const click = vi.fn(async () => HIT)
    const tools = bench(fakeBrowser({ click }))
    expect(await tools.call('headless_browser_click', { selector: 'a', x: 10, y: 20 })).toEqual({
      error: 'give exactly one target, not selector and x/y: leave the others out or empty',
    })
    expect(await tools.call('headless_browser_click', { selector: '', axId: '', tab: '' })).toEqual({ error: 'give a target: selector, axId, or x with y' })
    // Typing without a target goes in at the caret of the focused field.
    expect(await tools.call('headless_browser_type', { text: 'hello', enter: true })).toEqual({ typed: 'the focused field', url: 'https://example.com/next' })
    const type = definitionOf(tools, 'headless_browser_type')
    expect(type.presentCall?.({ text: 'hi' })).toMatchObject({ title: 'Type into the focused field' })
    expect(type.presentCall?.({ text: 'hi', x: 1, y: 2 })).toMatchObject({ title: 'Type into a point' })
    expect(click).not.toHaveBeenCalled()
  })

  it('types an empty text, scrolls to the bottom past a zero delta, and closes the active tab for a blank tab', async () => {
    const fill = vi.fn(async (_request: unknown, _text: string, _tab?: string) => HIT)
    const scroll = vi.fn(async (_request: ScrollRequest, _tab?: string) => SCROLLED)
    const closeTab = vi.fn(async (_tab?: string): Promise<ClosedTab> => ({ closed: 't1', replaced: true, tabs: [] }))
    const tools = bench(fakeBrowser({ fill, scroll, closeTab }))
    await tools.call('headless_browser_type', { selector: '#q', axId: '', x: 0, y: 0, text: '', tab: '' })
    expect(fill).toHaveBeenCalledWith({ selector: '#q' }, '', undefined)
    await tools.call('headless_browser_scroll', { to: 'bottom', deltaY: 0, x: 0, y: 0, tab: '' })
    expect(scroll).toHaveBeenCalledWith({ to: 'bottom' }, undefined)
    await tools.call('headless_browser_close', { tab: '' })
    expect(closeTab).toHaveBeenCalledWith(undefined)
  })
})

describe('page actions and control', () => {
  it('forwards open, click, and type to the browser and wraps page data', async () => {
    const open = vi.fn(async (_url: string, newTab?: boolean, _allowOrigin?: boolean, tab?: string) =>
      ({ url: 'https://example.com/', title: 'Example', tab: newTab === true ? 't2' : tab ?? 't1' }))
    const click = vi.fn(async (_request: unknown, _tab?: string) => HIT)
    const fill = vi.fn(async (_request: unknown, _text: string, _tab?: string) => HIT)
    const tools = bench(fakeBrowser({ open, click, fill }))
    expect(await tools.call('headless_browser_open', { url: 'https://example.com/', newTab: true }))
      .toEqual({ url: 'https://example.com/', tab: 't2', title: { untrusted: 'https://example.com', content: 'Example' } })
    expect(open).toHaveBeenCalledWith('https://example.com/', true, false, undefined, undefined, false)
    expect(await tools.call('headless_browser_open', { url: 'https://example.com/', tab: 't3', force: true }))
      .toMatchObject({ tab: 't3' })
    expect(open).toHaveBeenLastCalledWith('https://example.com/', false, false, 't3', undefined, true)
    expect(await tools.call('headless_browser_click', { selector: 'a.next', tab: 't2', allowOrigin: true }))
      .toEqual({ clicked: 'a.next', url: 'https://example.com/next' })
    expect(click).toHaveBeenCalledWith({ selector: 'a.next', allowOrigin: true }, 't2', LEFT_CLICK)
    expect(await tools.call('headless_browser_type', { selector: '#q', text: '作业' })).toEqual({ typed: 'a.next', url: 'https://example.com/next' })
    expect(fill).toHaveBeenCalledWith({ selector: '#q' }, '作业', undefined)
  })

  it('asks the browser to press Enter only when the type sets enter', async () => {
    const fill = vi.fn(async (_request: unknown, _text: string, _tab?: string, _options?: unknown) => HIT)
    const tools = bench(fakeBrowser({ fill }))
    await tools.call('headless_browser_type', { selector: '#school', text: 'New York University', enter: true, tab: 't2' })
    expect(fill).toHaveBeenLastCalledWith({ selector: '#school' }, 'New York University', 't2', { enter: true })
    await tools.call('headless_browser_type', { selector: '#school', text: 'New York University', enter: false })
    expect(fill).toHaveBeenLastCalledWith({ selector: '#school' }, 'New York University', undefined)
  })

  it('hands the browser the résumé title for an experience title field, with or without Enter', async () => {
    const fill = vi.fn(async (_request: unknown, _text: string, _tab?: string, _options?: unknown) => HIT)
    const tools = bench(fakeBrowser({ fill }))
    await tools.call('headless_browser_type', { selector: '#title', text: 'Application Engineer Intern', resumeTitle: 'Engineer Intern' })
    expect(fill).toHaveBeenLastCalledWith({ selector: '#title' }, 'Application Engineer Intern', undefined, { resumeTitle: 'Engineer Intern' })
    await tools.call('headless_browser_type', { selector: '#title', text: 'Application Engineer Intern', resumeTitle: 'Engineer Intern', enter: true })
    expect(fill).toHaveBeenLastCalledWith({ selector: '#title' }, 'Application Engineer Intern', undefined, { enter: true, resumeTitle: 'Engineer Intern' })
  })

  it('refuses a page action while the user holds the page, and hands back after it', async () => {
    const click = vi.fn(async () => HIT)
    const tools = bench(fakeBrowser({ click }))
    tools.takeover.take('')
    expect(await tools.call('headless_browser_click', { selector: '#x' })).toEqual({
      error: 'the user holds the browser; call headless_browser_hand_back when they are done',
    })
    expect(click).not.toHaveBeenCalled()
    expect(await tools.call('headless_browser_hand_back', {})).toEqual({ holder: 'agent' })
    expect(await tools.call('headless_browser_click', { selector: '#x' })).toMatchObject({ clicked: 'a.next' })
  })

  it('reads cookies for one domain and returns the header a plain HTTP fetch sends', async () => {
    const cookies = vi.fn(async (_domain?: string) => COOKIES)
    const tools = bench(fakeBrowser({ cookies }))
    const definition = definitionOf(tools, 'headless_browser_cookies')
    expect(definition.parameters).toMatchObject({ properties: { domain: { type: 'string' } } })
    expect(await tools.call('headless_browser_cookies', { domain: 'example.com' })).toEqual(COOKIES)
    expect(cookies).toHaveBeenCalledWith('example.com')
    expect(await tools.call('headless_browser_cookies', {})).toEqual(COOKIES)
    expect(definition.presentCall?.({ domain: 'example.com' })).toMatchObject({ title: 'Read cookies for example.com', kind: 'read' })
    expect(definition.presentCall?.({})).toMatchObject({ title: 'Read cookies' })
  })

  it('reports a cookie read that failed as an error result', async () => {
    const tools = bench(fakeBrowser({ cookies: async () => { throw new Error('context is gone') } }))
    expect(await tools.call('headless_browser_cookies', {})).toEqual({ error: 'reading cookies failed: context is gone' })
  })

  it('adds a keepalive with every argument the caller gave', async () => {
    const keepalives = fakeKeepalives()
    const tools = bench(fakeBrowser(), keepalives)
    expect(await tools.call('headless_browser_keepalive', {
      action: 'add',
      url: 'https://example.com/',
      domain: 'example.com',
      everyMinutes: 30,
      label: 'mail',
      expect: [{ expectText: 'Inbox' }],
    })).toEqual({ keepalive: KEPT })
    expect(keepalives.added).toEqual([{
      url: 'https://example.com/',
      domain: 'example.com',
      everyMinutes: 30,
      label: 'mail',
      expect: [{ expectText: 'Inbox' }],
    }])
    expect(await tools.call('headless_browser_keepalive', { action: 'add', url: 'https://example.com/a' }))
      .toEqual({ keepalive: KEPT })
    expect(keepalives.added[1]).toEqual({ url: 'https://example.com/a' })
  })

  it('lists, removes, and forces one check of a keepalive', async () => {
    const remove = vi.fn(async (_id: string) => {})
    const check = vi.fn(async (_id: string) => ({ ...KEPT, state: 'recovering' as const, consecutiveFailures: 1, reason: 'sso_redirect:sso.example.com' }))
    const tools = bench(fakeBrowser(), fakeKeepalives({ remove, check }))
    expect(await tools.call('headless_browser_keepalive', { action: 'list' })).toEqual({ keepalives: [KEPT] })
    expect(await tools.call('headless_browser_keepalive', { action: 'remove', id: 'k1' })).toEqual({ removed: 'k1' })
    expect(remove).toHaveBeenCalledWith('k1')
    expect(await tools.call('headless_browser_keepalive', { action: 'check', id: 'k1' }))
      .toMatchObject({ keepalive: { state: 'recovering', consecutiveFailures: 1, reason: 'sso_redirect:sso.example.com' } })
    expect(check).toHaveBeenCalledWith('k1')
  })

  it('names the argument a keepalive call is missing', async () => {
    const tools = bench(fakeBrowser())
    expect(await tools.call('headless_browser_keepalive', { action: 'add' })).toEqual({ error: 'add needs a url' })
    expect(await tools.call('headless_browser_keepalive', { action: 'remove' })).toEqual({ error: 'remove needs an id' })
    expect(await tools.call('headless_browser_keepalive', { action: 'check' })).toEqual({ error: 'check needs an id' })
  })

  it('reports a refused keepalive request with the reason the store gave', async () => {
    const tools = bench(fakeBrowser(), fakeKeepalives({
      add: async () => { throw new KeepaliveError('k1 (mail) already visits https://example.com/') },
      check: async () => { throw new KeepaliveError('no keepalive named k9') },
    }))
    expect(await tools.call('headless_browser_keepalive', { action: 'add', url: 'https://example.com/' }))
      .toEqual({ error: 'k1 (mail) already visits https://example.com/' })
    expect(await tools.call('headless_browser_keepalive', { action: 'check', id: 'k9' }))
      .toEqual({ error: 'no keepalive named k9' })
  })

  it('titles a keepalive call by what it does', () => {
    const tools = bench(fakeBrowser())
    const keepalive = definitionOf(tools, 'headless_browser_keepalive')
    expect(keepalive.parameters).toMatchObject({
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['add', 'remove', 'list', 'check'] },
        everyMinutes: { type: 'integer' },
      },
    })
    expect(keepalive.presentCall?.({ action: 'add', url: 'https://example.com/' })).toMatchObject({ title: 'Keep https://example.com/ alive' })
    expect(keepalive.presentCall?.({ action: 'add' })).toMatchObject({ title: 'Keep a page alive' })
    expect(keepalive.presentCall?.({ action: 'list' })).toMatchObject({ title: 'List keepalives' })
    expect(keepalive.presentCall?.({ action: 'remove', id: 'k1' })).toMatchObject({ title: 'Remove keepalive k1' })
    expect(keepalive.presentCall?.({ action: 'check', id: 'k1' })).toMatchObject({ title: 'Check keepalive k1' })
  })

  it('hands the page over with its URL and a reason, and refuses an empty reason', async () => {
    const tools = bench(fakeBrowser())
    expect(await tools.call('headless_browser_hand_over', { reason: 'sign in' })).toEqual({
      url: 'http://127.0.0.1:3081/headless-browser',
      holder: 'human',
      reason: 'sign in',
    })
    expect(tools.takeover.holder).toBe('human')
    expect(await tools.call('headless_browser_hand_over', { reason: '   ' })).toEqual({ error: 'reason must not be empty' })
  })
})

describe('registering a tool', () => {
  it('passes an argument that is not an object through unchanged', () => {
    const schema = { type: 'object', properties: {} }
    const list = ['', 'a']
    expect(withoutBlankOptionals(schema, null)).toBeNull()
    expect(withoutBlankOptionals(schema, 'raw')).toBe('raw')
    expect(withoutBlankOptionals(schema, list)).toBe(list)
  })

  it('gives the result presenter and the concurrency check the call without its blank optionals, and adds no call presenter the tool lacks', () => {
    const registered = new Map<string, ToolDefinition>()
    const ctx = new Context()
    ctx.provide('tools', {
      register(definition: ToolDefinition) {
        registered.set(definition.name, definition)
        return () => { registered.delete(definition.name) }
      },
    })
    const seen: unknown[] = []
    registerTool(ctx, defineTool({
      name: 'headless_browser_probe',
      description: 'A tool with a result presenter and a concurrency check but no call presenter.',
      parameters: {
        tab: { type: 'string' },
        text: { type: 'string', required: true },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
        render: renderJson,
      },
      execute: async () => ({ ok: true }),
      presentResult: (args) => {
        seen.push(args)
        return { card: 'generic', title: 'Probed' }
      },
      isConcurrencySafe: (args) => {
        seen.push(args)
        return args.tab === undefined
      },
    }))
    const definition = registered.get('headless_browser_probe')
    expect(definition).not.toHaveProperty('presentCall')
    expect(definition?.isConcurrencySafe?.({ tab: '', text: '' })).toBe(true)
    expect(definition?.isConcurrencySafe?.({ tab: 't2', text: '' })).toBe(false)
    expect(definition?.presentResult?.({ tab: ' ', text: 'x' }, { content: [], isError: false })).toEqual({ card: 'generic', title: 'Probed' })
    expect(seen).toEqual([{ text: '' }, { tab: 't2', text: '' }, { text: 'x' }])
  })
})

describe('failures and targets', () => {
  it('rethrows a thrown value that is not an Error, since no message can be read from it', () => {
    expect(() => failure('reading the page', 'gone')).toThrow('gone')
  })

  it('names an accessibility id, a point, or the page as the target of a message', () => {
    expect(describeTarget({ axId: 'e12' })).toBe('e12')
    expect(describeTarget({ point: { x: 10, y: 20 } })).toBe('point (10, 20)')
    expect(describeTarget({})).toBe('the page')
  })

  it('refuses a point that names only one coordinate', async () => {
    const click = vi.fn(async () => HIT)
    const fill = vi.fn(async () => HIT)
    const tools = bench(fakeBrowser({ click, fill }))
    expect(await tools.call('headless_browser_click', { x: 10 })).toEqual({ error: 'give both x and y, or neither' })
    expect(await tools.call('headless_browser_type', { y: 10, text: 'a' })).toEqual({ error: 'give both x and y, or neither' })
    expect(click).not.toHaveBeenCalled()
    expect(fill).not.toHaveBeenCalled()
  })

  it('names the accessibility id when a click on it fails', async () => {
    const click = vi.fn(async (_request: unknown, _tab?: string): Promise<ActionOutcome> => { throw new Error('the page went away') })
    const tools = bench(fakeBrowser({ click }))
    expect(await tools.call('headless_browser_click', { axId: 'e12' })).toEqual({ error: 'clicking e12 failed: the page went away' })
    expect(click).toHaveBeenCalledWith({ axId: 'e12' }, undefined, LEFT_CLICK)
  })
})

describe('opening a bare host and moving through history', () => {
  it('gives a bare host https and leaves a URL that names its scheme as written', () => {
    expect(withScheme('example.com/jobs')).toBe('https://example.com/jobs')
    expect(withScheme('  localhost:3000/apply ')).toBe('https://localhost:3000/apply')
    expect(withScheme('example.com:8443')).toBe('https://example.com:8443')
    expect(withScheme('http://example.com')).toBe('http://example.com')
    expect(withScheme('data:text/html,<p>hi')).toBe('data:text/html,<p>hi')
    expect(withScheme('about:blank')).toBe('about:blank')
    expect(withScheme('mailto:a@example.com')).toBe('mailto:a@example.com')
    expect(withScheme('1a:b')).toBe('https://1a:b')
    expect(withScheme(':8080')).toBe('https://:8080')
    expect(withScheme('  ')).toBe('  ')
  })

  it('opens a bare host over https', async () => {
    const open = vi.fn(async (url: string) => ({ url, title: 'Jobs', tab: 't1' }))
    const tools = bench(fakeBrowser({ open }))
    expect(await tools.call('headless_browser_open', { url: 'example.com/jobs' })).toMatchObject({ url: 'https://example.com/jobs' })
    expect(open).toHaveBeenCalledWith('https://example.com/jobs', false, false, undefined, undefined, false)
  })

  it('takes back and forward as history steps in the named tab, and refuses them in a new tab', async () => {
    const history = vi.fn(async (_direction: 'back' | 'forward', _allowOrigin?: boolean, tab?: string) =>
      ({ url: 'https://example.com/list', title: 'List', tab: tab ?? 't1' }))
    const open = vi.fn(async () => ({ url: 'https://example.com/', title: 'Example', tab: 't1' }))
    const tools = bench(fakeBrowser({ history, open }))
    expect(await tools.call('headless_browser_open', { url: ' Back ', tab: 't2' })).toEqual({
      url: 'https://example.com/list',
      tab: 't2',
      title: { untrusted: 'https://example.com', content: 'List' },
    })
    await tools.call('headless_browser_open', { url: 'forward', allowOrigin: true, force: true })
    expect(history.mock.calls).toEqual([['back', false, 't2', false], ['forward', true, undefined, true]])
    expect(await tools.call('headless_browser_open', { url: 'back', newTab: true })).toEqual({
      error: 'back moves an open tab through its history; leave newTab out',
    })
    expect(open).not.toHaveBeenCalled()
  })

  it('reports a history step the browser could not take', async () => {
    const tools = bench(fakeBrowser({ history: async () => { throw new Error('the tab has no page to go forward to') } }))
    expect(await tools.call('headless_browser_open', { url: 'forward' })).toEqual({ error: 'going forward failed: the tab has no page to go forward to' })
  })

  it('names a history step on the card', () => {
    const definition = definitionOf(bench(fakeBrowser({})), 'headless_browser_open')
    expect(definition.presentCall?.({ url: 'back' })).toEqual({ card: 'generic', title: 'Go back', kind: 'execute' })
    expect(definition.presentCall?.({ url: 'FORWARD' })).toEqual({ card: 'generic', title: 'Go forward', kind: 'execute' })
    expect(definition.presentCall?.({ url: 'example.com' })).toMatchObject({ title: 'Open example.com', rawInput: 'example.com' })
  })
})

describe('click presses', () => {
  it('forwards a right, double, or triple click and the keys held, in any spelling Claude in Chrome takes', async () => {
    const click = vi.fn(async (_request: unknown, _tab?: string, _press?: unknown) => HIT)
    const tools = bench(fakeBrowser({ click }))
    await tools.call('headless_browser_click', { selector: 'a.next', button: 'right' })
    await tools.call('headless_browser_click', { selector: 'a.next', clickCount: 2 })
    await tools.call('headless_browser_click', { x: 10, y: 20, clickCount: 3, modifiers: ' Ctrl + shift+CMD+control ' })
    await tools.call('headless_browser_click', { selector: 'a.next', modifiers: 'alt+option+win+windows+meta+command' })
    await tools.call('headless_browser_click', { selector: 'a.next', button: 'left', clickCount: 0, modifiers: '' })
    expect(click.mock.calls.map(call => call[2])).toEqual([
      { button: 'right', clickCount: 1, modifiers: [] },
      { button: 'left', clickCount: 2, modifiers: [] },
      { button: 'left', clickCount: 3, modifiers: ['Control', 'Shift', 'Meta'] },
      { button: 'left', clickCount: 1, modifiers: ['Alt', 'Meta'] },
      LEFT_CLICK,
    ])
  })

  it('refuses a key it does not know and a count past three before anything is clicked', async () => {
    const click = vi.fn(async () => HIT)
    const tools = bench(fakeBrowser({ click }))
    expect(await tools.call('headless_browser_click', { selector: 'a.next', modifiers: 'ctrl+hyper' })).toEqual({
      error: 'unknown modifier "hyper": join ctrl, shift, alt, or cmd with +, as in ctrl+shift',
    })
    expect(await tools.call('headless_browser_click', { selector: 'a.next', clickCount: 4 })).toEqual({
      error: 'clickCount must be 1, 2 (a double click), or 3 (a triple click)',
    })
    expect(await tools.call('headless_browser_click', { selector: 'a.next', modifiers: 'constructor' })).toMatchObject({ error: expect.stringContaining('"constructor"') as string })
    expect(click).not.toHaveBeenCalled()
  })

  it('names the press on the card', () => {
    const definition = definitionOf(bench(fakeBrowser({})), 'headless_browser_click')
    expect(definition.presentCall?.({ selector: 'a.next', button: 'right' })).toMatchObject({ title: 'Right-click a.next' })
    expect(definition.presentCall?.({ axId: 'ref_2', clickCount: 2 })).toMatchObject({ title: 'Double-click ref_2' })
    expect(definition.presentCall?.({ x: 1, y: 2, clickCount: 3, modifiers: ' shift ' })).toMatchObject({ title: 'Triple-click with shift (1, 2)' })
    expect(definition.presentCall?.({ selector: 'a.next', modifiers: ' ' })).toMatchObject({ title: 'Click a.next' })
  })
})

describe('results that carry every optional field', () => {
  it('reports the next window and the embedded pages of a read', async () => {
    const frames = [{ url: 'https://forms.example.com/apply', width: 800, height: 600 }]
    const tools = bench(fakeBrowser({ read: async () => ({ ...READ, nextOffset: 12, frames }) }))
    expect(await tools.call('headless_browser_read', {})).toEqual({ ...READ_WRAPPED, nextOffset: 12, frames })
  })

  it('reports a coordinate click by its point, with the note on what it hit and the popups it opened', async () => {
    const click = vi.fn(async (_request: unknown, _tab?: string): Promise<ActionOutcome> => ({
      url: 'https://example.com/signin',
      point: { x: 10, y: 20, name: 'Continue with Google', score: 0.9, note: 'the point hit a button' },
      popups: [{ tab: 't3', opener: 't1', url: 'https://accounts.example.com/' }],
    }))
    const tools = bench(fakeBrowser({ click }))
    expect(await tools.call('headless_browser_click', { x: 10, y: 20 })).toEqual({
      clicked: 'point (10, 20)',
      url: 'https://example.com/signin',
      note: 'the point hit a button',
      popups: [{ tab: 't3', opener: 't1', url: 'https://accounts.example.com/' }],
    })
    expect(click).toHaveBeenCalledWith({ point: { x: 10, y: 20 } }, undefined, LEFT_CLICK)
  })

  it('reports a typed point with nothing notable about it, and the option a select chose', async () => {
    const fill = async (): Promise<ActionOutcome> => ({
      url: 'https://example.com/form',
      point: { x: 30, y: 40, name: '' },
      selected: 'Canada',
    })
    const tools = bench(fakeBrowser({ fill }))
    expect(await tools.call('headless_browser_type', { x: 30, y: 40, text: 'Canada' })).toEqual({
      typed: 'point (30, 40)',
      url: 'https://example.com/form',
      selected: { untrusted: 'https://example.com', content: 'Canada' },
    })
  })

  it('reports the state a checkbox was left in and the state it showed before', async () => {
    const fill = async (): Promise<ActionOutcome> => ({ url: 'https://example.com/form', checked: true, previous: 'mixed' })
    const tools = bench(fakeBrowser({ fill }))
    expect(await tools.call('headless_browser_type', { selector: '#terms', text: 'true' })).toEqual({
      typed: '#terms',
      url: 'https://example.com/form',
      checked: true,
      previous: 'mixed',
    })
  })

  it('reports the chosen element only when the guard picked it over another match', async () => {
    const click = async (): Promise<ActionOutcome> => ({
      url: HIT.url,
      target: { ref: 'a.next', index: 0, name: 'Next', score: 1, runnerUpScore: 0.2 },
    })
    const tools = bench(fakeBrowser({ click }))
    expect(await tools.call('headless_browser_click', { selector: 'a.next' })).toEqual({
      clicked: 'a.next',
      url: HIT.url,
      target: { index: 0, name: { untrusted: 'https://example.com', content: 'Next' }, score: 1, runnerUpScore: 0.2 },
    })
  })

  it('reports a refusal with only the fields the guard set', async () => {
    const blocked = {
      rule: 'sensitive' as const,
      url: 'https://example.com/account',
      ref: '#delete',
      name: { untrusted: 'https://example.com', content: 'Delete account' },
      reason: 'the target matches the sensitive action "delete"',
      hint: 'hand over',
      failing: [],
    }
    const click = async (): Promise<ActionOutcome> => { throw new ActionRefusedError(blocked) }
    const tools = bench(fakeBrowser({ click }))
    expect(await tools.call('headless_browser_click', { selector: '#delete' })).toEqual({ blocked })
  })

  it('reports a refusal with its score, threshold, failed tests, and what covers the target', async () => {
    const factors = {
      display: 1, visibility: 1, pointerEvents: 1, ariaHidden: 1, opacity: 1, viewport: 1, occlusion: 0.1, area: 1, clipping: 1,
    }
    const blocked = {
      rule: 'visibility' as const,
      url: 'https://example.com/form',
      ref: '#submit',
      name: { untrusted: 'https://example.com', content: 'Continue' },
      reason: 'the element scored 0.10',
      hint: 'close the banner first',
      score: 0.1,
      threshold: 0.5,
      failing: ['occlusion'],
      factors,
      coveredBy: { untrusted: 'https://example.com', content: 'Accept cookies' },
      markup: { untrusted: 'https://example.com', content: '<button id="submit"> in <form>; under <div id="banner"> in <body>' },
    }
    const click = async (): Promise<ActionOutcome> => { throw new ActionRefusedError(blocked) }
    const tools = bench(fakeBrowser({ click }))
    expect(await tools.call('headless_browser_click', { selector: '#submit' })).toEqual({ blocked })
  })
})

describe('call titles', () => {
  it('titles a click and a type by the target they name', () => {
    const tools = bench(fakeBrowser())
    const click = definitionOf(tools, 'headless_browser_click')
    const type = definitionOf(tools, 'headless_browser_type')
    expect(click.presentCall?.({ axId: 'e12' })).toMatchObject({ title: 'Click e12' })
    expect(click.presentCall?.({ x: 10, y: 20 })).toMatchObject({ title: 'Click (10, 20)' })
    expect(click.presentCall?.({ x: 10 })).toMatchObject({ title: 'Click (10, 0)' })
    expect(click.presentCall?.({})).toMatchObject({ title: 'Click a point' })
    expect(type.presentCall?.({ axId: 'e12', text: 'a' })).toMatchObject({ title: 'Type into e12' })
    expect(type.presentCall?.({ x: 10, y: 20, text: 'a' })).toMatchObject({ title: 'Type into a point' })
  })

  it('titles a scroll by its edge and a close by its tab', () => {
    const tools = bench(fakeBrowser())
    expect(definitionOf(tools, 'headless_browser_scroll').presentCall?.({ to: 'bottom' })).toMatchObject({ title: 'Scroll to bottom' })
    expect(definitionOf(tools, 'headless_browser_scroll').presentCall?.({ selector: '.plan' })).toMatchObject({ title: 'Scroll to .plan' })
    expect(definitionOf(tools, 'headless_browser_scroll').presentCall?.({ axId: 'ref_7' })).toMatchObject({ title: 'Scroll to ref_7' })
    expect(definitionOf(tools, 'headless_browser_scroll').presentCall?.({ deltaY: 300 })).toMatchObject({ title: 'Scroll the page' })
    expect(definitionOf(tools, 'headless_browser_close').presentCall?.({ tab: 't2' })).toMatchObject({ title: 'Close tab t2' })
  })
})


describe('tab discovery and resume', () => {
  it('lists tabs even during takeover, but refuses to activate or reload one then', async () => {
    const tools = bench(fakeBrowser())
    await tools.call('headless_browser_hand_over', { reason: 'owner checking the form' })
    expect(await tools.call('headless_browser_tabs', {})).toEqual({ tabs: [{
      id: 't1', url: 'https://example.com/', title: { untrusted: 'https://example.com', content: 'Example' },
      openedAt: '2026-01-01T00:00:00.000Z', lastNavigatedAt: '2026-01-01T00:00:01.000Z', active: true,
    }] })
    expect(JSON.stringify(await tools.call('headless_browser_resume', { tab: 't1' }))).toContain('owner checking the form')
  })

  it('opens a blank tab first when none is open and the call asks for one', async () => {
    const open: ListedTab[] = []
    const page = vi.fn(async () => {
      open.push({ id: 't1', url: 'about:blank', title: '', openedAt: '2026-01-01T00:00:00.000Z', lastNavigatedAt: '2026-01-01T00:00:00.000Z', active: true })
      return {}
    })
    const tools = bench(fakeBrowser({ listTabs: async () => [...open], page }))
    expect(await tools.call('headless_browser_tabs', {})).toEqual({ tabs: [] })
    expect(page).not.toHaveBeenCalled()
    expect(await tools.call('headless_browser_tabs', { createIfEmpty: true })).toMatchObject({ tabs: [{ id: 't1', url: 'about:blank', active: true }] })
    await tools.call('headless_browser_tabs', { createIfEmpty: true })
    expect(page).toHaveBeenCalledTimes(1)
  })

  it('requires one selector and sends either an id or a URL substring to the context', async () => {
    const resume = vi.fn<ToolBrowser['resumeTab']>(async () => ({ tab: 't1', url: 'https://example.com/', title: 'Example', hasForm: true }))
    const tools = bench(fakeBrowser({ resumeTab: resume }))
    for (const args of [{}, { tab: 't1', urlSubstring: 'example.com' }]) {
      expect(await tools.call('headless_browser_resume', args)).toEqual({ error: 'give exactly one of tab or urlSubstring' })
    }
    expect(resume).not.toHaveBeenCalled()
    for (const args of [{ tab: 't1' }, { urlSubstring: 'example.com' }]) {
      expect(await tools.call('headless_browser_resume', args)).toMatchObject({ tab: 't1', hasForm: true, title: { content: 'Example' } })
      expect(resume).toHaveBeenLastCalledWith(args)
    }
  })
})
