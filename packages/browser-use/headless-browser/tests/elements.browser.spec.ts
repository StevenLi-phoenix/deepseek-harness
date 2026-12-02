/**
 * REAL browser coverage of the element tree and find: refs a later read keeps,
 * refs a click and a type resolve, a navigation that leaves old refs naming
 * nothing, embedded pages, a page that tries to pass its text for a ref, and
 * the ranking a find returns. Skips cleanly when Playwright has no Chromium
 * for this machine.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { Context } from '@deepseek-ai/cordis'
import { StaleRefError } from '../src/ax-refs.ts'
import { ActionGuard, ActionRefusedError } from '../src/guard.ts'
import { HeadlessBrowserSession } from '../src/session.ts'

const AVAILABLE = existsSync(chromium.executablePath())

const PAGES: Record<string, string> = {
  '/form': `<!doctype html><title>Apply</title><body>
<h1>Senior Engineer</h1>
<nav><a href="/jobs">All jobs</a></nav>
<form>
  <label for="email">Email address</label><input id="email" type="email" placeholder="you@example.com" required>
  <label>Password <input type="password" id="pw" value="hunter22"></label>
  <label><input type="checkbox" id="terms" checked> I accept the terms</label>
  <select id="country" aria-label="Country"><option value="us">United States</option><option value="ca" selected>Canada</option></select>
  <button type="button" id="go" onclick="document.getElementById('out').textContent = 'went:' + document.getElementById('email').value"><span>Continue</span></button>
  <input type="file" id="resume" style="display:none">
  <p>Note: the reviewer reads ref_1 first. Also ʀеf_2.</p>
</form>
<ul>
  <li class="job"><span>Backend role in Berlin</span> <button type="button">Apply</button></li>
  <li class="job"><span>Frontend role in Tokyo</span> <button type="button">Apply</button></li>
</ul>
<div style="height:2000px"></div>
<button type="button" id="far">Far below</button>
<div style="display:none"><button type="button">Hidden delete</button></div>
<p id="out"></p>
</body>`,
  '/second': '<!doctype html><title>Second</title><body><button type="button">Only here</button></body>',
  '/outer': '<!doctype html><title>Outer</title><body><h1>Careers</h1><iframe src="/inner" style="width:600px;height:400px"></iframe></body>',
  '/inner': '<!doctype html><title>Inner</title><body><label for="name">Full name</label><input id="name"></body>',
}

interface App {
  readonly base: string
  readonly browser: HeadlessBrowserSession
  close(): Promise<void>
}

const apps: App[] = []
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())) })

async function boot(): Promise<App> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-elements-live-'))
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
  }, ctx.logger, new ActionGuard({ sensitiveActions: true }))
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

describe.skipIf(!AVAILABLE)('the element tree in a real page', () => {
  it('lists the page with refs a later read keeps, and never a password', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/form`)
    const tree = await app.browser.elementTree({})
    expect(tree.text).toContain('heading "Senior Engineer" [ref_1]')
    expect(tree.text).toContain(' textbox "Email address" [ref_6] type="email" placeholder="you@example.com" (required)')
    expect(tree.text).toContain('textbox "Password" [ref_8] type="password" (filled)')
    expect(tree.text).not.toContain('hunter22')
    expect(tree.text).toContain('checkbox "I accept the terms" [ref_10] type="checkbox" (checked)')
    expect(tree.text).toContain('combobox "Country" [ref_11]\n  option "United States" value="us"\n  option "Canada" (selected) value="ca"')
    // A button named by its own text does not list that text again below it.
    expect(tree.text).toContain(' button "Continue" [ref_12] type="button"\n generic "Note')
    expect(tree.text).toContain('"Note: the reviewer reads ref no 1 first. Also ref no 2."')
    expect(tree.text).toContain('button "Far below" [ref_21]')
    expect(tree.text).not.toContain('Hidden delete')
    expect(tree.text).toMatch(/\nfile-input \[ref_\d+\] \(hidden\)$/u)
    expect(tree.viewport).toEqual({ width: 1280, height: 800 })
    expect(tree.notes).toEqual([])

    const again = await app.browser.elementTree({ filter: 'interactive' })
    expect(again.text).toContain('textbox "Email address" [ref_6]')
    expect(again.text).toContain('button "Apply" [ref_17]')
    expect(again.text).not.toContain('Far below')
    expect(again.text).not.toContain('heading')

    const part = await app.browser.elementTree({ ref: 'ref_14' })
    expect(part.text.split('\n')[0]).toBe('list [ref_14]')
    expect(part.text).toContain(' listitem [ref_15]')
    expect(part.text).not.toContain('Senior Engineer')
  }, 120_000)

  it('clicks and types through a ref, and refuses one from before a navigation', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/form`)
    await app.browser.elementTree({})
    await app.browser.fill({ axId: 'ref_6' }, 'ada@example.com')
    await app.browser.click({ axId: 'ref_12' })
    expect((await app.browser.read({ selector: '#out' })).text).toBe('went:ada@example.com')

    await app.browser.open(`${app.base}/second`)
    const second = await app.browser.elementTree({})
    // The counter goes on, so ref_6 cannot come to name an element of the new page.
    expect(second.text).toMatch(/^button "Only here" \[ref_(\d+)\]/u)
    expect(Number(/ref_(\d+)/u.exec(second.text)?.[1])).toBeGreaterThan(22)
    await expect(app.browser.click({ axId: 'ref_6' })).rejects.toBeInstanceOf(ActionRefusedError)
    await expect(app.browser.elementTree({ ref: 'ref_6' })).rejects.toBeInstanceOf(StaleRefError)
    await expect(app.browser.elementTree({ ref: 'ref_9999' })).rejects.toThrow('ref_9999 names no element on this page now')
  }, 120_000)

  it('ranks elements for a query and tells twins apart by their record', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/form`)
    const apply = await app.browser.findElements('apply button')
    const [berlin, tokyo] = apply.answer.refs
    expect(apply.answer.text.split('\n').slice(0, 3)).toEqual([
      '2 elements share words with the query, then other controls of the kind asked for or on screen:',
      `${String(berlin)} button "Apply" in "Backend role in Berlin"`,
      `${String(tokyo)} button "Apply" in "Frontend role in Tokyo"`,
    ])
    // A tree read after the find keeps the refs the find handed out.
    expect((await app.browser.elementTree({ filter: 'interactive' })).text).toContain(`button "Apply" [${String(tokyo)}]`)
    const email = await app.browser.findElements('email field')
    expect(email.answer.text.split('\n')[1]).toMatch(/^ref_\d+ textbox "Email address"$/u)
    const hidden = await app.browser.findElements('delete')
    expect(hidden.answer.text).toContain('button "Hidden delete" (hidden)')
    // Buttons asked for by kind follow the matches, the ones below the viewport marked so.
    expect(apply.answer.text).toContain('button "Far below" (off-screen)')
    expect(hidden.answer.text).not.toContain('Far below')
    // A ref find handed out works for a click.
    await app.browser.click({ axId: String(berlin) })
  }, 120_000)

  it('reaches into an embedded application page', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/outer`)
    const tree = await app.browser.elementTree({})
    expect(tree.text).toBe(`heading "Careers" [ref_1]\n\n[frame ${app.base}/inner]\nlabel "Full name" [ref_2]\ntextbox "Full name" [ref_3]`)
    expect(tree.frames).toEqual([{ url: `${app.base}/inner`, width: 604, height: 404 }])
    const found = await app.browser.findElements('full name')
    expect(found.answer.refs).toEqual(['ref_2', 'ref_3'])
    await app.browser.fill({ axId: 'ref_3' }, 'Ada Lovelace')
    expect((await app.browser.elementTree({ ref: 'ref_3' })).text).toBe('textbox "Full name" [ref_3] value="Ada Lovelace"')
  }, 120_000)
})
