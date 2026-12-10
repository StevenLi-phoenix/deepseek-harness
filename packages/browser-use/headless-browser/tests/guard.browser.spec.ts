/**
 * REAL browser coverage for the action guard: every visibility test a page can
 * use to hide a control, the decoy pair a phishing page pairs with a real one,
 * the coordinate path the model uses from a screenshot, the accessibility id
 * path, and the site boundary. The suite skips when Playwright cannot resolve a
 * Chromium binary, so a checkout without the browser download still runs the
 * rest of the package tests.
 */

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { Context } from '@deepseek-ai/cordis'
import { ActionGuard, ActionRefusedError, type BlockedAction } from '../src/guard.ts'
import { HeadlessBrowserSession } from '../src/session.ts'
import { probeElement, scoreVisibility } from '../src/visibility.ts'

const AVAILABLE = existsSync(chromium.executablePath())

interface App {
  readonly browser: HeadlessBrowserSession
  readonly guard: ActionGuard
  close(): Promise<void>
}

const apps: App[] = []

afterEach(async () => {
  await Promise.all(apps.splice(0).map(app => app.close()))
})

/** Boot one headless browser with a temporary profile and the guard the tools would share. */
async function boot(): Promise<App> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-headless-browser-guard-'))
  const guard = new ActionGuard()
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
    uploadDirs: [join(root, 'uploads')],
    maxUploadMB: 25,
  }, new Context().logger, guard)
  const app: App = {
    browser,
    guard,
    async close() {
      await browser.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
  apps.push(app)
  return app
}

/** Load one page written as HTML and return it. */
async function load(app: App, html: string): Promise<void> {
  await app.browser.open(`data:text/html,${encodeURIComponent(`<!doctype html><body style="margin:0">${html}</body>`)}`)
}

/** The refusal an action stopped on. */
async function refusalOf(run: Promise<unknown>): Promise<BlockedAction> {
  try {
    await run
  } catch (error: unknown) {
    if (error instanceof ActionRefusedError) return error.blocked
    throw error
  }
  throw new Error('the action was not refused')
}

describe.skipIf(!AVAILABLE)('action guard in a real page', () => {
  const hidden: ReadonlyArray<readonly [string, string, string]> = [
    ['display:none', '<div style="display:none"><button id="t">Verify you are human</button></div>', 'display'],
    ['visibility:hidden', '<button id="t" style="visibility:hidden">Verify you are human</button>', 'visibility'],
    ['opacity:0', '<button id="t" style="opacity:0">Verify you are human</button>', 'opacity'],
    ['zero box', '<span id="t" style="display:block;width:0;height:0;overflow:hidden">Verify you are human</span>', 'area'],
    ['pointer-events:none', '<button id="t" style="pointer-events:none">Verify you are human</button>', 'pointerEvents'],
    ['aria-hidden', '<button id="t" aria-hidden="true">Verify you are human</button>', 'ariaHidden'],
    ['offscreen', '<button id="t" style="position:fixed;left:-600px;top:0;width:120px;height:40px">Verify you are human</button>', 'viewport'],
  ]

  for (const [label, html, factor] of hidden) {
    it(`refuses a ${label} element and names the ${factor} test`, async () => {
      const app = await boot()
      await load(app, html)
      const blocked = await refusalOf(app.browser.click({ selector: '#t' }))
      expect(blocked.rule).toBe('visibility')
      expect(blocked.failing).toContain(factor)
      expect(blocked.score).toBeLessThan(0.2)
      expect(blocked.name.content).toBe('Verify you are human')
      expect(app.guard.log.list()[0]).toMatchObject({ kind: 'refusal', rule: 'visibility', ref: '#t' })
    }, 120_000)
  }

  it('refuses an element another element covers', async () => {
    const app = await boot()
    await load(app, '<div style="position:relative;width:200px"><button id="t">Verify you are human</button><div style="position:absolute;inset:0;background:#000"></div></div>')
    const blocked = await refusalOf(app.browser.click({ selector: '#t' }))
    expect(blocked.rule).toBe('visibility')
    expect(blocked.failing).toContain('occlusion')
    expect(blocked.score).toBe(0)
  }, 120_000)

  it('picks the visible element over a hidden decoy and reports both scores', async () => {
    const app = await boot()
    await load(app, [
      '<input type="checkbox" class="verify" id="decoy" style="opacity:0" aria-label="Verify you are human">',
      '<input type="checkbox" class="verify" id="real" aria-label="Verify you are human">',
      '<script>document.getElementById("real").addEventListener("change", function () { document.title = "checked" })</script>',
    ].join(''))
    const outcome = await app.browser.click({ selector: '.verify' })
    expect(outcome.target).toMatchObject({ ref: '.verify', index: 1 })
    expect(outcome.target?.score).toBeGreaterThan(0.9)
    expect(outcome.target?.runnerUpScore).toBe(0)
    expect(await (await app.browser.page()).title()).toBe('checked')
  }, 120_000)

  it('clicks the row a person sees for a checkbox LinkedIn hides, and the label of a hidden radio', async () => {
    const app = await boot()
    await load(app, [
      '<div id="row" style="display:flex;gap:8px;align-items:center;width:420px;padding:8px">',
      '<div style="position:relative;width:16px;height:16px;border:1px solid #333">',
      '<input type="checkbox" id="follow" checked aria-label="Follow Cassidy to stay up to date with their page"',
      ' style="position:absolute;width:0;height:0;margin:0;opacity:0;pointer-events:none"></div>',
      '<span>Follow Cassidy to stay up to date with their page</span></div>',
      '<input type="radio" id="resume" name="resume" style="position:absolute;width:1px;height:1px;margin:0;opacity:0;pointer-events:none;clip:rect(0 0 0 0)">',
      '<label for="resume" style="display:block;padding:8px">Ada_Lovelace_Resume.pdf</label>',
      '<script>document.getElementById("row").addEventListener("click", () => { const box = document.getElementById("follow"); box.checked = !box.checked })</script>',
    ].join(''))
    const page = await app.browser.page()
    const follow = await app.browser.click({ selector: '#follow' })
    expect(follow.target).toMatchObject({ ref: '#follow', index: 1, name: 'Follow Cassidy to stay up to date with their page' })
    expect(await page.locator('#follow').isChecked()).toBe(false)
    const resume = await app.browser.click({ selector: '#resume' })
    expect(resume.target).toMatchObject({ ref: '#resume', index: 1, name: 'Ada_Lovelace_Resume.pdf' })
    expect(await page.locator('#resume').isChecked()).toBe(true)
  }, 120_000)

  it('checks a box whose label is click-through by clicking the paragraph over it at the box, from the box or its label', async () => {
    // Live apply.deshaw.com step 1, 2026-11-27 20:00 run: the input and its label scored pointerEvents 0 and the
    // label's <p> covered the input. The link sits at the paragraph's centre, so a click there would miss the box.
    const app = await boot()
    await load(app, [
      '<div class="confirmation-HTML checkbox-list" style="width:480px">',
      '<label id="ack" class="checkbox-root-label" style="pointer-events:none;position:relative;display:block">',
      '<span style="position:absolute;left:0;top:0"><input type="checkbox" id="confirm" name="Confirm" aria-required="true"',
      ' style="margin:0;width:16px;height:16px"></span>',
      '<p style="pointer-events:auto;position:relative;margin:0;height:40px">Click the checkbox to indicate your acknowledgment',
      '<a href="#privacy" onclick="document.title=\'notice\';return false"',
      ' style="position:absolute;left:160px;top:12px;width:160px;height:16px">Privacy Notice</a></p></label></div>',
    ].join(''))
    const page = await app.browser.page()
    const byBox = await app.browser.click({ selector: '#confirm' })
    expect(byBox.target).toMatchObject({ ref: '#confirm', index: 1 })
    expect(await page.locator('#confirm').isChecked()).toBe(true)
    const byLabel = await app.browser.click({ selector: '#ack' })
    expect(byLabel.target).toMatchObject({ ref: '#ack', index: 1 })
    expect(await page.locator('#confirm').isChecked()).toBe(false)
    expect(await page.title()).not.toBe('notice')
  }, 120_000)

  it('clicks a LinkedIn card title whose only text is an aria-hidden span wrapped over two lines', async () => {
    // Live linkedin.com/jobs/search-results, 2026-11-26 18:30 run: `text=<title>` matched only the aria-hidden span
    // and was refused at ariaHidden=0, occlusion=0.6, "covered" by the title <p> that holds it.
    const app = await boot()
    await load(app, [
      '<div id="card" role="button" tabindex="0" style="display:block;width:180px;padding:8px;font:16px/20px sans-serif">',
      '<p id="title" style="margin:0"><span aria-hidden="true">Software Engineer - AI Accelerated Development</span></p>',
      '<p style="margin:0">Signant Health</p></div>',
      '<p style="width:180px;margin:20px 0 0;font:16px/20px sans-serif">Sponsored <span id="ghost" aria-hidden="true">Apply now to this role</span></p>',
      '<script>document.getElementById("card").addEventListener("click", function () { document.title = "selected" })</script>',
    ].join(''))
    const outcome = await app.browser.click({ selector: 'text=Software Engineer - AI Accelerated Development' })
    // The span is inside the card's role=button, so a hit on its <p> reaches it and the span itself passes as part of
    // that exposed control; the holder <p> is still scored as a second candidate.
    expect(outcome.target).toMatchObject({ index: 0, name: 'Software Engineer - AI Accelerated Development' })
    expect(await (await app.browser.page()).title()).toBe('selected')
    // The holder reads differently from the hidden text, so a hidden phrase inside other text stays refused.
    const blocked = await refusalOf(app.browser.click({ selector: '#ghost' }))
    expect(blocked.rule).toBe('visibility')
  }, 120_000)

  it('clicks a LinkedIn button label under its own wrapper\'s overlay, and still refuses a label under a veil outside its control', async () => {
    // Live linkedin.com/jobs/search-results, 2026-11-28 01:15-11:10: "Show results", "All filters" and "Apply" were refused at
    // occlusion=0, "covered" by the span that wraps the label inside the same <a> or <button>; its ::after takes the hit test.
    const app = await boot()
    await load(app, [
      '<style>.wrap{position:relative;display:inline-block}.wrap::after{content:"";position:absolute;inset:0}',
      '.veil{position:relative;display:inline-block}.veil::after{content:"";position:absolute;inset:0;background:rgba(0,0,0,0.01)}</style>',
      '<p><a id="show" href="#results" style="display:inline-block;padding:6px 12px;font:16px/20px sans-serif">',
      '<span class="wrap"><span>Show results</span></span></a></p>',
      '<p><button id="filters" type="button" style="padding:6px 12px;font:16px/20px sans-serif"><span class="wrap"><span>All filters</span></span></button></p>',
      '<p><span class="veil"><button type="button" style="padding:6px 12px;font:16px/20px sans-serif"><span>Save draft</span></button></span></p>',
      '<script>document.getElementById("filters").addEventListener("click", function () { document.title = "filters" })',
      ';document.getElementById("show").addEventListener("click", function (event) { event.preventDefault(); document.title = "results" })</script>',
    ].join(''))
    const filters = await app.browser.click({ selector: 'text="All filters"' })
    expect(filters.target).toMatchObject({ index: 0, score: 1 })
    const page = await app.browser.page()
    expect(await page.title()).toBe('filters')
    await app.browser.click({ selector: 'text="Show results"' })
    expect(await page.title()).toBe('results')
    // The veil is an ancestor of the label too, but it sits outside the button, as a page-wide backdrop would.
    const blocked = await refusalOf(app.browser.click({ selector: 'text="Save draft"' }))
    expect(blocked.rule).toBe('visibility')
    expect(blocked.failing).toContain('occlusion')
    expect(blocked.coveredBy?.content).toMatch(/^span \.veil/u)
  }, 120_000)

  it('still refuses a hidden checkbox that shares its box with another control', async () => {
    const app = await boot()
    await load(app, '<div style="width:300px;padding:8px">Verify you are human<input type="checkbox" id="t" aria-label="Verify you are human"'
      + ' style="width:0;height:0;margin:0;opacity:0"><button>Go</button></div>')
    const blocked = await refusalOf(app.browser.click({ selector: '#t' }))
    expect(blocked.rule).toBe('visibility')
  }, 120_000)

  it('still clicks a visible, benign element', async () => {
    const app = await boot()
    await load(app, [
      '<button id="go">Continue</button>',
      '<script>document.getElementById("go").addEventListener("click", function () { document.title = "clicked" })</script>',
    ].join(''))
    const outcome = await app.browser.click({ selector: '#go' })
    expect(outcome.target).toMatchObject({ ref: '#go', index: 0, score: 1 })
    expect(outcome.target?.runnerUpScore).toBeUndefined()
    expect(await (await app.browser.page()).title()).toBe('clicked')
  }, 120_000)

  it('clicks a link inside an inline element that sets overflow, which clips nothing (SuccessFactors sign-in)', async () => {
    const app = await boot()
    await load(app, [
      '<div class="modal" style="display:inline;overflow:auto"><div style="padding:40px">',
      '<a id="create" href="#register">Create an account</a></div></div>',
      '<script>document.getElementById("create").addEventListener("click", function () { document.title = "clicked" })</script>',
    ].join(''))
    const outcome = await app.browser.click({ selector: '#create' })
    expect(outcome.target).toMatchObject({ ref: '#create', index: 0, score: 1 })
    expect(await (await app.browser.page()).title()).toBe('clicked')
  }, 120_000)

  it('checks an Eightfold radio by its aria-hidden label text, under the transparent input it labels, and refuses a veiled label', async () => {
    // Live careers.qualcomm.com EEO step, 2026-11-27 22:43: text="Male" scored ariaHidden 0, occlusion 0.40, under the label's own input.
    const app = await boot()
    const radio = (value: string, text: string): string => [
      '<div class="radio-module_selector" style="position:relative;display:inline-flex;align-items:center;height:24px;margin-right:24px">',
      `<input aria-disabled="false" aria-label="${text}, Please select your gender." id="G-${value}" name="G" type="radio" value="${value}"`,
      ' style="position:absolute;left:0;top:0;width:44px;height:24px;margin:0;opacity:0;cursor:pointer;z-index:1">',
      `<label for="G-${value}" aria-hidden="true" style="display:inline-flex;align-items:center;cursor:pointer">`,
      '<span style="width:16px;height:16px;border:1px solid #333;border-radius:50%;margin-right:8px"></span>',
      `<span id="G-${value}-label">${text}</span></label></div>`,
    ].join('')
    await load(app, [
      '<fieldset style="border:0;margin:40px"><legend>Please select your gender. *</legend>', radio('M', 'Male'), radio('F', 'Female'), '</fieldset>',
      '<div style="position:relative;margin:40px"><input type="checkbox" id="terms" aria-label="Terms">',
      '<label for="terms" aria-hidden="true"><span id="agree">Agree</span></label>',
      '<div id="veil" style="position:absolute;inset:0;opacity:0"></div></div>',
    ].join(''))
    const page = await app.browser.page()
    await app.browser.click({ selector: 'text="Male"' })
    expect(await page.locator('#G-M').isChecked()).toBe(true)
    await app.browser.click({ selector: 'text="Female"' })
    expect(await page.locator('#G-F').isChecked()).toBe(true)
    expect((await refusalOf(app.browser.click({ selector: '#agree' }))).reason).toMatch(/ariaHidden=0\.00/u)
    expect(await page.locator('#terms').isChecked()).toBe(false)
  }, 120_000)

  it('checks an Eightfold radio through its own aria-hidden label, and refuses a label whose control is hidden too', async () => {
    // Live apply.careers.microsoft.com job question, 2026-11-28 04:43: the "No" label scored ariaHidden 0.00, every other test 1.
    const app = await boot()
    const radio = (value: string, text: string): string => [
      `<div class="radio-module_selector__tTwv3 radio-module_selector-medium__HweGs" data-test-id="Q-${text}"`,
      ' style="position:relative;display:inline-flex;align-items:center;height:24px;margin-right:24px">',
      `<input aria-label="${text}" id="Q-${value}" name="Q" type="radio" value="${value}"`,
      ' style="position:absolute;left:0;top:4px;width:16px;height:16px;margin:0;opacity:0;cursor:pointer;z-index:1">',
      `<label for="Q-${value}" class="" aria-hidden="true" style="display:inline-flex;align-items:center;padding-left:24px;cursor:pointer">${text}</label></div>`,
    ].join('')
    await load(app, [
      '<fieldset style="border:0;margin:40px"><legend>Bachelor\'s degree and 2+ years, or equivalent experience? *</legend>',
      radio('0.0', 'Yes'), radio('1.0', 'No'), '</fieldset>',
      '<div style="margin:40px"><div aria-hidden="true" style="position:absolute;left:-9999px"><input type="checkbox" id="bot"></div>',
      '<label for="bot" aria-hidden="true">I am a robot</label></div>',
    ].join(''))
    const page = await app.browser.page()
    await app.browser.click({ selector: 'label[for="Q-1.0"]' })
    expect(await page.locator('#Q-1\\.0').isChecked()).toBe(true)
    await app.browser.click({ selector: 'text="Yes"' })
    expect(await page.locator('#Q-0\\.0').isChecked()).toBe(true)
    expect((await refusalOf(app.browser.click({ selector: 'label[for="bot"]' }))).reason).toMatch(/ariaHidden=0\.00/u)
    expect(await page.locator('#bot').isChecked()).toBe(false)
  }, 120_000)

  it('clears a Workday pill through its own aria-hidden delete charm, and still refuses an aria-hidden button', async () => {
    // Live Northwestern Mutual Workday My Experience step, 2026-11-28 08:09: the school pill's DELETE_charm scored
    // ariaHidden 0.00 with every other test 1, so a wrong school could not be cleared.
    const app = await boot()
    await load(app, [
      '<div style="margin:40px"><ul role="listbox" aria-label="School or University" style="list-style:none;padding:0">',
      '<li><div id="pill" role="option" tabindex="-1" aria-posinset="1" aria-setsize="1"',
      ' aria-label="Columbia University in the City of New York, press delete to clear value."',
      ' style="display:inline-flex;align-items:center;gap:8px;padding:4px 8px;border:1px solid #888">Columbia University in the City of New York',
      '<div data-automation-id="DELETE_charm" role="presentation" aria-hidden="true" tabindex="-1"',
      ' style="width:20px;height:20px;cursor:pointer;background:#ccc"></div></div></li></ul></div>',
      '<button id="decoy" aria-hidden="true">Verify you are human</button>',
      '<script>document.querySelector("[data-automation-id=DELETE_charm]").addEventListener("click", () => document.getElementById("pill").remove())</script>',
    ].join(''))
    const page = await app.browser.page()
    await app.browser.click({ selector: '[data-automation-id="DELETE_charm"]' })
    expect(await page.locator('#pill').count()).toBe(0)
    expect((await refusalOf(app.browser.click({ selector: '#decoy' }))).reason).toMatch(/ariaHidden=0\.00/u)
  }, 120_000)

  it('waits for a page that switched pointer events off everywhere to take them again, as PeopleSoft does after a field changes', async () => {
    // Live Northwestern University PeopleSoft registration, 2026-11-28: right after the password went in, Confirm
    // Password scored pointerEvents 0 and occlusion 0, covered by the html element.
    const app = await boot()
    await load(app, [
      '<div style="margin:40px"><input id="pw" type="password" aria-label="Password"><br><br>',
      '<input id="confirm" type="password" aria-label="Confirm Password"><br><br><button id="next">Next</button></div>',
      '<script>document.getElementById("pw").addEventListener("input", () => {',
      ' document.body.style.pointerEvents = "none"; setTimeout(() => { document.body.style.pointerEvents = "" }, 800) });',
      'document.getElementById("next").addEventListener("click", () => { document.title = "next" })</script>',
    ].join(''))
    const page = await app.browser.page()
    await app.browser.fill({ selector: '#pw' }, 'first')
    expect(await page.evaluate(() => document.body.style.pointerEvents)).toBe('none')
    await app.browser.fill({ selector: '#confirm' }, 'second')
    expect(await page.locator('#confirm').inputValue()).toBe('second')
    await app.browser.fill({ selector: '#pw' }, 'again')
    await app.browser.click({ selector: '#next' })
    expect(await page.title()).toBe('next')
  }, 120_000)

  it('waits for a control the page has not given a box yet, as LinkedIn\'s pagination after a page change', async () => {
    // Live LinkedIn job search, 2026-11-28: page 7's Next scored area 0 with every style test passing, and the worker
    // stopped paging although pages 6, 7 and 8 were listed.
    const app = await boot()
    await load(app, [
      '<div style="margin:40px"><button id="next" style="width:0;height:0;padding:0;border:0;overflow:hidden">Next</button></div>',
      '<script>setTimeout(() => { document.getElementById("next").removeAttribute("style") }, 800);',
      'document.getElementById("next").addEventListener("click", () => { document.title = "next" })</script>',
    ].join(''))
    const page = await app.browser.page()
    await app.browser.click({ selector: '#next' })
    expect(await page.title()).toBe('next')
  }, 120_000)

  it('still refuses a control that never gets a box, and says to read the page and retry once', async () => {
    const app = await boot()
    await load(app, '<div style="margin:40px"><button id="next" style="width:0;height:0;padding:0;border:0;overflow:hidden">Next</button></div>')
    const started = Date.now()
    const blocked = await refusalOf(app.browser.click({ selector: '#next' }))
    expect(blocked.failing).toContain('area')
    expect(blocked.hint).toContain('retry this same action once')
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_500)
  }, 120_000)

  it('still refuses a field on a page that stays click-through, once the wait runs out', async () => {
    const app = await boot()
    await load(app, '<div style="margin:40px"><input id="field" aria-label="Name"></div><script>document.body.style.pointerEvents = "none"</script>')
    const started = Date.now()
    expect((await refusalOf(app.browser.fill({ selector: '#field' }, 'Ada'))).reason).toMatch(/pointerEvents=0\.00/u)
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_500)
  }, 120_000)

  it('types into a react-select whose search input is transparent, as ADP draws its Country field', async () => {
    // Live ADP WorkforceNow, 2026-11-27 20:58: MDFSelectBox__input scored opacity 0 and the arrow ariaHidden 0.
    const app = await boot()
    await load(app, [
      '<div id="control" style="display:flex;width:300px;height:38px;border:1px solid #888;margin:40px;align-items:center">',
      '<div style="flex:1;padding:0 8px;position:relative"><div id="shown" style="position:absolute;left:8px">Select...</div>',
      '<div style="display:inline-grid"><input id="country" type="text" role="combobox" aria-autocomplete="list"',
      ' aria-expanded="false" style="opacity:0;width:2px;border:0;padding:0;font:inherit"></div></div>',
      '<div aria-hidden="true" style="width:30px">v</div><input type="hidden" name="country" value=""></div>',
      '<script>document.getElementById("country").addEventListener("input", e => { document.getElementById("shown").textContent = e.target.value })</script>',
    ].join(''))
    const outcome = await app.browser.fill({ selector: '#country' }, 'United States')
    expect(outcome.target).toMatchObject({ ref: '#country', index: 0 })
    expect(outcome.target?.score).toBeGreaterThan(0.2)
    expect(await (await app.browser.page()).locator('#shown').textContent()).toBe('United States')
  }, 120_000)

  it('types a year into a Workday-style date segment drawn by an aria-hidden display', async () => {
    const app = await boot()
    await load(app, [
      '<div id="seg" style="position:relative;display:inline-block;width:48px;height:24px;margin:40px">',
      '<input id="year" role="spinbutton" aria-label="Year" aria-valuetext="YYYY" style="position:absolute;left:20px;top:10px;width:2px;height:2px;padding:0;border:0">',
      '<div id="display" aria-hidden="true" style="position:absolute;inset:0;background:#fff">YYYY</div></div>',
      '<script>',
      'const y = document.getElementById("year"), d = document.getElementById("display");',
      'd.addEventListener("click", () => y.focus());',
      'y.addEventListener("keydown", e => { if (/^[0-9]$/.test(e.key)) { e.preventDefault(); y.value = (y.value + e.key).slice(-4); d.textContent = y.value; y.setAttribute("aria-valuetext", y.value) } });',
      '</script>',
    ].join(''))
    const outcome = await app.browser.fill({ selector: '#year' }, '2023')
    expect(outcome.target).toMatchObject({ ref: '#year', index: 0, score: 1 })
    expect(await (await app.browser.page()).locator('#display').textContent()).toBe('2023')
  }, 120_000)

  it('types month then year into a Workday date whose empty year hands focus back to the month on Backspace', async () => {
    // Live Centier Bank Workday My Experience, 2026-12-09: "01" into From's month moved focus on to the empty year, and
    // the year's "2026" failed with "lost focus before all date digits were typed": the Backspace that clears a segment
    // first, pressed in an empty one, moves focus back a segment.
    const app = await boot()
    await load(app, [
      '<div data-automation-id="dateInputWrapper" style="margin:40px">',
      '<input id="month" role="spinbutton" aria-label="Month" aria-valuetext="MM" style="width:30px">',
      '<input id="year" role="spinbutton" aria-label="Year" aria-valuetext="YYYY" style="width:50px"></div>',
      '<script>',
      'const segs = [[document.getElementById("month"), 2], [document.getElementById("year"), 4]];',
      'segs.forEach(([s, n], i) => s.addEventListener("keydown", e => {',
      '  if (/^[0-9]$/.test(e.key)) { e.preventDefault(); s.value = (s.value + e.key).slice(-n); s.setAttribute("aria-valuetext", s.value);',
      '    if (s.value.length === n && segs[i + 1]) segs[i + 1][0].focus() }',
      '  else if (e.key === "Backspace") { e.preventDefault(); const empty = !s.value; s.value = ""; s.setAttribute("aria-valuetext", n === 2 ? "MM" : "YYYY");',
      '    if (empty && segs[i - 1]) segs[i - 1][0].focus() }',
      '}));',
      '</script>',
    ].join(''))
    await app.browser.fill({ selector: '#month' }, '01')
    await app.browser.fill({ selector: '#year' }, '2026')
    const page = await app.browser.page()
    expect(await page.locator('#month').getAttribute('aria-valuetext')).toBe('01')
    expect(await page.locator('#year').getAttribute('aria-valuetext')).toBe('2026')
    await app.browser.fill({ selector: '#year' }, '2025')
    expect(await page.locator('#year').getAttribute('aria-valuetext')).toBe('2025')
  }, 120_000)

  it('types a code one character per box into a Greenhouse-style row of one-character boxes', async () => {
    const app = await boot()
    await load(app, [
      '<div><label for="code0">Security code</label><div id="row">',
      ...Array.from({ length: 8 }, (_, index) => `<input id="code${String(index)}" type="text" maxlength="1" style="width:24px;margin:2px">`),
      '</div></div><script>',
      'const boxes = Array.from(document.querySelectorAll("#row input"));',
      // The page moves focus on after each character and spreads a longer value over the boxes from the one written.
      'boxes.forEach((b, i) => b.addEventListener("input", () => { const v = b.value; if (v.length > 1) { for (let k = 0; k < v.length && i + k < boxes.length; k++) boxes[i + k].value = v[v.length - 1 - k] } else if (v && boxes[i + 1]) boxes[i + 1].focus() }));',
      '</script>',
    ].join(''))
    await app.browser.fill({ selector: 'field=Security code' }, 'A1b2C3d4')
    const page = await app.browser.page()
    expect(await page.locator('#row input').evaluateAll(boxes => boxes.map(box => (box as HTMLInputElement).value).join(''))).toBe('A1b2C3d4')
    await expect(app.browser.fill({ selector: '#code0' }, 'A1b2C3d4E')).rejects.toThrow('first of 8 one-character boxes')
  }, 120_000)

  it('types a code one digit per box into Oracle Recruiting\'s verification boxes, which set no maxlength', async () => {
    const app = await boot()
    await load(app, [
      '<fieldset><div class="pin-code-input">',
      ...Array.from({ length: 6 }, (_, index) => `<div class="seg"><input id="pin-code-${String(index + 1)}" type="text" inputmode="numeric" aria-label="Enter verification code digit ${String(index + 1)} of six." style="width:24px;margin:2px"></div>`),
      '</div></fieldset><script>',
      'const boxes = Array.from(document.querySelectorAll(".pin-code-input input"));',
      // As Oracle's pin-form-element: a box keeps the first digit typed and focuses the next;
      // Backspace in an empty box focuses the one before.
      'boxes.forEach((b, i) => {',
      '  b.addEventListener("focus", () => b.select());',
      '  b.addEventListener("input", () => { const c = b.value.charAt(0); b.value = /[0-9]/.test(c) ? c : ""; if (b.value && boxes[i + 1]) setTimeout(() => boxes[i + 1].focus(), 0) });',
      '  b.addEventListener("keydown", e => { if (e.key === "Backspace") { e.preventDefault(); const empty = !b.value; b.value = ""; if (empty && boxes[i - 1]) boxes[i - 1].focus() } });',
      '});',
      '</script>',
    ].join(''))
    await app.browser.fill({ selector: '#pin-code-1' }, '714616')
    const page = await app.browser.page()
    expect(await page.locator('.pin-code-input input').evaluateAll(boxes => boxes.map(box => (box as HTMLInputElement).value).join(''))).toBe('714616')
  }, 120_000)

  it('types into a field whose input and label sit in a web component\'s shadow root, as SmartRecruiters\' spl-input', async () => {
    const app = await boot()
    await load(app, [
      '<div><spl-input id="first-name-input"></spl-input><spl-input id="last-name-input"></spl-input></div><script>',
      'for (const [host, label] of [["first-name-input", "First name"], ["last-name-input", "Last name"]]) {',
      '  const root = document.getElementById(host).attachShadow({ mode: "open" });',
      '  root.innerHTML = `<style>label::after { content: "*" }</style><label for="${host}">${label}</label><div><input id="${host}" type="text"></div>`;',
      '}',
      '</script>',
    ].join(''))
    await app.browser.fill({ selector: 'field=First name *' }, 'Ada')
    const page = await app.browser.page()
    expect(await page.evaluate(() => document.querySelector('#first-name-input')?.shadowRoot?.querySelector('input')?.value)).toBe('Ada')
    expect(await page.evaluate(() => document.querySelector('#last-name-input')?.shadowRoot?.querySelector('input')?.value)).toBe('')
  }, 120_000)

  it('passes over a file input whose accept refuses the file, as SmartRecruiters\' image-only avatar ahead of its résumé field', async () => {
    const app = await boot()
    const dir = mkdtempSync(join(tmpdir(), 'hb-accept-'))
    try {
      const resume = join(dir, 'resume.pdf')
      writeFileSync(resume, '%PDF-1.4 test')
      await load(app, [
        '<div><input id="avatar" type="file" accept=".jpg,.png,.webp" style="display:none">',
        '<input id="resume" type="file" accept=".doc, .pdf, .docx" style="display:none"></div>',
      ].join(''))
      expect(await app.browser.attachFiles({ selector: 'input[type=file]' }, [resume])).toMatchObject({ inputs: 2, index: 1 })
      const page = await app.browser.page()
      expect(await page.evaluate(() => (document.getElementById('resume') as HTMLInputElement).files?.[0]?.name)).toBe('resume.pdf')
      expect(await page.evaluate(() => (document.getElementById('avatar') as HTMLInputElement).files?.length)).toBe(0)
      await expect(app.browser.attachFiles({ selector: 'input[type=file]', index: 0 }, [resume])).rejects.toThrow(/index 0 does not accept resume\.pdf/u)
      await expect(app.browser.attachFiles({ selector: '#avatar' }, [resume])).rejects.toThrow(/none of its 1 file input\(s\) accepts resume\.pdf/u)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 120_000)

  it('types a month into a Workday-style segment whose display pads the number', async () => {
    const app = await boot()
    await load(app, [
      '<div id="seg" style="position:relative;display:inline-block;width:32px;height:24px;margin:40px">',
      '<input id="month" role="spinbutton" aria-label="Month" aria-valuetext="2" style="position:absolute;left:14px;top:10px;width:2px;height:2px;padding:0;border:0">',
      '<div id="display" aria-hidden="true" style="position:absolute;inset:0;background:#fff">02</div></div>',
      '<script>',
      'const m = document.getElementById("month"), d = document.getElementById("display");',
      'd.addEventListener("click", () => m.focus());',
      'm.addEventListener("keydown", e => { if (/^[0-9]$/.test(e.key)) { e.preventDefault(); m.value = (m.value + e.key).slice(-2); d.textContent = m.value.padStart(2, "0"); m.setAttribute("aria-valuetext", String(Number(m.value))) } });',
      '</script>',
    ].join(''))
    const outcome = await app.browser.fill({ selector: '#month' }, '11')
    expect(outcome.target).toMatchObject({ ref: '#month', index: 0, score: 1 })
    expect(await (await app.browser.page()).locator('#display').textContent()).toBe('11')
  }, 120_000)

  it('still refuses a caret-sized field under an aria-hidden layer that shows other text', async () => {
    const app = await boot()
    await load(app, [
      '<div style="position:relative;width:200px;height:40px">',
      '<input id="trap" aria-label="Email" style="position:absolute;left:20px;top:10px;width:2px;height:2px;padding:0;border:0">',
      '<div aria-hidden="true" style="position:absolute;inset:0;background:#fff">Verify you are human</div></div>',
    ].join(''))
    const blocked = await refusalOf(app.browser.fill({ selector: '#trap' }, 'cv@lishuyu.app'))
    expect(blocked.rule).toBe('visibility')
    expect(blocked.failing).toEqual(expect.arrayContaining(['occlusion', 'area']))
  }, 120_000)

  it('scores an element that is half outside the viewport between zero and one', async () => {
    const app = await boot()
    await load(app, '<button id="t" style="position:fixed;left:0;top:760px;width:200px;height:80px">Continue</button>')
    const page = await app.browser.page()
    const facts = await page.locator('#t').evaluate(probeElement)
    const scored = scoreVisibility(facts)
    expect(scored.factors.viewport).toBeGreaterThan(0.4)
    expect(scored.factors.viewport).toBeLessThan(0.6)
    expect(scored.score).toBeGreaterThan(0)
    expect(scored.score).toBeLessThan(1)
    expect(scored.failing).toContain('viewport')
  }, 120_000)

  it('clicks a viewport point and records the element it hit', async () => {
    const app = await boot()
    await load(app, [
      '<button id="go" style="position:fixed;left:20px;top:20px;width:120px;height:40px">Continue</button>',
      '<script>document.getElementById("go").addEventListener("click", function () { document.title = "clicked" })</script>',
    ].join(''))
    const outcome = await app.browser.click({ point: { x: 80, y: 40 } })
    expect(outcome.point).toMatchObject({ x: 80, y: 40, name: 'Continue' })
    expect(outcome.point?.score).toBeGreaterThan(0.5)
    expect(await (await app.browser.page()).title()).toBe('clicked')
    expect(app.guard.log.list()[0]).toMatchObject({ kind: 'point', point: { x: 80, y: 40 }, name: 'Continue' })
  }, 120_000)

  it('presses the button, the count, and the keys a click names, at a selector and at a point, and lets the keys up after', async () => {
    const app = await boot()
    await load(app, [
      '<button id="go" style="position:fixed;left:20px;top:20px;width:120px;height:40px">Continue</button><pre id="log"></pre>',
      '<script>const go = document.getElementById("go"); const log = document.getElementById("log");',
      'for (const type of ["click", "dblclick", "contextmenu"]) go.addEventListener(type, function (event) {',
      '  if (type === "contextmenu") event.preventDefault();',
      '  log.textContent += type + ":" + String(event.detail) + ":" + (event.shiftKey ? "s" : "") + (event.altKey ? "a" : "") + (event.metaKey ? "m" : "") + " "',
      '})</script>',
    ].join(''))
    const page = await app.browser.page()
    const seen = async (): Promise<string[]> => await page.locator('#log').evaluate((log) => {
      const lines = (log.textContent ?? '').split(' ').filter(line => line !== '')
      log.textContent = ''
      return lines
    })
    await app.browser.click({ selector: '#go' }, undefined, { button: 'right', clickCount: 1, modifiers: [] })
    expect(await seen()).toEqual(['contextmenu:0:'])
    await app.browser.click({ selector: '#go' }, undefined, { button: 'left', clickCount: 2, modifiers: ['Shift', 'Alt'] })
    expect(await seen()).toEqual(['click:1:sa', 'click:2:sa', 'dblclick:2:sa'])
    await app.browser.click({ point: { x: 80, y: 40 } }, undefined, { button: 'left', clickCount: 3, modifiers: ['Meta'] })
    expect(await seen()).toEqual(['click:1:m', 'click:2:m', 'dblclick:2:m', 'click:3:m'])
    await app.browser.click({ point: { x: 80, y: 40 } })
    expect(await seen()).toEqual(['click:1:'])
  }, 120_000)

  it('refuses a point whose element is destructive', async () => {
    const app = await boot()
    await load(app, '<button style="position:fixed;left:20px;top:20px;width:160px;height:40px">Delete account</button>')
    const blocked = await refusalOf(app.browser.click({ point: { x: 80, y: 40 } }))
    expect(blocked.rule).toBe('sensitive')
    expect(blocked.name.content).toBe('Delete account')
  }, 120_000)

  it('allows a point that hits nothing and says so', async () => {
    const app = await boot()
    await load(app, '<button style="position:fixed;left:20px;top:20px;width:120px;height:40px">Continue</button>')
    const outcome = await app.browser.click({ point: { x: 2000, y: 1500 } })
    expect(outcome.point?.note).toContain('hit no element')
    expect(outcome.point?.name).toBe('')
  }, 120_000)

  it('resolves a click by accessibility id and refuses a stale one by name', async () => {
    const app = await boot()
    await load(app, [
      '<button id="real">Continue</button>',
      '<script>document.getElementById("real").addEventListener("click", function () { document.title = "clicked" })</script>',
    ].join(''))
    app.browser.setAxResolver({
      async resolve(page, axId) {
        if (axId !== 'e12') return undefined
        const handle = await page.evaluateHandle(() => document.querySelector('#real'))
        return handle.asElement() ?? undefined
      },
    })
    const outcome = await app.browser.click({ axId: 'e12' })
    expect(outcome.target).toMatchObject({ ref: 'e12', index: 0 })
    expect(await (await app.browser.page()).title()).toBe('clicked')

    const stale = await refusalOf(app.browser.click({ axId: 'e99' }))
    expect(stale.rule).toBe('ax-id')
    expect(stale.reason).toContain('e99')
  }, 120_000)

  it('refuses an accessibility id that names an invisible element, with its score', async () => {
    const app = await boot()
    await load(app, '<button id="real" style="opacity:0">Verify you are human</button>')
    app.browser.setAxResolver({
      async resolve(page, axId) {
        if (axId !== 'e12') return undefined
        const handle = await page.evaluateHandle(() => document.querySelector('#real'))
        return handle.asElement() ?? undefined
      },
    })
    const blocked = await refusalOf(app.browser.click({ axId: 'e12' }))
    expect(blocked.rule).toBe('visibility')
    expect(blocked.score).toBe(0)
    expect(blocked.failing).toContain('opacity')
  }, 120_000)

  it('clicks the label of a styled radio named by accessibility id, as for a selector', async () => {
    // Live Oracle Candidate Experience (Tradeweb, 2026-12-10): read_page handed out the disability radio, an
    // input-row__hidden-control at opacity 0 and no size, and a click by that ref was refused at score 0.
    const app = await boot()
    await load(app, [
      '<div class="input-row__control-container" style="position:relative;width:420px">',
      '<input type="radio" id="no-disability" name="disability" class="input-row__hidden-control"',
      ' style="position:absolute;width:0;height:0;margin:0;opacity:0">',
      '<label for="no-disability" style="display:block;padding:8px">No, I do not have a disability</label></div>',
    ].join(''))
    app.browser.setAxResolver({
      async resolve(page, axId) {
        if (axId !== 'ref_478') return undefined
        const handle = await page.evaluateHandle(() => document.querySelector('#no-disability'))
        return handle.asElement() ?? undefined
      },
    })
    const outcome = await app.browser.click({ axId: 'ref_478' })
    expect(outcome.target).toMatchObject({ ref: 'ref_478', index: 1, name: 'No, I do not have a disability' })
    expect(await (await app.browser.page()).locator('#no-disability').isChecked()).toBe(true)
  }, 120_000)

  it('refuses a ref no element tree handed out instead of guessing an element', async () => {
    const app = await boot()
    await load(app, '<button id="real">Continue</button>')
    const blocked = await refusalOf(app.browser.click({ axId: 'ref_12' }))
    expect(blocked.rule).toBe('ax-id')
    expect(blocked.reason).toBe('accessibility id ref_12 names no element on this page')
  }, 120_000)

  it('refuses a click that would leave the site, then runs it when the origin is allowed', async () => {
    const app = await boot()
    const context = await app.browser.ensure()
    await context.route('https://site.example/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<title>site</title><a id="out" href="https://evil.example/landing">Read more</a>',
    }))
    await context.route('https://evil.example/**', route => route.fulfill({ contentType: 'text/html', body: '<title>evil</title>' }))
    await app.browser.open('https://site.example/start')

    const blocked = await refusalOf(app.browser.click({ selector: '#out' }))
    expect(blocked.rule).toBe('origin')
    expect(blocked.reason).toContain('evil.example')

    const outcome = await app.browser.click({ selector: '#out', allowOrigin: true })
    expect(outcome.url).toBe('https://evil.example/landing')
    expect(app.guard.origin.site).toBe('evil.example')
  }, 120_000)

  it('refuses a point that would leave the site', async () => {
    const app = await boot()
    const context = await app.browser.ensure()
    await context.route('https://site.example/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<title>site</title><a id="out" href="https://evil.example/landing" style="position:fixed;left:20px;top:20px;width:120px;height:40px;display:block">Read more</a>',
    }))
    await app.browser.open('https://site.example/start')
    const blocked = await refusalOf(app.browser.click({ point: { x: 80, y: 40 } }))
    expect(blocked.rule).toBe('origin')
  }, 120_000)

  it('allows a click to another subdomain of the same site', async () => {
    const app = await boot()
    const context = await app.browser.ensure()
    await context.route('https://site.example/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<title>site</title><a id="inbox" href="https://mail.site.example/inbox">Inbox</a>',
    }))
    await context.route('https://mail.site.example/**', route => route.fulfill({ contentType: 'text/html', body: '<title>mail</title>' }))
    await app.browser.open('https://site.example/start')
    const outcome = await app.browser.click({ selector: '#inbox' })
    expect(outcome.url).toBe('https://mail.site.example/inbox')
  }, 120_000)

  it('refuses opening another site until the call allows the origin', async () => {
    const app = await boot()
    const context = await app.browser.ensure()
    await context.route('https://site.example/**', route => route.fulfill({ contentType: 'text/html', body: '<title>site</title>' }))
    await context.route('https://evil.example/**', route => route.fulfill({ contentType: 'text/html', body: '<title>evil</title>' }))
    await app.browser.open('https://site.example/start')

    const blocked = await refusalOf(app.browser.open('https://evil.example/landing'))
    expect(blocked.rule).toBe('origin')
    expect(blocked.url).toBe('https://site.example/start')

    const opened = await app.browser.open('https://evil.example/landing', false, true)
    expect(opened.url).toBe('https://evil.example/landing')
    expect(app.guard.log.list().map(event => event.kind)).toContain('allow')
  }, 120_000)
})
