/**
 * REAL browser coverage of the keyboard and pointer actions beyond click and
 * type: keys pressed at the focused element, judged like a click or a type
 * where they would act as one. Skips cleanly when Playwright has no Chromium
 * for this machine.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { Context } from '@deepseek-ai/cordis'
import { ActionGuard, ActionRefusedError } from '../src/guard.ts'
import { parseKeys, type KeyChord } from '../src/keys.ts'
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
