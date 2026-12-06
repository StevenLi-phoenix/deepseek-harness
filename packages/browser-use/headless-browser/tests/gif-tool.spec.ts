/**
 * The GIF tool and the recorded browser actions over a stand-in browser: what
 * each action names on its frame, when a frame is added, and what start, stop,
 * export, and clear answer.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { Context } from '@deepseek-ai/cordis'
import { assertSupportedJsonSchema, defineTool, validateJsonSchemaValue, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActionRefusedError } from '../src/guard.ts'
import { GifRecorder } from '../src/gif.ts'
import { actionLabel, autoGifTool, recordedTool, registerGifTool, type GifBrowser } from '../src/gif-tool.ts'
import type { SessionGifs } from '../src/session-gifs.ts'
import { TakeoverState } from '../src/takeover.ts'

/**
 * The run context a tool body receives. The ids are minted here because the
 * executor that normally brands them is not in the test.
 */
const EXEC: ToolRunContext = {
  callId: 'gif-call' as ToolRunContext['callId'],
  rootCallId: 'gif-call' as ToolRunContext['rootCallId'],
  name: 'gif',
  arguments: {},
  token: Symbol('gif') as ToolRunContext['token'],
  signal: new AbortController().signal,
  deferContext() {},
  concludeTurn() {},
}

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const FRAME = await sharp({ create: { width: 320, height: 200, channels: 3, background: '#ffffff' } }).jpeg().toBuffer()

