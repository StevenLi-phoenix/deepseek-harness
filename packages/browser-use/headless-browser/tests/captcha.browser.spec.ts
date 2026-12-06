/**
 * REAL browser coverage of a CAPTCHA a job form embeds, laid out as iCIMS
 * embeds hCaptcha: an invisible checkbox frame that carries the token and a
 * challenge frame of another site in a box the widget shows and hides. A drag
 * reaches the challenge frame as a person's press, travel, and release; a
 * snapshot, a click, and a drag report the challenge showing with its box, then
 * closed with no pass, then passed. Both sites are routed in the browser, so no
 * request leaves the machine. Skips cleanly when Playwright has no Chromium for
 * this machine.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { Context } from '@deepseek-ai/cordis'
import { ActionGuard } from '../src/guard.ts'
import { HeadlessBrowserSession } from '../src/session.ts'

const AVAILABLE = existsSync(chromium.executablePath())

const CHALLENGE = 'https://newassets.hcaptcha.com/captcha/v1/test/static/hcaptcha.html'

const FORM = `<!doctype html><title>Enter your information</title><body style="margin:0">
<input id="email" type="email" value="ada@example.com"><button id="next" disabled>Next</button>
<iframe id="checkbox" src="${CHALLENGE}#frame=checkbox-invisible" data-hcaptcha-response="" style="display:none"></iframe>
<div id="box" style="position:absolute;left:440px;top:38px;visibility:visible">
  <iframe src="${CHALLENGE}#frame=challenge" style="display:block;width:400px;height:600px;border:0"></iframe>
</div>`

const TILES = `<!doctype html><title>hCaptcha</title><body style="margin:0;height:600px">
<p>Place the tile to complete a line of three matching animals</p>
<script>
  window.moves = []
  for (const type of ['mousedown', 'mousemove', 'mouseup']) {
    addEventListener(type, event => { window.moves.push([type, event.clientX, event.clientY, event.buttons]) })
  }
</script>`

interface App {
  readonly browser: HeadlessBrowserSession
  close(): Promise<void>
}

const apps: App[] = []
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())) })

async function boot(): Promise<App> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-captcha-live-'))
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
  const context = await browser.ensure()
  await context.route('https://careers.example/**', route => route.fulfill({ contentType: 'text/html', body: FORM }))
  await context.route('https://newassets.hcaptcha.com/**', route => route.fulfill({ contentType: 'text/html', body: TILES }))
  const app: App = {
    browser,
    async close() {
      await browser.close()
      await ctx.fiber.dispose()
      rmSync(root, { recursive: true, force: true })
    },
  }
  apps.push(app)
  return app
}

describe.skipIf(!AVAILABLE)('a CAPTCHA in a real page', () => {
  it('drags a tile inside the challenge frame and reports the challenge showing, closed with no pass, then passed', async () => {
    const app = await boot()
    await app.browser.open('https://careers.example/login')
    const page = await app.browser.page()
    await page.waitForFunction(() => document.querySelectorAll('iframe').length === 2)
    const challenge = page.frames().find(frame => frame.url().endsWith('#frame=challenge'))
    if (challenge === undefined) throw new Error('the challenge frame did not load')
    await challenge.waitForFunction(() => 'moves' in window)

    const shot = await app.browser.snapshot()
    expect(shot.captcha).toEqual([{ provider: 'hcaptcha', state: 'showing', box: [440, 38, 840, 638], seconds: 0 }])

    expect((await app.browser.elementTree({ filter: 'interactive' })).captcha).toMatchObject([{ provider: 'hcaptcha', state: 'showing' }])

    const dragged = await app.browser.drag({ x: 700, y: 300 }, { x: 520, y: 410 })
    expect(dragged.captcha).toMatchObject([{ provider: 'hcaptcha', state: 'showing', box: [440, 38, 840, 638] }])
    const moves = await challenge.evaluate(() => Reflect.get(window, 'moves') as Array<[string, number, number, number]>)
    // The press lands where the drag starts, the pointer travels with the button held, and the release lands at the drop.
    expect(moves.find(move => move[0] === 'mousedown')).toEqual(['mousedown', 260, 262, 1])
    expect(moves.filter(move => move[0] === 'mousemove' && move[3] === 1).length).toBeGreaterThan(1)
    expect(moves.at(-1)).toEqual(['mouseup', 80, 372, 0])

    // hCaptcha hides an unanswered challenge after about 120 seconds and the page keeps waiting: Next stays disabled.
    await page.evaluate(() => { document.querySelector<HTMLElement>('#box')?.style.setProperty('visibility', 'hidden') })
    const clicked = await app.browser.click({ point: { x: 100, y: 700 } })
    expect(clicked.captcha).toEqual([{ provider: 'hcaptcha', state: 'closed' }])

    await page.evaluate(() => { document.querySelector('#checkbox')?.setAttribute('data-hcaptcha-response', 'P1_token') })
    expect((await app.browser.snapshot()).captcha).toEqual([{ provider: 'hcaptcha', state: 'passed' }])
    expect((await app.browser.click({ selector: '#email' })).captcha).toEqual([{ provider: 'hcaptcha', state: 'passed' }])
  }, 120_000)

  it('reports nothing on a page with no CAPTCHA', async () => {
    const app = await boot()
    const context = await app.browser.ensure()
    await context.route('https://plain.example/**', route => route.fulfill({ contentType: 'text/html', body: '<title>plain</title><button id="go">Go</button>' }))
    await app.browser.open('https://plain.example/')
    expect((await app.browser.click({ selector: '#go' })).captcha).toBeUndefined()
    expect((await app.browser.snapshot()).captcha).toBeUndefined()
  }, 120_000)
})
