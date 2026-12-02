/**
 * REAL browser coverage of a teach recording: what a person does in a page
 * while the recording runs (a click, typed text, a key, a navigation) lands in
 * the trace with the tool call that reproduces it, frames and cursor samples
 * beside it, a password never recorded, and the capture out of the page's own
 * reach. Skips cleanly when Playwright has no Chromium for this machine.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chromium } from 'playwright-core'
import { Context } from '@deepseek-ai/cordis'
import { ActionGuard } from '../src/guard.ts'
import { HeadlessBrowserSession } from '../src/session.ts'
import { TeachRecorder, type TeachTrace } from '../src/teach.ts'

const AVAILABLE = existsSync(chromium.executablePath())

const PAGES: Record<string, string> = {
  '/': `<!doctype html><title>Shop</title><body style="margin:0">
<input id="q" aria-label="Search" style="position:absolute;left:20px;top:20px;width:200px;height:30px">
<input id="pw" type="password" aria-label="Password" style="position:absolute;left:20px;top:80px;width:200px;height:30px">
<a id="next" href="/next" style="position:absolute;left:20px;top:140px">Next page</a></body>`,
  '/next': '<!doctype html><title>Next</title><body><h1>Next</h1></body>',
}

const closers: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(closers.splice(0).map(close => close())) })

async function boot() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-teach-live-'))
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
  const recorder = new TeachRecorder({ dir: join(root, 'recordings'), browser, log: ctx.logger, transcription: () => 'no transcription key in this test' })
  closers.push(async () => {
    await recorder.close()
    await browser.close()
    await ctx.fiber.dispose()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    rmSync(root, { recursive: true, force: true })
  })
  return { base: `http://127.0.0.1:${String(port)}`, browser, recorder }
}

describe.skipIf(!AVAILABLE)('a teach recording in a real page', () => {
  it('records what a person does with the call that reproduces each act, and never a password', async () => {
    const { base, browser, recorder } = await boot()
    await browser.open(`${base}/`)
    const started = await recorder.start()
    if (typeof started === 'string') throw new Error(started)
    const page = await browser.page()
    expect(await page.evaluate(() => typeof Reflect.get(window, '__dshTeach'))).toBe('undefined')
    await page.mouse.move(60, 35, { steps: 5 })
    await page.mouse.click(60, 35)
    await page.keyboard.type('blue shoes')
    await page.mouse.click(60, 95)
    await page.keyboard.type('hunter2-secret')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Control+a')
    await vi.waitFor(() => { expect(recorder.recording?.acts ?? 0).toBeGreaterThanOrEqual(5) }, { timeout: 10_000, interval: 100 })
    await page.click('#next')
    await vi.waitFor(async () => {
      const trace = JSON.stringify(await page.evaluate(() => location.pathname))
      expect(trace).toContain('/next')
      expect(recorder.recording?.acts ?? 0).toBeGreaterThanOrEqual(7)
    }, { timeout: 10_000, interval: 100 })
    const saved = await recorder.stop()
    if (typeof saved === 'string') throw new Error(saved)
    const trace = JSON.parse(readFileSync(saved.path, 'utf8')) as TeachTrace
    const commands = trace.behavior.map(event => event.command)
    expect(commands).toContainEqual({ tool: 'headless_browser_click', input: { x: 60, y: 35 } })
    expect(commands).toContainEqual({ tool: 'headless_browser_type', input: { selector: '#q', text: 'blue shoes' } })
    expect(commands).toContainEqual({ tool: 'headless_browser_credential', input: { action: 'fill', selector: '#pw' } })
    expect(commands).toContainEqual({ tool: 'headless_browser_key', input: { text: 'Tab' } })
    expect(commands).toContainEqual({ tool: 'headless_browser_key', input: { text: 'ctrl+a' } })
    expect(trace.behavior).toContainEqual(expect.objectContaining({ action: 'navigate', url: `${base}/next` }))
    expect(trace.behavior.find(event => event.command?.tool === 'headless_browser_type')?.anchor).toMatchObject({ selector: '#q', name: 'Search', tag: 'input' })
    expect(trace.cursor.length).toBeGreaterThan(0)
    expect(trace.images[0]).toMatchObject({ h: 240, vw: 1280, vh: 800 })
    expect(trace.images[0]?.w).toBeGreaterThan(300)
    expect(trace.transcript_status).toBe('failed: no audio was captured')
    expect(readFileSync(saved.path, 'utf8')).not.toContain('hunter2-secret')

    // A second recording reuses the capture already in the page, and the acts reach it alone.
    const again = await recorder.start()
    if (typeof again === 'string') throw new Error(again)
    await page.mouse.click(30, 30)
    await vi.waitFor(() => { expect(recorder.recording?.acts ?? 0).toBeGreaterThanOrEqual(1) }, { timeout: 10_000, interval: 100 })
    const second = await recorder.stop()
    if (typeof second === 'string') throw new Error(second)
    const secondTrace = JSON.parse(readFileSync(second.path, 'utf8')) as TeachTrace
    expect(secondTrace.behavior.map(event => event.command)).toEqual([{ tool: 'headless_browser_click', input: { x: 30, y: 30 } }])
  }, 120_000)
})
