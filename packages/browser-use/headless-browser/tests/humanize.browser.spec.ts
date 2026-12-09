/**
 * REAL browser coverage of humanized actions: with the humanize setting on, a
 * click, hover, drag, type, and scroll reach the page as a person's do (many
 * cursor samples before a press, a key down and up per typed character) and
 * end exactly where the direct action ends; a per-tab override humanizes one
 * tab alone. Skips cleanly when Playwright has no Chromium for this machine.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { Context } from '@deepseek-ai/cordis'
import { ActionGuard } from '../src/guard.ts'
import { HeadlessBrowserSession } from '../src/session.ts'
import { BrowserSettings } from '../src/settings.ts'

const AVAILABLE = existsSync(chromium.executablePath())

/** A page that records every pointer and key event it receives. */
const PAGE = `<!doctype html><title>Human</title><body style="margin:0">
<button id="go" type="button" style="position:absolute;left:300px;top:200px;width:160px;height:48px">Go</button>
<input id="name" aria-label="Name" style="position:absolute;left:300px;top:300px;width:200px;height:30px" value="old">
<input id="note" aria-label="Note" style="position:absolute;left:600px;top:300px;width:200px;height:30px">
<div id="wrap" style="position:absolute;left:600px;top:150px;width:200px;height:60px">
  <button id="covered" type="button" style="width:200px;height:60px">Covered</button>
  <div id="cover" style="position:absolute;left:110px;top:0;width:90px;height:60px;background:rgba(0,0,0,.1)"></div>
</div>
<div id="menu" style="position:absolute;left:300px;top:420px;width:120px;height:40px"
  onmouseenter="document.getElementById('menu').textContent = 'open'">Menu</div>
<label style="display:contents"><input id="agree" type="checkbox" aria-label="Agree"
  style="position:absolute;left:300px;top:550px;width:20px;height:20px;margin:0"><span id="box"
  style="position:absolute;left:290px;top:540px;width:40px;height:40px;background:#08f"></span></label>
<div id="pins" style="position:absolute;left:600px;top:450px">${Array.from({ length: 6 }, (_, index) =>
  `<div style="display:inline-block"><input id="pin-code-${String(index + 1)}" type="text" aria-label="Enter verification code digit ${String(index + 1)} of six." style="width:24px"></div>`).join('')}</div>
<div style="height:4000px"></div>
<script>
  // As Oracle Recruiting's verification boxes: a box keeps the first digit typed and focuses the next;
  // Backspace in an empty box focuses the one before.
  const boxes = Array.from(document.querySelectorAll('#pins input'))
  boxes.forEach((b, i) => {
    b.addEventListener('focus', () => b.select())
    b.addEventListener('input', () => { const c = b.value.charAt(0); b.value = /[0-9]/.test(c) ? c : ''; if (b.value && boxes[i + 1]) setTimeout(() => boxes[i + 1].focus(), 0) })
    b.addEventListener('keydown', e => { if (e.key === 'Backspace') { e.preventDefault(); const empty = !b.value; b.value = ''; if (empty && boxes[i - 1]) boxes[i - 1].focus() } })
  })
  window.seen = []
  for (const type of ['mousemove', 'mousedown', 'mouseup', 'click', 'keydown', 'keyup']) {
    document.addEventListener(type, (event) => {
      window.seen.push({ type, x: event.clientX, y: event.clientY, key: event.key, code: event.code, shift: event.shiftKey, target: event.target.id })
    }, true)
  }
</script>`

/** One event the page recorded. */
interface Seen {
  readonly type: string
  readonly x: number
  readonly y: number
  readonly key?: string
  readonly code?: string
  readonly shift: boolean
  readonly target: string
}

interface App {
  readonly base: string
  readonly browser: HeadlessBrowserSession
  readonly settings: BrowserSettings
  close(): Promise<void>
}

const apps: App[] = []
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())) })

