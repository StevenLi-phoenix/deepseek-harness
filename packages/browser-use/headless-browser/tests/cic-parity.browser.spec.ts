/**
 * Claude in Chrome's features, one test each, through the tools this plugin
 * registers, in a real Chromium. The first group is open-claude-in-chrome's
 * own `test/e2e/run.mjs`, step for step: the same page, calls, and checks
 * (tabs, navigate, read_page, find, form_input, get_page_text,
 * javascript_tool, console and network capture, resize_window, computer click
 * and screenshot, the "Leave site?" refusal and force, browser_batch with its
 * first-error stop, back, and tab create and close). The second group is every
 * other Claude in Chrome tool, parameter, and computer action that run does
 * not reach, down to each gif_creator option and upload_image's drop at a
 * point. Both groups run twice: as Claude in Chrome behaves, with the
 * sensitive-name rule off, and with DSH's defaults, where that rule refuses
 * "Submit order" until the owner decides. Skips when Playwright cannot
 * resolve a Chromium binary for this machine.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { Context } from '@deepseek-ai/cordis'
import HttpServer from '@deepseek-ai/dsh-host-webserver'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import Tools from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type { Config } from '../src/config.ts'
import * as headlessBrowser from '../src/index.ts'
import { AUDITS_PATH, TEACH_PATH } from '../src/paths.ts'

const AVAILABLE = existsSync(chromium.executablePath())

/** Claude in Chrome's end-to-end page, unchanged. */
const PAGE = `<!doctype html><html><head><title>OCIC E2E</title></head><body>
<h1 id="h">Hello E2E</h1>
<form id="f" onsubmit="return false">
  <label>Name <input id="name" name="name" type="text" placeholder="your name"></label>
  <label>Secret <input id="pw" name="pw" type="password" value="hunter2-secret"></label>
  <label>Color <select id="color"><option value="r">Red</option><option value="g">Green</option></select></label>
  <label><input id="agree" type="checkbox"> Agree</label>
  <button id="go" type="button" onclick="document.getElementById('out').textContent='clicked'">Submit order</button>
</form>
<a id="next" href="/other">Go to other page</a>
<p id="out">idle</p>
<input id="up" type="file">
<script>
  console.log("e2e-ready", location.pathname);
  console.error("e2e-error-marker");
  fetch("/api/ping?token=abc123def456ghi789").catch(() => {});
  window.__dirty = false;
  addEventListener("beforeunload", (e) => { if (window.__dirty) { e.preventDefault(); e.returnValue = ""; } });
</script></body></html>`

/** A page for the features Claude in Chrome's run does not reach. */
const MORE = `<!doctype html><html><head><title>More</title></head><body style="margin:0">
<div id="hov" style="width:160px;height:40px" onmouseover="this.textContent='hovered'">hover me</div>
<input id="field" type="text" aria-label="Field">
<input id="files" type="file" multiple aria-label="Files">
<input id="img" type="file" accept="image/png" aria-label="Image">
<button id="press" type="button" style="width:120px;height:40px" onclick="this.textContent='pressed'">Press</button>
<div id="drop" style="width:240px;height:80px;background:#eef" ondragover="event.preventDefault()"
  ondrop="event.preventDefault(); this.textContent = [...event.dataTransfer.files].map(f => f.name + ':' + f.type).join(',')">drop here</div>
<div style="width:3000px;height:3000px"></div>
<p id="bottom">Bottom</p>
<script>
  addEventListener("mousedown", (e) => { window.__down = [e.clientX, e.clientY] });
  addEventListener("mouseup", (e) => { window.__up = [e.clientX, e.clientY] });
  addEventListener("contextmenu", (e) => { e.preventDefault(); window.__context = (window.__context || 0) + 1 });
  addEventListener("dblclick", () => { window.__dbl = (window.__dbl || 0) + 1 });
  addEventListener("click", (e) => { window.__click = [e.detail, e.shiftKey, e.altKey] });
</script></body></html>`

