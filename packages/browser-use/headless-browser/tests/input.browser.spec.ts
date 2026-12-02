/**
 * REAL browser coverage of the keyboard and pointer actions beyond click and
 * type: keys pressed at the focused element, judged like a click or a type
 * where they would act as one, and a hover that presses nothing. Skips cleanly when Playwright has no Chromium
 * for this machine.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { Context } from '@deepseek-ai/cordis'
import { ActionGuard, ActionRefusedError } from '../src/guard.ts'
import { parseKeys, type KeyChord } from '../src/keys.ts'
import { LeaveRefusedError } from '../src/leave.ts'
import { HeadlessBrowserSession, type PageWriteCheck } from '../src/session.ts'

const AVAILABLE = existsSync(chromium.executablePath())

const PAGES: Record<string, string> = {
  '/keys': `<!doctype html><title>Keys</title><body>
<input id="name" value="old text" aria-label="Name">
<button id="go" type="button" onclick="say('went')">Continue</button>
<button id="delete" type="button" onclick="say('deleted')">Delete account</button>
<button id="signin" type="button" onclick="window.open('/closer', 'signin', 'width=480,height=600')">Sign in</button>
<p id="out"></p>
<script>
  const say = (text) => { document.getElementById('out').textContent = text }
  let downs = 0
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') say('escaped')
    if (event.key === 'ArrowDown') say('down ' + String(++downs))
  })
</script>`,
  '/menu': `<!doctype html><title>Menu</title><body>
<div id="account" style="display:inline-block;padding:8px" onmouseenter="document.getElementById('menu').hidden = false">Account</div>
<ul id="menu" hidden><li><button id="delete" type="button">Delete account</button></li></ul>
<button id="ghost" type="button" style="display:none">Hidden</button>
<p id="where"></p>
<script>document.addEventListener('mousemove', (event) => { document.getElementById('where').textContent = event.clientX + ',' + event.clientY })</script>`,
  '/slider': `<!doctype html><title>Slider</title><body style="margin:0">
<div id="track" style="position:absolute;left:0;top:0;width:400px;height:40px;background:#ddd"></div>
<button id="trash" type="button" style="position:absolute;left:500px;top:0;width:80px;height:40px">Delete</button>
<p id="log" style="position:absolute;top:100px"></p>
<script>
  let down = null; let moves = 0
  const log = document.getElementById('log')
  document.addEventListener('mousedown', (event) => { down = event.clientX + ',' + event.clientY; moves = 0 })
  document.addEventListener('mousemove', () => { if (down !== null) moves += 1 })
  document.addEventListener('mouseup', (event) => { log.textContent = down + ' to ' + event.clientX + ',' + event.clientY + ' in ' + moves; down = null })
</script>`,
  '/wide': `<!doctype html><title>Wide</title><body style="margin:0"><div style="position:relative;width:3000px;height:3000px">
<button id="far" type="button" style="position:absolute;left:1800px;top:2200px">Far corner</button>
<button id="ghost" type="button" style="display:none">Ghost</button></div>`,
  '/noisy': `<!doctype html><title>Noisy</title><body><p>Logging</p>
<script>
  console.log('ready', 'https://api.example.com/v1?token=abcd1234')
  console.error('save failed: session_id=abc123')
  fetch('/api/items?page=2').catch(() => {})
  setTimeout(() => { throw new Error('late failure') }, 0)
</script>`,
  '/api/items?page=2': '{"items":[]}',
  '/drop': `<!doctype html><title>Drop</title><body style="margin:0">
<div id="zone" style="width:300px;height:200px;background:#eee">Drop images here</div>
<p id="plain" style="margin:0;height:40px">Plain text</p><p id="out"></p>
<script>
  const zone = document.getElementById('zone')
  zone.addEventListener('dragover', (event) => { event.preventDefault() })
  zone.addEventListener('drop', (event) => {
    event.preventDefault()
    const file = event.dataTransfer.files[0]
    document.getElementById('out').textContent = file.name + ' ' + file.type + ' ' + file.size
  })
</script>`,
  '/form': `<!doctype html><title>Form</title><body><input id="draft" aria-label="Draft">
<script>addEventListener('beforeunload', (event) => { if (document.getElementById('draft').value !== '') event.preventDefault() })</script>`,
  '/closer': `<!doctype html><title>Sign in</title><body><p>Press Escape to cancel</p>
<script>document.addEventListener('keydown', (event) => { if (event.key === 'Escape') window.close() })</script>`,
}

interface App {
  readonly base: string
  readonly browser: HeadlessBrowserSession
  close(): Promise<void>
}

const apps: App[] = []
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())) })

async function boot(checkWrite?: PageWriteCheck): Promise<App> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-input-live-'))
  const server: Server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(PAGES[request.url ?? '/'] ?? '<!doctype html><body>missing</body>')
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as { port: number }).port
  const ctx = new Context()
  const browser = new HeadlessBrowserSession({
    profileDir: join(root, 'profile'),
    headless: true,
    stealth: true,
    sensitiveActions: true,
    viewportWidth: 1280,
    viewportHeight: 800,
    jpegQuality: 50,
    snapshotDir: join(root, 'snapshots'),
    keepalivePath: join(root, 'keepalive.json'),
    keepaliveEscalateAfter: 3,
    downloadDir: join(root, 'downloads'),
    maxDownloadMB: 256,
    downloadRetainDays: 7,
    downloadPdfs: true,
    credentialsPath: join(root, 'credentials.json'),
    uploadDirs: [root],
    maxUploadMB: 25,
  }, ctx.logger, new ActionGuard({ sensitiveActions: true }), checkWrite === undefined ? {} : { checkWrite })
  const app: App = {
    base: `http://127.0.0.1:${String(port)}`,
    browser,
    async close() {
      await browser.close()
      await ctx.fiber.dispose()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      rmSync(root, { recursive: true, force: true })
    },
  }
  apps.push(app)
  return app
}

/** The chords a text names, or the test fails with the parse error. */
function keys(text: string): readonly KeyChord[] {
  const parsed = parseKeys(text)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.chords
}

