/**
 * REAL browser coverage of SmartRecruiters' experience Title, rebuilt from the page's own structure (read from a live
 * application form, 2026-12-07): an `spl-autocomplete` whose shadow root holds an `spl-input` (the field, in its own
 * shadow root) and the listbox, whose entries are `spl-select-option` hosts with their `role=option` one more shadow
 * root down and no ids. Free text is cleared and marked invalid when the field loses focus; the entry that offers the
 * typed text (value `#spl-custom-option`), or one of the site's own titles, keeps it when clicked. Every worker that
 * typed a title here was told "did not retain the experience title" (Equinox, Solidigm, Intuitive, Resultant, AbbVie,
 * Anton Paar). Skips when Playwright has no Chromium for this machine.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { ActionGuard } from '../src/guard.ts'
import { HeadlessBrowserSession } from '../src/session.ts'

const AVAILABLE = existsSync(chromium.executablePath())

// The page's components, reduced to what decides whether a typed title survives. The site's own titles come late
// (SUGGEST_AFTER_MS), the entry that offers the typed text at once, as on the live form.
const FORM = `<!doctype html><title>Easy apply</title><body>
<script>
  const SUGGEST_AFTER_MS = 700
  const TITLES = ['Software Engineer', 'Software Engineering Supervisor', 'Data Engineer']
  customElements.define('spl-select-option', class extends HTMLElement {
    constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<div role="option" aria-selected="false" style="padding:8px 12px;height:21px"><slot></slot></div>' }
  })
  customElements.define('spl-input', class extends HTMLElement {
    connectedCallback() {
      this.attachShadow({ mode: 'open' }).innerHTML = '<label for="spl-form-element_15">Title<span>*</span></label><div class="c-spl-input-wrapper">'
        + '<input id="spl-form-element_15" class="c-spl-input" type="text" autocomplete="off" role="combobox" aria-autocomplete="both" aria-expanded="false" aria-controls="menu-spl-form-element_15" aria-invalid="false" style="width:300px;height:30px"></div>'
    }
  })
  customElements.define('spl-autocomplete', class extends HTMLElement {
    connectedCallback() {
      const root = this.attachShadow({ mode: 'open' })
      root.innerHTML = '<spl-input></spl-input><div role="listbox" id="menu-spl-form-element_15" style="width:300px"></div>'
      const input = root.querySelector('spl-input').shadowRoot.getElementById('spl-form-element_15')
      const list = root.getElementById('menu-spl-form-element_15')
      let chosen = ''
      let generation = 0
      const show = (text, remote) => {
        list.replaceChildren()
        if (text === '') { input.setAttribute('aria-expanded', 'false'); return }
        const add = (label, value) => {
          const option = document.createElement('spl-select-option')
          option.setAttribute('value', value)
          option.textContent = label
          option.addEventListener('mousedown', event => event.preventDefault())
          option.addEventListener('click', () => {
            input.value = label; chosen = label
            input.setAttribute('aria-invalid', 'false'); input.setAttribute('aria-expanded', 'false'); list.replaceChildren()
            input.dispatchEvent(new Event('change', { bubbles: true }))
            document.getElementById('picked').textContent = value
          })
          list.append(option)
        }
        add(text, '#spl-custom-option')
        for (const title of TITLES) if (remote && title.toLowerCase().startsWith(text.toLowerCase())) add(title, title)
        input.setAttribute('aria-expanded', 'true')
      }
      input.addEventListener('input', () => {
        chosen = ''
        const mine = ++generation
        show(input.value, false)
        setTimeout(() => { if (mine === generation) show(input.value, true) }, SUGGEST_AFTER_MS)
      })
      input.addEventListener('blur', () => {
        // A title that was typed and not chosen does not survive the field losing focus.
        if (input.value !== chosen) { input.value = ''; input.setAttribute('aria-invalid', 'true') }
        list.replaceChildren(); input.setAttribute('aria-expanded', 'false')
      })
    }
  })
</script>
<oc-experience-edit-form><spl-autocomplete></spl-autocomplete></oc-experience-edit-form>
<input id="company" type="text" aria-label="Company"><p id="picked"></p>`

let server: Server
let browser: HeadlessBrowserSession
let root: string
let base = ''

beforeAll(async () => {
  if (!AVAILABLE) return
  root = mkdtempSync(join(tmpdir(), 'dsh-experience-title-'))
  server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end(FORM)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const bound = server.address()
  if (bound === null || typeof bound === 'string') throw new Error('test server did not bind')
  base = `http://careers.example.test:${String(bound.port)}`
  browser = new HeadlessBrowserSession(Config({ profileDir: join(root, 'profile'), downloadDir: join(root, 'downloads'), stealth: false } as Config),
    { debug: () => {}, info: () => {}, warn: () => {} }, new ActionGuard(), {
      launch: async (profile, options) => await chromium.launchPersistentContext(profile, { ...options,
        args: ['--host-resolver-rules=MAP *.example.test 127.0.0.1', '--no-proxy-server'],
      }),
      probe: { listProcesses: async () => [] },
    })
}, 120_000)

afterAll(async () => {
  if (!AVAILABLE) return
  await browser.close()
  server.closeAllConnections()
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  rmSync(root, { force: true, recursive: true })
})

async function job<T>(operation: () => Promise<T>): Promise<T> {
  return await browser.runJob('worker', new ActionGuard({ sensitivePolicy: 'job-apply' }), operation)
}

async function open(): Promise<{ readonly tab: string; readonly page: Page }> {
  const opened = await job(async () => await browser.open(`${base}/apply`, true))
  return { tab: opened.tab, page: await browser.page(opened.tab) }
}

const TITLE = '#spl-form-element_15'

describe.skipIf(!AVAILABLE)('SmartRecruiters experience title', () => {
  it('drops a typed title on blur, as the live form does (the premise of the fixture)', async () => {
    const { page } = await open()
    await page.locator(TITLE).click()
    await page.keyboard.type('Software Engineer Intern')
    await page.keyboard.press('Tab')
    expect(await page.locator(TITLE).inputValue()).toBe('')
    expect(await page.locator(TITLE).getAttribute('aria-invalid')).toBe('true')
  }, 60_000)

  it('keeps a title no suggestion names by choosing the entry that offers the typed text', async () => {
    const { tab, page } = await open()
    const outcome = await job(async () => await browser.fill({ selector: TITLE }, 'Software Engineer Intern', tab))
    expect(outcome.selected).toBe('Software Engineer Intern')
    expect(await page.locator(TITLE).inputValue()).toBe('Software Engineer Intern')
    expect(await page.locator(TITLE).getAttribute('aria-invalid')).toBe('false')
    expect(await page.locator('#picked').textContent()).toBe('#spl-custom-option')
  }, 60_000)

  it('keeps a title the site also lists as one of its own', async () => {
    const { tab, page } = await open()
    const outcome = await job(async () => await browser.fill({ selector: TITLE }, 'Software Engineer', tab))
    expect(outcome.selected).toBe('Software Engineer')
    expect(await page.locator(TITLE).inputValue()).toBe('Software Engineer')
    expect(await page.locator('#picked').textContent()).toMatch(/^(?:#spl-custom-option|Software Engineer)$/u)
  }, 60_000)

  it('replaces a title already chosen', async () => {
    const { tab, page } = await open()
    await job(async () => await browser.fill({ selector: TITLE }, 'Data Analyst Intern', tab))
    const outcome = await job(async () => await browser.fill({ selector: TITLE }, 'Software Engineer Intern', tab))
    expect(outcome.selected).toBe('Software Engineer Intern')
    expect(await page.locator(TITLE).inputValue()).toBe('Software Engineer Intern')
  }, 60_000)
})
