/**
 * REAL browser coverage of the audit recorder: a tab recorded for the audit
 * keeps its current document and the next one it loads as two rrweb streams
 * that each open with a full snapshot, masks a typed password, and stays out of
 * the page's own reach. Skips cleanly when Playwright has no Chromium for this
 * machine.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chromium } from 'playwright-core'
import { Context } from '@deepseek-ai/cordis'
import { AuditLog } from '../src/audit.ts'
import { ActionGuard } from '../src/guard.ts'
import { HeadlessBrowserSession } from '../src/session.ts'

const AVAILABLE = existsSync(chromium.executablePath())

const PAGES: Record<string, string> = {
  '/': `<!doctype html><title>Sign in</title><body>
<input id="email" aria-label="Email"><input id="password" type="password" aria-label="Password">
<a id="next" href="/next">Continue</a><p id="out"></p></body>`,
  '/next': '<!doctype html><title>Next</title><body><h1>Signed in</h1></body>',
}

const closers: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(closers.splice(0).map(close => close())) })

async function boot() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-audit-live-'))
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
  const audit = new AuditLog({ dir: join(root, 'audits'), log: ctx.logger })
  closers.push(async () => {
    await browser.close()
    await audit.flush()
    await ctx.fiber.dispose()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    rmSync(root, { recursive: true, force: true })
  })
  return { base: `http://127.0.0.1:${String(port)}`, browser, audit }
}

describe.skipIf(!AVAILABLE)('the audit recorder in a real page', () => {
  it('records the current document and the next as streams of their own, out of the page\'s reach', async () => {
    const { base, browser, audit } = await boot()
    const opened = await browser.open(`${base}/`)
    await browser.auditTab(opened.tab, audit)
    await browser.auditTab(opened.tab, audit)
    audit.note({ owner: 'session-1', tool: 'headless_browser_type', label: 'Type into #password', tab: opened.tab })
    await browser.fill({ selector: '#password' }, 'hunter2-secret')
    // rrweb sends a field's last value when the focus moves on.
    await browser.fill({ selector: '#email' }, 'person@example.com')
    const page = await browser.page(opened.tab)
    expect(await page.evaluate(() => [typeof Reflect.get(window, 'rrwebRecord'), typeof Reflect.get(window, '__dshAudit')])).toEqual(['undefined', 'undefined'])
    await new Promise((resolve) => { setTimeout(resolve, 1_500) })
    audit.note({ owner: 'session-1', tool: 'headless_browser_click', label: 'Click #next', tab: opened.tab })
    await browser.click({ selector: '#next' })
    await new Promise((resolve) => { setTimeout(resolve, 200) })
    audit.note({ owner: 'session-1', tool: 'headless_browser_read', label: 'read', tab: opened.tab })
    await vi.waitFor(async () => {
      const [summary] = await audit.list()
      expect(summary?.segments).toBe(2)
    }, { timeout: 10_000, interval: 250 })
    const [summary] = await audit.list()
    expect(summary).toMatchObject({ owner: 'session-1', actions: 3, journey: [`127.0.0.1:${base.split(':').at(-1) ?? ''}`] })
    const payload = await audit.read(summary?.id ?? '')
    const streams = Object.values(payload?.streams ?? {})
    expect(streams.map(stream => stream.url)).toEqual([`${base}/`, `${base}/next`])
    for (const stream of streams) expect(stream.events.some(event => (event as { type?: number }).type === 2)).toBe(true)
    const recorded = JSON.stringify(streams.map(stream => stream.events))
    // rrweb keeps a password field's length and masks its characters.
    expect(recorded).toContain('"text":"**************"')
    expect(recorded).not.toContain('hunter2-secret')
  }, 120_000)
})
