/**
 * Claude in Chrome's own end-to-end run, step for step, through the tools this
 * plugin registers, in a real Chromium: the same page, calls, and checks as
 * open-claude-in-chrome's `test/e2e/run.mjs` (tabs, navigate, read_page, find,
 * form_input, get_page_text, javascript_tool, console and network capture,
 * resize_window, computer click and screenshot, the "Leave site?" refusal and
 * force, browser_batch with its first-error stop, back, and tab create and
 * close). A second run covers the Claude in Chrome features that run does not
 * reach: select and checkbox input, key with repeat, typing at the focus,
 * hover, drag, scroll and scroll_to, wait, zoom and scale, file_upload,
 * upload_image, gif_creator, set_tab_focus, get_config and set_config with
 * humanized input, audit replay, and a teach recording handed to the session
 * that used the browser last. Skips when Playwright cannot resolve a Chromium
 * binary for this machine.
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
<div style="height:3000px"></div>
<p id="bottom">Bottom</p>
<script>
  addEventListener("mousedown", (e) => { window.__down = [e.clientX, e.clientY] });
  addEventListener("mouseup", (e) => { window.__up = [e.clientX, e.clientY] });
</script></body></html>`

/** A run context for a call some session makes, or none. */
function execFor(session?: string): never {
  const base = { signal: new AbortController().signal, deferContext: () => {}, concludeTurn: () => {} }
  return (session === undefined ? base : { ...base, agent: { session: { id: session } } }) as never
}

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
  post(path: string): Promise<Result>
  get(path: string): Promise<unknown>
  close(): Promise<void>
}

