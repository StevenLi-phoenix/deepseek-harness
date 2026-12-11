import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { chromium } from 'playwright-core'
import { describe, expect, it, vi } from 'vitest'
import { Config, type JobApplyConfig } from '../src/config.ts'
import type { CredentialVault } from '../src/credentials.ts'
import { ActionGuard, type SecurityEvent } from '../src/guard.ts'
import { deniedJobUrl } from '../src/job-apply-network.ts'
import { JobApplyUploads, mountJobApplyBrowser, type JobBridgeRecording } from '../src/job-apply.ts'
import type { AuditLog, AuditNote } from '../src/audit.ts'
import type { SessionGifs } from '../src/session-gifs.ts'
import { BrowserSettings } from '../src/settings.ts'
import { HeadlessBrowserSession, JOB_TAB_IDLE_MS } from '../src/session.ts'
import { MAX_TABS } from '../src/tabs.ts'
import { TakeoverState } from '../src/takeover.ts'
import { registerBrowserTools, type ToolDeps } from '../src/tools.ts'
import { MAX_UPLOAD_FILES } from '../src/uploads.ts'
import type { ElementFacts } from '../src/visibility.ts'

vi.mock('../src/tools.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tools.ts')>()
  return { ...actual, registerBrowserTools: vi.fn(actual.registerBrowserTools) }
})

const deny = [
  'https://mail.google.com/', 'https://inbox.google.com/', 'https://drive.google.com/', 'https://docs.google.com/',
  'https://photos.google.com/', 'https://contacts.google.com/', 'https://myaccount.google.com/', 'https://takeout.google.com/',
  'https://passwords.google.com/', 'https://www.gmail.com/', 'https://github.com/', 'https://api.github.com/',
  'https://nyu.edu/', 'https://brightspace.nyu.edu/', 'https://outlook.live.com/', 'https://outlook.office.com/',
  'https://account.microsoft.com/', 'https://appleid.apple.com/', 'https://icloud.com/', 'https://claude.ai/',
  'https://chatgpt.com/', 'https://api.lishuyu.app/', 'https://mcp.lishuyu.app/', 'http://foo.ts.net/', 'https://paypal.com/',
  'https://chase.com/', 'http://localhost/', 'http://127.1/', 'https://192.168.0.1/', 'http://169.254.169.254/',
  'http://[::1]/', 'https://machine.local/', 'file:///tmp/nonpublic', 'chrome://settings/', 'devtools://devtools/', 'data:text/html,test',
  'view-source:https://jobs.example.com/', 'javascript:void(0)', 'https://MAIL.GOOGLE.COM./mail?ignored=value',
]

it.each(deny)('refuses direct job navigation to %s', (url) => { expect(deniedJobUrl(url)).toBe(true) })
it.each(['https://careers.unknown-employer.example/', 'https://shibboleth.nyu.edu/', 'https://accounts.google.com/', 'http://new-ats.example.test/'])('allows an ordinary employer or login at %s', (url) => {
  expect(deniedJobUrl(url)).toBe(false)
})

it('maps the approved PDF sources to their employer-facing names and refuses other files', async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-job-upload-'))
  try {
    const pdf = Buffer.from('%PDF-1.7 synthetic')
    const approved = join(root, 'private', 'resume-small.pdf')
    const cover = join(root, 'cover_letters')
    mkdirSync(join(root, 'private'))
    mkdirSync(cover)
    writeFileSync(approved, pdf)
    writeFileSync(join(root, 'private', 'transcript-source.pdf'), pdf)
    writeFileSync(join(root, 'private', 'resume-compact.pdf'), pdf)
    writeFileSync(join(cover, 'letter.pdf'), pdf)
    writeFileSync(join(cover, 'letter.docx'), Buffer.from([80, 75, 3, 4, 0]))
    writeFileSync(join(cover, 'not-a-pdf.pdf'), 'not a PDF')
    symlinkSync(approved, join(cover, 'symlink.pdf'))
    linkSync(join(cover, 'letter.pdf'), join(cover, 'hardlink.pdf'))
    const uploads = new JobApplyUploads({ coverLetterRoot: root, uploadFiles: {
      'Resume.pdf': 'private/resume-small.pdf', 'Transcript.pdf': 'private/transcript-source.pdf', 'Resume_488KB.pdf': 'private/resume-compact.pdf',
    } }, 1, new Context().logger)
    const names = ['Resume.pdf', 'Transcript.pdf', 'Resume_488KB.pdf', 'cover_letters/letter.docx']
    expect((await uploads.resolve(names)).map(file => file.payload?.name)).toEqual(['Resume.pdf', 'Transcript.pdf', 'Resume_488KB.pdf', 'letter.docx'])
    const [resume] = await uploads.resolve(['Resume.pdf'])
    expect(resume).toMatchObject({ path: approved, name: 'Resume.pdf', payload: { name: 'Resume.pdf', buffer: pdf } })
    for (const path of ['~/.ssh/id_rsa', approved, 'resume-small.pdf', 'private/resume-small.pdf', 'cover_letters/../Resume.pdf',
      'cover_letters/hardlink.pdf', 'cover_letters/symlink.pdf', 'cover_letters/not-a-pdf.pdf', 'cover_letters/letter.md']) {
      await expect(uploads.resolve([path])).rejects.toThrow()
    }
  } finally { rmSync(root, { force: true, recursive: true }) }
})

