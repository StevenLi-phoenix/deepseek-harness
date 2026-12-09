/**
 * REAL browser coverage of the form steps: a saved password lands only in a
 * password input on its own host, and files reach a hidden file input or the
 * chooser a styled button opens. Skips cleanly when Playwright has no Chromium
 * for this machine.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { Context } from '@deepseek-ai/cordis'
import { HeadlessBrowserSession, SecretFieldError } from '../src/session.ts'
import { ActionGuard, ActionRefusedError } from '../src/guard.ts'

const AVAILABLE = existsSync(chromium.executablePath())

const FORM = `<!doctype html><title>signup</title><style>html { scroll-behavior: smooth }</style><body>
<label>Email <input id="email" type="email"></label>
<label>Password <input id="password" type="password"></label>
<label>Confirm <input id="confirm" type="password"></label>
<label>Not a password <input id="name" type="text" placeholder="password"></label>
<label class="upload" for="resume">Upload résumé <input id="resume" type="file" style="display:none"></label>
<input id="many" type="file" multiple style="opacity:0;position:absolute;width:1px;height:1px">
<button id="chooser" type="button">Attach transcript</button>
<span class="attachmentLabel" style="position:relative;display:inline-block"><span id="sfLabel">Upload from Device</span><input id="sf" type="file" aria-labelledby="sfLabel" style="opacity:0;position:absolute;left:0;top:0;width:100%;height:100%"></span>
<span style="position:relative;display:inline-block"><button id="cnhUpload" type="button">Attach a resume</button><input id="289:_file" type="file" style="opacity:0;position:absolute;left:0;top:0;width:100%;height:100%"></span>
<button id="google" type="button" onclick="window.open('/popup', 'signin', 'width=480,height=600')">Continue with Google</button>
<div style="position:relative;width:180px;height:40px"><button id="reset" type="button" aria-hidden="true" tabindex="-1" style="width:180px;height:40px">Reset Password</button><div id="cover" role="button" tabindex="0" aria-label="Reset Password" style="position:absolute;inset:0" onclick="document.getElementById('shown').textContent = 'reset sent'"></div></div>
<div style="position:relative;width:180px;height:40px"><button id="decoy" type="button" aria-hidden="true" tabindex="-1" style="width:180px;height:40px" onclick="document.getElementById('shown').textContent = 'decoy'">Show details</button><div role="button" tabindex="0" aria-label="Continue" style="position:absolute;inset:0"></div></div>
<label for="country">Country</label><div id="control" style="display:flex;width:240px;height:36px;border:1px solid #888"><div style="flex:1;overflow:hidden;padding:2px 8px"><div style="display:inline-grid"><input id="country" role="combobox" aria-autocomplete="list" style="width:2px;height:20px;border:0;padding:0"></div></div></div>
<input id="trap" aria-label="Notes" style="width:2px;height:20px;border:0;padding:0">
<label for="city">City</label><input id="city" aria-autocomplete="list" aria-controls="city-list" aria-expanded="false"><div id="city-list" role="listbox"></div><input id="city-value" type="hidden">
<label>Work authorization <select id="auth"><option value="">Select…</option><option value="yes">Yes, I am authorized</option><option value="no">No</option></select></label>
<iframe id="embedded" src="/inner" style="width:600px;height:300px;border:0"></iframe>
<div id="outer-host"></div>
<div style="position:relative;width:24px;height:24px"><input id="terms" type="checkbox" aria-label="I agree" style="opacity:0;position:absolute;inset:0;width:24px;height:24px;margin:0;z-index:1"><div style="position:absolute;left:3px;top:3px;width:18px;height:18px;border:1px solid #333"></div></div>
<input id="optin" type="checkbox" aria-label="Share my data" style="opacity:0;width:24px;height:24px;margin:0">
<p id="shown"></p>
<div style="height:2400px"></div><label>Late <input id="late"></label>
<script>
  // SmartRecruiters-style field: an input two open shadow roots deep.
  const inner = document.createElement('div')
  document.getElementById('outer-host').attachShadow({ mode: 'open' }).append(inner)
  inner.attachShadow({ mode: 'open' }).innerHTML = '<label>City <input id="deep-city" style="width:220px;height:28px"></label>'
</script>
<script>
  const picker = document.createElement('input'); picker.type = 'file'; picker.id = 'picker'
  document.getElementById('chooser').addEventListener('click', () => picker.click())
  const show = () => { document.getElementById('shown').textContent = [...document.querySelectorAll('input[type=file]'), picker].map(i => i.id + ':' + [...i.files].map(f => f.name + '/' + f.size).join('+')).join(' ') }
  for (const i of [...document.querySelectorAll('input[type=file]'), picker]) i.addEventListener('change', show)
  const city = document.getElementById('city'); const list = document.getElementById('city-list')
  city.addEventListener('input', () => {
    // Like react-select: the list opens on keystrokes, never on a written value.
    list.replaceChildren()
    if (!city.dataset.keyed) return
    for (const [i, name] of ['New York', 'New Haven', 'Toronto'].entries()) {
      if (!name.toLowerCase().startsWith(city.value.toLowerCase())) continue
      const option = document.createElement('div'); option.role = 'option'; option.id = 'city-option-' + i; option.textContent = name
      option.addEventListener('click', () => { document.getElementById('city-value').value = name; city.value = ''; list.replaceChildren() })
      list.append(option)
    }
  })
  city.addEventListener('keydown', () => { city.dataset.keyed = '1' })
</script>`

const POPUP = `<!doctype html><title>Sign in</title><body><p>Choose an account</p>
<button id="account" type="button" onclick="window.opener.document.getElementById('shown').textContent = 'signed in'; window.close()">cv@example.com</button>`

const CONSENT = `<!doctype html><title>Engineer</title><body>
<button id="apply" type="button" style="width:140px;height:44px" onclick="document.getElementById('shown').textContent = 'applying'">Apply Now</button><p id="shown"></p>
<div id="filter" class="onetrust-pc-dark-filter" style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:1"></div>
<div id="banner" style="position:fixed;left:0;right:0;bottom:0;height:120px;background:#fff;z-index:2"><button id="accept" type="button" onclick="document.getElementById('filter').remove(); document.getElementById('banner').remove()">Accept All Cookies</button></div>`

// SmartRecruiters' Country/Region list: each role=option sits in an spl-dropdown-item's shadow root, and its text is
// light DOM slotted in through an spl-tooltip, whose own shadow root draws the truncated label over the whole option.
const SF_DOCS = `<!doctype html><title>My Documents</title><body>
<button id="sfResume" type="button" aria-haspopup="dialog">* Resume Upload a Resume</button>
<button id="sfLetter" type="button">Attach a Cover Letter</button>
<p id="sfShown"></p>
<script>
  // As SAP SuccessFactors' My Documents: the button opens a source dialog whose "Upload from Device" is plain text over
  // a hidden file input; no chooser opens on the button's click.
  document.getElementById('sfResume').addEventListener('click', () => {
    const dialog = document.createElement('div'); dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-label', 'Select a source for your file upload')
    dialog.innerHTML = '<span>Upload from Device</span><input type="file" style="display:none"><button type="button">Upload from Dropbox</button>'
    dialog.querySelector('input').addEventListener('change', e => { document.getElementById('sfShown').textContent = [...e.target.files].map(f => f.name).join(',') })
    document.body.append(dialog)
  })
</script>`

const SPL = `<!doctype html><title>Location</title><body>
<div role="listbox" aria-label="Country/Region" style="width:240px">
<spl-dropdown-item><spl-tooltip>United States</spl-tooltip></spl-dropdown-item>
<spl-dropdown-item><spl-tooltip>Canada</spl-tooltip></spl-dropdown-item>
</div><p id="chosen"></p>
<script>
  customElements.define('spl-tooltip', class extends HTMLElement {
    connectedCallback() {
      if (this.shadowRoot === null) this.attachShadow({ mode: 'open' }).innerHTML = '<div class=" c-spl-truncate c-spl-truncate--multiline " style="display:block"><slot></slot></div>'
    }
  })
  customElements.define('spl-dropdown-item', class extends HTMLElement {
    connectedCallback() {
      if (this.shadowRoot !== null) return
      this.attachShadow({ mode: 'open' }).innerHTML = '<div class=" c-spl-dropdown-item " role="option" aria-selected="false" tabindex="-1" style="display:block"><slot></slot></div>'
      this.shadowRoot.querySelector('[role=option]').addEventListener('click', () => { document.getElementById('chosen').textContent = this.textContent.trim() })
    }
  })
</script>`

const INNER = '<!doctype html><title>Enter your information</title><body><label>Email <input id="inner-email" type="email"></label><label>Password <input id="inner-password" type="password"></label>'

// A Workday prompt: the search box lists matches only after Enter, never on keystrokes.
const STORY = `<!doctype html><title>Story</title><body><nav>Site menu</nav><main>
<article><h1>Brief</h1></article>
<article><h1>Long story</h1><pre>a   b</pre><p>The whole story, told at length.</p></article>
<article style="display: none">A far longer copy of the story that nobody can see on this page</article>
</main><footer>Footer links</footer></body>`

const HOLLOW = '<!doctype html><title>Hollow</title><body><nav>Site menu</nav><main> ok </main><p>The text lives outside main.</p></body>'

const WORKDAY = `<!doctype html><title>My Experience</title><body>
<label for="school">School or University</label><input id="school" role="combobox" aria-controls="school-list" aria-expanded="false" placeholder="Search" style="width:240px;height:28px"><div id="school-list" role="listbox"></div><input id="school-value" type="hidden">
<label for="field">Field of Study</label><input id="field" placeholder="Search" style="width:240px;height:28px"><div id="field-list" role="listbox"></div><p id="field-value"></p>
<div style="position:relative;width:376px;height:40px"><button id="signin" type="submit" aria-hidden="true" tabindex="-2" style="width:376px;height:40px">Sign In</button><div id="filter" role="button" tabindex="0" aria-label="Submit" data-automation-id="click_filter" style="position:absolute;inset:0" onclick="document.getElementById('signed').textContent = 'signed in'"></div></div><p id="signed"></p>
<div><label for="phoneType">Phone Device Type</label><div><button id="phoneType" type="button" aria-haspopup="listbox" style="width:240px;height:28px" onclick="document.getElementById('device-menu').hidden = false">Select One</button><input id="phoneValue" type="text" class="css-77hcv" style="display:none"></div>
<ul id="device-menu" role="listbox" hidden><li role="option" style="width:240px;height:24px" onclick="document.getElementById('phoneValue').value = 'Mobile'; document.getElementById('phoneType').textContent = 'Mobile'">Mobile</li></ul></div>
<script>
  for (const [id, names] of [['school', ['New York University', 'New York Institute of Technology']], ['field', ['Computer Science', 'Computer Engineering']]]) {
    const input = document.getElementById(id); const list = document.getElementById(id + '-list')
    input.addEventListener('input', () => { list.replaceChildren() })
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      list.replaceChildren()
      for (const [i, name] of names.entries()) {
        if (!name.toLowerCase().includes(input.value.toLowerCase())) continue
        const option = document.createElement('div'); option.role = 'option'; option.id = id + '-option-' + i; option.textContent = name
        option.style.cssText = 'width:240px;height:24px'
        option.addEventListener('click', () => { document.getElementById(id + '-value')[id === 'school' ? 'value' : 'textContent'] = name; list.replaceChildren() })
        list.append(option)
      }
    })
  }
</script>`

// An Eightfold-style menu: the list fades in over 600 ms after a keystroke, so its
// options start at opacity 0. The ghost list never becomes visible.
const FADE = `<!doctype html><title>Contact</title><body>
<label for="device">Phone Device Type</label><input id="device" role="combobox" aria-controls="device-list" aria-expanded="false" style="width:240px;height:28px"><div id="device-list" role="listbox" style="opacity:0;transition:opacity 600ms linear"></div><p id="device-value"></p>
<label for="ghost">Ghost</label><input id="ghost" role="combobox" aria-controls="ghost-list" aria-expanded="false" style="width:240px;height:28px"><div id="ghost-list" role="listbox" style="opacity:0"></div><p id="ghost-value"></p>
<script>
  for (const id of ['device', 'ghost']) {
    const input = document.getElementById(id); const list = document.getElementById(id + '-list')
    input.addEventListener('keydown', () => {
      if (list.childElementCount > 0) return
      for (const [i, name] of ['Mobile', 'Home', 'Work'].entries()) {
        const option = document.createElement('div'); option.role = 'option'; option.id = id + '-option-' + i; option.textContent = name
        option.style.cssText = 'width:240px;height:24px'
        option.addEventListener('click', () => { document.getElementById(id + '-value').textContent = name; list.replaceChildren() })
        list.append(option)
      }
      if (id === 'device') requestAnimationFrame(() => requestAnimationFrame(() => { list.style.opacity = '1' }))
    })
  }
</script>`


// Workday's Yes/No question (the real radio hidden over a painted box, the question in a label above the group) and its
// layered "How Did You Hear About Us?" multiselect (a button that opens a popup with a search box that lists on Enter).
const CHOICES = `<!doctype html><title>My Information</title><body>
<div><label id="radio-label4">Have you previously been employed at Example Institute?*</label>
<div><span style="position:relative;display:inline-block;width:24px;height:24px"><input type="radio" id="former-yes" name="former" value="true" style="position:absolute;inset:0;width:24px;height:24px;margin:0;opacity:0"><span style="display:block;width:24px;height:24px;border:1px solid #333"></span></span><label for="former-yes">Yes</label>
<span style="position:relative;display:inline-block;width:24px;height:24px"><input type="radio" id="former-no" name="former" value="false" style="position:absolute;inset:0;width:24px;height:24px;margin:0;opacity:0"><span style="display:block;width:24px;height:24px;border:1px solid #333"></span></span><label for="former-no">No</label></div></div>
<div id="source-field" data-automation-id="multiSelectContainer"><p>How Did You Hear About Us?*</p>
<button id="source" type="button" aria-haspopup="listbox" aria-expanded="false" style="width:240px;height:28px">Select One</button></div>
<div id="popup" hidden><input id="search" data-automation-id="searchBox" placeholder="Search" style="width:240px;height:28px"><div id="options"></div></div>
<script>
  const sources = { 'Company Career Site': [], 'Job Search Website': ['Indeed', 'Glassdoor'], 'Google Jobs': [] }
  const popup = document.getElementById('popup'); const options = document.getElementById('options'); const search = document.getElementById('search')
  const trigger = document.getElementById('source')
  const show = (labels) => {
    options.replaceChildren()
    for (const [i, label] of labels.entries()) {
      const option = document.createElement('div'); option.role = 'option'; option.textContent = label; option.id = 'o' + i
      option.style.cssText = 'width:240px;height:24px'
      option.addEventListener('click', () => {
        if (sources[label] && sources[label].length > 0) { show(sources[label]); return }
        popup.hidden = true; trigger.setAttribute('aria-expanded', 'false')
        document.getElementById('source-field').insertAdjacentHTML('beforeend', '<span data-automation-id="selectedItem">' + label + '</span>')
      })
      options.append(option)
    }
  }
  trigger.addEventListener('click', () => { popup.hidden = false; trigger.setAttribute('aria-expanded', 'true'); search.focus() })
  search.addEventListener('input', () => { options.replaceChildren() })
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') show(Object.entries(sources).flatMap(([label, children]) => [label, ...children]).filter(label => label.toLowerCase().includes(search.value.toLowerCase())))
  })
</script>`

interface App {
  readonly base: string
  readonly browser: HeadlessBrowserSession
  readonly files: string
  close(): Promise<void>
}

const apps: App[] = []
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())) })

async function boot(options: { readonly sensitiveActions?: boolean } = {}): Promise<App> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-forms-live-'))
  const files = join(root, 'uploads')
  const server: Server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    if (request.url === '/choices') {
      response.end(CHOICES)
      return
    }
    if (request.url === '/sfdocs') {
      response.end(SF_DOCS)
      return
    }
    response.end(request.url === '/popup' ? POPUP : request.url === '/inner' ? INNER : request.url === '/consent' ? CONSENT : request.url === '/workday' ? WORKDAY : request.url === '/fade' ? FADE : request.url === '/spl' ? SPL
      : request.url === '/story' ? STORY : request.url === '/hollow' ? HOLLOW : FORM)
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as { port: number }).port
  const ctx = new Context()
  const browser = new HeadlessBrowserSession({
    profileDir: join(root, 'profile'),
    headless: true,
    stealth: true,
    sensitiveActions: options.sensitiveActions ?? true,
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
    uploadDirs: [files],
    maxUploadMB: 25,
  }, ctx.logger, new ActionGuard({ sensitiveActions: options.sensitiveActions ?? true }))
  mkdirSync(files)
  writeFileSync(join(files, 'resume.pdf'), 'resume-bytes')
  writeFileSync(join(files, 'transcript.pdf'), 'transcript')
  const app: App = {
    base: `http://127.0.0.1:${String(port)}`,
    browser,
    files,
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

async function value(app: App, selector: string): Promise<string> {
  const page = await app.browser.page()
  return await page.locator(selector).inputValue()
}

describe.skipIf(!AVAILABLE)('form steps in a real page', () => {
  it('writes a secret into a password input on its own host and refuses a text box or another host', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/signup`)
    expect(await app.browser.pageUrl()).toBe(`${app.base}/signup`)
    await app.browser.fillSecret({ selector: '#password' }, 'S3cret!pass-Word', 'password', '127.0.0.1')
    await app.browser.fillSecret({ selector: '#email' }, 'cv@example.com', 'username', '127.0.0.1')
    expect(await value(app, '#password')).toBe('S3cret!pass-Word')
    expect(await value(app, '#email')).toBe('cv@example.com')
    await expect(app.browser.fillSecret({ selector: '#name' }, 'S3cret!pass-Word', 'password', '127.0.0.1')).rejects.toThrow(SecretFieldError)
    expect(await value(app, '#name')).toBe('')
    await expect(app.browser.fillSecret({ selector: '#confirm' }, 'S3cret!pass-Word', 'password', 'jobs.example.com')).rejects.toThrow(/not jobs\.example\.com/u)
    expect(await value(app, '#confirm')).toBe('')
    await expect(app.browser.fillSecret({ point: { x: 10, y: 10 } }, 'x', 'password', '127.0.0.1')).rejects.toThrow(/never a point/u)
  }, 120_000)

  it('attaches a file to a hidden file input, several to a multiple input, one through a chooser button, and one through a trigger that names the input', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/apply`)
    const resume = join(app.files, 'resume.pdf')
    const transcript = join(app.files, 'transcript.pdf')
    expect(await app.browser.attachFiles({ selector: '#resume' }, [resume])).toMatchObject({ ref: '#resume', inputs: 1 })
    expect(await app.browser.attachFiles({ selector: 'input[type=file]', index: 1 }, [resume, transcript])).toMatchObject({ inputs: 4 })
    const viaChooser = await app.browser.attachFiles({ trigger: { selector: '#chooser' } }, [transcript])
    expect(viaChooser.target?.name).toBe('Attach transcript')
    // SAP SuccessFactors labels its transparent file input "Upload from Device", so the trigger names the input itself.
    expect(await app.browser.attachFiles({ trigger: { selector: 'role=button[name="Upload from Device"]' } }, [resume])).toMatchObject({ inputs: 1 })
    // CNH's SuccessFactors form lays an unnamed transparent file input over its upload button; the input takes the files.
    await expect(app.browser.attachFiles({ trigger: { selector: '#cnhUpload' } }, [resume, transcript])).rejects.toThrow(/covered by a file input that takes one file/u)
    expect(await app.browser.attachFiles({ trigger: { selector: '#cnhUpload' } }, [resume])).toMatchObject({ ref: '#cnhUpload', inputs: 1 })
    const page = await app.browser.page()
    expect(await page.locator('#shown').textContent())
      .toBe('resume:resume.pdf/12 many:resume.pdf/12+transcript.pdf/10 sf:resume.pdf/12 289:_file:resume.pdf/12 picker:transcript.pdf/10')
    await expect(app.browser.attachFiles({ selector: '#email' }, [resume])).rejects.toThrow(/matches no input\[type=file\]/u)
    await expect(app.browser.attachFiles({ selector: '#resume' }, [resume, transcript])).rejects.toThrow(/takes one file/u)
  }, 120_000)

  it('attaches through a SuccessFactors upload button that opens a source dialog instead of a chooser', async () => {
    // Live Armstrong and Celestica SuccessFactors My Documents, 2026-12-09: the résumé trigger waited 10 s for a chooser
    // that never opened, while the dialog it opened held the one file input.
    const app = await boot()
    await app.browser.open(`${app.base}/sfdocs`)
    const resume = join(app.files, 'resume.pdf')
    expect(await app.browser.attachFiles({ trigger: { selector: '#sfResume' } }, [resume])).toMatchObject({ ref: '#sfResume', inputs: 1 })
    expect(await (await app.browser.page()).locator('#sfShown').textContent()).toBe('resume.pdf')
    await expect(app.browser.attachFiles({ trigger: { selector: '#sfLetter' } }, [resume])).rejects.toThrow(/#sfLetter opened no file chooser and added no single file input/u)
  }, 120_000)

  it('turns a sign-in popup into the active tab, acts in it, and returns to the opener when it closes', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/apply`)
    const opened = await app.browser.click({ selector: '#google' })
    expect(opened.popups).toHaveLength(1)
    const popup = opened.popups![0]!
    expect(popup.opener).toBe('t1')
    expect(app.browser.tabsState().find(tab => tab.active)?.id).toBe(popup.tab)
    await expect.poll(async () => await app.browser.pageUrl(popup.tab)).toBe(`${app.base}/popup`)
    await app.browser.click({ selector: '#account' }, popup.tab)
    await expect.poll(() => app.browser.tabsState().map(tab => [tab.id, tab.active])).toEqual([['t1', true]])
    const page = await app.browser.page()
    expect(await page.locator('#shown').textContent()).toBe('signed in')
  }, 120_000)

  it('clicks the same-name overlay that covers a hidden button, and still refuses a covered decoy', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/apply`)
    const page = await app.browser.page()
    const outcome = await app.browser.click({ selector: "button:has-text('Reset Password')" })
    expect(outcome.target).toMatchObject({ index: 1, name: 'Reset Password' })
    expect(await page.locator('#shown').textContent()).toBe('reset sent')
    await expect(app.browser.click({ selector: '#decoy' })).rejects.toThrow(/scored 0\.00/u)
    expect(await page.locator('#shown').textContent()).toBe('reset sent')
  }, 120_000)

  it('chooses a native select option by its text, types into a caret-wide combobox, and refuses a caret-wide plain input', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/apply`)
    const chosen = await app.browser.fill({ selector: '#auth' }, 'yes, i am authorized')
    expect(chosen.selected).toBe('Yes, I am authorized')
    expect(await value(app, '#auth')).toBe('yes')
    await app.browser.fill({ selector: '#auth' }, 'no')
    expect(await value(app, '#auth')).toBe('no')
    await expect(app.browser.fill({ selector: '#auth' }, 'Maybe')).rejects
      .toThrow('Option "Maybe" not found in #auth. Available options: "Yes, I am authorized" (value: "yes"), "No". Type one of them.')
    const typed = await app.browser.fill({ selector: '#country' }, 'United States')
    expect(typed.target?.score).toBeGreaterThan(0.2)
    expect(await value(app, '#country')).toBe('United States')
    await expect(app.browser.fill({ selector: '#trap' }, 'x')).rejects.toThrow(/area/u)
  }, 120_000)

  it('types into a field nested two open shadow roots deep', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/apply`)
    const typed = await app.browser.fill({ selector: '#deep-city' }, 'Brooklyn')
    expect(typed.target?.score).toBeGreaterThan(0.8)
    const page = await app.browser.page()
    expect(await page.locator('#deep-city').inputValue()).toBe('Brooklyn')
  }, 120_000)

  it('clicks a dropdown option whose text is slotted into it through a nested shadow root, as SmartRecruiters draws one', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/spl`)
    const outcome = await app.browser.click({ selector: 'role=option[name="United States"]' })
    expect(outcome.target?.score).toBeGreaterThan(0.8)
    const page = await app.browser.page()
    expect(await page.locator('#chosen').textContent()).toBe('United States')
  }, 120_000)

  it('types into a searchable dropdown with keystrokes and clicks the one option the text names', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/apply`)
    const page = await app.browser.page()
    const picked = await app.browser.fill({ selector: '#city' }, 'toronto')
    expect(picked.selected).toBe('Toronto')
    expect(await page.locator('#city-value').inputValue()).toBe('Toronto')
    const ambiguous = await app.browser.fill({ selector: '#city' }, 'New')
    expect(ambiguous.selected).toBeUndefined()
    expect(await value(app, '#city')).toBe('New')
    expect(await page.locator('#city-list [role=option]').count()).toBe(2)
    await app.browser.click({ selector: "#city-list [role=option]:has-text('New Haven')" })
    expect(await page.locator('#city-value').inputValue()).toBe('New Haven')
  }, 120_000)

  it('presses Enter for a search box that lists its matches only on Enter, as a Workday prompt does', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/workday`)
    const page = await app.browser.page()
    const silent = await app.browser.fill({ selector: '#school' }, 'New York University')
    expect(silent.selected).toBeUndefined()
    expect(await page.locator('#school-list [role=option]').count()).toBe(0)
    const picked = await app.browser.fill({ selector: '#school' }, 'New York University', undefined, { enter: true })
    expect(picked.selected).toBe('New York University')
    expect(await page.locator('#school-value').inputValue()).toBe('New York University')
    await app.browser.fill({ selector: '#field' }, 'Computer Science', undefined, { enter: true })
    expect(await page.locator('#field-list [role=option]').count()).toBe(1)
    await app.browser.click({ selector: '#field-option-0' })
    expect(await page.locator('#field-value').textContent()).toBe('Computer Science')
  }, 120_000)

  it('opens a Workday choice button by its label, not the hidden input that holds the choice', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/workday`)
    const page = await app.browser.page()
    const opened = await app.browser.click({ selector: 'field=Phone Device Type' })
    expect(opened.target?.score).toBeGreaterThan(0.2)
    await app.browser.click({ selector: "#device-menu [role=option]:has-text('Mobile')" })
    expect(await page.locator('#phoneValue').inputValue()).toBe('Mobile')
  }, 120_000)

  it('answers a Workday Yes/No question by its question and answer, and refuses the question alone', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/choices`)
    const page = await app.browser.page()
    const set = await app.browser.fill({ selector: 'field=Have you previously been employed at Example Institute? No' }, 'true')
    expect(set.checked).toBe(true)
    expect(await page.locator('#former-no').isChecked()).toBe(true)
    expect(await page.locator('#former-yes').isChecked()).toBe(false)
    const yes = await app.browser.fill({ selector: 'field=previously been employed at Example Institute? Yes' }, 'true')
    expect(yes.checked).toBe(true)
    expect(await page.locator('#former-yes').isChecked()).toBe(true)
  }, 120_000)

  it('opens a Workday source picker, searches it and chooses the option, one level at a time', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/choices`)
    const page = await app.browser.page()
    await expect(app.browser.fill({ selector: '#source' }, 'Radio')).rejects.toThrow(/not found in #source.*Company Career Site/u)
    await expect(app.browser.fill({ selector: '#source' }, 'Job Search')).rejects.toThrow(/opens a deeper list.*"Indeed", "Glassdoor"/u)
    const picked = await app.browser.fill({ selector: '#source' }, 'Indeed')
    expect(picked.selected).toBe('Indeed')
    expect(await page.locator('[data-automation-id=selectedItem]').textContent()).toBe('Indeed')
  }, 120_000)

  it('waits for a fading-in option list before choosing, and still refuses an option that never shows', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/fade`)
    const page = await app.browser.page()
    const picked = await app.browser.fill({ selector: '#device' }, 'Mobile')
    expect(picked.selected).toBe('Mobile')
    expect(await page.locator('#device-value').textContent()).toBe('Mobile')
    await expect(app.browser.fill({ selector: '#ghost' }, 'Mobile')).rejects.toThrow(/opacity/u)
    expect(await page.locator('#ghost-value').textContent()).toBe('')
  }, 120_000)

  it('signs in through the "Submit" overlay Workday draws over its hidden Sign In button', async () => {
    const guarded = await boot()
    await guarded.browser.open(`${guarded.base}/workday`)
    await expect(guarded.browser.click({ selector: 'button[type=submit]' })).rejects.toThrow('the target "Submit" matches the sensitive action "submit"')
    // DSH's unattended profile runs with sensitiveActions off; the overlay then takes the click.
    const app = await boot({ sensitiveActions: false })
    await app.browser.open(`${app.base}/workday`)
    const page = await app.browser.page()
    const outcome = await app.browser.click({ selector: 'button[type=submit]' })
    expect(outcome.target).toMatchObject({ index: 1, name: 'Submit' })
    expect(await page.locator('#signed').textContent()).toBe('signed in')
  }, 120_000)

  it('checks a styled checkbox through the box painted under it and refuses one nobody can see', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/apply`)
    const page = await app.browser.page()
    const checked = await app.browser.click({ selector: '#terms' })
    expect(checked.target?.score).toBeGreaterThan(0.2)
    expect(await page.locator('#terms').isChecked()).toBe(true)
    await expect(app.browser.click({ selector: '#optin' })).rejects.toThrow(/opacity/u)
    expect(await page.locator('#optin').isChecked()).toBe(false)
  }, 120_000)

  it('sets checkboxes and radios by "true" and "false", through a label, an ARIA switch, and a ref, as Claude in Chrome\'s form_input', async () => {
    const app = await boot()
    await app.browser.open(`data:text/html,${encodeURIComponent([
      '<!doctype html><body>',
      '<label><input id="news" type="checkbox"> Newsletter</label>',
      '<label id="sms-label" for="sms">Text me</label><input id="sms" type="checkbox">',
      '<input id="locked" type="checkbox" disabled aria-label="Locked"><input id="closed" type="radio" name="plan" disabled aria-label="Closed plan">',
      '<input id="mixed" type="checkbox" aria-label="Some of them">',
      '<input id="stuck" type="checkbox" aria-label="Stuck" onclick="event.preventDefault()">',
      '<label><input type="radio" name="size" id="small"> Small</label><label><input type="radio" name="size" id="large"> Large</label>',
      '<div id="dark" role="switch" aria-checked="false" tabindex="0" style="width:120px;height:24px"',
      ' onclick="this.setAttribute(\'aria-checked\', String(this.getAttribute(\'aria-checked\') !== \'true\'))">Dark mode</div>',
      '<input id="name" aria-label="Name">',
      '<input class="pair" type="checkbox" aria-label="First"><input class="pair" type="checkbox" aria-label="Second">',
      '<script>document.getElementById("mixed").indeterminate = true</script>',
    ].join(''))}`)
    const page = await app.browser.page()
    expect(await app.browser.fill({ selector: '#news' }, 'true')).toMatchObject({ checked: true, previous: 'unchecked' })
    expect(await app.browser.fill({ selector: '#news' }, ' TRUE ')).toEqual({ url: page.url(), checked: true, previous: 'checked' })
    expect(await app.browser.fill({ selector: '#news' }, 'false')).toMatchObject({ checked: false, previous: 'checked' })
    expect(await page.locator('#news').isChecked()).toBe(false)
    expect(await app.browser.fill({ selector: '#sms-label' }, 'true')).toMatchObject({ checked: true })
    expect(await page.locator('#sms').isChecked()).toBe(true)
    const tree = await app.browser.elementTree({ filter: 'interactive' })
    const ref = /checkbox "Text me" \[(ref_\d+)\]/u.exec(tree.text)?.[1] ?? 'missing'
    expect(await app.browser.fill({ axId: ref }, 'false')).toMatchObject({ checked: false, previous: 'checked' })
    expect(await page.locator('#sms').isChecked()).toBe(false)
    await expect(app.browser.fill({ selector: '#locked' }, 'true')).rejects.toThrow('the checkbox #locked is disabled, so it can\'t be changed')
    await expect(app.browser.fill({ selector: '#closed' }, 'true')).rejects.toThrow('the radio button #closed is disabled, so it can\'t be changed')
    await expect(app.browser.fill({ selector: '#mixed' }, 'false')).rejects
      .toThrow('the checkbox #mixed is shown as mixed, and a click would make it checked; to make it unchecked, type true first, then false')
    expect(await app.browser.fill({ selector: '#mixed' }, 'true')).toMatchObject({ checked: true, previous: 'mixed' })
    await expect(app.browser.fill({ selector: '#stuck' }, 'true')).rejects.toThrow(/^after the click, #stuck is unchecked, not checked;/u)
    expect(await app.browser.fill({ selector: '#small' }, 'true')).toMatchObject({ checked: true, previous: 'not selected' })
    await expect(app.browser.fill({ selector: '#small' }, 'false')).rejects.toThrow(/#small is a selected radio button; clear it by typing true/u)
    expect(await app.browser.fill({ selector: '#large' }, 'false')).toEqual({ url: page.url(), checked: false, previous: 'not selected' })
    expect(await app.browser.fill({ selector: '#dark' }, 'true')).toMatchObject({ checked: true, previous: 'unchecked' })
    expect(await page.locator('#dark').getAttribute('aria-checked')).toBe('true')
    expect(await app.browser.fill({ selector: '#name' }, 'true')).not.toHaveProperty('checked')
    expect(await value(app, '#name')).toBe('true')
    await expect(app.browser.fill({ selector: '.pair' }, 'true')).rejects.toThrow()
    await expect(app.browser.fill({ axId: 'ref_999' }, 'true')).rejects.toThrow(/ref_999/u)
    expect(await page.locator('.pair').evaluateAll(boxes => boxes.map(box => (box as HTMLInputElement).checked))).toEqual([false, false])
  }, 120_000)

  it('goes back and forward through a tab\'s history, guarding the page it lands on like an open', async () => {
    const app = await boot()
    const other = app.base.replace('127.0.0.1', 'localhost')
    const first = await app.browser.open(`${app.base}/a`)
    await app.browser.open(`${app.base}/b`, false, false, first.tab)
    expect(await app.browser.history('back', false, first.tab)).toEqual({ url: `${app.base}/a`, title: 'signup', tab: first.tab })
    expect(await app.browser.history('forward')).toMatchObject({ url: `${app.base}/b` })
    await expect(app.browser.history('forward')).rejects.toThrow('the tab has no page to go forward to')
    await app.browser.open(`${other}/c`, false, true)
    const refused = await app.browser.history('back').then(() => undefined, (error: unknown) => error)
    expect(refused).toBeInstanceOf(ActionRefusedError)
    expect(refused instanceof ActionRefusedError ? refused.blocked.rule : undefined).toBe('origin')
    expect((await app.browser.page()).url()).toBe(`${other}/c`)
    expect(await app.browser.history('back', true)).toMatchObject({ url: `${app.base}/b` })
  }, 120_000)

  it('reports a checkbox that stops being one after the click', async () => {
    const app = await boot()
    await app.browser.open(`data:text/html,${encodeURIComponent(
      '<!doctype html><body><input id="flip" type="checkbox" aria-label="Flip" onclick="event.preventDefault(); this.type = \'text\'">',
    )}`)
    await expect(app.browser.fill({ selector: '#flip' }, 'true')).rejects.toThrow('the checkbox stopped being a checkbox after the click; read the page before trying again')
  }, 120_000)

  it('measures a field below the fold where it scrolls to, under smooth scrolling', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/apply`)
    const typed = await app.browser.fill({ selector: '#late' }, 'below the fold')
    expect(typed.target?.score).toBeGreaterThan(0.8)
    expect(await value(app, '#late')).toBe('below the fold')
  }, 120_000)

  it('names the cookie banner that covers a button, and clicks the button once the banner is closed', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/consent`)
    const refused = await app.browser.click({ selector: '#apply' }).then(() => undefined, (error: unknown) => error)
    expect(refused).toBeInstanceOf(ActionRefusedError)
    const blocked = (refused as ActionRefusedError).blocked
    expect(blocked.failing).toContain('occlusion')
    expect(blocked.coveredBy?.content).toContain('div#filter .onetrust-pc-dark-filter')
    expect(blocked.hint).toContain('cookie banner')
    await app.browser.click({ selector: '#accept' })
    await app.browser.click({ selector: '#apply' })
    const page = await app.browser.page()
    expect(await page.locator('#shown').textContent()).toBe('applying')
  }, 120_000)

  it('reads, types and writes a credential into a form inside an embedded page', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/apply`)
    await expect.poll(async () => (await app.browser.read({})).text).toContain(`[frame ${app.base}/inner]`)
    const typed = await app.browser.fill({ selector: '#inner-email' }, 'cv@example.com')
    expect(typed.target?.score).toBeGreaterThan(0.8)
    expect(await app.browser.fieldUrl({ selector: '#inner-password' })).toBe(`${app.base}/inner`)
    await app.browser.fillSecret({ selector: '#inner-password' }, 'S3cret!pass-Word', 'password', '127.0.0.1')
    const frame = (await app.browser.page()).frames().find(candidate => candidate.url().endsWith('/inner'))
    expect(await frame?.locator('#inner-email').inputValue()).toBe('cv@example.com')
    expect(await frame?.locator('#inner-password').inputValue()).toBe('S3cret!pass-Word')
    await expect(app.browser.fill({ selector: '#nowhere' }, 'x')).rejects.toThrow(/no element matches #nowhere/u)
  }, 120_000)

  it('types a field named by its words into the embedded form before the page\'s own field of that name', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/apply`)
    await expect.poll(async () => (await app.browser.read({})).text).toContain(`[frame ${app.base}/inner]`)
    await app.browser.fill({ selector: 'field=Email' }, 'cv@example.com')
    const page = await app.browser.page()
    const frame = page.frames().find(candidate => candidate.url().endsWith('/inner'))
    expect(await frame?.locator('#inner-email').inputValue()).toBe('cv@example.com')
    expect(await page.locator('#email').inputValue()).toBe('')
    // A CSS selector still names the page's own field first.
    await app.browser.fill({ selector: 'input[type=email]' }, 'page@example.com')
    expect(await page.locator('#email').inputValue()).toBe('page@example.com')
  }, 120_000)

  it('reads the longest article a person sees as the main content, the whole body by selector, and the body when the main content is nearly empty', async () => {
    const app = await boot()
    const { tab } = await app.browser.open(`${app.base}/story`)
    const main = await app.browser.read({})
    expect(main.text).toBe('Long story\na b\n\nThe whole story, told at length.')
    expect(main.header).toBe(`text of article (the longest of 2) in ${tab} (${app.base}/story): page 1 of 1, characters 1-48 of 48`)
    const body = await app.browser.read({ selector: 'body' })
    expect(body.text).toContain('Site menu')
    expect(body.text).toContain('a   b')
    await app.browser.open(`${app.base}/hollow`)
    const hollow = await app.browser.read({})
    expect(hollow.header.startsWith(`text of ${tab} (`)).toBe(true)
    expect(hollow.text).toBe('Site menu\nok\n\nThe text lives outside main.')
  }, 120_000)

  it('lists an embedded form page in a whole-page read', async () => {
    const app = await boot()
    await app.browser.open(`${app.base}/apply`)
    await expect.poll(async () => (await app.browser.read({})).frames?.map(frame => frame.url)).toEqual([`${app.base}/inner`])
    const [frame] = (await app.browser.read({})).frames ?? []
    expect(frame).toMatchObject({ width: 600, height: 300 })
  }, 120_000)
})