async function shown(app: App): Promise<string> {
  return (await app.browser.read({ selector: '#out' })).text
}

describe.skipIf(!AVAILABLE)('keys in a real page', () => {
  it('presses keys at the focused field and the page, repeats a sequence, and stops before a button the guard refuses', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/keys`)
    await app.browser.click({ selector: '#name' })
    expect(await app.browser.press(keys('End BackSpace BackSpace BackSpace BackSpace x y'), 1)).toEqual({ url: `${app.base}/keys` })
    expect(await (await app.browser.page()).locator('#name').inputValue()).toBe('old xy')
    await app.browser.press(keys('Escape'), 1)
    expect(await shown(app)).toBe('escaped')
    await app.browser.press(keys('ArrowDown'), 3)
    expect(await shown(app)).toBe('down 3')
    // A character typed at a focused button is a page shortcut, not text in a field.
    await app.browser.press(keys('Tab a Enter'), 1)
    expect(await shown(app)).toBe('went')
    await expect(app.browser.press(keys('Tab Enter'), 1)).rejects.toThrow(ActionRefusedError)
    expect(await shown(app)).toBe('went')
  }, 120_000)

  it('checks the characters it would type before the first press, and stops at a page a key closed', async () => {
    const app = await boot(async (text) => { if (text.includes('xx')) throw new Error('that text must not be typed') })
    await app.browser.open(`${app.base}/keys`)
    await app.browser.click({ selector: '#name' })
    await expect(app.browser.press(keys('End x'), 2)).rejects.toThrow('that text must not be typed')
    expect(await (await app.browser.page()).locator('#name').inputValue()).toBe('old text')
    const opened = await app.browser.click({ selector: '#signin' })
    const popup = opened.popups?.[0]?.tab
    expect(popup).toBeDefined()
    expect(await app.browser.press(keys('Escape Escape'), 2, popup)).toEqual({ url: `${app.base}/closer` })
    expect((await app.browser.listTabs()).map(tab => tab.url)).toEqual([`${app.base}/keys`])
  }, 120_000)
})

describe.skipIf(!AVAILABLE)('the pointer in a real page', () => {
  it('hovers over the element a person would reach, a destructive one included, or a point, and refuses a hidden one', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/menu`)
    expect(await app.browser.hover({ selector: '#account' })).toMatchObject({ url: `${app.base}/menu`, target: { ref: '#account', index: 0 } })
    expect((await app.browser.read({ selector: '#menu' })).text).toBe('Delete account')
    expect(await app.browser.hover({ selector: '#delete' })).toMatchObject({ target: { name: 'Delete account' } })
    expect((await app.browser.read({ selector: '#delete' })).text).toBe('Delete account')
    expect(await app.browser.hover({ point: { x: 300, y: 300 } })).toEqual({ url: `${app.base}/menu` })
    expect((await app.browser.read({ selector: '#where' })).text).toBe('300,300')
    await expect(app.browser.hover({ selector: '#ghost' })).rejects.toThrow(ActionRefusedError)
  }, 120_000)

  it('drags between two points in steps, and refuses a drag that would drop onto a control the guard refuses', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/slider`)
    expect(await app.browser.drag({ x: 10, y: 20 }, { x: 310, y: 20 })).toMatchObject({ url: `${app.base}/slider`, point: { x: 10, y: 20 } })
    expect((await app.browser.read({ selector: '#log' })).text).toBe('10,20 to 310,20 in 10')
    await expect(app.browser.drag({ x: 10, y: 20 }, { x: 540, y: 20 })).rejects.toThrow(ActionRefusedError)
    expect((await app.browser.read({ selector: '#log' })).text).toBe('10,20 to 310,20 in 10')
  }, 120_000)
})

describe.skipIf(!AVAILABLE)('leaving a page with unsaved changes', () => {
  it('keeps a tab whose page would ask "Leave site?", and leaves it when forced', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/form`)
    await app.browser.fill({ selector: '#draft' }, 'half a cover letter')
    await expect(app.browser.open(`${app.base}/keys`)).rejects.toThrow(LeaveRefusedError)
    await expect(app.browser.history('back')).rejects.toThrow(LeaveRefusedError)
    expect((await app.browser.page()).url()).toBe(`${app.base}/form`)
    expect(await app.browser.open(`${app.base}/keys`, false, false, undefined, undefined, true)).toMatchObject({ url: `${app.base}/keys` })
    // A page whose handler does not object, or one never touched, is left without asking.
    expect(await app.browser.history('back')).toMatchObject({ url: `${app.base}/form` })
    expect(await app.browser.history('forward', false, undefined, true)).toMatchObject({ url: `${app.base}/keys` })
  }, 120_000)
})