it.skipIf(!existsSync(chromium.executablePath()))('closes a denied popup without exposing it, rejects redirects, and fences other Sessions’ tabs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-job-browser-'))
  const warnings: string[] = []
  let deniedRequests = 0
  let base = ''
  let privatePage = ''
  const server = createServer((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { Location: privatePage }); res.end(); return }
    res.setHeader('Content-Type', 'text/html')
    if (req.url === '/private') { deniedRequests++; res.end('<title>synthetic private subject</title>synthetic private mail'); return }
    res.end(`<title>Unlisted employer</title><button id="popup" onclick="window.open('${privatePage}')">Open a window</button>
      <label>Search schools<input id="search" onkeydown="if(event.key==='Enter') output.textContent='Search '+this.value"></label>
      <a href="https://www.employer.example/about">About the employer</a><a href="mailto:jobs@employer.example">Mail</a>
      <a id="section" href="javascript:void(0)" onclick="output.textContent='Section'">Application Questions</a>
      <form id="contact" action="javascript:void(0)" onsubmit="output.textContent='Saved'; return false"><button id="save">Save</button></form>
      <button id="safe" onclick="output.textContent='Allowed'">Review and Submit</button>
      <button id="pay" aria-label="Pay $25 application fee" onclick="output.textContent='Unexpected'">$<span id="icon">!</span></button>
      <label>Password<input id="password" type="password"></label><output id="output"></output>
      <div style="height:2200px"></div>`)

  })
  let browser: HeadlessBrowserSession | undefined
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const bound = server.address()
    if (bound === null || typeof bound === 'string') throw new Error('test server did not bind')
    base = `http://jobs.example.test:${bound.port}`
    privatePage = `http://mail.google.com:${bound.port}/private`
    browser = new HeadlessBrowserSession(Config({ profileDir: join(root, 'profile'), downloadDir: join(root, 'downloads'), stealth: false } as Config), {
      debug: () => {}, info: () => {}, warn: (format, ...args: unknown[]) => { warnings.push([format, ...args].map(String).join(' ')) },
    }, new ActionGuard(), {
      launch: async (profile, options) => await chromium.launchPersistentContext(profile, { ...options,
        args: ['--host-resolver-rules=MAP *.example.test 127.0.0.1,MAP mail.google.com 127.0.0.1', '--no-proxy-server', '--use-mock-keychain', '--password-store=basic'],
      }),
      probe: { listProcesses: async () => [] },
    })
    const active = browser
    const guard = () => new ActionGuard({ sensitivePolicy: 'job-apply' })
    const job = <T>(operation: () => Promise<T>) => active.runJob('worker', guard(), operation)
    await expect(job(async () => await active.open(privatePage, true))).rejects.toThrow('navigation_refused: mail.google.com')
    await expect(job(async () => await active.open(`${base}/redirect`, true))).rejects.toThrow('navigation_refused: mail.google.com')
    expect(deniedRequests).toBe(0)
    const opened = await job(async () => await active.open(base, true))
    expect(opened.title).toBe('Unlisted employer')
    expect(await active.currentJobHost('worker')).toBe('jobs.example.test')
    expect(await active.currentJobHost('other')).toBeNull()
    expect(await active.currentJobLinkHosts('worker')).toEqual(['www.employer.example'])
    expect(await active.currentJobLinkHosts('other')).toEqual([])
    await expect(active.runJob('other', new ActionGuard(), async () => await active.read({}, opened.tab))).rejects.toThrow('not owned')
    warnings.length = 0
    const outcome = await job(async () => await active.click({ selector: '#popup' }, opened.tab))
    await vi.waitFor(() => { expect(warnings.join('\n')).toContain('navigation_refused: mail.google.com') })
    expect(outcome.popups).toBeUndefined()
    expect(await job(async () => await active.listTabs())).toEqual([expect.objectContaining({ id: opened.tab, title: 'Unlisted employer' })])
    const context = await active.ensure()
    await vi.waitFor(() => { expect(context.pages().some(page => page.url().includes('/private'))).toBe(false) })
    expect((await job(async () => await active.read({}, opened.tab))).text).not.toContain('synthetic private mail')
    const page = await active.page(opened.tab)
    const point = async (selector: string) => {
      const box = await page.locator(selector).boundingBox()
      if (box === null) throw new Error('fixture element did not render')
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    await job(async () => await active.click({ selector: '#section' }, opened.tab))
    expect(await page.locator('#output').textContent()).toBe('Section')
    // AAIM's contact modal saves through a form whose action is javascript:, as a javascript: link runs page script.
    await job(async () => await active.click({ point: await point('#save') }, opened.tab))
    expect(await page.locator('#output').textContent()).toBe('Saved')
    await page.locator('#output').evaluate((output) => { output.textContent = '' })
    await job(async () => await active.click({ selector: '#save' }, opened.tab))
    expect(await page.locator('#output').textContent()).toBe('Saved')
    const search = await point('#search')
    await job(async () => await active.fill({ point: search }, 'Example', opened.tab, { enter: true }))
    expect(await page.locator('#output').textContent()).toBe('Search Example')
    await job(async () => await active.fill({ selector: '#search' }, 'Named', opened.tab, { enter: true }))
    expect(await page.locator('#output').textContent()).toBe('Search Named')
    const permitted = await point('#safe')
    await job(async () => await active.click({ point: permitted }, opened.tab))
    expect(await page.locator('#output').textContent()).toBe('Allowed')
    const money = await point('#icon')
    await expect(job(async () => await active.click({ point: money }, opened.tab))).rejects.toThrow(/sensitive/i)
    expect(await page.locator('#output').textContent()).toBe('Allowed')
    await expect(active.runJob('other', guard(), async () => await active.click({ point: permitted }, opened.tab))).rejects.toThrow('not owned')
    await job(async () => await active.scroll({ deltaY: 250, ...permitted }, opened.tab))
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
    const snapshot = await job(async () => await active.snapshot(opened.tab))
    expect(active.jobSnapshot('worker', snapshot.path)?.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    expect(active.jobSnapshot('other', snapshot.path)).toBeUndefined()
    expect(active.jobSnapshot('worker', '/tmp/other.png')).toBeUndefined()
    const form = { selector: '#password' }
    await job(async () => await active.fillSecret(form, 'fixture-password', 'password', 'jobs.example.test', opened.tab))
    expect(await page.locator('#password').inputValue()).toBe('fixture-password')
    const wrongSite = await job(async () => await active.open(base.replace('jobs.', 'other.'), true))
    await expect(job(async () => await active.fillSecret(form, 'fixture-password', 'password', 'jobs.example.test', wrongSite.tab)))
      .rejects.toThrow(/only written on its own host/)
    expect(await (await active.page(wrongSite.tab)).locator('#password').inputValue()).toBe('')
  } finally {
    await browser?.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    rmSync(root, { force: true, recursive: true })
  }
}, 120_000)

const CAP_EVICTION_LOG = 'headless-browser: evicted tab %s idleMs=%d owner=%s reason=%s'

// Owner rule (2026-12-01): never close a working Session’s tab.
it.skipIf(!existsSync(chromium.executablePath()))('refuses a full strip of working owners, then lets a normal open evict an idle job Session’s least recently touched tab', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-job-tabs-'))
  const info = vi.fn<(format: string, ...args: unknown[]) => void>()
  const running = new Set(['owner', 'busy', 'idle'])
  let clock = 1_000_000
  const server = createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(`<title>Posting ${req.url}</title>`) })
  let browser: HeadlessBrowserSession | undefined
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const bound = server.address()
    if (bound === null || typeof bound === 'string') throw new Error('test server did not bind')
    const base = `http://jobs.example.test:${bound.port}`
    browser = new HeadlessBrowserSession(Config({ profileDir: join(root, 'profile'), downloadDir: join(root, 'downloads'), stealth: false } as Config), {
      debug: () => {}, info, warn: () => {},
    }, new ActionGuard(), {
      launch: async (profile, options) => await chromium.launchPersistentContext(profile, { ...options,
        args: ['--host-resolver-rules=MAP *.example.test 127.0.0.1', '--no-proxy-server', '--use-mock-keychain', '--password-store=basic'],
      }),
      probe: { listProcesses: async () => [] },
      now: () => clock,
      isSessionRunning: session => running.has(session),
    })
    const active = browser
    const as = <T>(session: string, operation: () => Promise<T>) => active.runJob(session, new ActionGuard({ sensitivePolicy: 'job-apply' }), operation)
    const ownerTabs: string[] = [(await active.open(`${base}/owner-boot`, false, false, undefined, 'owner')).tab]
    for (let n = 0; active.tabs().state().length < MAX_TABS; n++) {
      ownerTabs.push((await active.open(`${base}/owner-${n}`, true, false, undefined, 'owner')).tab)
    }
    expect(ownerTabs.map(tab => active.tabs().owner(tab))).toEqual(Array.from({ length: MAX_TABS }, () => 'owner'))
    await expect(as('busy', async () => await active.open(`${base}/busy`, true))).rejects.toThrow(/at most 8 tabs/u)
    await active.closeTab(ownerTabs.pop())
    await active.closeTab(ownerTabs.pop())
    const first = await as('idle', async () => await active.open(`${base}/idle-1`, true))
    clock += 1_000
    const second = await as('idle', async () => await active.open(`${base}/idle-2`, true))
    clock += 1_000
    await as('idle', async () => await active.read({}, first.tab))
    expect(active.tabs().state()).toHaveLength(MAX_TABS)
    running.delete('idle')
    clock += 1_000
    const busy = await active.open(`${base}/busy`, true, false, undefined, 'busy')
    expect(busy.title).toBe('Posting /busy')
    const left = active.tabs().state().map(tab => tab.id)
    expect(left).toHaveLength(MAX_TABS)
    expect(left).not.toContain(second.tab)
    expect(left).toContain(first.tab)
    for (const tab of ownerTabs) expect(left).toContain(tab)
    expect(info).toHaveBeenCalledWith(CAP_EVICTION_LOG, second.tab, expect.any(Number), 'idle', 'cap')
  } finally {
    await browser?.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    rmSync(root, { force: true, recursive: true })
  }
}, 120_000)