async function harness(): Promise<Harness> {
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
  // Claude in Chrome cut the official extension's per-site approval prompts, so the name rule that refuses
  // "Submit order" stays off here, as an owner supervising the task sets it.
  const config: Config = {
    profileDir: join(root, 'profile'), headless: true, stealth: false, sensitiveActions: false,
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
  return {
    base: `http://127.0.0.1:${String(address.port)}`,
    origin,
    root,
    stored,
    notices,
    call: async (name, args, session) => await definition(name).execute(args, execFor(session)) as Result,
    render: (name, args, value) => definition(name).output.render(args, value as never) as Rendered[],
    text: (value) => {
      if (typeof value !== 'object' || value === null || !('content' in value) || typeof value.content !== 'string') throw new Error(`not page data: ${JSON.stringify(value)}`)
      return value.content
    },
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

describe.skipIf(!AVAILABLE)('Claude in Chrome parity in a real browser', () => {
  let h: Harness
  beforeAll(async () => { h = await harness() }, 60_000)
  afterAll(async () => { await h.close() }, 60_000)

  it('passes Claude in Chrome\'s own end-to-end checks', async () => {
    // == tabs ==
    const context = await h.call('tabs', { createIfEmpty: true })
    expect(context['tabs']).toHaveLength(1)
    const tab = (context['tabs'] as Array<{ id: string }>)[0]?.id as string

    // == navigate ==
    let r = await h.call('open', { tab, url: `${h.base}/` })
    expect(r).toMatchObject({ url: `${h.base}/`, tab })
    expect(h.text(r['title'])).toBe('OCIC E2E')

    // == read_page / find / form_input ==
    r = await h.call('read_page', { tab, filter: 'interactive' })
    const tree = h.text(r['tree'])
    expect(tree).toMatch(/textbox "Name" \[ref_\d+\][^\n]*placeholder="your name"/u)
    expect(tree).toMatch(/button "Submit order" \[ref_\d+\]/u)
    // A password field's value is not in read_page.
    expect(tree).not.toContain('hunter2-secret')
    const nameRef = /textbox "Name" \[(ref_\d+)\]/u.exec(tree)?.[1] as string
    r = await h.call('type', { tab, axId: nameRef, text: 'Ada' })
    expect(r).toMatchObject({ typed: nameRef })
    r = await h.call('find', { tab, query: 'Submit order button' })
    expect(h.text(r['matches'])).toMatch(/^.*\n(ref_\d+) button "Submit order"/u)
    const buttonRef = (r['refs'] as string[])[0] as string
    r = await h.call('read', { tab })
    expect(h.text(r['text'])).toContain('Hello E2E')
    expect(h.text(r['text'])).toContain('Go to other page')

    // == javascript_tool ==
    r = await h.call('javascript', { tab, code: "document.getElementById('name').value + ':' + document.title" })
    expect(h.text(r['result'])).toBe('Ada:OCIC E2E')
    r = await h.call('javascript', { tab, code: 'await new Promise(r => setTimeout(r, 50)); 6 * 7' })
    expect(h.text(r['result'])).toBe('42')
    r = await h.call('javascript', { tab, code: "throw new Error('boom')" })
    expect(h.text(r['threw'])).toContain('boom')

    // == console / network ==
    r = await h.call('console', { tab, pattern: 'e2e-' })
    expect(h.text(r['messages'])).toContain('e2e-ready')
    expect(h.text(r['messages'])).toContain('e2e-error-marker')
    r = await h.call('network', { tab, urlPattern: '/api/ping' })
    expect(h.text(r['requests'])).toContain('/api/ping')
    expect(h.text(r['requests'])).not.toContain('abc123def456ghi789')

    // == resize_window ==
    expect(await h.call('resize', { tab, width: 900, height: 700 })).toMatchObject({ width: 900, height: 700 })

    // == computer, over the refs ==
    r = await h.call('click', { tab, axId: buttonRef })
    expect(r).toMatchObject({ clicked: buttonRef })
    r = await h.call('javascript', { tab, code: "document.getElementById('out').textContent" })
    expect(h.text(r['result'])).toBe('clicked')
    r = await h.call('snapshot', { tab })
    const shot = h.render('snapshot', { tab }, r)
    expect(shot.at(-1)?.type).toBe('image')
    expect(h.stored.get(shot.at(-1)?.attachment?.attachmentId as string)?.subarray(1, 4).toString()).toBe('PNG')

    // == Leave site? ==
    await h.call('javascript', { tab, code: 'window.__dirty = true' })
    expect((await h.call('open', { tab, url: `${h.base}/other` }))['error']).toMatch(/Leave site\?/u)
    r = await h.call('open', { tab, url: `${h.base}/other`, force: true })
    expect(r).toMatchObject({ url: `${h.base}/other` })

    // == browser_batch ==
    const three = { actions: [
      { name: 'headless_browser_open', input: { tab, url: `${h.base}/` } },
      { name: 'headless_browser_javascript', input: { tab, code: 'document.title' } },
      { name: 'headless_browser_snapshot', input: { tab } },
    ] }
    r = await h.call('batch', three)
    expect(r['stoppedAt']).toBeUndefined()
    expect(h.text(at(r, 'results', 1, 'result', 'result'))).toBe('OCIC E2E')
    const blocks = h.render('batch', three, r)
    expect(blocks.map(block => block.type)).toEqual(['text', 'text', 'image'])
    expect(blocks[1]?.text).toBe('The screenshot of step 2 (headless_browser_snapshot), untrusted page content:')
    r = await h.call('batch', { actions: [
      { name: 'headless_browser_javascript', input: { tab, code: "throw new Error('batch-boom')" } },
      { name: 'headless_browser_open', input: { tab, url: `${h.base}/other` } },
    ] })
    expect(r).toMatchObject({ stoppedAt: 0, skipped: 1 })
    expect(h.text(at(r, 'results', 0, 'result', 'threw'))).toContain('batch-boom')
    r = await h.call('javascript', { tab, code: 'location.pathname' })
    // The action after the error did not run: still on the first page.
    expect(h.text(r['result'])).toBe('/')

    // == back / tabs ==
    r = await h.call('open', { tab, url: 'back' })
    expect(r).toMatchObject({ url: `${h.base}/other` })
    r = await h.call('open', { url: `${h.base}/`, newTab: true })
    const created = r['tab'] as string
    expect(created).not.toBe(tab)
    r = await h.call('close', { tab: created })
    expect(r).toMatchObject({ closed: created })
  }, 120_000)

  it('covers the Claude in Chrome features its own run does not reach', async () => {
    let r = await h.call('open', { url: `${h.base}/`, newTab: true })
    const form = r['tab'] as string
    const tree = h.text((await h.call('read_page', { tab: form, filter: 'interactive' }))['tree'])
    const ref = (pattern: RegExp): string => pattern.exec(tree)?.[1] as string

    // form_input on a select by its option's text, and on a checkbox.
    await h.call('type', { tab: form, axId: ref(/combobox "Color" \[(ref_\d+)\]/u), text: 'Green' })
    await h.call('type', { tab: form, axId: ref(/checkbox "Agree" \[(ref_\d+)\]/u), text: 'true' })
    r = await h.call('javascript', { tab: form, code: "document.getElementById('color').value + '|' + document.getElementById('agree').checked" })
    expect(h.text(r['result'])).toBe('g|true')

    r = await h.call('open', { url: `${h.base}/more`, newTab: true })
    const tab = r['tab'] as string

    // key with repeat, then computer type at the focus.
    await h.call('type', { tab, selector: '#field', text: 'hello' })
    expect(await h.call('key', { tab, text: 'BackSpace', repeat: 2 })).toMatchObject({ pressed: 'Backspace', repeat: 2 })
    expect(await h.call('type', { tab, text: '!' })).toMatchObject({ typed: 'the focused field' })
    expect(h.text((await h.call('javascript', { tab, code: "document.getElementById('field').value" }))['result'])).toBe('hel!')

    // hover presses nothing; drag presses at one point and lets go at another.
    expect(await h.call('hover', { tab, selector: '#hov' })).toMatchObject({ hovered: '#hov' })
    expect(h.text((await h.call('javascript', { tab, code: "document.getElementById('hov').textContent" }))['result'])).toBe('hovered')
    expect(await h.call('drag', { tab, x: 300, y: 200, toX: 500, toY: 260 })).toMatchObject({ dragged: '(300, 200) to (500, 260)' })
    expect(h.text((await h.call('javascript', { tab, code: 'JSON.stringify([window.__down, window.__up])' }))['result'])).toBe('[[300,200],[500,260]]')

    // scroll by a delta, scroll_to an element, and wait.
    expect(await h.call('scroll', { tab, deltaY: 500 })).toMatchObject({ scrollY: 500, atTop: false })
    r = await h.call('scroll', { tab, selector: '#bottom' })
    expect(r['scrollY']).toBeGreaterThan(2000)
    expect(await h.call('wait', { seconds: 0.1 })).toEqual({ waited: 0.1 })
    await h.call('scroll', { tab, deltaY: -10_000 })

    // zoom draws a region larger; scale draws the screenshot smaller; both come back as images.
    r = await h.call('snapshot', { tab, region: [0, 0, 200, 100] })
    expect(r['scale']).toBe(4)
    expect(r['image']).toMatchObject({ width: 800, height: 400 })
    r = await h.call('snapshot', { tab, scale: 0.5 })
    expect(r).toMatchObject({ scale: 0.5, image: { width: 400, height: 300 } })
    const saved = r['path'] as string

    // file_upload and upload_image.
    writeFileSync(join(h.root, 'uploads', 'notes.txt'), 'hello')
    expect(await h.call('upload', { tab, files: ['notes.txt'], selector: '#files' })).toMatchObject({ attached: [{ name: 'notes.txt', bytes: 5 }] })
    expect(await h.call('upload_image', { tab, snapshot: saved, selector: '#img', filename: 'shot.png' })).toMatchObject({ uploaded: { name: 'shot.png' } })
    r = await h.call('javascript', { tab, code: "[...document.querySelectorAll('input[type=file]')].map(i => [...i.files].map(f => f.name).join('+')).join(',')" })
    expect(h.text(r['result'])).toBe('notes.txt,shot.png')

    // gif_creator: start, an action, stop, export.
    expect(await h.call('gif', { action: 'start', tab })).toMatchObject({ recording: true })
    await h.call('click', { tab, selector: '#press' })
    expect(await h.call('gif', { action: 'stop', tab })).toMatchObject({ recording: false })
    r = await h.call('gif', { action: 'export', tab, filename: 'parity.gif' })
    expect(r['frames']).toBeGreaterThanOrEqual(3)
    expect(readFileSync(r['path'] as string).subarray(0, 6).toString()).toBe('GIF89a')

    // set_tab_focus.
    expect(await h.call('focus_tab', { tab: form, focusWindow: true })).toMatchObject({ tab: form, window: 'headless' })
    const listed = (await h.call('tabs', {}))['tabs'] as Array<{ id: string; active: boolean }>
    expect(listed.find(item => item.active)?.id).toBe(form)

    // get_config and set_config: humanized input for one tab still lands on its target.
    expect((await h.call('get_config', { tab }))['default']).toMatchObject({ humanize: false, audit_mode: 'off' })
    expect(await h.call('set_config', { key: 'humanize', value: true, tab })).toMatchObject({ effective: { humanize: true } })
    await h.call('javascript', { tab, code: "document.getElementById('press').textContent = 'Press'" })
    expect(await h.call('click', { tab, selector: '#press' })).toMatchObject({ clicked: '#press' })
    expect(h.text((await h.call('javascript', { tab, code: "document.getElementById('press').textContent" }))['result'])).toBe('pressed')
    await h.call('set_config', { key: 'humanize', value: false, tab })

    // audit_mode: the session's actions are recorded for replay on the audits page.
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

    // A teach recording, handed to the session that used the browser last.
    const started = await h.post(`${TEACH_PATH}/start`)
    expect(started['id']).toMatch(/^rec_/u)
    // The take-over page uploads the narration in segments; with no transcription key, the transcript says which key is missing.
    const segment = await fetch(`${h.origin}${TEACH_PATH}/audio?index=0&t=${String(started['startedAt'])}`, { method: 'POST', body: Buffer.from('webm audio') })
    expect(await segment.json()).toEqual({ saved: 0, bytes: 10 })
    await h.call('click', { tab, selector: '#press' }, 's-teacher')
    const stopped = await h.post(`${TEACH_PATH}/stop`)
    expect(stopped).toMatchObject({ id: started['id'], deliveredTo: 's-teacher' })
    expect(stopped['acts']).toBeGreaterThanOrEqual(1)
    const trace = JSON.parse(readFileSync(stopped['path'] as string, 'utf8')) as { behavior: Array<{ command?: { tool: string } }>; cursor: unknown[]; images: unknown[] }
    expect(trace.behavior.some(act => act.command?.tool === 'headless_browser_click')).toBe(true)
    expect(trace.images.length).toBeGreaterThanOrEqual(1)
    expect(h.notices.at(-1)).toMatchObject({ source: { kind: 'headless-browser-recording', form: 'notice' } })
    expect(JSON.stringify(h.notices.at(-1)?.content)).toContain(stopped['path'] as string)
    r = await h.call('recordings', {})
    expect(at(r, 'recordings', 0)).toMatchObject({ id: started['id'] })
    r = await h.call('retranscribe_recording', { recording_id: started['id'] })
    expect(r['transcriptStatus']).toContain('DSH_CIC_PARITY_NO_SUCH_KEY')
  }, 180_000)
})