async function boot(humanize: boolean): Promise<App> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-humanize-live-'))
  const server: Server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(PAGE)
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as { port: number }).port
  const ctx = new Context()
  const settings = new BrowserSettings({ humanize, humanize_speed: 'fastest', humanize_seed: 7, audit_mode: 'off' })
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
  }, ctx.logger, new ActionGuard({ sensitiveActions: true }), { settings })
  const app: App = {
    base: `http://127.0.0.1:${String(port)}/`,
    browser,
    settings,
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

/**
 * The events a tab's page recorded since the last call, which clears them.
 * @param app - the app.
 * @param tab - the tab, or the active one.
 * @returns the events, oldest first.
 */
async function seen(app: App, tab?: string): Promise<Seen[]> {
  return await (await app.browser.page(tab)).evaluate(() => (window as typeof window & { seen: Seen[] }).seen.splice(0))
}

/**
 * The events of one type.
 * @param events - the events.
 * @param type - the type.
 * @returns those events.
 */
function ofType(events: readonly Seen[], type: string): Seen[] {
  return events.filter(event => event.type === type)
}

describe.skipIf(!AVAILABLE)('humanized actions in a real page', () => {
  it('clicks a point and an element after a curved approach, landing where the direct click would act', async () => {
    const app = await boot(true)
    await app.browser.open(app.base)
    await seen(app)
    await app.browser.click({ point: { x: 380, y: 224 } })
    let events = await seen(app)
    expect(ofType(events, 'mousemove').length).toBeGreaterThan(3)
    expect(ofType(events, 'mousedown')).toEqual([expect.objectContaining({ x: 380, y: 224, target: 'go' })])
    expect(ofType(events, 'click')).toEqual([expect.objectContaining({ target: 'go' })])
    await app.browser.click({ selector: '#go' }, undefined, { button: 'left', clickCount: 2, modifiers: [] })
    events = await seen(app)
    const downs = ofType(events, 'mousedown')
    expect(downs).toHaveLength(2)
    for (const down of downs) {
      expect(down.target).toBe('go')
      expect(down.x).toBeGreaterThan(300)
      expect(down.x).toBeLessThan(460)
    }
    expect(ofType(events, 'click')).toHaveLength(2)
    // Keys held through a click stay down through every humanized press, and come up after.
    await app.browser.click({ point: { x: 380, y: 224 } }, undefined, { button: 'left', clickCount: 1, modifiers: ['Shift'] })
    events = await seen(app)
    expect(ofType(events, 'mousedown')).toEqual([expect.objectContaining({ shift: true, target: 'go' })])
    expect(ofType(events, 'keyup').at(-1)).toMatchObject({ key: 'Shift' })
  }, 120_000)

  it('presses exactly where the page draws a checkbox in place of the native box', async () => {
    const app = await boot(true)
    await app.browser.open(app.base)
    await seen(app)
    await app.browser.click({ selector: '#agree' })
    // The aim is the native box's centre inside the drawn one, wherever the page scrolled it.
    const top = await (await app.browser.page()).locator('#box').evaluate(node => node.getBoundingClientRect().top)
    expect(ofType(await seen(app), 'mousedown')).toEqual([expect.objectContaining({ x: 310, y: Math.round(top + 20), target: 'box' })])
    expect(await (await app.browser.page()).locator('#agree').isChecked()).toBe(true)
  }, 120_000)

  it('aims at the centre when the point drawn inside an element is covered by something else', async () => {
    const app = await boot(true)
    // This hand's first point drawn inside the button is 129 pixels from its left edge, under the cover.
    app.settings.set('humanize_seed', 4)
    await app.browser.open(app.base)
    await seen(app)
    await app.browser.click({ selector: '#covered' })
    const downs = ofType(await seen(app), 'mousedown')
    // A trial at the covered point lets the page scroll, so the centre is read where the button is now.
    const centre = await (await app.browser.page()).locator('#covered').evaluate((node) => {
      const rect = node.getBoundingClientRect()
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
    })
    expect(centre.x).toBe(700)
    expect(downs).toEqual([expect.objectContaining({ ...centre, target: 'covered' })])
  }, 120_000)

  it('types into a field key by key, replacing its text, and types at a point', async () => {
    const app = await boot(true)
    await app.browser.open(app.base)
    await seen(app)
    await app.browser.fill({ selector: '#name' }, 'Hi there!')
    const page = await app.browser.page()
    expect(await page.locator('#name').inputValue()).toBe('Hi there!')
    const keys = ofType(await seen(app), 'keydown')
    const typed = keys.slice(keys.findLastIndex(event => event.key === 'Backspace') + 1)
    expect(typed.map(event => event.code)).toEqual(['KeyH', 'KeyI', 'Space', 'KeyT', 'KeyH', 'KeyE', 'KeyR', 'KeyE', 'Digit1'])
    await app.browser.fill({ point: { x: 700, y: 315 } }, 'ab', undefined, { enter: true })
    expect(await page.locator('#note').inputValue()).toBe('ab')
    await seen(app)
    await app.browser.typeFocused('cd', undefined, false)
    expect(await page.locator('#note').inputValue()).toBe('abcd')
    expect(ofType(await seen(app), 'keydown').map(event => event.code)).toEqual(['KeyC', 'KeyD'])
  }, 120_000)

  it('types one digit into the last, empty box of Oracle\'s verification code without a Backspace that hands focus back a box', async () => {
    const app = await boot(true)
    await app.browser.open(app.base)
    await app.browser.fill({ selector: '#pin-code-1' }, '71461')
    await seen(app)
    await app.browser.fill({ selector: '#pin-code-6' }, '9')
    const page = await app.browser.page()
    expect(await page.locator('#pins input').evaluateAll(boxes => boxes.map(box => (box as HTMLInputElement).value).join(''))).toBe('714619')
    expect(ofType(await seen(app), 'keydown').map(event => event.key)).toEqual(['9'])
  }, 120_000)

  it('hovers, drags, and scrolls as a person, ending where the direct action ends', async () => {
    const app = await boot(true)
    await app.browser.open(app.base)
    await seen(app)
    await app.browser.drag({ x: 100, y: 600 }, { x: 400, y: 650 })
    let events = await seen(app)
    expect(ofType(events, 'mousedown')).toEqual([expect.objectContaining({ x: 100, y: 600 })])
    expect(ofType(events, 'mouseup')).toEqual([expect.objectContaining({ x: 400, y: 650 })])
    expect(ofType(events, 'mousemove').length).toBeGreaterThan(5)
    await app.browser.hover({ selector: '#menu' })
    expect((await app.browser.read({ selector: '#menu' })).text).toBe('open')
    await app.browser.hover({ point: { x: 900, y: 600 } })
    events = await seen(app)
    expect(ofType(events, 'mousemove').at(-1)).toMatchObject({ x: 900, y: 600 })
    const before = await (await app.browser.page()).evaluate(() => window.scrollY)
    const scrolled = await app.browser.scroll({ deltaY: 400, x: 640, y: 400 })
    expect(scrolled.scrollY).toBe(before + 400)
    expect(ofType(await seen(app), 'mousemove').at(-1)).toMatchObject({ x: 640, y: 400 })
    // A scroll from where the cursor already rests has nothing to approach; the viewport centre is that point.
    expect((await app.browser.scroll({ deltaY: -400, x: 640, y: 400 })).scrollY).toBe(before)
    expect((await app.browser.scroll({ deltaY: 200 })).scrollY).toBe(before + 200)
    expect(ofType(await seen(app), 'mousemove')).toEqual([])
  }, 120_000)

  it('humanizes only the tab an override names, and acts directly elsewhere', async () => {
    const app = await boot(false)
    const first = await app.browser.open(app.base)
    const second = await app.browser.open(app.base, true)
    app.settings.set('humanize', true, second.tab)
    await seen(app, first.tab)
    await seen(app, second.tab)
    await app.browser.click({ point: { x: 380, y: 224 } }, first.tab)
    expect(ofType(await seen(app, first.tab), 'mousemove').length).toBeLessThanOrEqual(1)
    await app.browser.click({ point: { x: 380, y: 224 } })
    expect(ofType(await seen(app, second.tab), 'mousemove').length).toBeGreaterThan(3)
    await app.browser.scroll({ deltaY: 300 }, first.tab)
    await app.browser.hover({ point: { x: 10, y: 10 } }, first.tab)
    await app.browser.drag({ x: 100, y: 600 }, { x: 120, y: 600 }, first.tab)
    expect(ofType(await seen(app, first.tab), 'mouseup')).toHaveLength(1)
  }, 120_000)
})