/** A tool result or route answer, read field by field. */
type Result = Readonly<Record<string, unknown>>

/**
 * The value at a path of keys and indexes, or undefined where the path leaves the value.
 * @param value - the value to walk.
 * @param path - object keys and array indexes, outermost first.
 * @returns what sits there.
 */
function at(value: unknown, ...path: ReadonlyArray<string | number>): unknown {
  let here = value
  for (const key of path) {
    if (typeof here !== 'object' || here === null) return undefined
    here = (here as Record<string | number, unknown>)[key]
  }
  return here
}

/** A run context for a call some session makes, or none. */
function execFor(session?: string): never {
  const base = { signal: new AbortController().signal, deferContext: () => {}, concludeTurn: () => {} }
  return (session === undefined ? base : { ...base, agent: { session: { id: session } } }) as never
}

interface Rendered {
  readonly type: string
  readonly text?: string
  readonly attachment?: { readonly attachmentId: string; readonly width: number }
}

interface Harness {
  readonly base: string
  readonly origin: string
  readonly root: string
  /** Images the attachment service stored, by id. */
  readonly stored: Map<string, Buffer>
  /** Notices handed to the fake teacher session. */
  readonly notices: UserMessage[]
  call(name: string, args: object, session?: string): Promise<Result>
  render(name: string, args: object, value: unknown): Rendered[]
  /** The text of a page-derived field. */
  text(value: unknown): string
  /** Evaluate an expression in a tab and return its text. */
  js(tab: string, code: string): Promise<string>
  post(path: string): Promise<Result>
  get(path: string): Promise<unknown>
  close(): Promise<void>
}

