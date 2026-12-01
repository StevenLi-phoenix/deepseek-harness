/**
 * REAL browser coverage of the application controls job-apply workers could not operate (2026-11-28/29), each page
 * pattern rebuilt from the worker's own refusal: Rowspace's transparent select over a painted box, Avature's select2
 * (Sandisk), a Greenhouse combobox half inside its clipping container (Kairos Power), intl-tel-input's hidden search
 * among Greenhouse questions in an embedded board (Nuro), Ashby's hidden reCAPTCHA textarea and three alike inputs
 * (Etched, XDOF), Lever's unlabelled question textareas and keydown location search (E11 Bio), and a Greenhouse form
 * inside a careers site's iframe (Roblox). Every action runs in the job-apply scope. Skips when Playwright has no
 * Chromium for this machine.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Frame, type Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { ActionGuard, ActionRefusedError } from '../src/guard.ts'
import { AmbiguousTargetError, HeadlessBrowserSession } from '../src/session.ts'

const AVAILABLE = existsSync(chromium.executablePath())

const ROWSPACE = `<!doctype html><title>Rowspace</title><body>
<label for="visa">Will you now or in the future require visa sponsorship to work for our company?*</label>
<div style="position:relative;display:flex;justify-content:space-between;align-items:center;width:320px;height:40px;border:1px solid #999">
<span style="padding-left:8px">Select...</span><span style="padding-right:8px">v</span>
<select id="visa" required style="position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer"><option value="" disabled hidden selected>Select an option</option><option>Yes</option><option>No</option></select>
</div>
<label for="ghost">Ghost</label>
<div style="position:relative;width:320px;height:40px;margin-top:12px"><select id="ghost" style="position:absolute;inset:0;width:100%;height:100%;opacity:0"><option value="">-</option><option>Yes</option></select></div>`

// A select2 the way Avature renders it: the native select hidden with select2-hidden-accessible, the widget right after it.
const widget = (id: string, label: string, options: string): string => `<label for="${id}">${label}</label>
<div id="ui-widget_${id}"><select name="${id}" id="${id}" class="select2-hidden-accessible" data-select2-id="${id}" tabindex="-1" aria-hidden="true" style="border:0;clip:rect(0 0 0 0);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;width:1px;white-space:nowrap">${options}</select><span class="select2 select2-container" style="display:inline-block;width:320px"><span class="selection"><span class="select2-selection" role="combobox" aria-haspopup="true" aria-expanded="false" tabindex="0" aria-labelledby="select2-${id}-container" style="display:block;height:30px;border:1px solid #aaa"><span class="select2-selection__rendered" id="select2-${id}-container">Select an option</span></span></span></span></div>`

const AVATURE = `<!doctype html><title>Register</title><body>
${widget('6823', 'Country *', '<option value=""></option><option value="US">United States</option><option value="CA">Canada</option>')}
${widget('7895', 'Institution *', '<option value=""></option>')}
<label for="lone">Lonely</label><select id="lone" aria-hidden="true" style="position:absolute;width:1px;height:1px;clip:rect(0 0 0 0);overflow:hidden"><option value=""></option><option>Yes</option></select>
<p id="changes"></p>
<script>
  // Institution loads its options as a person searches, as Avature's AutocompleteSelectField does.
  const remote = [['nyu', 'New York University'], ['nyit', 'New York Institute of Technology'], ['mit', 'MIT']]
  for (const select of document.querySelectorAll('select.select2-hidden-accessible')) {
    const id = select.id
    const trigger = select.nextElementSibling.querySelector('[role=combobox]')
    const rendered = document.getElementById('select2-' + id + '-container')
    select.addEventListener('change', () => {
      rendered.textContent = select.selectedOptions[0]?.textContent || 'Select an option'
      document.getElementById('changes').textContent += id + '=' + select.value + ' '
    })
    trigger.addEventListener('click', () => {
      if (document.querySelector('.select2-dropdown')) return
      trigger.setAttribute('aria-expanded', 'true')
      const drop = document.createElement('span'); drop.className = 'select2-dropdown'
      drop.style.cssText = 'position:absolute;left:8px;top:240px;width:320px;background:#fff;border:1px solid #aaa'
      drop.innerHTML = '<span class="select2-search"><input class="select2-search__field" type="search" role="searchbox" aria-autocomplete="list" aria-controls="select2-' + id + '-results" style="width:300px;height:24px"></span><ul id="select2-' + id + '-results" role="listbox"></ul>'
      document.body.append(drop)
      const search = drop.querySelector('input'); const list = drop.querySelector('ul')
      search.addEventListener('input', () => {
        list.replaceChildren()
        const entries = id === '7895' ? remote : [...select.options].filter(o => o.value).map(o => [o.value, o.textContent])
        for (const [value, label] of entries) {
          if (!label.toLowerCase().includes(search.value.toLowerCase())) continue
          const item = document.createElement('li'); item.role = 'option'; item.id = 'select2-' + id + '-result-' + value; item.textContent = label
          item.style.cssText = 'display:block;height:20px'
          item.addEventListener('click', () => {
            if (![...select.options].some(o => o.value === value)) select.append(new Option(label, value))
            select.value = value
            select.dispatchEvent(new Event('change', { bubbles: true }))
            drop.remove(); trigger.setAttribute('aria-expanded', 'false')
          })
          list.append(item)
        }
      })
      search.focus()
    })
  }
</script>`

// Greenhouse's react-select input autosizes to the text it last held (data-value), wider than the container that clips it.
const KAIROS = `<!doctype html><title>Kairos Power</title><body>
<label id="country-label" for="country">Country*</label>
<div class="select__control" style="display:flex;width:320px;height:38px;border:1px solid #888">
<div class="select__value-container" style="overflow:hidden;width:150px;padding:2px 8px">
<div class="select__input-container" data-value="New York University" style="display:inline-grid">
<input class="select__input" id="country" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-labelledby="country-label" style="width:300px;height:22px;border:0;padding:0;margin:0">
</div></div></div>`

// Greenhouse's question dropdown: a react-select input that lists Yes and No on a keystroke.
const question = (id: string, text: string): string => `<div class="question"><label id="${id}-label" for="${id}">${text}</label>
<div class="select__control" style="width:320px;height:38px;border:1px solid #888"><input id="${id}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list" aria-labelledby="${id}-label" style="width:300px;height:30px;border:0"></div>
<div id="${id}-list" role="listbox"></div></div>`

const BOARD = `<!doctype html><title>Job Application</title><body><form>
<label for="first_name">First Name*</label><input id="first_name" style="width:300px;height:28px">
<label for="question_9">Legal Name*</label><input id="question_9" style="width:300px;height:28px">
<div class="iti"><div class="iti__dropdown-content" style="display:none"><div class="iti__search-input-wrapper"><span class="iti__search-icon"></span><input id="iti-0__search-input" type="search" class="iti__search-input" placeholder="Search" role="combobox" aria-expanded="true" aria-label="Search" aria-controls="iti-0__country-listbox" aria-autocomplete="list" autocomplete="off"></div></div><input id="phone" type="tel" aria-label="Phone" style="width:300px;height:28px"></div>
${question('question_1', 'Are you authorized to work in the country in which you are applying?*')}
${question('question_2', 'Do you now, or will you in the future, require sponsorship for employment visa status?*')}
${question('question_3', 'Are you willing to work onsite in Mountain View three days a week?*')}
${question('question_4', 'Please review and acknowledge Roblox\'s Job Applicant Privacy Notice*')}
<output id="answers"></output></form>
<script>
  for (const input of document.querySelectorAll('.question input')) {
    const list = document.getElementById(input.id + '-list')
    input.addEventListener('click', () => { document.getElementById('answers').dataset.clicked = input.id })
    input.addEventListener('keydown', () => {
      if (list.childElementCount > 0) return
      for (const name of ['Yes', 'No']) {
        const option = document.createElement('div'); option.role = 'option'; option.id = input.id + '-' + name; option.textContent = name
        option.style.cssText = 'width:300px;height:22px'
        option.addEventListener('click', () => { document.getElementById('answers').textContent += input.id + '=' + name + ' '; list.replaceChildren() })
        list.append(option)
      }
    })
  }
</script>`

const ASHBY = `<!doctype html><title>Application</title><body>
<div class="grecaptcha-badge" style="width:256px;height:60px;display:block;position:fixed;bottom:14px;right:-186px"><textarea id="g-recaptcha-response-100000" name="g-recaptcha-response" class="g-recaptcha-response" style="width:250px;height:40px;display:none"></textarea></div>
<label for="_systemfield_name">Name</label><input id="_systemfield_name" placeholder="Type here..." style="width:300px;height:28px">
<label for="hear">How did you hear about this role?</label><input id="hear" placeholder="Type here..." style="width:300px;height:28px">
<label for="linkedin">Linkedin URL</label><input id="linkedin" placeholder="Type here..." style="width:300px;height:28px">
<input style="width:300px;height:28px">`

const lever = (index: number, text: string): string => `<li class="application-question custom-question"><div class="application-label"><div class="text">${text}</div></div><div class="application-field"><textarea name="cards[c1][field${String(index)}]" style="width:400px;height:60px"></textarea></div></li>`

const LEVER = `<!doctype html><title>Lever</title><body><div class="content"><form><ul>
<li class="application-question"><label><div class="application-label">Current location <span class="required">✱</span></div><div class="application-field"><input class="location-input" id="location-input" type="text" maxlength="100" name="location" style="width:300px;height:28px"><input id="selected-location" type="hidden" name="selectedLocation"><div class="dropdown-container" style="display:none"><div class="dropdown-results"></div></div></div></label></li>
${lever(0, 'Describe your experience building computational tools for wet lab experiments.')}
${lever(1, 'Describe a problem you encountered that you were especially proud have solved.')}
${lever(2, 'What interests you about E11 or this position?')}
</ul></form></div>
<script>
  // Lever's retrieveLocations.js: the search runs on keydown only, and a result is chosen on mousedown.
  const input = document.getElementById('location-input'); const results = document.querySelector('.dropdown-results')
  let timer
  input.addEventListener('keydown', () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      results.replaceChildren(); document.querySelector('.dropdown-container').style.display = 'flex'
      for (const [i, name] of ['New York, NY, USA', 'New York Mills, MN, USA'].entries()) {
        if (!name.toLowerCase().startsWith(input.value.toLowerCase())) continue
        const option = document.createElement('div'); option.className = 'dropdown-location'; option.id = 'location-' + i; option.textContent = name
        option.style.cssText = 'width:300px;height:22px'
        results.append(option)
      }
    }, 100)
  })
  document.addEventListener('mousedown', (event) => {
    if (!event.target.classList.contains('dropdown-location')) return
    input.value = event.target.textContent; document.getElementById('selected-location').value = event.target.textContent
    document.querySelector('.dropdown-container').style.display = 'none'
  })
</script>`

const careers = (board: string, top: number): string => `<!doctype html><title>Careers</title><body style="margin:0">
<header style="height:${String(top)}px">Software Engineer</header>
<iframe id="grnhse_iframe" src="${board}" style="width:700px;height:700px;border:2px solid #ccc;padding:6px"></iframe>
<div style="height:1600px"></div>`

const LONG = `<!doctype html><title>Long</title><body style="margin:0"><div style="height:500px"></div>
<button id="low" type="button" style="display:block;width:200px;height:40px;margin-left:20px" onclick="document.getElementById('hit').textContent='low'">Continue</button>
<button id="lower" type="button" style="display:block;width:200px;height:40px;margin-left:20px;margin-top:40px" onclick="document.getElementById('hit').textContent='lower'">Back</button>
<p id="hit"></p><div style="height:2400px"></div>`

// Ashby's yes/no question as jobs.ashbyhq.com draws it (OpenAI RSI, 2026-12-01): the label's `for` names no element, the
// answer is two aria-pressed buttons, and the field itself is a hidden checkbox named after the question.
const yesno = (id: string, question: string): string => `<div class="ashby-application-form-field-entry">
<label class="ashby-application-form-question-title" for="${id}">${question}</label>
<div class="ashby-application-form-input-yesno">
<button type="button" class="ashby-application-form-input-yesno-option" aria-pressed="false" data-option="yes">Yes</button>
<button type="button" class="ashby-application-form-input-yesno-option" aria-pressed="false" data-option="no">No</button>
<input type="checkbox" tabindex="-1" name="${id}" style="position:absolute;opacity:0;width:0;height:0;pointer-events:none"></div></div>`

const ASHBY_YESNO = `<!doctype html><title>Application</title><body>
${yesno('q-auth', 'Are you authorized to work in the country where the job is located?')}
${yesno('q-sponsor', 'Will you now or in the future require visa sponsorship?')}
${yesno('q-sms', 'Yes, I agree to receive text messages')}
<script>
  for (const button of document.querySelectorAll('button[data-option]')) button.addEventListener('click', () => {
    const group = button.parentElement
    for (const other of group.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button))
    group.querySelector('input').checked = button.dataset.option === 'yes'
  })
</script>`

const PAGES: Readonly<Record<string, string>> = {
  '/rowspace': ROWSPACE, '/avature': AVATURE, '/kairos': KAIROS, '/board': BOARD, '/ashby': ASHBY, '/ashby-yesno': ASHBY_YESNO, '/lever': LEVER, '/long': LONG,
}

let server: Server
let browser: HeadlessBrowserSession
let root: string
let careersBase = ''
let boardBase = ''

beforeAll(async () => {
  if (!AVAILABLE) return
  root = mkdtempSync(join(tmpdir(), 'dsh-application-controls-'))
  server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    const path = (request.url ?? '/').split('?')[0] ?? '/'
    if (path === '/nuro') { response.end(careers(`${boardBase}/board`, 120)); return }
    response.end(PAGES[path] ?? '<title>missing</title>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const bound = server.address()
  if (bound === null || typeof bound === 'string') throw new Error('test server did not bind')
  careersBase = `http://careers.example.test:${String(bound.port)}`
  boardBase = `http://boards.greenhouse.test:${String(bound.port)}`
  browser = new HeadlessBrowserSession(Config({ profileDir: join(root, 'profile'), downloadDir: join(root, 'downloads'), stealth: false } as Config),
    { debug: () => {}, info: () => {}, warn: () => {} }, new ActionGuard(), {
      launch: async (profile, options) => await chromium.launchPersistentContext(profile, { ...options,
        args: ['--host-resolver-rules=MAP *.example.test 127.0.0.1,MAP *.greenhouse.test 127.0.0.1', '--no-proxy-server'],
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

/** Run one browser call as the job-apply worker that owns the tabs. */
async function job<T>(operation: () => Promise<T>): Promise<T> {
  return await browser.runJob('worker', new ActionGuard({ sensitivePolicy: 'job-apply' }), operation)
}