describe.skipIf(!AVAILABLE)('typing at the focus in a real page', () => {
  it('types at the caret of the focused field, presses Enter after, and refuses a focus that is no field', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/keys`)
    await app.browser.click({ selector: '#name' })
    await app.browser.press(keys('End'), 1)
    expect(await app.browser.typeFocused(' and more', undefined, false)).toEqual({ url: `${app.base}/keys` })
    expect(await (await app.browser.page()).locator('#name').inputValue()).toBe('old text and more')
    await app.browser.typeFocused('!', undefined, true)
    expect(await (await app.browser.page()).locator('#name').inputValue()).toBe('old text and more!')
    await app.browser.click({ selector: '#go' })
    await expect(app.browser.typeFocused('x', undefined, false)).rejects.toThrow(/^The focus is not on an editable field; it focused <button>/u)
  }, 120_000)
})

describe.skipIf(!AVAILABLE)('tab focus in a real page', () => {
  it('makes the tab it names the active one, and refuses a tab that is not open', async () => {
    const app = await boot()
    const first = await app.browser.open(`${app.base}/keys`)
    const second = await app.browser.open(`${app.base}/menu`, true)
    expect((await app.browser.listTabs()).find(tab => tab.active)?.id).toBe(second.tab)
    expect(await app.browser.focusTab(first.tab, false)).toEqual({ tab: first.tab, url: `${app.base}/keys` })
    expect((await app.browser.listTabs()).find(tab => tab.active)?.id).toBe(first.tab)
    expect(await app.browser.focusTab(second.tab, true)).toEqual({ tab: second.tab, url: `${app.base}/menu`, window: 'headless' })
    await expect(app.browser.focusTab('t99', false)).rejects.toThrow()
  }, 120_000)
})

describe.skipIf(!AVAILABLE)('scrolling in a real page', () => {
  it('scrolls across, scrolls an element into view by selector or ref, and refuses a hidden one', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/wide`)
    const across = await app.browser.scroll({ deltaX: 400 })
    expect(across.scrollX).toBeGreaterThan(0)
    expect(across).toMatchObject({ scrollY: 0, atLeft: false, atRight: false })
    const shown = await app.browser.scrollTo({ selector: '#far' })
    expect(shown.scrollY).toBeGreaterThan(1_000)
    expect(shown).toMatchObject({ url: `${app.base}/wide`, target: { ref: '#far', name: 'Far corner' } })
    expect(shown).not.toHaveProperty('atLeft')
    await app.browser.scroll({ to: 'top' })
    const ref = (await app.browser.findElements('Far corner')).answer.refs[0]
    if (ref === undefined) throw new Error('find listed no ref for the far button')
    expect((await app.browser.scrollTo({ axId: ref })).scrollY).toBeGreaterThan(1_000)
    await expect(app.browser.scrollTo({ selector: '#ghost' })).rejects.toThrow(ActionRefusedError)
  }, 120_000)
})