it.skipIf(!existsSync(chromium.executablePath()))('evicts enough idle job tabs to fit the cap after a popup burst without closing a working Session’s tab', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-job-tabs-'))
  const info = vi.fn<(format: string, ...args: unknown[]) => void>()
  const running = new Set(['owner', 'finder', 'apply'])
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    // The search page opens three employer pages at once, as LinkedIn's "Apply on company website" does one at a time.
    res.end(req.url === '/search'
      ? '<title>Search</title><script>for (const n of [1, 2, 3]) window.open("/employer-" + n)</script>'
      : `<title>Posting ${req.url}</title>`)
  })
  let browser: HeadlessBrowserSession | undefined
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const bound = server.address()
    if (bound === null || typeof bound === 'string') throw new Error('test server did not bind')
    const base = `http://jobs.example.test:${bound.port}`
    browser = new HeadlessBrowserSession(Config({ profileDir: join(root, 'profile'), downloadDir: join(root, 'downloads'), stealth: false, maxTabs: 2 } as Config), {
      debug: () => {}, info, warn: () => {},
    }, new ActionGuard(), {
      launch: async (profile, options) => await chromium.launchPersistentContext(profile, { ...options,
        args: ['--host-resolver-rules=MAP *.example.test 127.0.0.1', '--no-proxy-server', '--use-mock-keychain', '--password-store=basic'],
      }),
      probe: { listProcesses: async () => [] },
      isSessionRunning: session => running.has(session),
    })
    const active = browser
    const as = <T>(session: string, operation: () => Promise<T>) => active.runJob(session, new ActionGuard({ sensitivePolicy: 'job-apply' }), operation)
    const owner = await active.open(`${base}/owner`, false, false, undefined, 'owner')
    await as('finder', async () => await active.open(`${base}/search`, true))
    await expect.poll(() => active.tabs().state().length, { timeout: 10_000 }).toBe(5)
    running.delete('finder')
    const applied = await as('apply', async () => await active.open(`${base}/apply`, true))
    expect(applied.title).toBe('Posting /apply')
    expect(active.tabs().state().map(tab => tab.id).sort()).toEqual([owner.tab, applied.tab].sort())
    const evictions = info.mock.calls.filter(([format]) => format === CAP_EVICTION_LOG)
    expect(evictions.map(([, , , owner, reason]) => [owner, reason])).toEqual(Array.from({ length: 4 }, () => ['finder', 'cap']))
  } finally {
    await browser?.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    rmSync(root, { force: true, recursive: true })
  }
}, 120_000)

it('reads the tab cap from maxTabs, eight by default and at most 32', () => {
  expect(Config({} as Config).maxTabs).toBe(MAX_TABS)
  expect(Config({ maxTabs: 12 } as Config).maxTabs).toBe(12)
  expect(() => Config({ maxTabs: 33 } as Config)).toThrow()
})

it.skipIf(!existsSync(chromium.executablePath()))('honors the configured cap without reclaiming idle tabs when tabIdleMinutes is zero', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-job-cap-'))
  const info = vi.fn<(format: string, ...args: unknown[]) => void>()
  const server = createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(`<title>Posting ${req.url}</title>`) })
  let browser: HeadlessBrowserSession | undefined
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const bound = server.address()
    if (bound === null || typeof bound === 'string') throw new Error('test server did not bind')
    const base = `http://jobs.example.test:${bound.port}`
    browser = new HeadlessBrowserSession(Config({ profileDir: join(root, 'profile'), downloadDir: join(root, 'downloads'), stealth: false, maxTabs: 3, tabIdleMinutes: 0 } as Config), {
      debug: () => {}, info, warn: () => {},
    }, new ActionGuard(), {
      launch: async (profile, options) => await chromium.launchPersistentContext(profile, { ...options,
        args: ['--host-resolver-rules=MAP *.example.test 127.0.0.1', '--no-proxy-server', '--use-mock-keychain', '--password-store=basic'],
      }),
      probe: { listProcesses: async () => [] },
      isSessionRunning: session => session === 'busy',
    })
    const active = browser
    await active.open(`${base}/owner-boot`, false, false, undefined, 'owner')
    for (let n = 0; active.tabs().state().length < 3; n++) await active.open(`${base}/owner-${n}`, true, false, undefined, 'owner')
    const before = active.tabs().state().map(tab => tab.id)
    expect(before).toHaveLength(3)
    await expect(active.runJob('busy', new ActionGuard({ sensitivePolicy: 'job-apply' }), async () => await active.open(`${base}/busy`, true))).rejects.toThrow(/at most 3 tabs/u)
    expect(active.tabs().state().map(tab => tab.id)).toEqual(before)
    expect(info.mock.calls.some(([format]) => format === CAP_EVICTION_LOG)).toBe(false)
  } finally {
    await browser?.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    rmSync(root, { force: true, recursive: true })
  }
}, 120_000)

it.skipIf(!existsSync(chromium.executablePath()))('keeps a working Session’s popup at the cap and hands an idle Session’s tabs to the next worker', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-job-lease-'))
  const infos: string[] = []
  const running = new Set(['owner', 'a', 'b', 'c'])
  let port = 0
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    if (req.url === '/apply') {
      res.end(`<title>Posting</title><button id="apply" onclick="window.open('http://ats.example.test:${port}/form')">Apply</button>`)
      return
    }
    res.end(`<title>Page ${req.url}</title><input id="email">`)
  })
  let browser: HeadlessBrowserSession | undefined
  let clock = 1_000_000
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const bound = server.address()
    if (bound === null || typeof bound === 'string') throw new Error('test server did not bind')
    port = bound.port
    const base = `http://jobs.example.test:${port}`
    browser = new HeadlessBrowserSession(Config({ profileDir: join(root, 'profile'), downloadDir: join(root, 'downloads'), stealth: false } as Config), {
      debug: () => {}, info: (format, ...args: unknown[]) => { infos.push([format, ...args].map(String).join(' ')) }, warn: () => {},
    }, new ActionGuard(), {
      launch: async (profile, options) => await chromium.launchPersistentContext(profile, { ...options,
        args: ['--host-resolver-rules=MAP *.example.test 127.0.0.1', '--no-proxy-server', '--use-mock-keychain', '--password-store=basic'],
      }),
      probe: { listProcesses: async () => [] },
      now: () => clock,
      isSessionRunning: session => running.has(session),
    })
    const active = browser
    const as = <T>(session: string, operation: () => Promise<T>) => active.runJob(session, new ActionGuard({ sensitivePolicy: 'job-apply' }), operation)
    const open = () => active.tabs().state().map(tab => tab.id)
    const owner = await active.open(`${base}/owner-boot`, false, false, undefined, 'owner')
    for (let n = 0; open().length < MAX_TABS - 2; n++) await active.open(`${base}/owner-${n}`, true, false, undefined, 'owner')
    const posting = await as('a', async () => await active.open(`${base}/apply`, true))
    const clicked = await as('a', async () => await active.click({ selector: '#apply' }, posting.tab))
    const popup = clicked.popups?.[0]?.tab ?? 'missing'
    expect(open()).toHaveLength(MAX_TABS)
    expect(await active.currentJobHost('a')).toBe('ats.example.test')

    // The transfer delay still applies between turns.
    running.delete('a')
    clock += 1_000
    await expect(as('b', async () => await active.read({}, posting.tab))).rejects.toThrow('still working in it')

    // A turn can run longer than the transfer delay without using the browser.
    running.add('a')
    clock += JOB_TAB_IDLE_MS
    await expect(as('b', async () => await active.open(`${base}/b`, true))).rejects.toThrow(/at most 8 tabs/u)
    expect(open()).toContain(popup)
    expect(await as('b', async () => await active.listTabs())).toEqual([])
    await expect(as('b', async () => await active.read({}, posting.tab))).rejects.toThrow('still working in it')

    running.delete('owner')
    await expect(as('b', async () => await active.read({}, owner.tab))).rejects.toThrow(/not owned/u)
    expect(active.tabs().owner(owner.tab)).toBe('owner')
    running.add('owner')

    running.delete('a')
    expect((await as('b', async () => await active.listTabs())).map(tab => tab.id).sort()).toEqual([posting.tab, popup].sort())
    expect((await as('b', async () => await active.resumeTab({ urlSubstring: '/form' }))).tab).toBe(popup)
    expect(active.tabs().owner(popup)).toBe('job-apply:b')
    expect(infos.some(line => line.includes('took over idle job-apply tab') && line.includes(popup))).toBe(true)
    expect(await active.currentJobHost('b')).toBe('ats.example.test')
    await expect(as('a', async () => await active.read({}, popup))).rejects.toThrow('still working in it')

    running.delete('b')
    clock += 1_000
    const c = await as('c', async () => await active.open(`${base}/c`, true))
    expect(c.title).toBe('Page /c')
    expect(open()).not.toContain(posting.tab)
    expect(open()).toContain(popup)
    await expect(as('c', async () => await active.read({}, posting.tab))).rejects.toThrow(/is closed/u)
  } finally {
    await browser?.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    rmSync(root, { force: true, recursive: true })
  }
}, 120_000)

