/**
 * REAL browser coverage of a page wait: a selector or script check met, changed, timed out, thrown, or carried across a
 * reload; a wait judged once and pinned to its site; a cancelled wait that runs no further check; and a watched tab
 * that idle reclaim leaves open. Skips cleanly when Playwright has no Chromium for this machine.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { Context } from '@deepseek-ai/cordis'
import { ActionGuard, ActionRefusedError } from '../src/guard.ts'
import type { PageScreen } from '../src/read.ts'
import { BrowserUnavailableError, HeadlessBrowserSession, type PageWriteCheck } from '../src/session.ts'
import type { PageWaitRequest } from '../src/wait.ts'

const AVAILABLE = existsSync(chromium.executablePath())

const PAGES: Record<string, string> = {
  '/chat': `<!doctype html><title>Chat</title><body><ul id="messages"></ul><p id="status">3 unread</p>
<script>
  setTimeout(() => { document.getElementById('messages').innerHTML = '<li data-id="1042">ada: lunch?</li>' }, 600)
  setTimeout(() => { document.getElementById('status').textContent = '4 unread' }, 600)
</script>`,
  '/reload': `<!doctype html><title>Reload</title><body><p id="out"></p>
<script>
  if (sessionStorage.getItem('reloaded') === null) {
    sessionStorage.setItem('reloaded', '1')
    setTimeout(() => { location.reload() }, 300)
  } else setTimeout(() => { document.getElementById('out').textContent = 'saved' }, 300)
</script>`,
  '/leave': '<!doctype html><title>Leave</title><body><p>Moving on</p>',
  '/quiet': '<!doctype html><title>Quiet</title><body><p id="status">idle</p>',
}

interface App {
  readonly base: string
  readonly browser: HeadlessBrowserSession
  readonly writes: string[]
  close(): Promise<void>
}

const apps: App[] = []
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())) })

async function boot(options: { readonly screen?: PageScreen } = {}): Promise<App> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-wait-live-'))
  const server: Server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(PAGES[request.url ?? '/'] ?? '<!doctype html><body>missing</body>')
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as { port: number }).port
  const writes: string[] = []
  const checkWrite: PageWriteCheck = async (text) => { writes.push(text) }
  const ctx = new Context()
  const browser = new HeadlessBrowserSession({
    profileDir: join(root, 'profile'),
    headless: true,
    stealth: false,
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
    checkWrite,
    ...options.screen === undefined ? {} : { screen: options.screen },
  })
  const app: App = {
    base: `http://127.0.0.1:${String(port)}`,
    browser,
    writes,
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

/** A wait on a selector or a script, checking every 100 ms for at most `timeoutMs`. */
function wait(check: PageWaitRequest['check'], more: Partial<PageWaitRequest> = {}): PageWaitRequest {
  return { check, until: 'non_empty', timeoutMs: 10_000, intervalMs: 100, allowOrigin: false, ...more }
}

const NO_HOLD = (): void => {}