async function harness(sensitiveActions: boolean): Promise<Harness> {
  const server: Server = createServer((request, response) => {
    if (request.url?.startsWith('/api/ping') === true) {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"ok":true}')
      return
    }
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end(request.url?.startsWith('/other') === true ? '<title>Other</title><h1>Other page</h1>' : request.url?.startsWith('/more') === true ? MORE : PAGE)
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('the fixture server has no port')
  const root = mkdtempSync(join(tmpdir(), 'dsh-cic-parity-'))
  mkdirSync(join(root, 'uploads'))
  const ctx = new Context()
  ctx.plugin(HttpServer, HttpServer.Config({ host: '127.0.0.1', port: 0 }))
  const abort = new AbortController()
  const owner: PeerScope = {
    id: 'cic-parity' as PeerScope['id'], ctx, principal: { kind: 'owner' }, signal: abort.signal, interactions: 'none', async dispose() { abort.abort() },
  }
  ctx.on('webserver/authorize', () => ({ kind: 'allow', peer: owner }))
  await new Promise<void>((resolve) => { ctx.inject(['webServer'], () => { resolve() }) })
  ctx.provide('systemPrompt', { tools: () => () => {} })
  const stored = new Map<string, Buffer>()
  ctx.provide('attachments', {
    saveImage: async ({ data }: { data: Buffer }) => {
      const meta = await sharp(data).metadata()
      const id = `img-${String(stored.size + 1)}`
      stored.set(id, data)
      return { attachmentId: id, mediaType: 'image/png', bytes: data.length, width: meta.width, height: meta.height }
    },
  } as never)
  const notices: UserMessage[] = []
  const teacher = { session: { id: 's-teacher' }, status: 'idle', followup: (message: UserMessage) => { notices.push(message) }, inject: (message: UserMessage) => { notices.push(message) } }
  ctx.provide('agents', { list: () => [teacher], get: (id: string) => id === 's-teacher' ? teacher : undefined } as never)
  await ctx.plugin(Tools)
  ctx.tools.setRoot(new NativeToolRegistry())
  const config: Config = {
    profileDir: join(root, 'profile'), headless: true, stealth: false, sensitiveActions,
    viewportWidth: 800, viewportHeight: 600, jpegQuality: 50, snapshotDir: join(root, 'snapshots'),
    keepalivePath: join(root, 'keepalive.json'), keepaliveEscalateAfter: 3, downloadDir: join(root, 'downloads'),
    maxDownloadMB: 256, downloadRetainDays: 7, downloadPdfs: true, credentialsPath: join(root, 'credentials.json'),
    uploadDirs: [join(root, 'uploads')], maxUploadMB: 25, auditDir: join(root, 'audits'), recordingsDir: join(root, 'recordings'),
    transcribeKeyEnv: 'DSH_CIC_PARITY_NO_SUCH_KEY',
  }
  const priorHome = process.env['DSH_HOME']
  process.env['DSH_HOME'] = root
  try {
    await ctx.plugin(headlessBrowser, config)
  } finally {
    if (priorHome === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = priorHome
  }
  const origin = ctx.webServer.getOrigin()
  const definition = (name: string) => {
    const found = ctx.tools.get(`headless_browser_${name}`)
    if (found === undefined) throw new Error(`no tool named headless_browser_${name}`)
    return found
  }
  const text = (value: unknown): string => {
    if (typeof value !== 'object' || value === null || !('content' in value) || typeof value.content !== 'string') throw new Error(`not page data: ${JSON.stringify(value)}`)
    return value.content
  }
  const call = async (name: string, args: object, session?: string): Promise<Result> =>
    await definition(name).execute(args, execFor(session)) as Result
  return {
    base: `http://127.0.0.1:${String(address.port)}`,
    origin,
    root,
    stored,
    notices,
    call,
    render: (name, args, value) => definition(name).output.render(args, value as never) as Rendered[],
    text,
    js: async (tab, code) => text((await call('javascript', { tab, code }))['result']),
    post: async path => await (await fetch(`${origin}${path}`, { method: 'POST' })).json() as Result,
    get: async (path) => {
      const body: unknown = await (await fetch(`${origin}${path}`)).json()
      return body
    },
    close: async () => {
      await ctx.fiber.dispose()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      rmSync(root, { recursive: true, force: true })
    },
  }
}

const MODES = [
  { mode: 'as Claude in Chrome behaves (sensitive-name rule off)', sensitiveActions: false },
  { mode: 'with DSH defaults (sensitive-name rule on)', sensitiveActions: true },
] as const

describe.skipIf(!AVAILABLE).each(MODES)('Claude in Chrome parity, $mode', ({ sensitiveActions }) => {
  let h: Harness
  beforeAll(async () => { h = await harness(sensitiveActions) }, 60_000)
  afterAll(async () => { await h.close() }, 60_000)

  describe('Claude in Chrome\'s own end-to-end run (test/e2e/run.mjs)', () => {
    let tab = ''
    let buttonRef = ''

    it('tabs_context_mcp with createIfEmpty creates the group\'s tab', async () => {
      const tabs = (await h.call('tabs', { createIfEmpty: true }))['tabs'] as Array<{ id: string }>
      expect(tabs).toHaveLength(1)
      tab = tabs[0]?.id as string
    })

    it('navigate loads the page', async () => {
      const r = await h.call('open', { tab, url: `${h.base}/` })
      expect(r).toMatchObject({ url: `${h.base}/`, tab })
      expect(h.text(r['title'])).toBe('OCIC E2E')
    })

    it('read_page lists the controls, and a password field\'s value is not in it', async () => {
      const tree = h.text((await h.call('read_page', { tab, filter: 'interactive' }))['tree'])
      expect(tree).toMatch(/textbox "Name" \[ref_\d+\][^\n]*placeholder="your name"/u)
      expect(tree).toMatch(/button "Submit order" \[ref_\d+\]/u)
      expect(tree).not.toContain('hunter2-secret')
    })

    it('form_input fills the name field by its ref', async () => {
      const tree = h.text((await h.call('read_page', { tab, filter: 'interactive' }))['tree'])
      const nameRef = /textbox "Name" \[(ref_\d+)\]/u.exec(tree)?.[1] as string
      expect(await h.call('type', { tab, axId: nameRef, text: 'Ada' })).toMatchObject({ typed: nameRef })
    })

    it('find locates the button and returns its ref', async () => {
      const r = await h.call('find', { tab, query: 'Submit order button' })
      expect(h.text(r['matches'])).toMatch(/\n(ref_\d+) button "Submit order"/u)
      buttonRef = (r['refs'] as string[])[0] as string
    })

    it('get_page_text returns the page\'s text', async () => {
      const text = h.text((await h.call('read', { tab }))['text'])
      expect(text).toContain('Hello E2E')
      expect(text).toContain('Go to other page')
    })

    it('javascript_tool sees what form_input typed, awaits at top level, and reports a thrown error', async () => {
      expect(await h.js(tab, "document.getElementById('name').value + ':' + document.title")).toBe('Ada:OCIC E2E')
      expect(await h.js(tab, 'await new Promise(r => setTimeout(r, 50)); 6 * 7')).toBe('42')
      expect(h.text((await h.call('javascript', { tab, code: "throw new Error('boom')" }))['threw'])).toContain('boom')
    })

    it('read_console_messages captures the page\'s messages from the first call', async () => {
      const messages = h.text((await h.call('console', { tab, pattern: 'e2e-' }))['messages'])
      expect(messages).toContain('e2e-ready')
      expect(messages).toContain('e2e-error-marker')
    })

    it('read_network_requests captures the request with its token redacted', async () => {
      const requests = h.text((await h.call('network', { tab, urlPattern: '/api/ping' }))['requests'])
      expect(requests).toContain('/api/ping')
      expect(requests).not.toContain('abc123def456ghi789')
    })

    it('resize_window resizes the tab', async () => {
      expect(await h.call('resize', { tab, width: 900, height: 700 })).toMatchObject({ width: 900, height: 700 })
    })

    it(sensitiveActions
      ? 'computer left_click by ref on "Submit order" is refused for the owner to decide, and other clicks reach the page'
      : 'computer left_click by ref reaches the page', async () => {
      const r = await h.call('click', { tab, axId: buttonRef })
      if (sensitiveActions) {
        expect(r).toMatchObject({ blocked: { rule: 'sensitive', ref: buttonRef, hint: expect.stringContaining('headless_browser_hand_over') as string } })
        expect(await h.js(tab, "document.getElementById('out').textContent")).toBe('idle')
        // A click on a control the rule does not name goes through, and is the page's user gesture.
        const agree = /checkbox "Agree" \[(ref_\d+)\]/u.exec(h.text((await h.call('read_page', { tab, filter: 'interactive' }))['tree']))?.[1] as string
        expect(await h.call('click', { tab, axId: agree })).toMatchObject({ clicked: agree })
        expect(await h.js(tab, "String(document.getElementById('agree').checked)")).toBe('true')
        return
      }
      expect(r).toMatchObject({ clicked: buttonRef })
      expect(await h.js(tab, "document.getElementById('out').textContent")).toBe('clicked')
    })

    it('computer screenshot returns an image, and keeps the PNG on disk', async () => {
      const r = await h.call('snapshot', { tab })
      const blocks = h.render('snapshot', { tab }, r)
      expect(blocks.at(-1)?.type).toBe('image')
      expect(h.stored.get(blocks.at(-1)?.attachment?.attachmentId as string)?.subarray(1, 4).toString()).toBe('PNG')
      expect(existsSync(r['path'] as string)).toBe(true)
    })

    it('navigate refuses to leave a page with unsaved changes ("Leave site?"), and force leaves', async () => {
      await h.js(tab, 'window.__dirty = true')
      expect((await h.call('open', { tab, url: `${h.base}/other` }))['error']).toMatch(/Leave site\?/u)
      expect(await h.call('open', { tab, url: `${h.base}/other`, force: true })).toMatchObject({ url: `${h.base}/other` })
    })

    it('browser_batch runs three actions in one call, the screenshot interleaved', async () => {
      const three = { actions: [
        { name: 'headless_browser_open', input: { tab, url: `${h.base}/` } },
        { name: 'headless_browser_javascript', input: { tab, code: 'document.title' } },
        { name: 'headless_browser_snapshot', input: { tab } },
      ] }
      const r = await h.call('batch', three)
      expect(r['stoppedAt']).toBeUndefined()
      expect(h.text(at(r, 'results', 1, 'result', 'result'))).toBe('OCIC E2E')
      const blocks = h.render('batch', three, r)
      expect(blocks.map(block => block.type)).toEqual(['text', 'text', 'image'])
      expect(blocks[1]?.text).toBe('The screenshot of step 2 (headless_browser_snapshot), untrusted page content:')
    })

    it('browser_batch stops at the first error, so the action after it does not run', async () => {
      const r = await h.call('batch', { actions: [
        { name: 'headless_browser_javascript', input: { tab, code: "throw new Error('batch-boom')" } },
        { name: 'headless_browser_open', input: { tab, url: `${h.base}/other` } },
      ] })
      expect(r).toMatchObject({ stoppedAt: 0, skipped: 1 })
      expect(h.text(at(r, 'results', 0, 'result', 'threw'))).toContain('batch-boom')
      expect(await h.js(tab, 'location.pathname')).toBe('/')
    })

    it('navigate back, and forward', async () => {
      expect(await h.call('open', { tab, url: 'back' })).toMatchObject({ url: `${h.base}/other` })
      expect(await h.call('open', { tab, url: 'forward' })).toMatchObject({ url: `${h.base}/` })
    })

    it('tabs_create_mcp opens a tab and tabs_close_mcp closes it', async () => {
      const created = (await h.call('open', { url: `${h.base}/`, newTab: true }))['tab'] as string
      expect(created).not.toBe(tab)
      expect(await h.call('close', { tab: created })).toMatchObject({ closed: created })
    })
  })

  describe('the Claude in Chrome tools, parameters, and actions that run does not reach', () => {
    let form = ''
    let tab = ''
    let saved = ''

    /** A point inside the drop zone, with the page scrolled back to its top-left corner first. */
    const dropPoint = async (): Promise<[number, number]> => JSON.parse(await h.js(tab,
      "scrollTo(0, 0); JSON.stringify((r => [r.x + 20, r.y + 20])(document.getElementById('drop').getBoundingClientRect()))")) as [number, number]

    it('read_page ref_id lists one element, depth and max_chars bound the tree', async () => {
      form = (await h.call('open', { url: `${h.base}/`, newTab: true }))['tab'] as string
      const tree = h.text((await h.call('read_page', { tab: form, filter: 'interactive' }))['tree'])
      const nameRef = /textbox "Name" \[(ref_\d+)\]/u.exec(tree)?.[1] as string
      expect(h.text((await h.call('read_page', { tab: form, ref: nameRef }))['tree'])).toMatch(/^textbox "Name" \[ref_\d+\]/u)
      const all = h.text((await h.call('read_page', { tab: form, filter: 'all' }))['tree'])
      const shallow = h.text((await h.call('read_page', { tab: form, filter: 'all', depth: 1 }))['tree'])
      expect(shallow.length).toBeLessThan(all.length)
      expect(h.text((await h.call('read_page', { tab: form, filter: 'all', maxChars: 1000 }))['tree']).length).toBeLessThanOrEqual(1200)
    })

    it('form_input sets a select by its option and a checkbox by true', async () => {
      const tree = h.text((await h.call('read_page', { tab: form, filter: 'interactive' }))['tree'])
      await h.call('type', { tab: form, axId: /combobox "Color" \[(ref_\d+)\]/u.exec(tree)?.[1] as string, text: 'Green' })
      await h.call('type', { tab: form, axId: /checkbox "Agree" \[(ref_\d+)\]/u.exec(tree)?.[1] as string, text: 'true' })
      expect(await h.js(form, "document.getElementById('color').value + '|' + document.getElementById('agree').checked")).toBe('g|true')
    })

    it('get_page_text max_chars returns one window of the text', async () => {
      const r = await h.call('read', { tab: form, limit: 5 })
      expect(h.text(r['text'])).toBe('Hello')
      expect(r['header']).toMatch(/characters 1-5 of \d+/u)
    })

    it('read_console_messages onlyErrors, limit, and clear', async () => {
      const errors = h.text((await h.call('console', { tab: form, onlyErrors: true }))['messages'])
      expect(errors).toContain('e2e-error-marker')
      expect(errors).not.toContain('e2e-ready')
      expect(await h.call('console', { tab: form, limit: 1, clear: true })).toMatchObject({ found: 2, shown: 1 })
      expect((await h.call('console', { tab: form }))['found']).toBe(0)
    })

    it('read_network_requests limit and clear', async () => {
      expect((await h.call('network', { tab: form, limit: 1, clear: true }))['shown']).toBe(1)
      expect((await h.call('network', { tab: form }))['found']).toBe(0)
    })

    it('computer right_click, double_click, triple_click, and a click with modifiers', async () => {
      tab = (await h.call('open', { url: `${h.base}/more`, newTab: true }))['tab'] as string
      await h.call('click', { tab, selector: '#hov', button: 'right' })
      expect(await h.js(tab, 'String(window.__context)')).toBe('1')
      await h.call('click', { tab, selector: '#hov', clickCount: 2 })
      expect(await h.js(tab, 'String(window.__dbl)')).toBe('1')
      await h.call('click', { tab, selector: '#hov', clickCount: 3 })
      expect(await h.js(tab, 'JSON.stringify(window.__click)')).toBe('[3,false,false]')
      // Held modifiers reach the click; Chrome on macOS turns a ctrl-click into a right click, so shift and option are held here.
      await h.call('click', { tab, selector: '#press', modifiers: 'shift+option' })
      expect(await h.js(tab, 'JSON.stringify(window.__click.slice(1))')).toBe('[true,true]')
    })

    it('computer key with repeat, and type at the focus', async () => {
      await h.call('type', { tab, selector: '#field', text: 'hello' })
      expect(await h.call('key', { tab, text: 'BackSpace', repeat: 2 })).toMatchObject({ pressed: 'Backspace', repeat: 2 })
      expect(await h.call('type', { tab, text: '!' })).toMatchObject({ typed: 'the focused field' })
      expect(await h.js(tab, "document.getElementById('field').value")).toBe('hel!')
    })

    it('computer hover moves over an element and presses nothing', async () => {
      expect(await h.call('hover', { tab, selector: '#hov' })).toMatchObject({ hovered: '#hov' })
      expect(await h.js(tab, "document.getElementById('hov').textContent")).toBe('hovered')
    })

    it('computer left_click_drag presses at start_coordinate and lets go at coordinate', async () => {
      expect(await h.call('drag', { tab, x: 300, y: 300, toX: 500, toY: 360 })).toMatchObject({ dragged: '(300, 300) to (500, 360)' })
      expect(await h.js(tab, 'JSON.stringify([window.__down, window.__up])')).toBe('[[300,300],[500,360]]')
    })

    it('computer scroll by direction and amount, scroll_to an element, and wait', async () => {
      expect(await h.call('scroll', { tab, deltaY: 500 })).toMatchObject({ scrollY: 500, atTop: false })
      expect(await h.call('scroll', { tab, deltaX: 300 })).toMatchObject({ scrollX: 300 })
      expect((await h.call('scroll', { tab, selector: '#bottom' }))['scrollY']).toBeGreaterThan(2000)
      expect(await h.call('wait', { seconds: 0.1 })).toEqual({ waited: 0.1 })
      await h.js(tab, 'scrollTo(0, 0); "ok"')
    })

    it('computer zoom draws a region larger, and screenshot scale draws it smaller', async () => {
      const zoom = await h.call('snapshot', { tab, region: [0, 0, 200, 100] })
      expect(zoom).toMatchObject({ scale: 4, image: { width: 800, height: 400 } })
      const small = await h.call('snapshot', { tab, scale: 0.5 })
      expect(small).toMatchObject({ scale: 0.5, image: { width: 400, height: 300 } })
      saved = small['path'] as string
    })

    it('file_upload attaches a file to a file input', async () => {
      writeFileSync(join(h.root, 'uploads', 'notes.txt'), 'hello')
      expect(await h.call('upload', { tab, files: ['notes.txt'], selector: '#files' })).toMatchObject({ attached: [{ name: 'notes.txt', bytes: 5 }] })
      expect(await h.js(tab, "[...document.getElementById('files').files].map(f => f.name).join()")).toBe('notes.txt')
    })

    it('upload_image attaches a screenshot to a file input, and drops one at a coordinate', async () => {
      expect(await h.call('upload_image', { tab, snapshot: saved, selector: '#img', filename: 'shot.png' })).toMatchObject({ uploaded: { name: 'shot.png' } })
      expect(await h.js(tab, "document.getElementById('img').files[0].name")).toBe('shot.png')
      const [x, y] = await dropPoint()
      expect(await h.call('upload_image', { tab, snapshot: saved, x, y, filename: 'dropped.png' })).toMatchObject({ uploaded: { name: 'dropped.png' } })
      expect(await h.js(tab, "document.getElementById('drop').textContent")).toBe('dropped.png:image/png')
    })

    it('gif_creator start_recording, stop_recording, and export with every overlay', async () => {
      expect(await h.call('gif', { action: 'start_recording', tab })).toMatchObject({ recording: true, frames: 1 })
      await h.call('click', { tab, selector: '#press' })
      await h.call('drag', { tab, x: 300, y: 300, toX: 400, toY: 300 })
      expect(await h.call('gif', { action: 'stop_recording', tab })).toMatchObject({ recording: false, frames: 4 })
      const r = await h.call('gif', { action: 'export', tab, filename: 'parity.gif' })
      expect(readFileSync(r['path'] as string).subarray(0, 6).toString()).toBe('GIF89a')
      expect(r['frames']).toBe(4)
    })

    it('gif_creator export options change the GIF: overlays off, and quality', async () => {
      const all = readFileSync((await h.call('gif', { action: 'export', tab, filename: 'all.gif' }))['path'] as string)
      const bare = readFileSync((await h.call('gif', {
        action: 'export', tab, filename: 'bare.gif', clickIndicators: false, dragPaths: false, actionLabels: false, progressBar: false, watermark: false,
      }))['path'] as string)
      expect(bare.equals(all)).toBe(false)
      const fine = readFileSync((await h.call('gif', { action: 'export', tab, filename: 'fine.gif', quality: 1 }))['path'] as string)
      const coarse = readFileSync((await h.call('gif', { action: 'export', tab, filename: 'coarse.gif', quality: 30 }))['path'] as string)
      expect(fine.length).toBeGreaterThan(coarse.length)
    })

    it('gif_creator export drops the GIF at a coordinate, and clear discards the recording', async () => {
      const [x, y] = await dropPoint()
      expect(await h.call('gif', { action: 'export', tab, filename: 'dropped.gif', x, y })).toMatchObject({ to: `point (${String(x)}, ${String(y)})` })
      expect(await h.js(tab, "document.getElementById('drop').textContent")).toBe('dropped.gif:image/gif')
      expect(await h.call('gif', { action: 'clear', tab })).toMatchObject({ frames: 0 })
    })

    it('set_tab_focus brings a tab to the front, with focus_window', async () => {
      expect(await h.call('focus_tab', { tab: form, focusWindow: true })).toMatchObject({ tab: form, window: 'headless' })
      const listed = (await h.call('tabs', {}))['tabs'] as Array<{ id: string; active: boolean }>
      expect(listed.find(item => item.active)?.id).toBe(form)
    })

    it('get_config lists the settings; set_config humanize, humanize_speed, and humanize_seed for one tab, and the humanized click lands', async () => {
      const config = await h.call('get_config', { tab })
      expect(config['default']).toMatchObject({ humanize: false, humanize_speed: 'fast', humanize_seed: null, audit_mode: 'off' })
      expect(Object.keys(config['recognizedKeys'] as object)).toEqual(['humanize', 'humanize_speed', 'humanize_seed', 'audit_mode'])
      await h.call('set_config', { key: 'humanize', value: true, tab })
      await h.call('set_config', { key: 'humanize_speed', value: 'natural', tab })
      expect(await h.call('set_config', { key: 'humanize_seed', value: 42, tab })).toMatchObject({
        scope: `tab ${tab}`, effective: { humanize: true, humanize_speed: 'natural', humanize_seed: 42 }, activeHand: { seed: 42 },
      })
      await h.js(tab, "document.getElementById('press').textContent = 'Press'")
      expect(await h.call('click', { tab, selector: '#press' })).toMatchObject({ clicked: '#press' })
      expect(await h.js(tab, "document.getElementById('press').textContent")).toBe('pressed')
      await h.call('set_config', { key: 'humanize', value: false, tab })
    })

    it('audit_mode records a session\'s actions and the DOM for replay on the audits page', async () => {
      await h.call('set_config', { key: 'audit_mode', value: 'audit' })
      await h.call('click', { tab, selector: '#press' }, 's-auditor')
      await h.call('set_config', { key: 'audit_mode', value: 'off' })
      const audits = await h.get(`${AUDITS_PATH}/list`) as Array<{ id: string; owner: string }>
      const audit = audits.find(item => item.owner === 's-auditor')
      expect(audit).toBeDefined()
      // The page's recorder sends its DOM events in timed batches.
      await vi.waitFor(async () => {
        const replay = await h.get(`${AUDITS_PATH}/session?id=${encodeURIComponent(audit?.id as string)}`) as {
          session: { actions: Array<{ tool: string }> }
          streams: Record<string, { events: unknown[] }>
        }
        expect(replay.session.actions.map(action => action.tool)).toEqual(['headless_browser_click'])
        expect(Object.values(replay.streams).flatMap(stream => stream.events).length).toBeGreaterThan(0)
      }, { timeout: 15_000, interval: 250 })
    })

    it('the recorder records acts and frames with narration, and recording_complete reaches the session that used the browser', async () => {
      const started = await h.post(`${TEACH_PATH}/start`)
      expect(started['id']).toMatch(/^rec_/u)
      const segment = await fetch(`${h.origin}${TEACH_PATH}/audio?index=0&t=${String(started['startedAt'])}`, { method: 'POST', body: Buffer.from('webm audio') })
      expect(await segment.json()).toEqual({ saved: 0, bytes: 10 })
      await h.call('click', { tab, selector: '#press' }, 's-teacher')
      const stopped = await h.post(`${TEACH_PATH}/stop`)
      expect(stopped).toMatchObject({ id: started['id'], deliveredTo: 's-teacher' })
      expect(stopped['acts']).toBeGreaterThanOrEqual(1)
      const trace = JSON.parse(readFileSync(stopped['path'] as string, 'utf8')) as { behavior: Array<{ command?: { tool: string } }>; images: unknown[] }
      expect(trace.behavior.some(act => act.command?.tool === 'headless_browser_click')).toBe(true)
      expect(trace.images.length).toBeGreaterThanOrEqual(1)
      expect(h.notices.at(-1)).toMatchObject({ source: { kind: 'headless-browser-recording', form: 'notice' } })
      expect(JSON.stringify(h.notices.at(-1)?.content)).toContain(stopped['path'] as string)
      expect(at(await h.call('recordings', {}), 'recordings', 0)).toMatchObject({ id: started['id'] })
    })

    it('retranscribe_recording runs the transcript again and names the missing key', async () => {
      const id = at(await h.call('recordings', {}), 'recordings', 0, 'id') as string
      expect((await h.call('retranscribe_recording', { recording_id: id }))['transcriptStatus']).toContain('DSH_CIC_PARITY_NO_SUCH_KEY')
    })
  })
})