it.skipIf(!existsSync(chromium.executablePath()))('can evict an unclaimed blank but never a working Session’s old side tabs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-job-stale-'))
  const info = vi.fn<(format: string, ...args: unknown[]) => void>()
  const running = new Set(['scan', 'w', 'b', 'c'])
  let port = 0
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    if (req.url === '/apply') {
      res.end(`<title>Posting</title><button id="apply" onclick="window.open('http://ats.example.test:${port}/form')">Apply</button>`)
      return
    }
    res.end(`<title>Page ${req.url}</title>`)
  })
  let browser: HeadlessBrowserSession | undefined
  let clock = 1_000_000
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const bound = server.address()
    if (bound === null || typeof bound === 'string') throw new Error('test server did not bind')
    port = bound.port
    const base = `http://jobs.example.test:${port}`
    browser = new HeadlessBrowserSession(Config({ profileDir: join(root, 'profile'), downloadDir: join(root, 'downloads'), stealth: false } as Config), {
      debug: () => {}, info, warn: () => {},
    }, new ActionGuard(), {
      launch: async (profile, options) => await chromium.launchPersistentContext(profile, { ...options,
        args: ['--host-resolver-rules=MAP *.example.test 127.0.0.1', '--no-proxy-server', '--use-mock-keychain', '--password-store=basic'],
      }),
      probe: { listProcesses: async () => [] },
      now: () => clock,
      isSessionRunning: session => running.has(session),
    })
    const active = browser
    const as = <T>(session: string, operation: () => Promise<T>) => active.runJob(session, new ActionGuard({ sensitivePolicy: 'job-apply' }), operation)
    const open = () => active.tabs().state().map(tab => tab.id)
    // A relaunch leaves the context's first page: blank, and nobody's.
    await active.tabs().page()
    const [first] = active.tabs().state()
    const blank = first?.id ?? 'missing'
    expect(first?.url).toBe('about:blank')
    expect(active.tabs().owner(blank)).toBeNull()
    const posting = await as('scan', async () => await active.open(`${base}/apply`, true))
    const clicked = await as('scan', async () => await active.click({ selector: '#apply' }, posting.tab))
    const popup = clicked.popups?.[0]?.tab ?? 'missing'
    const side: string[] = []
    for (let n = 0; open().length < MAX_TABS - 1; n++) {
      clock += 1_000
      side.push((await as('scan', async () => await active.open(`${base}/side-${String(n)}`, true))).tab)
    }
    clock += 1_000
    const w = await active.open(`${base}/w`, true, false, undefined, 'w')
    expect(open()).toHaveLength(MAX_TABS)
    expect(side).toHaveLength(4)

    clock += 1_000
    const b = await as('b', async () => await active.open(`${base}/b`, true))
    expect(open()).not.toContain(blank)
    expect(info).toHaveBeenCalledWith(CAP_EVICTION_LOG, blank, expect.any(Number), '(none)', 'cap')

    clock += JOB_TAB_IDLE_MS
    await as('scan', async () => await active.read({}, posting.tab))
    await as('scan', async () => await active.read({}, popup))
    await as('scan', async () => await active.read({}, side[0]))
    await as('scan', async () => await active.read({}, side[3]))
    const full = open()
    await expect(as('c', async () => await active.open(`${base}/c`, true))).rejects.toThrow(/at most 8 tabs/u)
    expect(open()).toEqual(full)

    running.delete('scan')
    clock += 1_000
    const c = await as('c', async () => await active.open(`${base}/c`, true))
    expect(c.title).toBe('Page /c')
    expect(open()).not.toContain(side[1])
    for (const tab of [posting.tab, popup, side[0], side[2], side[3], w.tab, b.tab, c.tab]) expect(open()).toContain(tab)
    expect(info).toHaveBeenCalledWith(CAP_EVICTION_LOG, side[1], expect.any(Number), 'scan', 'cap')
    await expect(as('scan', async () => await active.read({}, side[1]))).rejects.toThrow(/is closed/u)

    running.add('scan')
    running.delete('w')
    await as('c', async () => await active.open(`${base}/next`, true))
    expect(open()).not.toContain(w.tab)
    expect(info).toHaveBeenCalledWith(CAP_EVICTION_LOG, w.tab, expect.any(Number), 'w', 'cap')
  } finally {
    await browser?.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    rmSync(root, { force: true, recursive: true })
  }
}, 120_000)

it.skipIf(!existsSync(chromium.executablePath()))('reads employer links from every tab a Session has on its current host, and from no other host', async () => {
  // Tenet's Oracle application step links nowhere; its posting page on the same host links the employer (2026-11-27).
  const root = mkdtempSync(join(tmpdir(), 'dsh-job-links-'))
  const infos: string[] = []
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    if (req.url === '/job/1') { res.end('<title>Posting</title><a href="https://www.employer.example/">Employer</a>'); return }
    if (req.url === '/elsewhere') { res.end('<title>Other site</title><a href="https://www.decoy.example/">Decoy</a>'); return }
    res.end('<title>Confirm your identity</title><input id="email">')
  })
  let browser: HeadlessBrowserSession | undefined
  let clock = 1_000_000
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const bound = server.address()
    if (bound === null || typeof bound === 'string') throw new Error('test server did not bind')
    const ats = `http://eodr.example.test:${bound.port}`
    browser = new HeadlessBrowserSession(Config({ profileDir: join(root, 'profile'), downloadDir: join(root, 'downloads'), stealth: false } as Config), {
      debug: () => {}, info: (format, ...args: unknown[]) => { infos.push([format, ...args].map(String).join(' ')) }, warn: () => {},
    }, new ActionGuard(), {
      launch: async (profile, options) => await chromium.launchPersistentContext(profile, { ...options,
        args: ['--host-resolver-rules=MAP *.example.test 127.0.0.1', '--no-proxy-server', '--use-mock-keychain', '--password-store=basic'],
      }),
      probe: { listProcesses: async () => [] },
      now: () => clock,
    })
    const active = browser
    const as = <T>(session: string, operation: () => Promise<T>) => active.runJob(session, new ActionGuard({ sensitivePolicy: 'job-apply' }), operation)
    const apply = await as('a', async () => await active.open(`${ats}/job/1/apply/email`, true))
    expect(await active.currentJobLinkHosts('a')).toEqual([])
    await as('a', async () => await active.open(`${ats}/job/1`, true))
    clock += 1_000
    await as('a', async () => await active.read({}, apply.tab))
    expect(await active.currentJobHost('a')).toBe('eodr.example.test')
    expect(await active.currentJobLinkHosts('a')).toEqual(['www.employer.example'])
    expect(infos).toContain('headless-browser: read links of %d tabs on %s for a job-apply Session 2 eodr.example.test')
    await as('a', async () => await active.open(`http://other.example.test:${bound.port}/elsewhere`, true))
    clock += 1_000
    await as('a', async () => await active.read({}, apply.tab))
    expect(await active.currentJobLinkHosts('a')).toEqual(['www.employer.example'])
    expect(await active.currentJobLinkHosts('b')).toEqual([])
  } finally {
    await browser?.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    rmSync(root, { force: true, recursive: true })
  }
}, 120_000)