/** Open a fixture page in a new tab owned by the worker. */
async function open(path: string): Promise<{ readonly tab: string; readonly page: Page }> {
  const opened = await job(async () => await browser.open(`${careersBase}${path}`, true))
  return { tab: opened.tab, page: await browser.page(opened.tab) }
}

/** The embedded Greenhouse board, once it has loaded. */
async function boardOf(page: Page): Promise<Frame> {
  await page.locator('#grnhse_iframe').waitFor()
  const frame = await (await page.locator('#grnhse_iframe').elementHandle())?.contentFrame()
  if (frame === null || frame === undefined) throw new Error('the board frame did not load')
  await frame.locator('#question_3').waitFor()
  return frame
}

/** The refusal a call ended in. */
async function refusal(call: Promise<unknown>): Promise<ActionRefusedError> {
  const error: unknown = await call.then(() => undefined, (reason: unknown) => reason)
  if (!(error instanceof ActionRefusedError)) throw new Error(`expected a guard refusal, got ${String(error)}`)
  return error
}

/** The viewport centre of an element inside the page or one of its frames. */
async function centre(scope: Page | Frame, selector: string, offset = { x: 0, y: 0 }): Promise<{ x: number; y: number }> {
  const box = await scope.locator(selector).boundingBox()
  if (box === null) throw new Error(`${selector} did not render`)
  return { x: box.x + box.width / 2 + offset.x, y: box.y + box.height / 2 + offset.y }
}