function setup(overrides: Partial<GifBrowser> = {}, extra: { readonly typed?: boolean; readonly autoDir?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-gif-tool-'))
  roots.push(dir)
  const pages: (string | undefined)[] = []
  const browser: GifBrowser = {
    page: async (tab) => { pages.push(tab); return { screenshot: async () => FRAME } },
    dropFile: async at => ({ url: 'https://docs.example.com/d/1', point: { ...at, name: 'Drop here', score: 1 } }),
    ...overrides,
  }
  const recorder = new GifRecorder()
  const log = { info: vi.fn(), warn: vi.fn() }
  const definitions = new Map<string, ToolDefinition>()
  const ctx = new Context()
  ctx.provide('tools', {
    register(definition: ToolDefinition) {
      definitions.set(definition.name, definition)
      return () => { definitions.delete(definition.name) }
    },
  })
  const takeover = new TakeoverState()
  registerGifTool(ctx, { browser, takeover, recorder, snapshotDir: join(dir, 'snapshots'), log, ...extra })
  const gif = definitions.get('headless_browser_gif')
  if (gif === undefined) throw new Error('no gif tool')
  return {
    dir, pages, recorder, log, takeover, gif, browser,
    async call(args: object): Promise<unknown> {
      const value = await gif.execute(args, EXEC)
      // The pipeline refuses a result its output schema does not admit, so every call here is held to it too.
      expect(validateJsonSchemaValue(gif.output.schema, JSON.parse(JSON.stringify(value)))).toEqual([])
      return value
    },
  }
}

/** A stand-in browser tool that answers with what a test gives it. */
/** What a stand-in tool answers. */
type Answer = Readonly<Record<string, boolean | string | Readonly<Record<string, string>>>>

function tool(name: string, answer: Answer = { ok: true }): ToolDefinition {
  return defineTool({
    name,
    description: name,
    parameters: {
      tab: { type: 'string' }, url: { type: 'string' }, text: { type: 'string' }, selector: { type: 'string' }, axId: { type: 'string' },
      to: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, toX: { type: 'number' }, toY: { type: 'number' },
      width: { type: 'integer' }, height: { type: 'integer' },
    },
    output: { schema: { type: 'json' }, render: () => [] },
    execute: async () => answer,
  })
}

describe('recorded browser actions', () => {
  it('adds a frame named by each action and its target after a call that succeeds, while a recording runs', async () => {
    const bench = setup()
    bench.recorder.start()
    const calls: [string, object][] = [
      ['headless_browser_open', { url: 'https://shop.example.com/' }],
      ['headless_browser_click', { selector: '#go', tab: 't2' }],
      ['headless_browser_click', { x: 10, y: 20 }],
      ['headless_browser_type', { axId: 'ref_3' }],
      ['headless_browser_key', { text: 'Enter' }],
      ['headless_browser_hover', {}],
      ['headless_browser_drag', { x: 1, y: 2, toX: 3, toY: 4 }],
      ['headless_browser_scroll', { selector: '.plan' }],
      ['headless_browser_scroll', { axId: 'ref_9' }],
      ['headless_browser_scroll', { to: 'bottom' }],
      ['headless_browser_scroll', {}],
      ['headless_browser_snapshot', {}],
      ['headless_browser_upload', { selector: '#cv' }],
      ['headless_browser_upload_image', { x: 5, y: 6 }],
      ['headless_browser_javascript', {}],
      ['headless_browser_resize', { width: 390, height: 844 }],
    ]
    for (const [name, args] of calls) await recordedTool(tool(name), bench).execute(args, EXEC)
    expect(bench.recorder.frames.map(frame => frame.action)).toEqual([
      { label: 'Open https://shop.example.com/' },
      { label: 'Click #go' },
      { label: 'Click (10, 20)', point: { x: 10, y: 20 } },
      { label: 'Type into ref_3' },
      { label: 'Press Enter' },
      { label: 'Hover over the page' },
      { label: 'Drag', point: { x: 1, y: 2 }, to: { x: 3, y: 4 } },
      { label: 'Scroll .plan' },
      { label: 'Scroll ref_9' },
      { label: 'Scroll bottom' },
      { label: 'Scroll the page' },
      { label: 'Screenshot' },
      { label: 'Upload to #cv' },
      { label: 'Upload a screenshot to (5, 6)', point: { x: 5, y: 6 } },
      { label: 'Run JavaScript' },
      { label: 'Resize to 390x844' },
    ])
    expect(bench.pages[1]).toBe('t2')
  })

  it('adds no frame without a recording, for a failed or refused call, or for a tool it does not record, and logs a frame that failed', async () => {
    const bench = setup({ page: async () => { throw new Error('the tab closed') } })
    const unrecorded = tool('headless_browser_tabs')
    expect(recordedTool(unrecorded, bench)).toBe(unrecorded)
    await recordedTool(tool('headless_browser_click'), bench).execute({ selector: '#go' }, EXEC)
    bench.recorder.start()
    await recordedTool(tool('headless_browser_click', { error: 'no element' }), bench).execute({ selector: '#go' }, EXEC)
    await recordedTool(tool('headless_browser_click', { blocked: { rule: 'sensitive' } }), bench).execute({ selector: '#go' }, EXEC)
    expect(await recordedTool(tool('headless_browser_click'), bench).execute({ selector: '#go' }, EXEC)).toEqual({ ok: true })
    expect(bench.recorder.frames).toEqual([])
    expect(bench.log.warn).toHaveBeenCalledWith('headless-browser: recording a frame of %s failed: %s', 'headless_browser_click', 'the tab closed')
  })
})

describe('headless_browser_gif', () => {
  it('declares an output schema the pipeline accepts and titles each action', () => {
    const { gif } = setup()
    expect(() => { assertSupportedJsonSchema(gif.output.schema) }).not.toThrow()
    expect(gif.presentCall?.({ action: 'export' })).toEqual({ card: 'generic', title: 'Export the GIF recording', kind: 'execute' })
  })

  it('starts with a frame, stops with one, exports the GIF to the snapshot directory, and clears', async () => {
    const bench = setup()
    expect(await bench.call({ action: 'start_recording', tab: 't1' })).toEqual({ action: 'start_recording', recording: true, frames: 1 })
    await recordedTool(tool('headless_browser_click'), bench).execute({ x: 100, y: 50 }, EXEC)
    expect(await bench.call({ action: 'stop_recording' })).toEqual({ action: 'stop_recording', recording: false, frames: 3 })
    expect(bench.pages).toEqual(['t1', undefined, undefined])
    for (const quality of [0, 31]) {
      expect(await bench.call({ action: 'export', quality })).toEqual({ error: 'quality takes 1 to 30' })
    }
    const exported = await bench.call({ action: 'export', filename: 'checkout.gif', progressBar: false, watermark: false, quality: 20 })
    expect(exported).toMatchObject({ action: 'export', recording: false, frames: 3, path: join(bench.dir, 'snapshots', 'checkout.gif') })
    const meta = await sharp(join(bench.dir, 'snapshots', 'checkout.gif'), { animated: true }).metadata()
    expect(meta).toMatchObject({ format: 'gif', pages: 3, width: 320 })
    const named = await bench.call({ action: 'export' }) as { path: string }
    expect(named.path).toMatch(/\/recording-[\d-]+T[\d-]+\.\d+Z\.gif$/u)
    expect(existsSync(named.path)).toBe(true)
    expect(await bench.call({ action: 'clear' })).toEqual({ action: 'clear', recording: false, frames: 0 })
    expect(await bench.call({ action: 'export' })).toEqual({ error: 'nothing is recorded; start a recording, act, and stop it first' })
  })

  it('drops an export onto the page at a point, and reports how many actions a full recording left out', async () => {
    const dropFile = vi.fn(async (at: { x: number; y: number }) => ({ url: 'https://docs.example.com/d/1', point: { ...at, name: '', note: 'the point hit no element; the click reaches the page itself' } }))
    const bench = setup({ dropFile })
    await bench.call({ action: 'start_recording' })
    Object.defineProperty(bench.recorder, 'dropped', { value: 2 })
    expect(await bench.call({ action: 'export', x: 30, y: 40, tab: 't4', filename: 'demo.gif' })).toMatchObject({
      action: 'export', recording: true, frames: 1, dropped: 2, to: 'point (30, 40)', url: 'https://docs.example.com/d/1',
      note: 'the point hit no element; the click reaches the page itself',
    })
    expect(dropFile).toHaveBeenCalledWith({ x: 30, y: 40 }, expect.objectContaining({ name: 'demo.gif', mimeType: 'image/gif' }), 't4')
  })

  it('refuses a half-named point or a file name that is no plain .gif name, and answers a refused drop as blocked', async () => {
    const bench = setup()
    expect(await bench.call({ action: 'export', x: 1 })).toEqual({ error: 'give both x and y, or neither' })
    for (const filename of ['../up.gif', 'shot.png']) {
      expect(await bench.call({ action: 'export', filename })).toEqual({ error: 'filename must be a plain file name ending in .gif, without / or \\' })
    }
    const refused = setup({
      dropFile: async () => {
        throw new ActionRefusedError({
          rule: 'sensitive', url: 'https://docs.example.com/', ref: 'point (1, 1)', name: { untrusted: 'https://docs.example.com', content: 'Delete' },
          reason: 'the element matches "delete"', hint: 'ask the owner', failing: [],
        })
      },
    })
    await refused.call({ action: 'start_recording' })
    expect(await refused.call({ action: 'export', x: 1, y: 1 })).toMatchObject({ blocked: { rule: 'sensitive' } })
    refused.takeover.take('reviewing')
    expect(await refused.call({ action: 'stop_recording' })).toMatchObject({ error: expect.stringContaining('reviewing') as string })
  })
})

describe('typed text in labels', () => {
  it('names the typed text only when asked, and the tool short name for a call it never frames', async () => {
    expect(actionLabel('headless_browser_type', { selector: '#name', text: 'Ada' })).toBe('Type into #name')
    expect(actionLabel('headless_browser_type', { selector: '#name', text: 'Ada' }, true)).toBe('Type "Ada" into #name')
    expect(actionLabel('headless_browser_type', { selector: '#name' }, true)).toBe('Type into #name')
    expect(actionLabel('headless_browser_tabs', {}, true)).toBe('tabs')
    expect(actionLabel('headless_browser_click', null)).toBe('click')
    const bench = setup({}, { typed: true })
    bench.recorder.start()
    await recordedTool(tool('headless_browser_type'), { ...bench, typed: true }).execute({ axId: 'ref_1', text: 'pw-123' }, EXEC)
    expect(bench.recorder.frames.map(frame => frame.action?.label)).toEqual(['Type "pw-123" into ref_1'])
    expect(bench.gif.description).toContain('and the text it typed')
    expect(setup().gif.description).toContain('never typed text')
  })

  it('tells the agent where the automatic GIFs are only when they are on', () => {
    expect(setup({}, { autoDir: '/data/audits/gifs' }).gif.description).toContain('saved as GIFs in /data/audits/gifs')
    expect(setup().gif.description).not.toContain('saved as GIFs')
  })
})

describe('automatic GIF frames', () => {
  function auto(activeTab: boolean, page: GifBrowser['page'] = async () => ({ screenshot: async () => FRAME })) {
    const captured: [string, string][] = []
    const opened: (string | undefined)[] = []
    const capture = vi.fn(async (owner: string, _page: unknown, action: { label: string }) => { captured.push([owner, action.label]) })
    const log = { warn: vi.fn() }
    const wrap = (definition: ToolDefinition): ToolDefinition => autoGifTool(definition, {
      gifs: { capture } as Pick<SessionGifs, 'capture'> as SessionGifs,
      browser: { page: async (tab) => { opened.push(tab); return await page(tab) } },
      activeTab, typed: true, log,
    })
    return { captured, opened, capture, log, wrap }
  }
  const agentExec = Object.assign({}, EXEC, { agent: { session: { id: 'session-1' } } })

  it('frames each successful call on the tab it names or opens, under its Session, without waiting for the frame', async () => {
    const bench = auto(true)
    await bench.wrap(tool('headless_browser_open', { tab: 't9' })).execute({ url: 'https://a.example/' }, agentExec)
    await bench.wrap(tool('headless_browser_type')).execute({ selector: '#q', text: 'hello', tab: 't2' }, EXEC)
    await bench.wrap(tool('headless_browser_click')).execute({ selector: '#go' }, EXEC)
    await vi.waitFor(() => { expect(bench.captured).toHaveLength(3) })
    expect(bench.opened).toEqual(['t9', 't2', undefined])
    expect(bench.captured).toEqual([
      ['session-1', 'Open https://a.example/'],
      ['browser', 'Type "hello" into #q'],
      ['browser', 'Click #go'],
    ])
  })

  it('frames nothing for a failed call, a call it does not frame, or a job call that names no tab, and logs a page it cannot reach', async () => {
    const bench = auto(false, async () => { throw new Error('the tab closed') })
    const unframed = tool('headless_browser_tabs')
    expect(bench.wrap(unframed)).toBe(unframed)
    await bench.wrap(tool('headless_browser_click', { error: 'no element' })).execute({ tab: 't1' }, EXEC)
    await bench.wrap(tool('headless_browser_click')).execute({ selector: '#go' }, EXEC)
    await bench.wrap({ ...tool('headless_browser_click'), execute: async () => ({ ok: true }) }).execute(null, EXEC)
    expect(bench.opened).toEqual([])
    await bench.wrap(tool('headless_browser_click')).execute({ tab: 't1' }, EXEC)
    await vi.waitFor(() => {
      expect(bench.log.warn).toHaveBeenCalledWith('headless-browser: framing %s for the automatic GIF failed: %s', 'headless_browser_click', 'the tab closed')
    })
    expect(bench.capture).not.toHaveBeenCalled()
  })
})