it('attaches a tailored résumé PDF under dist/resumes/<variant id>/ by its own name and refuses anything else there', async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-job-upload-tailored-'))
  try {
    const id = 'AbCdEfGhIjKlMnOpQrSt_-'
    const variant = join(root, 'dist', 'resumes', id)
    const pdf = Buffer.from('%PDF-1.7 synthetic tailored')
    mkdirSync(variant, { recursive: true })
    mkdirSync(join(root, 'private'))
    writeFileSync(join(variant, 'Example_Resume.pdf'), pdf)
    writeFileSync(join(variant, 'letter.docx'), Buffer.from([80, 75, 3, 4, 0]))
    writeFileSync(join(variant, 'fake.pdf'), 'not a PDF')
    writeFileSync(join(root, 'private', 'resume.pdf'), pdf)
    symlinkSync(join(root, 'private', 'resume.pdf'), join(variant, 'linked.pdf'))
    mkdirSync(join(root, 'elsewhere'))
    writeFileSync(join(root, 'elsewhere', 'Example_Resume.pdf'), pdf)
    symlinkSync(join(root, 'elsewhere'), join(root, 'dist', 'resumes', 'ZyXwVuTsRqPoNmLkJiHgFe'))
    const uploads = new JobApplyUploads({ coverLetterRoot: root, uploadFiles: { 'Resume.pdf': 'private/resume.pdf' } }, 1, new Context().logger)
    expect(uploads.dirs).toEqual([join(root, 'private'), join(root, 'cover_letters'), join(root, 'dist', 'resumes')])
    expect(await uploads.resolve([`dist/resumes/${id}/Example_Resume.pdf`])).toMatchObject([
      { path: join(variant, 'Example_Resume.pdf'), name: 'Example_Resume.pdf', payload: { name: 'Example_Resume.pdf', mimeType: 'application/pdf', buffer: pdf } },
    ])
    for (const path of [
      `dist/resumes/${id}/letter.docx`, `dist/resumes/${id}/fake.pdf`, `dist/resumes/${id}/linked.pdf`, `dist/resumes/${id}/../${id}/Example_Resume.pdf`,
      'dist/resumes/ZyXwVuTsRqPoNmLkJiHgFe/Example_Resume.pdf', 'dist/resumes/short/Example_Resume.pdf', `dist/resumes/${id}/sub/Example_Resume.pdf`,
      `dist/resumes/${id}/.hidden.pdf`, `dist/${id}/Example_Resume.pdf`, `/dist/resumes/${id}/Example_Resume.pdf`, 'dist/resumes/Example_Resume.pdf',
    ]) {
      await expect(uploads.resolve([path]), path).rejects.toThrow()
    }
    await expect(uploads.resolve(['dist/other.pdf'])).rejects.toThrow('or the dist/resumes/ PDF job_resume_tailor returned')
  } finally { rmSync(root, { force: true, recursive: true }) }
})

it('refuses an upload policy whose names are not exact PDFs mapped under private/ in a canonical root', () => {
  const log = new Context().logger
  for (const config of [
    { coverLetterRoot: '/jobs', uploadFiles: {} },
    { coverLetterRoot: '/jobs', uploadFiles: { 'Resume.docx': 'private/resume.pdf' } },
    { coverLetterRoot: '/jobs', uploadFiles: { 'Resume.pdf': 'public/resume.pdf' } },
    { coverLetterRoot: '/jobs', uploadFiles: { 'Resume.pdf': 'private/resume.txt' } },
    { coverLetterRoot: '/jobs', uploadFiles: { 'Resume.pdf': './private/resume.pdf' } },
    { coverLetterRoot: 'jobs', uploadFiles: { 'Resume.pdf': 'private/resume.pdf' } },
    { coverLetterRoot: '/jobs/../jobs', uploadFiles: { 'Resume.pdf': 'private/resume.pdf' } },
  ] satisfies JobApplyConfig[]) {
    expect(() => new JobApplyUploads(config, 1, log)).toThrow('jobApply requires exact PDF names mapped under private/ in its canonical root')
  }
})

it('refuses an empty or oversized upload list, and an upload directory that is a link', async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-job-upload-link-'))
  try {
    mkdirSync(join(root, 'elsewhere'))
    writeFileSync(join(root, 'elsewhere', 'resume.pdf'), '%PDF-1.7 synthetic')
    symlinkSync(join(root, 'elsewhere'), join(root, 'private'))
    const uploads = new JobApplyUploads({ coverLetterRoot: root, uploadFiles: { 'Resume.pdf': 'private/resume.pdf' } }, 1, new Context().logger)
    await expect(uploads.resolve([])).rejects.toThrow('invalid upload count')
    await expect(uploads.resolve(Array.from({ length: MAX_UPLOAD_FILES + 1 }, () => 'Resume.pdf'))).rejects.toThrow('invalid upload count')
    await expect(uploads.resolve(['Resume.pdf'])).rejects.toThrow('the configured upload directory is not a canonical directory')
  } finally { rmSync(root, { force: true, recursive: true }) }
})

/** A target whose name the job-apply guard audits. */
function control(name: string): ElementFacts {
  return {
    name, value: '', href: null, formAction: null, tag: 'button', role: null,
    display: 'inline-block', visibility: 'visible', opacity: 1, pointerEvents: 'auto', ariaHidden: false,
    width: 120, height: 32, viewportFraction: 1, occlusion: 1, clippedBy: 0, clippingFraction: 1,
  }
}

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const SNAPSHOT = 'job-snapshot:1.png'

/** The run context a scoped tool receives from one Session's agent, or from no agent. */
function execFor(session?: string): ToolRunContext {
  return {
    signal: new AbortController().signal,
    ...session === undefined ? {} : { agent: { session: { id: session } } },
  } as never
}

