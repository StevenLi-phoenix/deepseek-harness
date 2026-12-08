/**
 * REAL browser coverage of embedded pages with `cdpStealth` off and on: a CAPTCHA laid out as hCaptcha's challenge is, a
 * frame of another site that holds a frame of its own site. The patched Playwright used to look the nested frame up in
 * the main page's CDP session, which does not know it, and failed every evaluate in it with "Frame was detached"; the
 * tool's hit test on a viewport point, and so every point click and drag into the challenge, ran into that. Both sites are
 * routed in the browser, so no request leaves the machine. Skips cleanly when Playwright has no Chromium for this machine.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chromium, type Frame } from 'playwright-core'
import { Context } from '@deepseek-ai/cordis'
import { ActionGuard } from '../src/guard.ts'
import { HeadlessBrowserSession } from '../src/session.ts'

/** `DSH_TEST_CHANNEL=chrome` runs the spec in an installed Google Chrome, which this machine may not have; Chromium otherwise. */
const CHANNEL = process.env['DSH_TEST_CHANNEL'] === 'chrome' ? 'chrome' : 'chromium'

const AVAILABLE = CHANNEL === 'chrome' || existsSync(chromium.executablePath())

const CHALLENGE = 'https://newassets.hcaptcha.com/captcha/v1/test/static/hcaptcha.html'

const FORM = `<!doctype html><title>Enter your information</title><body style="margin:0">
<input id="email" type="email" value="ada@example.com"><button id="next" disabled>Next</button>
<iframe id="checkbox" src="${CHALLENGE}#frame=checkbox-invisible" data-hcaptcha-response="" style="display:none"></iframe>
<div id="box" style="position:absolute;left:440px;top:38px">
  <iframe src="${CHALLENGE}#frame=challenge" style="display:block;width:400px;height:600px;border:0"></iframe>
</div>`

/** The challenge frame: a page of the same site that only holds the frame the tiles are in. */
const WRAPPER = `<!doctype html><title>hCaptcha challenge</title><body style="margin:0">
<iframe src="https://newassets.hcaptcha.com/captcha/v1/test/static/tiles.html" style="display:block;width:400px;height:600px;border:0"></iframe>`

const TILES = `<!doctype html><title>tiles</title><body style="margin:0;height:600px">
<button id="tile" type="button" style="position:absolute;left:100px;top:100px;width:120px;height:80px" onclick="window.picked = (window.picked ?? 0) + 1">Tile</button>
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

async function boot(cdpStealth: boolean): Promise<App> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-stealth-frames-'))
  const ctx = new Context()
  const browser = new HeadlessBrowserSession({
    profileDir: join(root, 'profile'),
    headless: true,
    stealth: true,
    cdpStealth,
    channel: CHANNEL,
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
  const context = await browser.ensure()
  await context.route('https://careers.example/**', route => route.fulfill({ contentType: 'text/html', body: FORM }))
  await context.route('https://newassets.hcaptcha.com/**', route => route.fulfill({
    contentType: 'text/html',
    body: route.request().url().endsWith('tiles.html') ? TILES : WRAPPER,
  }))
  await context.route('https://plain.example/**', route => route.fulfill({ contentType: 'text/html', body: '<title>plain</title><body>plain' }))
  await context.route('https://*.widget.example/**', route => route.fulfill({ contentType: 'text/html', body: '<title>widget</title><body>widget' }))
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

describe.skipIf(!AVAILABLE).each([false, true])(`a CAPTCHA with a frame inside its challenge frame (${CHANNEL}, cdpStealth %s)`, (cdpStealth) => {
  it('reads the nested frames, clicks and drags a viewport point in the innermost one, and reports the challenge', async () => {
    const app = await boot(cdpStealth)
    await app.browser.open('https://careers.example/login')
    const page = await app.browser.page()
    await page.waitForFunction(() => document.querySelectorAll('iframe').length === 2)
    // The hidden checkbox frame holds a tiles frame too; the one in the challenge frame is the one on show.
    const inChallenge = (): Frame | undefined => page.frames().find(frame => frame.url().endsWith('tiles.html') && frame.parentFrame()?.url().endsWith('#frame=challenge') === true)
    await expect.poll(inChallenge).toBeDefined()
    const tiles = inChallenge()
    if (tiles === undefined) throw new Error('the tiles frame did not load')
    await tiles.waitForFunction(() => 'moves' in window)
    // Every frame answers an evaluate, the one of the same site inside the one of another site included.
    for (const frame of page.frames()) expect(await frame.evaluate(() => document.title)).not.toBe('')

    expect((await app.browser.snapshot()).captcha).toEqual([{ provider: 'hcaptcha', state: 'showing', box: [440, 38, 840, 638], seconds: 0 }])
    expect((await app.browser.elementTree({ filter: 'interactive' })).captcha).toMatchObject([{ provider: 'hcaptcha', state: 'showing' }])

    // The tile sits at (100, 100) of the innermost frame, which starts at (440, 38) of the page.
    const clicked = await app.browser.click({ point: { x: 560, y: 160 } })
    expect(clicked.point).toMatchObject({ name: 'Tile' })
    expect(await tiles.evaluate(() => Reflect.get(window, 'picked') as number)).toBe(1)

    const dragged = await app.browser.drag({ x: 700, y: 300 }, { x: 520, y: 410 })
    expect(dragged.captcha).toMatchObject([{ provider: 'hcaptcha', state: 'showing' }])
    const moves = await tiles.evaluate(() => Reflect.get(window, 'moves') as Array<[string, number, number, number]>)
    expect(moves.find(move => move[0] === 'mousedown' && move[1] === 260)).toEqual(['mousedown', 260, 262, 1])
    expect(moves.at(-1)).toEqual(['mouseup', 80, 372, 0])

    await page.evaluate(() => { document.querySelector('#checkbox')?.setAttribute('data-hcaptcha-response', 'P1_token') })
    expect((await app.browser.snapshot()).captcha).toEqual([{ provider: 'hcaptcha', state: 'passed' }])
  }, 120_000)

  it('evaluates in a frame of another site the moment it is attached, before its own session is', async () => {
    const app = await boot(cdpStealth)
    await app.browser.open('https://plain.example/')
    const page = await app.browser.page()
    const answers: Promise<string>[] = []
    page.on('frameattached', (frame) => {
      answers.push(frame.evaluate(() => document.readyState).then(() => 'ok', (error: unknown) => (error instanceof Error ? error.message : String(error))))
    })
    await page.evaluate(() => {
      for (let index = 0; index < 8; index += 1) {
        const frame = document.createElement('iframe')
        frame.src = `https://w${String(index)}.widget.example/`
        document.body.append(frame)
      }
    })
    expect(await Promise.all(answers)).toEqual(Array.from({ length: 8 }, () => 'ok'))
  }, 120_000)
})