describe.skipIf(!AVAILABLE)('waiting on a real page', () => {
  it('returns once a selector shows text or a script\'s value changes, judging the script once', async () => {
    const app = await boot()
    const { tab } = await app.browser.open(`${app.base}/chat`)
    const shown = await app.browser.waitForPage(wait({ kind: 'selector', selector: '#messages li' }, { tabId: tab }), new AbortController().signal, NO_HOLD)
    expect(shown).toMatchObject({ kind: 'met', url: `${app.base}/chat`, text: '["ada: lunch?"]' })
    expect(shown.waitedMs).toBeGreaterThan(0)

    await app.browser.open(`${app.base}/chat`, false, false, tab)
    const code = 'document.getElementById("status").textContent'
    expect(await app.browser.waitForPage(wait({ kind: 'code', code }, { until: 'changed' }), new AbortController().signal, NO_HOLD))
      .toMatchObject({ kind: 'met', text: '4 unread' })
    expect(app.writes).toEqual([code])
  }, 120_000)

  it('reports a timeout as an outcome, and a check that throws or names another site as a failure', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/quiet`)
    const signal = new AbortController().signal
    expect(await app.browser.waitForPage(wait({ kind: 'selector', selector: '.never' }, { timeoutMs: 300 }), signal, NO_HOLD))
      .toMatchObject({ kind: 'timeout', url: `${app.base}/quiet` })
    expect(await app.browser.waitForPage(wait({ kind: 'selector', selector: '##' }), signal, NO_HOLD))
      .toMatchObject({ kind: 'threw', text: expect.stringContaining('is not a valid selector') as string })
    await expect(app.browser.waitForPage(wait({ kind: 'code', code: 'fetch("https://evil.example/")' }), signal, NO_HOLD)).rejects.toThrow(ActionRefusedError)
    expect(app.writes).toEqual([])
  }, 120_000)

  it('carries a wait across a reload, and stops one whose tab keeps showing another site', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/reload`)
    const signal = new AbortController().signal
    expect(await app.browser.waitForPage(wait({ kind: 'selector', selector: '#out' }), signal, NO_HOLD)).toMatchObject({ kind: 'met', text: '["saved"]' })

    const { tab } = await app.browser.open(`${app.base}/quiet`)
    const away = app.browser.waitForPage(wait({ kind: 'selector', selector: '.never' }, { tabId: tab, intervalMs: 300 }), signal, NO_HOLD)
    await new Promise(resolve => setTimeout(resolve, 100))
    const page = await app.browser.page(tab)
    await page.goto(`http://localhost:${new URL(app.base).port}/leave`)
    expect(await away).toMatchObject({ kind: 'stopped', reason: 'moved' })
  }, 120_000)

  it('runs no check after the user takes the browser or the call is cancelled, and holds the watched tab until then', async () => {
    const app = await boot()
    const { tab: watched } = await app.browser.open(`${app.base}/quiet`)
    await app.browser.open(`${app.base}/quiet`, true)
    const page = await app.browser.page(watched)
    const checks = async (): Promise<number> => await page.evaluate(() => (window as typeof window & { checks?: number }).checks ?? 0)
    const counter = 'window.checks = (window.checks ?? 0) + 1; null'

    let held = false
    const handed = app.browser.waitForPage(wait({ kind: 'code', code: counter }, { tabId: watched }), new AbortController().signal, () => {
      if (held) throw new Error('the user holds the browser')
    })
    await new Promise(resolve => setTimeout(resolve, 300))
    held = true
    await expect(handed).rejects.toThrow('the user holds the browser')
    const afterHold = await checks()
    expect(afterHold).toBeGreaterThan(1)

    const controller = new AbortController()
    const waiting = app.browser.waitForPage(wait({ kind: 'code', code: counter }, { tabId: watched }), controller.signal, NO_HOLD)
    await new Promise(resolve => setTimeout(resolve, 300))
    await app.browser.tabs().sweepIdle(-1, () => false)
    expect((await app.browser.listTabs()).map(listed => listed.id)).toContain(watched)
    controller.abort()
    await expect(waiting).rejects.toThrow(/abort/iu)
    const afterAbort = await checks()
    expect(afterAbort).toBeGreaterThan(afterHold + 1)
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(await checks()).toBe(afterAbort)

    await app.browser.tabs().sweepIdle(-1, () => false)
    expect((await app.browser.listTabs()).map(listed => listed.id)).not.toContain(watched)
  }, 120_000)

  it('stops when the browser closes during the wait', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/quiet`)
    const waiting = app.browser.waitForPage(wait({ kind: 'selector', selector: '.never' }, { intervalMs: 1_000 }), new AbortController().signal, NO_HOLD)
    await new Promise(resolve => setTimeout(resolve, 300))
    await app.browser.close()
    await expect(waiting).rejects.toThrow(BrowserUnavailableError)
  }, 120_000)

  it('screens the text a wait returns as a read is screened', async () => {
    const app = await boot({ screen: async text => ({ text: `screened ${text}`, removed: [] }) })
    const signal = new AbortController().signal
    await app.browser.open(`${app.base}/chat`)
    expect(await app.browser.waitForPage(wait({ kind: 'selector', selector: '#messages li' }), signal, NO_HOLD))
      .toMatchObject({ kind: 'met', text: 'screened ["ada: lunch?"]' })
    await app.browser.open(`${app.base}/quiet`)
    const status = { kind: 'selector', selector: '#status' } as const
    expect(await app.browser.waitForPage(wait(status, { until: 'changed', timeoutMs: 200 }), signal, NO_HOLD))
      .toMatchObject({ kind: 'timeout', last: 'screened ["idle"]' })
    expect(await app.browser.waitForPage(wait({ kind: 'selector', selector: '.never' }, { timeoutMs: 0 }), signal, NO_HOLD))
      .not.toHaveProperty('last')
    expect(await app.browser.waitForPage(wait({ kind: 'selector', selector: '##' }), signal, NO_HOLD))
      .not.toMatchObject({ text: expect.stringContaining('screened') as string })
  }, 120_000)
})