describe('the job-apply browser scope', () => {
  async function mount(options: {
    readonly attachments?: boolean
    readonly inspect?: (guard: ActionGuard) => void
    readonly readOnly?: boolean
    readonly recording?: JobBridgeRecording
  } = {}) {
    const ctx = new Context()
    const definitions = new Map<string, ToolDefinition>()
    const restrict = vi.fn(() => () => {})
    ctx.provide('tools', {
      registeredNames: () => ['headless_browser_cookies', 'headless_browser_open', 'bash'],
      restrict,
      register(definition: ToolDefinition) {
        definitions.set(definition.name, definition)
        return () => { definitions.delete(definition.name) }
      },
    } as never)
    const saved: unknown[] = []
    if (options.attachments === true) {
      ctx.provide('attachments', {
        saveImage: async (image: unknown) => {
          saved.push(image)
          return { attachmentId: 'att-1', mediaType: 'image/png', bytes: PNG.length, width: 1, height: 1 }
        },
      } as never)
    }
    const events: SecurityEvent[] = []
    ctx.on('headless-browser/security', (event) => { events.push(event) })
    const infos: string[] = []
    const warnings: string[] = []
    const errors: unknown[] = []
    const logger = { info: (format: string, ...args: unknown[]) => { infos.push([format, ...args].map(String).join(' ')) },
      warn: (format: string, ...args: unknown[]) => { warnings.push([format, ...args].map(String).join(' ')) },
      error: (error: unknown) => { errors.push(error) }, debug: () => {} }
    const opened: unknown[][] = []
    const browser = {
      currentJobHost: vi.fn(async () => 'jobs.example.test'),
      currentJobLinkHosts: vi.fn(async () => ['www.employer.example']),
      currentJobFrameHosts: vi.fn(async () => ['job-boards.greenhouse.io']),
      runJob: async (owner: string, guard: ActionGuard, operation: () => Promise<unknown>) => {
        options.inspect?.(guard)
        return { owner, result: await operation() }
      },
      jobSnapshot: (owner: string, id: string) => owner === 'worker' && id === SNAPSHOT ? PNG : undefined,
      jobSnapshotMiss: (_owner: string, id: string) => {
        if (id.includes('dropped')) return 'evicted'
        return id.startsWith('job-snapshot:') ? 'unknown' : 'malformed'
      },
      open: async (...args: unknown[]) => { opened.push(args); return { url: 'https://jobs.example.test/1', tab: 't1', title: 'Posting' } },
      listTabs: async () => [],
      audited: [] as string[],
      auditTab: async (tab: string) => { browser.audited.push(tab) },
      page: async () => ({ screenshot: async () => PNG }),
    }
    const fiber = ctx.plugin({
      inject: ['tools'],
      apply: (scope: Context) => {
        Object.defineProperty(scope, 'logger', { value: logger })
        mountJobApplyBrowser(scope, Config({} as Config), { coverLetterRoot: '/jobs/clone', uploadFiles: { 'Resume.pdf': 'private/resume.pdf' },
          ...options.readOnly === true ? { readOnly: true } : {} }, {
          browser: browser as never, takeover: new TakeoverState(), credentials: {} as CredentialVault,
          ...options.recording === undefined ? {} : { recording: options.recording },
        })
      },
    })
    await fiber
    const tool = (name: string): ToolDefinition => {
      const definition = definitions.get(name)
      if (definition === undefined) throw new Error(`the scope registered no ${name}`)
      return definition
    }
    const call = async (name: string, args: unknown, session: string | null = 'worker') => await tool(name).execute(args, execFor(session ?? undefined))
    return { ctx, fiber, definitions, restrict, events, infos, warnings, errors, opened, browser, saved, tool, call }
  }

  it('masks the inherited browser tools and registers only the supported ones, each needing an owned tab but open and tabs', async () => {
    const { definitions, restrict, tool } = await mount()
    expect(restrict).toHaveBeenCalledWith({ deny: ['headless_browser_cookies', 'headless_browser_open'], preserveLocal: true })
    expect([...definitions.keys()].sort()).toEqual([
      'headless_browser_batch', 'headless_browser_click', 'headless_browser_close', 'headless_browser_credential', 'headless_browser_drag',
      'headless_browser_find', 'headless_browser_hover', 'headless_browser_key', 'headless_browser_open',
      'headless_browser_read', 'headless_browser_read_page', 'headless_browser_resume', 'headless_browser_scroll', 'headless_browser_snapshot',
      'headless_browser_tabs', 'headless_browser_type', 'headless_browser_upload', 'headless_browser_wait', 'read_image',
    ])
    expect(Object.keys(tool('headless_browser_open').parameters['properties'] as object)).toEqual(['url'])
    expect(tool('headless_browser_open').parameters['required']).toEqual(['url'])
    expect(tool('headless_browser_tabs').parameters['required']).toEqual([])
    // A job tab is always new, so it never leaves a page, and the scope never opens a tab it does not protect.
    expect(Object.keys(tool('headless_browser_tabs').parameters['properties'] as object)).toEqual([])
    expect(tool('headless_browser_click').parameters['required']).toEqual(['tab'])
    expect(tool('headless_browser_upload').parameters['properties']).toMatchObject({
      files: { description: 'Only Resume.pdf, a cover_letters/<name>.pdf/.docx path, or a dist/resumes/<id>/<name>.pdf path from job_resume_tailor.' },
    })
  })

  it('mounts only the tools that look and navigate when read-only, for an inbox triage worker', async () => {
    const { definitions, infos } = await mount({ readOnly: true })
    expect([...definitions.keys()].sort()).toEqual([
      'headless_browser_click', 'headless_browser_close', 'headless_browser_find', 'headless_browser_open', 'headless_browser_read',
      'headless_browser_read_page', 'headless_browser_resume', 'headless_browser_scroll', 'headless_browser_snapshot', 'headless_browser_tabs',
      'headless_browser_wait', 'read_image',
    ])
    expect(infos).toContain('headless-browser: job browser mounted read-only (%d tools) 11')
  })

  it('lets an apply worker drag in an owned tab, such as a CAPTCHA tile, never to another site', async () => {
    const { tool, call, browser } = await mount()
    const drags: unknown[][] = []
    Object.assign(browser, { drag: async (...args: unknown[]) => { drags.push(args); return { url: 'https://careers.example/login' } } })
    expect(Object.keys(tool('headless_browser_drag').parameters['properties'] as object).sort()).toEqual(['tab', 'toX', 'toY', 'x', 'y'])
    expect(tool('headless_browser_drag').parameters['required']).toEqual(['x', 'y', 'toX', 'toY', 'tab'])
    expect(await call('headless_browser_drag', { tab: 't1', x: 700, y: 300, toX: 520, toY: 410 })).toEqual({
      owner: 'worker', result: { dragged: '(700, 300) to (520, 410)', url: 'https://careers.example/login' },
    })
    expect(drags).toEqual([[{ x: 700, y: 300 }, { x: 520, y: 410 }, 't1', false]])
    expect(await call('headless_browser_drag', { tab: 't1', x: 1, y: 1, toX: 2, toY: 2, allowOrigin: true })).toEqual({ error: 'unsupported job-apply browser arguments' })
    expect(drags).toHaveLength(1)
  })

  it('lets an apply worker press keys and hover in an owned tab, never with a move to another site', async () => {
    const { tool, call, browser } = await mount()
    const presses: unknown[][] = []
    const hovers: unknown[][] = []
    Object.assign(browser, {
      press: async (...args: unknown[]) => { presses.push(args); return { url: 'https://careers.example/apply' } },
      hover: async (...args: unknown[]) => { hovers.push(args); return { url: 'https://careers.example/apply' } },
    })
    expect(Object.keys(tool('headless_browser_key').parameters['properties'] as object).sort()).toEqual(['repeat', 'tab', 'text'])
    expect(tool('headless_browser_key').parameters['required']).toEqual(['text', 'tab'])
    expect(tool('headless_browser_key').description).toContain('Escape to close a dialog or popover')
    expect(await call('headless_browser_key', { tab: 't1', text: 'ArrowDown Enter' })).toEqual({
      owner: 'worker', result: { pressed: 'ArrowDown Enter', url: 'https://careers.example/apply' },
    })
    expect(presses).toEqual([[[{ key: 'ArrowDown', modifiers: [] }, { key: 'Enter', modifiers: [] }], 1, 't1', false]])
    expect(await call('headless_browser_key', { tab: 't1', text: 'Enter', allowOrigin: true })).toEqual({ error: 'unsupported job-apply browser arguments' })
    expect(presses).toHaveLength(1)
    expect(Object.keys(tool('headless_browser_hover').parameters['properties'] as object).sort()).toEqual(['axId', 'selector', 'tab', 'x', 'y'])
    expect(await call('headless_browser_hover', { tab: 't1', selector: '#source' })).toEqual({
      owner: 'worker', result: { hovered: '#source', url: 'https://careers.example/apply' },
    })
    expect(hovers).toEqual([[{ selector: '#source' }, 't1']])
  })

  it('batches the worker\'s own browser tools, each step keeping its owner and argument checks', async () => {
    const { tool, call, browser, definitions } = await mount()
    const clicks: unknown[] = []
    Object.assign(browser, { click: async (request: unknown) => { clicks.push(request); return { url: 'https://careers.example/login' } } })
    expect(tool('headless_browser_batch').description).toContain('tile clicks and Verify of one CAPTCHA round')
    const tile = (x: number, y: number) => ({ name: 'headless_browser_click', input: { tab: 't1', x, y } })
    expect(await call('headless_browser_batch', { actions: [tile(510, 330), tile(770, 460)] })).toEqual({
      results: [
        { name: 'headless_browser_click', result: { owner: 'worker', result: { clicked: 'point (510, 330)', url: 'https://careers.example/login' } } },
        { name: 'headless_browser_click', result: { owner: 'worker', result: { clicked: 'point (770, 460)', url: 'https://careers.example/login' } } },
      ],
    })
    expect(await call('headless_browser_batch', { actions: [tile(1, 1), { name: 'headless_browser_click', input: { tab: 't1', x: 2, y: 2, allowOrigin: true } }, tile(3, 3)] }))
      .toMatchObject({ stoppedAt: 1, skipped: 1, results: [{}, { result: { error: 'unsupported job-apply browser arguments' } }] })
    expect(await call('headless_browser_batch', { actions: [{ name: 'headless_browser_javascript', input: { code: '1' } }] }))
      .toEqual({ error: 'actions[0]: unknown tool "headless_browser_javascript", so none of the actions ran; a batch runs the headless_browser_* tools' })
    expect(clicks).toHaveLength(3)
    expect(await call('headless_browser_batch', { actions: [tile(4, 4)] }, null)).toMatchObject({ results: [{ result: { error: 'job-apply browser requires an active Session' } }] })
    expect(definitions.has('headless_browser_javascript')).toBe(false)
  })

  it('lets a read-only worker wait on an owned tab by selector only, never by page script', async () => {
    const { tool, call, browser } = await mount({ readOnly: true })
    const waits: unknown[] = []
    Object.assign(browser, {
      waitForPage: async (request: unknown) => {
        waits.push(request)
        return { kind: 'met', url: 'https://app.joinhandshake.com/inbox', text: '["New message"]', waitedMs: 1_200 }
      },
    })
    expect(Object.keys(tool('headless_browser_wait').parameters['properties'] as object).sort())
      .toEqual(['interval', 'seconds', 'selector', 'tab', 'timeout', 'until'])
    expect(tool('headless_browser_wait').parameters['required']).toEqual(['tab'])
    expect(await call('headless_browser_wait', { tab: 't1', selector: '.thread' })).toEqual({
      owner: 'worker',
      result: { met: true, waited: 1.2, result: { untrusted: 'https://app.joinhandshake.com', content: '["New message"]' } },
    })
    expect(waits).toEqual([{ check: { kind: 'selector', selector: '.thread' }, until: 'non_empty', timeoutMs: 270_000, intervalMs: 1_000, allowOrigin: false, tabId: 't1' }])
    expect(await call('headless_browser_wait', { tab: 't1', code: 'document.forms[0].submit()' })).toEqual({ error: 'unsupported job-apply browser arguments' })
    expect(waits).toHaveLength(1)
  })

  it('answers the verification-code tool with the caller’s current host, linked hosts and embedded hosts', async () => {
    const { ctx, browser } = await mount()
    const signal = new AbortController().signal
    const jobApply = ctx.get('jobApplyBrowser')
    expect(await jobApply?.currentHost('worker', signal)).toBe('jobs.example.test')
    expect(await jobApply?.linkedHosts('worker', signal)).toEqual(['www.employer.example'])
    expect(jobApply?.registrableDomain('jobs.example.co.uk')).toBe('example.co.uk')
    expect(browser.currentJobHost).toHaveBeenCalledWith('worker', signal)
    expect(browser.currentJobLinkHosts).toHaveBeenCalledWith('worker', signal)
    expect(await jobApply?.frameHosts('worker', signal)).toEqual(['job-boards.greenhouse.io'])
    expect(browser.currentJobFrameHosts).toHaveBeenCalledWith('worker', signal)
  })

  it('refuses a call without an active Session, and every call once the scope is disposed', async () => {
    const { fiber, call } = await mount({ attachments: true })
    expect(await call('headless_browser_tabs', {}, null)).toEqual({ error: 'job-apply browser requires an active Session' })
    await expect(call('read_image', { file_path: SNAPSHOT }, null)).rejects.toThrow('No retained browser snapshot')
    await fiber.dispose()
    expect(await call('headless_browser_tabs', {})).toEqual({ error: 'job-apply browser requires an active Session' })
    await expect(call('read_image', { file_path: SNAPSHOT })).rejects.toThrow('No retained browser snapshot')
  })

  it('refuses arguments the scoped schema does not name and selectors that chain browser engines', async () => {
    const { call } = await mount()
    const unsupported = { error: 'unsupported job-apply browser arguments' }
    expect(await call('headless_browser_tabs', null)).toEqual(unsupported)
    expect(await call('headless_browser_tabs', 'tabs')).toEqual(unsupported)
    expect(await call('headless_browser_tabs', [])).toEqual(unsupported)
    expect(await call('headless_browser_open', { url: 'https://jobs.example.test/', allowOrigin: true })).toEqual(unsupported)
    const refused = (key: string, part: string) => ({ error: `job-apply takes one plain selector per call; ${key} was refused because ${part}.`
      + ' Pass one CSS selector (for example button:has-text("Apply") or form input[name="email"]), or field=<words of the field\'s label or question>.' })
    const chained = '`>>` chains several selectors'
    expect(await call('headless_browser_click', { tab: 't1', selector: 'form >> button' })).toEqual(refused('selector', chained))
    expect(await call('headless_browser_upload', { tab: 't1', files: ['Resume.pdf'], trigger: 'internal:label="Resume"' }))
      .toEqual(refused('trigger', '`internal:` names a Playwright-internal engine'))
    expect(await call('headless_browser_credential', { tab: 't1', action: 'fill', selector: '#password', confirmSelector: 'a >> b' }))
      .toEqual(refused('confirmSelector', chained))
  })

  it('requires a non-blank owned tab id on every call but open and tabs', async () => {
    const { call } = await mount()
    const missing = { error: 'supply the id of an owned tab' }
    expect(await call('headless_browser_click', { selector: 42 })).toEqual(missing)
    expect(await call('headless_browser_read', { tab: 7 })).toEqual(missing)
    expect(await call('headless_browser_read', { tab: '  ' })).toEqual(missing)
  })

  it('refuses to open a denied URL before the browser sees it, naming only its host', async () => {
    const { call, opened, warnings } = await mount()
    expect(await call('headless_browser_open', { url: 'https://mail.google.com/mail/u/0/#inbox' })).toEqual({ error: 'navigation_refused: mail.google.com.'
      + ' The job browser never opens this host; do not retry it here. Read a public page on it with web_fetch (the owner\'s résumé site included).' })
    expect(opened).toEqual([])
    expect(warnings).toEqual(['headless-browser: %s navigation_refused: mail.google.com'])
  })

  it('adds the refused-host hint to a navigation refusal the browser reports after the page moved, and to nothing else', async () => {
    const { call, browser } = await mount()
    const hint = '. The job browser never opens this host; do not retry it here. Read a public page on it with web_fetch'
      + ' (the owner\'s résumé site included).'
    const refusal = 'navigation_refused: mail.google.com'
    const answers: Array<[unknown, unknown]> = [
      [{ error: refusal }, { error: refusal + hint }],
      [{ error: refusal + hint }, { error: refusal + hint }],
      [{ error: 'timeout: the page did not load' }, { error: 'timeout: the page did not load' }],
      [{ error: 42 }, { error: 42 }],
      [{ tab: 't1' }, { tab: 't1' }],
      ['opened', 'opened'],
      [null, null],
    ]
    for (const [answer, expected] of answers) {
      vi.spyOn(browser, 'runJob').mockResolvedValueOnce(answer as never)
      expect(await call('headless_browser_open', { url: 'https://jobs.example.test/1' })).toEqual(expected)
    }
  })

  it('opens every page in a new tab under a job-apply guard that audits the application actions it allows', async () => {
    const url = 'https://jobs.example.test/apply'
    const { call, opened, events, infos } = await mount({
      inspect: (guard) => {
        guard.decideTarget({ action: 'click', url, ref: '#submit', candidates: [control('Submit your application')], allowOrigin: false })
        guard.decideTarget({ action: 'click', url, ref: '#fee', candidates: [control('Pay $25 application fee')], allowOrigin: false })
      },
    })
    expect(await call('headless_browser_open', { url })).toEqual({
      owner: 'worker', result: expect.objectContaining({ url: 'https://jobs.example.test/1', tab: 't1' }) as object,
    })
    expect(opened).toEqual([[url, true, false, undefined, 'worker', false]])
    expect(events.map(event => [event.kind, event.rule])).toEqual([['allow', 'sensitive-name'], ['refusal', 'sensitive']])
    expect(infos).toEqual(['headless-browser: authorized application action %s on %s click jobs.example.test'])
    expect(await call('headless_browser_tabs', {})).toEqual({ owner: 'worker', result: { tabs: [] } })
  })

  it('records a worker\'s calls in the shared audit and automatic GIF on the tab it names or opens, never the active tab', async () => {
    const notes: AuditNote[] = []
    const frames: [string, string][] = []
    const settings = new BrowserSettings({ humanize: false, humanize_speed: 'fast', humanize_seed: null, audit_mode: 'audit' })
    const recording: JobBridgeRecording = {
      audit: { note: (note: AuditNote) => { notes.push(note) } } as Pick<AuditLog, 'note'> as AuditLog,
      settings,
      gifs: { capture: async (owner: string, _page: unknown, action: { label: string }) => { frames.push([owner, action.label]) } } as Pick<SessionGifs, 'capture'> as SessionGifs,
      typed: true,
    }
    const { call, browser } = await mount({ recording })
    await call('headless_browser_open', { url: 'https://jobs.example.test/apply' })
    await call('headless_browser_tabs', {})
    await vi.waitFor(() => { expect(frames).toHaveLength(1) })
    expect(browser.audited).toEqual(['t1'])
    expect(notes.map(note => [note.owner, note.tool, note.tab])).toEqual([['worker', 'headless_browser_open', 't1']])
    expect(frames).toEqual([['worker', 'Open https://jobs.example.test/apply']])
    const auditOnly = await mount({ recording: { audit: recording.audit, settings, typed: false } })
    await auditOnly.call('headless_browser_open', { url: 'https://jobs.example.test/other' })
    expect(notes).toHaveLength(2)
    expect(frames).toHaveLength(1)
  })

  it('shows a Session its own retained snapshot as an attachment marked untrusted, and nothing else', async () => {
    const { call, saved, tool } = await mount({ attachments: true })
    const image = { attachmentId: 'att-1', mediaType: 'image/png', bytes: PNG.length, width: 1, height: 1 }
    expect(await call('read_image', { file_path: SNAPSHOT })).toEqual({ path: SNAPSHOT, image })
    expect(tool('read_image').output.render({ file_path: SNAPSHOT }, { path: SNAPSHOT, image })).toEqual([
      { type: 'text', text: `Untrusted browser screenshot (${SNAPSHOT})` },
      { type: 'image', attachment: image },
    ])
    expect(saved).toEqual([{ data: PNG, mediaType: 'image/png', name: 'job-snapshot.png' }])
    await expect(call('read_image', { file_path: SNAPSHOT }, 'other')).rejects.toThrow('No retained browser snapshot with that identifier belongs to this Session. It may predate a browser restart')
    await expect(call('read_image', { file_path: 'job-snapshot:dropped.png' })).rejects.toThrow('was dropped to make room: a Session keeps only its 16 newest snapshots')
    await expect(call('read_image', { file_path: 'job-snapshot:dropped.png' })).rejects.toThrow('Take a new snapshot of the tab')
    await expect(call('read_image', { file_path: '/tmp/page.png' })).rejects.toThrow('not a browser snapshot identifier')
  })

  it('needs the attachment service to show a snapshot', async () => {
    const { call } = await mount()
    await expect(call('read_image', { file_path: SNAPSHOT })).rejects.toThrow('Snapshot viewing requires the attachment service.')
  })

  it('gives the browser tools no keepalive service and no takeover page', async () => {
    vi.mocked(registerBrowserTools).mockClear()
    await mount()
    const deps: ToolDeps | undefined = vi.mocked(registerBrowserTools).mock.calls[0]?.[1]
    expect(() => deps?.keepalives).toThrow('keepalives are disabled for job applications')
    expect(() => deps?.pageUrl()).toThrow('browser takeover is disabled for job applications')
  })

  it('fails the mount on a browser tool whose parameters name no properties', async () => {
    vi.mocked(registerBrowserTools).mockImplementationOnce((ctx, _deps, register) => {
      register?.(ctx, { ...tabsLike(), parameters: { type: 'object' } })
    })
    await expect(mount()).rejects.toThrow('browser tool has no object properties')
  })
})