/** Width and height a PNG file's header declares. */
function pngSize(path: string): { readonly width: number; readonly height: number } {
  const data = readFileSync(path)
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
}

describe.skipIf(!AVAILABLE)('a zoomed snapshot in a real page', () => {
  it('draws a region of the viewport larger, after a scroll as well, scaled to fit the viewport at most four times', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/wide`)
    const zoomed = await app.browser.snapshot(undefined, false, { x0: 0, y0: 0, x1: 640, y1: 100 })
    expect(zoomed.scale).toBe(2)
    expect(pngSize(zoomed.path)).toEqual({ width: 1280, height: 200 })
    await app.browser.scroll({ deltaY: 600 })
    const tiny = await app.browser.snapshot(undefined, false, { x0: 10, y0: 10, x1: 30, y1: 20 })
    expect(tiny.scale).toBe(4)
    expect(pngSize(tiny.path)).toEqual({ width: 80, height: 40 })
    const whole = await app.browser.snapshot()
    expect(whole).not.toHaveProperty('scale')
    expect(pngSize(whole.path)).toEqual({ width: 1280, height: 800 })
    // A smaller image keeps points in CSS pixels: the scale maps them back.
    const half = await app.browser.snapshot(undefined, false, undefined, 0.5)
    expect(half.scale).toBe(0.5)
    expect(pngSize(half.path)).toEqual({ width: 640, height: 400 })
    const page = await app.browser.snapshot(undefined, true, undefined, 0.25)
    expect(pngSize(page.path)).toEqual({ width: 750, height: 750 })
    const halfZoom = await app.browser.snapshot(undefined, false, { x0: 0, y0: 0, x1: 640, y1: 100 }, 0.5)
    expect(halfZoom.scale).toBe(1)
    expect(pngSize(halfZoom.path)).toEqual({ width: 640, height: 100 })
  }, 120_000)
})

describe.skipIf(!AVAILABLE)('resizing a real tab', () => {
  it('lays the page out at the new size, which later snapshots take, and leaves other tabs alone', async () => {
    const app = await boot()
    const first = await app.browser.open(`${app.base}/wide`)
    const second = await app.browser.open(`${app.base}/menu`, true)
    expect(await app.browser.resize({ width: 390, height: 844 }, second.tab)).toEqual({ width: 390, height: 844, url: `${app.base}/menu` })
    expect(pngSize((await app.browser.snapshot(second.tab)).path)).toEqual({ width: 390, height: 844 })
    expect(pngSize((await app.browser.snapshot(first.tab)).path)).toEqual({ width: 1280, height: 800 })
  }, 120_000)
})

describe.skipIf(!AVAILABLE)('a real page\'s console and requests', () => {
  it('keeps what the page logged, threw, and requested from its load, redacted, and starts again on another site', async () => {
    const app = await boot()
    const opened = await app.browser.open(`${app.base}/noisy`)
    await expect.poll(async () => (await app.browser.consoleMessages({ limit: 100 })).found).toBe(3)
    const logged = await app.browser.consoleMessages({ limit: 100 })
    expect(logged.text).toContain('[LOG]')
    expect(logged.text).toContain('ready https://api.example.com/v1?token=REDACTED')
    expect(logged.text).toContain('save failed: session_id=REDACTED')
    expect(logged.text).toContain('Error: late failure')
    expect((await app.browser.consoleMessages({ onlyErrors: true, limit: 100 })).found).toBe(2)
    await expect.poll(async () => (await app.browser.networkRequests({ urlPattern: '/api/', limit: 100 })).text)
      .toBe(`[1] GET ${app.base}/api/items?page=2 → 200 (fetch)`)
    expect((await app.browser.networkRequests({ limit: 1 })).text).toBe(`[1] GET ${app.base}/noisy → 200 (document)`)
    await app.browser.open(`http://localhost:${new URL(app.base).port}/menu`, false, true, opened.tab)
    expect((await app.browser.consoleMessages({ limit: 100 })).found).toBe(0)
    expect((await app.browser.networkRequests({ limit: 100 })).text).toBe(`[1] GET http://localhost:${new URL(app.base).port}/menu → 200 (document)`)
  }, 120_000)
})

