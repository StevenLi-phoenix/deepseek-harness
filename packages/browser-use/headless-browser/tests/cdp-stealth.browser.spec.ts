/**
 * REAL browser coverage of `cdpStealth`: with the patched Playwright running without `Runtime.enable`, the page sees no
 * Runtime-enabled client, and what the tools rely on still works: the main world, locators, click, fill and type, a
 * frame, a worker, a file input, a script run, and a screenshot. Playwright hears no console events in this mode.
 * Skips cleanly when Playwright has no Chromium for this machine.
 */

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { Context } from '@deepseek-ai/cordis'
import { ActionGuard } from '../src/guard.ts'
import { HeadlessBrowserSession } from '../src/session.ts'

const AVAILABLE = existsSync(chromium.executablePath())

const PAGES: Record<string, string> = {
  '/': `<!doctype html><title>Apply</title><body>
<input id="name" aria-label="Full name"><button id="go" type="button" onclick="document.title='clicked'">Go</button>
<input id="resume" type="file"><p id="shown"></p><iframe id="f" src="/frame"></iframe>
<script>
window.secret = 42
console.log('hello-console')
window.w = new Worker(URL.createObjectURL(new Blob(['self.value = 7'])))
document.getElementById('resume').addEventListener('change', (event) => { document.getElementById('shown').textContent = event.target.files[0].name })
</script></body>`,
  '/frame': '<!doctype html><title>frame</title><body><button id="fb" type="button">in frame</button><script>window.inFrame = 1</script></body>',
}

const closers: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(closers.splice(0).map(close => close())) })

async function boot() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-cdp-stealth-'))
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
    cdpStealth: true,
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
  }, ctx.logger, new ActionGuard({ sensitiveActions: true }), {
    // A macOS run keeps Chromium off the login keychain.
    launch: async (profile, launchOptions) => await chromium.launchPersistentContext(profile, {
      ...launchOptions, args: ['--use-mock-keychain', '--password-store=basic'],
    }),
  })
  closers.push(async () => {
    await browser.close()
    await ctx.fiber.dispose()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    rmSync(root, { recursive: true, force: true })
  })
  return { base: `http://127.0.0.1:${String(port)}`, browser, root }
}

describe.skipIf(!AVAILABLE)('a browser driven without Runtime.enable', () => {
  it('shows the page no Runtime-enabled client and keeps the tools working', async () => {
    const { base, browser, root } = await boot()
    await browser.open(`${base}/`)
    const page = await browser.page()
    // The main world is the page's own: its variable, its worker, and the probe the Runtime agent answers.
    expect(await page.evaluate(() => (window as Window & { secret?: number }).secret)).toBe(42)
    expect(await page.evaluate(async () => {
      let reads = 0
      const error = new Error('probe')
      Object.defineProperty(error, 'name', { get() { reads += 1; return 'Error' } })
      console.debug(error)
      await new Promise((resolve) => { setTimeout(resolve, 100) })
      return reads > 1
    })).toBe(false)
    await expect.poll(async () => await page.workers()[0]?.evaluate(() => (self as Window & { value?: number }).value)).toBe(7)
    // Locators, fill, click, and a script run through the tool path.
    await browser.fill({ selector: '#name' }, 'Ada')
    expect(await page.locator('#name').inputValue()).toBe('Ada')
    await browser.click({ selector: '#go' })
    expect(await page.title()).toBe('clicked')
    const run = await browser.evaluate('window.secret + 1')
    expect(run.outcome).toMatchObject({ kind: 'value', text: '43' })
    // A frame, its own main world, and a click inside it.
    const frame = page.frames().find(candidate => candidate.url().endsWith('/frame'))
    expect(await frame?.evaluate(() => (window as Window & { inFrame?: number }).inFrame)).toBe(1)
    await page.frameLocator('#f').locator('#fb').click()
    // A file input and a screenshot.
    const file = join(root, 'resume.txt')
    writeFileSync(file, 'resume')
    expect(await browser.attachFiles({ selector: '#resume' }, [file])).toMatchObject({ inputs: 1 })
    expect(await page.locator('#shown').textContent()).toBe('resume.txt')
    expect(existsSync((await browser.snapshot()).path)).toBe(true)
  }, 120_000)

  it('hears no console events from the page, which ride on the Runtime domain', async () => {
    const { base, browser } = await boot()
    const seen: string[] = []
    await browser.open(`${base}/`)
    const page = await browser.page()
    page.on('console', (message) => { seen.push(message.text()) })
    await page.reload()
    await page.evaluate(() => { console.log('after reload') })
    await new Promise((resolve) => { setTimeout(resolve, 300) })
    expect(seen).toEqual([])
  }, 60_000)
})