/** A browser tool definition the scope supports, for a registration it must refuse. */
function tabsLike(): ToolDefinition {
  return {
    name: 'headless_browser_tabs', description: 'List tabs', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object' }, render: () => [] },
    execute: async () => ({ tabs: [] }),
  }
}

it.skipIf(!existsSync(chromium.executablePath()))('ranks a job tab no call has used yet below the one that has, by the Session\'s own use', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-job-unused-'))
  const server = createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(`<title>Posting ${req.url}</title>`) })
  let browser: HeadlessBrowserSession | undefined
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const bound = server.address()
    if (bound === null || typeof bound === 'string') throw new Error('test server did not bind')
    const base = `http://jobs.example.test:${bound.port}`
    browser = new HeadlessBrowserSession(Config({ profileDir: join(root, 'profile'), downloadDir: join(root, 'downloads'), stealth: false } as Config), {
      debug: () => {}, info: () => {}, warn: () => {},
    }, new ActionGuard(), {
      launch: async (profile, options) => await chromium.launchPersistentContext(profile, { ...options,
        args: ['--host-resolver-rules=MAP *.example.test 127.0.0.1', '--no-proxy-server', '--use-mock-keychain', '--password-store=basic'],
      }),
      probe: { listProcesses: async () => [] },
    })
    const active = browser
    // The launch page is claimed by the first navigation; only a job call's own open records that the Session used a tab.
    await active.open(`${base}/claimed`, false, false, undefined, 'job-apply:w')
    await active.runJob('w', new ActionGuard({ sensitivePolicy: 'job-apply' }), async () => await active.open(`${base}/used`, true))
    expect(await active.currentJobHost('w')).toBe('jobs.example.test')
  } finally {
    await browser?.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    rmSync(root, { force: true, recursive: true })
  }
}, 120_000)