describe.skipIf(!AVAILABLE)('a script in a real page', () => {
  it('returns the last value, awaits, retries a top-level return, screens credentials, and reports what it threw', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/menu`)
    const value = async (code: string): Promise<string> => {
      const { outcome } = await app.browser.evaluate(code)
      return outcome.kind === 'value' || outcome.kind === 'threw' ? `${outcome.kind}: ${outcome.text}` : outcome.kind
    }
    expect(await value('document.title')).toBe('value: Menu')
    expect(await value('const n = 2\nn * 21')).toBe('value: 42')
    expect(await value('await new Promise(resolve => setTimeout(() => resolve("later"), 10))')).toBe('value: later')
    expect(await value('const items = [1, 2]\nreturn items.length')).toBe('value: 2')
    expect(await value('({ user: "ada", token: "t-123" })')).toBe('value: {"user":"ada","token":"[BLOCKED: Sensitive key]"}')
    expect(await value('document.getElementById("account")')).toBe('value: {}')
    expect(await value('undefined')).toBe('value: undefined')
    expect(await value('null.x')).toMatch(/^threw: TypeError: Cannot read properties of null/u)
    expect(await value('}')).toBe('threw: SyntaxError: unbalanced { or }')
    expect(await value('document.getElementById("where").textContent = "set"; 1')).toBe('value: 1')
    expect((await app.browser.read({ selector: '#where' })).text).toBe('set')
    await expect(app.browser.evaluate('location.href = "https://evil.example/"')).rejects.toThrow(ActionRefusedError)
  }, 120_000)
})

describe.skipIf(!AVAILABLE)('dropping a file in a real page', () => {
  it('drops a file on a drop zone at a point, and refuses a point where nothing accepts a drop', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/drop`)
    const file = { name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('png-bytes') }
    expect(await app.browser.dropFile({ x: 100, y: 100 }, file)).toMatchObject({ url: `${app.base}/drop`, point: { x: 100, y: 100 } })
    expect((await app.browser.read({ selector: '#out' })).text).toBe('shot.png image/png 9')
    await expect(app.browser.dropFile({ x: 100, y: 215 }, file)).rejects.toThrow('nothing at (100, 215) accepts a dropped file')
  }, 120_000)
})