describe.skipIf(!AVAILABLE)('application controls job-apply workers could not operate', () => {
  it('chooses Rowspace\'s sponsorship answer in a transparent select over its painted box, and still refuses one over blank space', async () => {
    const { tab, page } = await open('/rowspace')
    const outcome = await job(async () => await browser.fill({ selector: '#visa' }, 'Yes', tab))
    expect(outcome.selected).toBe('Yes')
    expect(await page.locator('#visa').inputValue()).toBe('Yes')
    const blocked = await refusal(job(async () => await browser.fill({ selector: '#ghost' }, 'Yes', tab)))
    expect(blocked.blocked).toMatchObject({ rule: 'visibility', failing: ['opacity'] })
    expect(await page.locator('#ghost').inputValue()).toBe('')
  }, 60_000)

  it('chooses through Avature\'s select2: the native option when listed, the dropdown\'s search when loaded on demand', async () => {
    const { tab, page } = await open('/avature')
    const country = await job(async () => await browser.fill({ selector: 'select[id=\'6823\']' }, 'United States', tab))
    expect(country.selected).toBe('United States')
    expect(await page.locator('[id="6823"]').inputValue()).toBe('US')
    expect(await page.locator('#select2-6823-container').textContent()).toBe('United States')
    const institution = await job(async () => await browser.fill({ selector: '[id="7895"]' }, 'New York University', tab))
    expect(institution.selected).toBe('New York University')
    expect(await page.locator('[id="7895"]').inputValue()).toBe('nyu')
    expect(await page.locator('#changes').textContent()).toBe('6823=US 7895=nyu ')
    // A search that lists nothing by that name leaves the list open and says so.
    await expect(job(async () => await browser.fill({ selector: '[id="7895"]' }, 'Harvard', tab)))
      .rejects.toThrow(/\[id="7895"\]'s dropdown lists no single option named "Harvard" after the search/u)
    await page.keyboard.press('Escape')
    await page.evaluate(() => { document.querySelector('.select2-dropdown')?.remove() })
    // A click on the hidden select opens the dropdown a person would click.
    const opened = await job(async () => await browser.click({ selector: 'select[id=\'6823\']' }, tab))
    expect(opened.target?.name).toBe('United States')
    expect(await page.locator('[id="6823"] + span [role=combobox]').getAttribute('aria-expanded')).toBe('true')
    // A hidden select with no drawn dropdown beside it is still refused.
    await refusal(job(async () => await browser.fill({ selector: '#lone' }, 'Yes', tab)))
  }, 60_000)

  it('types at a point into Kairos Power\'s Greenhouse Country*, half inside the container that clips it', async () => {
    const { tab, page } = await open('/kairos')
    const point = await centre(page, '.select__value-container')
    const outcome = await job(async () => await browser.fill({ point }, 'United States', tab))
    expect(outcome.point).toBeDefined()
    expect(await page.locator('#country').inputValue()).toBe('United States')
    const named = await job(async () => await browser.fill({ selector: '#country' }, 'Canada', tab))
    expect(named.target?.score).toBeGreaterThan(0.4)
    expect(named.target?.score).toBeLessThan(0.6)
  }, 60_000)

  it('lists Nuro\'s visible Greenhouse questions when a selector hits intl-tel-input\'s hidden search, and answers one by field=', async () => {
    const { tab, page } = await open('/nuro')
    const board = await boardOf(page)
    const blocked = await refusal(job(async () => await browser.click({ selector: '[role=\'combobox\']:nth-child(2)' }, tab)))
    expect(blocked.blocked.markup?.content).toContain('iti-0__search-input')
    expect(blocked.blocked.visible?.content).toContain('"Are you authorized to work in the country in which you are applying?*" → #question_1')
    expect(blocked.blocked.visible?.content).toContain('#question_3')
    expect(blocked.blocked.hint).toContain('field=')
    const answered = await job(async () => await browser.fill({ selector: 'field=require sponsorship' }, 'Yes', tab))
    expect(answered.selected).toBe('Yes')
    expect(await board.locator('#answers').textContent()).toBe('question_2=Yes ')
  }, 60_000)

  it('refuses Ashby\'s hidden reCAPTCHA textarea with the visible fields listed, and types nothing into one of three alike inputs', async () => {
    const { tab, page } = await open('/ashby')
    const blocked = await refusal(job(async () => await browser.fill({ selector: 'textarea' }, 'LinkedIn', tab)))
    expect(blocked.blocked.visible?.content).toContain('"How did you hear about this role?" → #hear')
    const alike = job(async () => await browser.fill({ selector: 'input[placeholder=\'Type here...\']' }, 'LinkedIn', tab))
    await expect(alike).rejects.toThrow(AmbiguousTargetError)
    await expect(alike).rejects.toThrow(/matches 3 fields.*"Name" → #_systemfield_name.*"How did you hear about this role\?" → #hear/u)
    expect(await page.locator('#_systemfield_name').inputValue()).toBe('')
    // An engine selector names a field without an id or a name by ` >> nth=k`, so every alike field is listed and reachable.
    const engine = job(async () => await browser.fill({ selector: 'role=textbox' }, 'LinkedIn', tab))
    await expect(engine).rejects.toThrow(/^role=textbox matches 4 fields .*"Linkedin URL" → #linkedin; .*Type again/u)
    await expect(engine).rejects.toThrow(/\(no label\) → role=textbox >> nth=3\./u)
    const positional = /→ (role=textbox >> nth=\d)/u.exec(String(await engine.catch((error: unknown) => error)))?.[1]
    expect(positional).toBeDefined()
    await job(async () => await browser.fill({ selector: positional ?? '' }, 'Positional', tab))
    expect(await page.locator('input').evaluateAll(inputs => inputs.some(input => (input as HTMLInputElement).value === 'Positional'))).toBe(true)
    expect(await page.locator('#_systemfield_name').inputValue()).toBe('')
    await job(async () => await browser.fill({ selector: 'field=How did you hear' }, 'LinkedIn', tab))
    expect(await page.locator('#hear').inputValue()).toBe('LinkedIn')
    expect(await page.locator('#_systemfield_name').inputValue()).toBe('')
  }, 60_000)

  it('answers Ashby yes/no questions by question through their buttons, and leaves the other groups alone', async () => {
    const { tab, page } = await open('/ashby-yesno')
    const pressed = async (id: string): Promise<string[]> => await page.locator(`div:has(> input[name="${id}"]) > button`)
      .evaluateAll(buttons => buttons.map(button => `${button.textContent ?? ''}=${button.getAttribute('aria-pressed') ?? ''}`))
    const auth = await job(async () => await browser.fill({ selector: 'field=Are you authorized to work' }, 'Yes', tab))
    expect(auth.selected).toBe('Yes')
    const sponsor = await job(async () => await browser.fill({ selector: 'field=require visa sponsorship' }, 'yes', tab))
    expect(sponsor.selected).toBe('Yes')
    await job(async () => await browser.fill({ selector: 'field=require visa sponsorship' }, 'No', tab))
    expect(await pressed('q-auth')).toEqual(['Yes=true', 'No=false'])
    expect(await pressed('q-sponsor')).toEqual(['Yes=false', 'No=true'])
    expect(await pressed('q-sms')).toEqual(['Yes=false', 'No=false'])
    expect(await page.locator('input[name="q-auth"]').isChecked()).toBe(true)
    // An answer the group does not offer is not guessed: the hidden checkbox is refused as before.
    await expect(job(async () => await browser.fill({ selector: 'field=Are you authorized to work' }, 'Maybe', tab))).rejects.toThrow()
    expect(await pressed('q-auth')).toEqual(['Yes=true', 'No=false'])
    await job(async () => await browser.closeTab(tab))
  }, 60_000)

  it('answers each of Lever\'s unlabelled question textareas by its question, and lists Current location\'s suggestions', async () => {
    const { tab, page } = await open('/lever')
    const all = job(async () => await browser.fill({ selector: 'div:has-text(\'Describe a problem\') textarea' }, 'Answer', tab))
    await expect(all).rejects.toThrow(
      /"Describe your experience building computational tools for wet lab experiments\." → textarea\[name="cards\[c1\]\[field0\]"\]/u)
    await job(async () => await browser.fill({ selector: 'field=Describe a problem you encountered' }, 'Registration', tab))
    await job(async () => await browser.fill({ selector: 'field="What interests you about E11"' }, 'Connectomics', tab))
    const values = await page.locator('textarea').evaluateAll(areas => areas.map(area => (area as HTMLTextAreaElement).value))
    expect(values).toEqual(['', 'Registration', 'Connectomics'])
    await job(async () => await browser.fill({ selector: 'field=Current location' }, 'New York', tab))
    await page.locator('#location-0').waitFor({ state: 'visible', timeout: 5000 })
    await job(async () => await browser.click({ selector: 'text="New York, NY, USA"' }, tab))
    expect(await page.locator('#selected-location').inputValue()).toBe('New York, NY, USA')
  }, 60_000)

  it('clicks and types at a point inside Roblox\'s embedded Greenhouse form, names a guessed id\'s field there, and answers by field= words with an apostrophe', async () => {
    const { tab, page } = await open('/nuro')
    const board = await boardOf(page)
    await job(async () => await browser.click({ point: await centre(board, '#question_3') }, tab))
    expect(await board.locator('#answers').getAttribute('data-clicked')).toBe('question_3')
    await job(async () => await browser.fill({ point: await centre(board, '#first_name') }, 'Ada', tab))
    expect(await board.locator('#first_name').inputValue()).toBe('Ada')
    await expect(job(async () => await browser.fill({ selector: 'input#legal_name' }, 'Ada Lovelace', tab)))
      .rejects.toThrow(new RegExp(String.raw`no element matches input#legal_name; the embedded page http://boards\.greenhouse\.test:\d+`
        + String.raw` names "legal name" on .*role=textbox\[name="Legal Name\*"\] \(<input>\)`, 'u'))
    // Its Privacy Notice question by field= words that hold an apostrophe. The apostrophe once opened a quoted string in
    // Playwright's parser, swallowing the >> nth=0 a locator appends, so the click waited 30 s for a match that never came.
    const notice = 'field=Please review and acknowledge Roblox\'s Job Applicant Privacy Notice'
    await job(async () => await browser.click({ selector: notice }, tab))
    expect(await board.locator('#answers').getAttribute('data-clicked')).toBe('question_4')
    const acknowledged = await job(async () => await browser.fill({ selector: notice }, 'Yes', tab))
    expect(acknowledged.selected).toBe('Yes')
    expect(await board.locator('#answers').textContent()).toBe('question_4=Yes ')
  }, 60_000)

  it('clicks what is under a point below the middle of a long page, where measuring it would scroll it away', async () => {
    const { tab, page } = await open('/long')
    await job(async () => await browser.click({ point: await centre(page, '#lower') }, tab))
    expect(await page.locator('#hit').textContent()).toBe('lower')
  }, 60_000)
})
