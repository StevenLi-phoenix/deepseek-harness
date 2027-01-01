/**
 * The plugin entry mounted in a real Context: the model tools it registers, the
 * take-over routes it adds beside a Web server, the page link a composition
 * without one gets, the failures it logs instead of throwing, and that
 * disposing the plugin removes every registration and the browser's
 * process-exit hook. Only the exit-hook case launches Chromium; it skips when
 * Playwright cannot resolve a Chromium binary for this machine.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chromium } from 'playwright-core'
import { WebSocket, type RawData } from 'ws'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import HttpServer from '@deepseek-ai/dsh-host-webserver'
import Tools from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type { Config } from '../src/config.ts'
import type { SecurityEvent } from '../src/guard.ts'
import * as headlessBrowser from '../src/index.ts'
import { KeepaliveService, type KeepaliveEvent } from '../src/keepalive.ts'
import { AUDITS_PATH, CREDENTIALS_PATH, LIVE_PATH, PAGE_PATH, STATUS_PATH, TEACH_PATH } from '../src/paths.ts'
import { HeadlessBrowserSession } from '../src/session.ts'
import { SessionGifs } from '../src/session-gifs.ts'

const AVAILABLE = existsSync(chromium.executablePath())

/** Every tool the plugin registers, in registration order. */
const TOOL_NAMES = [
  'headless_browser_open',
  'headless_browser_tabs',
  'headless_browser_resume',
  'headless_browser_snapshot',
  'headless_browser_downloads',
  'headless_browser_read',
  'headless_browser_click',
  'headless_browser_type',
  'headless_browser_scroll',
  'headless_browser_close',
  'headless_browser_hand_over',
  'headless_browser_hand_back',
  'headless_browser_cookies',
  'headless_browser_keepalive',
  'headless_browser_read_page',
  'headless_browser_find',
  'headless_browser_key',
  'headless_browser_hover',
  'headless_browser_drag',
  'headless_browser_resize',
  'headless_browser_focus_tab',
  'headless_browser_wait',
  'headless_browser_console',
  'headless_browser_network',
  'headless_browser_javascript',
  'headless_browser_upload',
  'headless_browser_upload_image',
  'headless_browser_credential',
  'headless_browser_get_config',
  'headless_browser_set_config',
  'headless_browser_recordings',
  'headless_browser_retranscribe_recording',
  'headless_browser_gif',
  'headless_browser_batch',
]

/**
 * The run context a tool body receives; none of these tools reads it.
 * The executor mints its branded identity, so a direct body call passes none.
 */
const EXEC = {
  signal: new AbortController().signal,
  deferContext: () => {},
  concludeTurn: () => {},
} as never

interface Mounted {
  readonly ctx: Context
  readonly root: string
  /** The plugin's own fiber; disposing it is what an HMR reload does. */
  readonly fiber: Fiber
  /** Arguments of every warning the plugin logged. */
  readonly warnings: unknown[][]
  /** Every `headless-browser/security` event the plugin emitted. */
  readonly security: SecurityEvent[]
  /** Every `headless-browser/keepalive` event the plugin emitted. */
  readonly keepalive: KeepaliveEvent[]
  /** Origin of the Web server, when one was mounted. */
  readonly origin?: string
  /** Names of the tools the registry holds, in registration order. */
  toolNames(): string[]
  /** Run one registered tool body. */
  call(name: string, args: object, session?: string): Promise<unknown>
}

interface MountOptions {
  /** Mount the deployment's Web server first. */
  readonly web: boolean
  /** Fields that differ from the temporary-directory defaults, given that directory. */
  readonly config?: (root: string) => Partial<Config>
  /** Hand `apply` the config as given instead of resolving it through the plugin's `Config` schema. */
  readonly resolved?: boolean
  /** Agents the `agents` service reports, as session id and status. */
  readonly agents?: readonly { readonly id: string; readonly status: string }[]
  /** Prepare the temporary directory before the plugin mounts. */
  readonly prepare?: (root: string) => void
}

const mounted: Mounted[] = []

afterEach(async () => {
  for (const app of mounted.splice(0)) {
    await app.ctx.fiber.dispose()
    rmSync(app.root, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

function peerOf(ctx: Context): PeerScope {
  const abort = new AbortController()
  return {
    id: 'headless-browser-plugin' as PeerScope['id'],
    ctx,
    principal: { kind: 'owner' },
    signal: abort.signal,
    interactions: 'none',
    async dispose() { abort.abort() },
  }
}

/** A complete config whose every path sits in one temporary directory. */
function configAt(root: string, overrides: Partial<Config>): Config {
  return {
    profileDir: join(root, 'profile'),
    headless: true,
    stealth: false,
    sensitiveActions: true,
    viewportWidth: 800,
    viewportHeight: 600,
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
    ...overrides,
  }
}

/** Open the live socket as the owner and collect every message until the Host closes it. */
function liveUntilClosed(origin: string): Promise<{ readonly messages: unknown[]; readonly code: number }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${origin.replace(/^http/u, 'ws')}${LIVE_PATH}`)
    const messages: unknown[] = []
    socket.on('message', (data: RawData) => { messages.push(JSON.parse(Buffer.from(data as Buffer).toString('utf8'))) })
    socket.on('close', (code) => { resolve({ messages, code }) })
    socket.on('error', reject)
  })
}

/** Mount the plugin into the real tool registry, beside the real Web server when asked. */
async function mount(options: MountOptions): Promise<Mounted> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-headless-browser-plugin-'))
  options.prepare?.(root)
  const ctx = new Context()
  const warnings: unknown[][] = []
  ctx.logger.exporter({ export: (message) => { if (message.type === 'warn') warnings.push(message.args) } })
  const security: SecurityEvent[] = []
  ctx.on('headless-browser/security', (event) => { security.push(event) })
  const keepalive: KeepaliveEvent[] = []
  ctx.on('headless-browser/keepalive', (event) => { keepalive.push(event) })
  let origin: string | undefined
  if (options.web) {
    ctx.use(HttpServer, HttpServer.Config({ host: '127.0.0.1', port: 0 }))
    const owner = peerOf(ctx)
    ctx.on('webserver/authorize', () => ({ kind: 'allow', peer: owner }))
    await new Promise<void>((resolve) => { ctx.inject(['webServer'], () => { resolve() }) })
    origin = ctx.webServer.getOrigin()
  }
  // The registry describes its tools to the system prompt; no prompt is built here.
  ctx.provide('systemPrompt', { tools: () => () => {} })
  const agents = options.agents
  if (agents !== undefined) {
    ctx.provide('agents', { list: () => agents.map(agent => ({ session: { id: agent.id }, status: agent.status })) } as never)
  }
  await ctx.use(Tools)
  ctx.tools.setRoot(new NativeToolRegistry())
  const config = configAt(root, options.config?.(root) ?? {})
  const priorHome = process.env['DSH_HOME']
  process.env['DSH_HOME'] = root
  let fiber: ReturnType<typeof ctx.use>
  try {
    fiber = options.resolved === true
      ? ctx.use({ name: headlessBrowser.name, inject: headlessBrowser.inject, apply: headlessBrowser.apply }, config)
      : ctx.use(headlessBrowser, config)
    // DSH_HOME must stay in place until the plugin is active: its startup reads the data path from it.
    await fiber
  } finally {
    if (priorHome === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = priorHome
  }
  const app: Mounted = {
    ctx,
    root,
    fiber,
    warnings,
    security,
    keepalive,
    ...origin === undefined ? {} : { origin },
    toolNames: () => ctx.tools.getAll().map(definition => definition.name),
    async call(name, args, session) {
      const definition = ctx.tools.get(name)
      if (definition === undefined) throw new Error(`no tool named ${name}`)
      const exec = session === undefined ? EXEC : Object.assign({}, EXEC, { agent: { session: { id: session } } })
      return await definition.execute(args, exec)
    },
  }
  mounted.push(app)
  return app
}

/** The origin of a mount that has a Web server. */
function originOf(app: Mounted): string {
  if (app.origin === undefined) throw new Error('this mount has no Web server')
  return app.origin
}

describe('headless-browser plugin recordings', () => {
  it('writes out a GIF an earlier run left, lists it beside the audits, ends a Session\'s GIF with its turn, and shares the recordings with job mounts', async () => {
    const frame = await sharp({ create: { width: 64, height: 40, channels: 3, background: '#336699' } }).jpeg().toBuffer()
    const end = vi.spyOn(SessionGifs.prototype, 'end')
    const app = await mount({
      web: true,
      config: root => ({ autoGif: true, recordTypedText: true, auditDir: join(root, 'audits'), auditMaxMB: 64 }),
      prepare: (root) => {
        const left = join(root, 'audits', 'gifs', 'session-old-1.frames')
        mkdirSync(left, { recursive: true })
        writeFileSync(join(left, 'segment.json'), JSON.stringify({ owner: 'session-old', startedAt: Date.now() }))
        writeFileSync(join(left, '0000.jpg'), frame)
        writeFileSync(join(left, 'actions.jsonl'), `${JSON.stringify({ index: 0, at: Date.now(), action: { label: 'Click #go' } })}\n`)
      },
    })
    const origin = originOf(app)
    await vi.waitFor(async () => {
      expect(await (await fetch(`${origin}${AUDITS_PATH}/gifs`)).json()).toEqual([expect.objectContaining({ id: 'session-old-1', owner: 'session-old', end: 'restart' })])
    }, { timeout: 10_000 })
    expect((await fetch(`${origin}${AUDITS_PATH}/gif?id=session-old-1`)).headers.get('content-type')).toBe('image/gif')
    expect(app.ctx.tools.get('headless_browser_gif')?.description).toContain(`saved as GIFs in ${join(app.root, 'audits', 'gifs')}`)
    expect(app.ctx.headlessBrowserJobBridge.recording).toMatchObject({ typed: true, gifs: expect.any(SessionGifs) as SessionGifs })
    app.ctx.emit('agent/status', { agent: { session: { id: 'session-new' } }, status: 'running' } as never)
    app.ctx.emit('agent/status', { agent: { session: { id: 'session-new' } }, status: 'idle' } as never)
    expect(end.mock.calls).toEqual([['session-new', 'turn']])
    end.mockRestore()
  })

  it('records nothing and offers the GIF tool as before when only an age bound is set', async () => {
    const app = await mount({ web: false, config: root => ({ auditDir: join(root, 'audits'), auditMaxDays: 30 }) })
    expect(app.ctx.tools.get('headless_browser_gif')?.description).not.toContain('saved as GIFs')
    expect(app.ctx.headlessBrowserJobBridge.recording).toMatchObject({ typed: false })
    expect(app.ctx.headlessBrowserJobBridge.recording?.gifs).toBeUndefined()
    expect(existsSync(join(app.root, 'audits'))).toBe(false)
  })
})

describe('headless-browser plugin', () => {
  it('registers the model tools and the take-over routes, and removes both when the plugin is disposed', async () => {
    const exitListeners = process.listenerCount('exit')
    const app = await mount({ web: true, config: root => ({ keepaliveExpect: { k1: [{ expectText: 'Inbox' }] }, recordingsDir: join(root, 'recordings') }) })
    const origin = originOf(app)
    expect(app.toolNames()).toEqual(TOOL_NAMES)
    await vi.waitFor(() => { expect(statSync(join(app.root, 'uploads')).mode & 0o777).toBe(0o700) }, { timeout: 10_000 })

    const page = await fetch(`${origin}${PAGE_PATH}`)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    const status = await fetch(`${origin}${STATUS_PATH}`)
    await expect(status.json()).resolves.toEqual({ holder: 'agent', launched: false, evictedTabs: 0, viewers: 0, security: { events: [], dropped: 0 }, keepalive: [] })
    expect((await fetch(`${origin}${CREDENTIALS_PATH}`)).status).toBe(200)
    expect((await fetch(`${origin}${AUDITS_PATH}`)).status).toBe(200)
    expect(await (await fetch(`${origin}${AUDITS_PATH}/player.js`)).text()).toContain('rrwebPlayer')
    await expect((await fetch(`${origin}${AUDITS_PATH}/list`)).json()).resolves.toEqual([])
    // A teach recording made before the browser opened a tab holds no acts, and its narration had no key.
    const started = await (await fetch(`${origin}${TEACH_PATH}/start`, { method: 'POST' })).json() as { id: string }
    await expect((await fetch(`${origin}${TEACH_PATH}/status`)).json()).resolves.toMatchObject({ recording: { id: started.id, acts: 0 } })
    await expect((await fetch(`${origin}${TEACH_PATH}/stop`, { method: 'POST' })).json()).resolves.toMatchObject({ id: started.id, acts: 0, transcriptStatus: 'failed: no audio was captured' })
    expect(await app.call('headless_browser_recordings', {})).toMatchObject({ recordings: [{ id: started.id }], recording: null })
    expect(await app.call('headless_browser_retranscribe_recording', { recording_id: started.id })).toMatchObject({ id: started.id })
    expect(await app.call('headless_browser_hand_over', { reason: 'sign in' }))
      .toEqual({ url: `${origin}${PAGE_PATH}`, holder: 'human', reason: 'sign in' })

    await app.fiber.dispose()
    expect(app.toolNames()).toEqual([])
    expect((await fetch(`${origin}${PAGE_PATH}`)).status).toBe(404)
    expect((await fetch(`${origin}${STATUS_PATH}`)).status).toBe(404)
    expect((await fetch(`${origin}${CREDENTIALS_PATH}`)).status).toBe(404)
    expect(process.listenerCount('exit')).toBe(exitListeners)
    expect(app.warnings).toEqual([])
  })

  it('leaves out headless_browser_cookies with cookies off, while the browser service still gives in-process callers the cookies', async () => {
    const app = await mount({ web: false, resolved: true, config: () => ({ uploadDirs: [], cookies: false }) })
    expect(app.toolNames()).toEqual(TOOL_NAMES.filter(name => name !== 'headless_browser_cookies'))
    expect(typeof app.ctx.headlessBrowserJobBridge.browser.cookies).toBe('function')
    await app.fiber.dispose()
  })

  it('gives a composition without a Web server the browser tools and the bare page path to hand over to', async () => {
    const app = await mount({ web: false, resolved: true, config: () => ({ uploadDirs: [] }) })
    expect(app.toolNames()).toEqual(TOOL_NAMES)
    expect(await app.call('headless_browser_hand_over', { reason: 'sign in' }))
      .toEqual({ url: PAGE_PATH, holder: 'human', reason: 'sign in' })
    await app.fiber.dispose()
    expect(app.toolNames()).toEqual([])
    expect(readdirSync(app.root)).toEqual([])
  })

  it('sweeps once per minute, never overlaps, and stops when disposed or disabled', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const pending = Promise.withResolvers<undefined>()
    const holders: boolean[] = []
    const sweep = vi.spyOn(HeadlessBrowserSession.prototype, 'sweepIdleTabs')
      .mockImplementationOnce(async (keepActive) => { holders.push(keepActive?.() ?? true); await pending.promise })
      .mockRejectedValueOnce(new Error('cannot sweep'))
    try {
      const app = await mount({ web: false, config: () => ({ tabIdleMinutes: 1 }) })
      await vi.advanceTimersByTimeAsync(120_000)
      expect(sweep).toHaveBeenCalledTimes(1)
      // Nobody holds the take-over view, so the sweep may close the tab the caller left active.
      expect(holders).toEqual([false])
      pending.resolve(undefined)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(sweep).toHaveBeenCalledTimes(2)
      expect(app.warnings).toContainEqual(['headless-browser: sweeping idle tabs failed: %s', 'cannot sweep'])
      await app.fiber.dispose()
      const disabled = await mount({ web: false, config: () => ({ tabIdleMinutes: 0 }) })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(sweep).toHaveBeenCalledTimes(2)
      await disabled.fiber.dispose()
    } finally {
      pending.resolve(undefined)
      vi.useRealTimers()
    }
  })

  it('starts the audit from its configuration, and notes nothing before the browser has a tab', async () => {
    const app = await mount({ web: false, config: root => ({ auditMode: 'audit', auditDir: join(root, 'audits') }) })
    expect(await app.call('headless_browser_get_config', {})).toMatchObject({ default: { audit_mode: 'audit' } })
    expect(await app.call('headless_browser_set_config', { key: 'audit_mode', value: 'off' })).not.toHaveProperty('activeHand')
    await app.call('headless_browser_set_config', { key: 'audit_mode', value: 'audit' })
    expect(await app.call('headless_browser_wait', { seconds: 0 })).toEqual({ waited: 0 })
    expect(existsSync(join(app.root, 'audits'))).toBe(false)
    await app.fiber.dispose()
  })

  it('starts the browser settings from the humanize configuration', async () => {
    const app = await mount({ web: false, config: () => ({ humanize: true, humanizeSpeed: 'natural', humanizeSeed: 3 }) })
    expect(await app.call('headless_browser_get_config', {})).toMatchObject({
      default: { humanize: true, humanize_speed: 'natural', humanize_seed: 3 },
      activeHand: null,
    })
    expect(await app.call('headless_browser_set_config', { key: 'humanize_speed', value: 'fastest' }))
      .toMatchObject({ effective: { humanize_speed: 'fastest' }, activeHand: { seed: 3 } })
    await app.fiber.dispose()
  })

  it('logs the startup and re-arm failures without breaking browser tools', async () => {
    vi.spyOn(HeadlessBrowserSession.prototype, 'reconcileTabsOnBoot').mockRejectedValueOnce(new Error('cannot launch browser'))
    vi.spyOn(KeepaliveService.prototype, 'load').mockRejectedValueOnce(new Error('the keepalive file is locked'))
    const onRelaunch = vi.spyOn(HeadlessBrowserSession.prototype, 'onRelaunch')
    const app = await mount({
      web: false,
      prepare: (root) => { writeFileSync(join(root, 'file'), '') },
      config: root => ({ uploadDirs: [join(root, 'file', 'uploads')] }),
    })
    vi.spyOn(KeepaliveService.prototype, 'rearm').mockRejectedValueOnce(new Error('the new context is gone'))
    const relaunched = onRelaunch.mock.calls[0]?.[0]
    expect(relaunched).toBeDefined()
    relaunched?.()
    await vi.waitFor(() => {
      expect(app.warnings).toEqual(expect.arrayContaining([
        ['headless-browser: creating the upload directory %s failed: %s', join(app.root, 'file', 'uploads'), expect.any(String)],
        ['headless-browser: reconciling tabs on browser startup failed: %s', 'cannot launch browser'],
        ['headless-browser: arming the keepalives failed: %s', 'the keepalive file is locked'],
        ['headless-browser: re-arming the keepalives after a recovery failed: %s', 'the new context is gone'],
      ]))
    }, { timeout: 10_000 })
  })

  it('hands the live page and the keepalive visits to the plugin browser, and reports a browser that cannot start', async () => {
    const castTarget = vi.spyOn(HeadlessBrowserSession.prototype, 'castTarget').mockRejectedValue(new Error('the browser could not start'))
    const keepalivePage = vi.spyOn(HeadlessBrowserSession.prototype, 'keepalivePage').mockRejectedValue(new Error('the browser could not start'))
    const app = await mount({ web: true })

    const live = await liveUntilClosed(originOf(app))
    expect(castTarget).toHaveBeenCalled()
    expect(live.code).toBe(1011)
    expect(live.messages).toContainEqual({ type: 'error', message: 'the browser could not start' })

    const added = await app.call('headless_browser_keepalive', { action: 'add', url: 'https://example.com/' }) as { keepalive: { id: string } }
    await app.call('headless_browser_keepalive', { action: 'check', id: added.keepalive.id })
    expect(keepalivePage).toHaveBeenCalled()
    expect(app.keepalive).toContainEqual(expect.objectContaining({
      kind: 'error',
      id: added.keepalive.id,
      url: 'https://example.com/',
      state: 'error',
    }))
  })

  it('lists no live tabs and refuses resume before the browser starts', async () => {
    const app = await mount({ web: false })
    expect(await app.call('headless_browser_tabs', {})).toEqual({ tabs: [] })
    expect(await app.call('headless_browser_resume', { tab: 'stale' }))
      .toEqual({ error: 'no tab is open; reopen the page and refill the form' })
  })

  it.skipIf(!AVAILABLE)('marks a formerly open tab lost on boot and never assigns its id to a new page', async () => {
    const app = await mount({ web: false, prepare: (root) => {
      const dir = join(root, 'data', 'headless-browser')
      mkdirSync(dir, { recursive: true })
      const seen = '2026-01-01T00:00:00.000Z'
      writeFileSync(join(dir, 'tabs.json'), JSON.stringify({ version: 1, tabs: [{
        id: 'old-id', url: 'https://example.test/form', title: 'A form', firstSeenAt: seen, lastSeenAt: seen,
        openedBySessionId: 'old-session', status: 'open',
      }] }), { mode: 0o600 })
    } })
    const path = join(app.root, 'data', 'headless-browser', 'tabs.json')
    await vi.waitFor(() => {
      const contents: unknown = JSON.parse(readFileSync(path, 'utf8'))
      expect(contents).toMatchObject({ tabs: [{ id: 'old-id', status: 'lost' }, { url: 'about:blank', status: 'open' }] })
    }, { timeout: 20_000 })
    expect(await app.call('headless_browser_resume', { tab: 'old-id' }))
      .toEqual({ error: 'that tab is no longer open; list tabs with headless_browser_tabs, or reopen the page and refill the form' })
    expect(JSON.stringify(await app.call('headless_browser_tabs', {}))).not.toContain('old-id')
  }, 120_000)

  it.skipIf(!AVAILABLE)('runs a batch of browser steps through the registered tools and stops at a refused one', async () => {
    const app = await mount({ web: false })
    const page = 'data:text/html,<title>batch</title><input id="q" aria-label="Search"><button id="go" type="button">Delete account</button>'
    const result = await app.call('headless_browser_batch', { actions: [
      { name: 'headless_browser_open', input: { url: page } },
      { name: 'headless_browser_type', input: { selector: '#q', text: 'shoes' } },
      { name: 'headless_browser_key', input: { text: 'End' } },
      { name: 'headless_browser_click', input: { selector: '#go' } },
      { name: 'headless_browser_read', input: { selector: '#q' } },
    ] })
    expect(result).toMatchObject({
      results: [
        { name: 'headless_browser_open', result: { title: { content: 'batch' } } },
        { name: 'headless_browser_type', result: { typed: '#q' } },
        { name: 'headless_browser_key', result: { pressed: 'End' } },
        { name: 'headless_browser_click', result: { blocked: { rule: 'sensitive' } } },
      ],
      stoppedAt: 3,
      skipped: 1,
    })
  }, 120_000)

  it.skipIf(!AVAILABLE)('waits in one call until a page shows a new message, and reports a timeout as not met', async () => {
    const app = await mount({ web: false })
    const page = 'data:text/html,<title>chat</title><ul id="m"></ul><script>setTimeout(() => { document.getElementById("m").innerHTML = "<li>ada: lunch?</li>" }, 700)</script>'
    const { tab } = await app.call('headless_browser_open', { url: page }) as { tab: string }
    expect(await app.call('headless_browser_wait', { selector: 'li', interval: 0.2, tab })).toMatchObject({
      met: true, result: { content: '["ada: lunch?"]' },
    })
    expect(await app.call('headless_browser_wait', { code: 'document.querySelectorAll("li").length > 1', timeout: 0.5, interval: 0.2 }))
      .toEqual({ met: false, waited: expect.any(Number) as number })
  }, 120_000)

  it.skipIf(!AVAILABLE)('uploads a screenshot the snapshot tool saved to a file input, and no other file', async () => {
    const app = await mount({ web: false })
    const page = 'data:text/html,<title>avatar</title><input id="pic" type="file" onchange="document.title = this.files[0].name + \' \' + this.files[0].size">'
    await app.call('headless_browser_open', { url: page })
    const shot = await app.call('headless_browser_snapshot', {}) as { path: string }
    expect(await app.call('headless_browser_upload_image', { snapshot: shot.path, selector: '#pic', filename: 'me.png' }))
      .toMatchObject({ uploaded: { name: 'me.png' }, to: '#pic' })
    expect(await app.call('headless_browser_tabs', {})).toMatchObject({ tabs: [{ title: { content: expect.stringMatching(/^me\.png \d+$/u) as string } }] })
    expect(await app.call('headless_browser_upload_image', { snapshot: join(app.root, 'cookies.png'), selector: '#pic' }))
      .toMatchObject({ error: expect.stringContaining('is not a screenshot headless_browser_snapshot saved') as string })
  }, 120_000)

  it.skipIf(!AVAILABLE)('records the actions of a real page as a GIF, batch steps included, and exports it', async () => {
    const app = await mount({ web: false })
    await app.call('headless_browser_open', { url: 'data:text/html,<title>gif</title><body style="margin:0;height:100vh;background:#fff">' })
    expect(await app.call('headless_browser_gif', { action: 'start_recording' })).toEqual({ action: 'start_recording', recording: true, frames: 1 })
    await app.call('headless_browser_click', { x: 40, y: 40 })
    await app.call('headless_browser_batch', { actions: [
      { name: 'headless_browser_drag', input: { x: 10, y: 10, toX: 200, toY: 120 } },
      { name: 'headless_browser_key', input: { text: 'Escape' } },
    ] })
    expect(await app.call('headless_browser_gif', { action: 'stop_recording' })).toEqual({ action: 'stop_recording', recording: false, frames: 5 })
    const exported = await app.call('headless_browser_gif', { action: 'export', filename: 'run.gif' }) as { path: string; bytes: number }
    expect(exported).toMatchObject({ action: 'export', frames: 5, path: join(app.root, 'snapshots', 'run.gif') })
    const header = readFileSync(exported.path).subarray(0, 6).toString('latin1')
    expect(header).toBe('GIF89a')
  }, 120_000)

  it.skipIf(!AVAILABLE)('installs the exit hook with the first launch, publishes guard decisions, and removes the hook on dispose', async () => {
    const before = process.listeners('exit')
    const once = vi.spyOn(process, 'once')
    const app = await mount({ web: true })
    const origin = originOf(app)
    expect(await app.call('headless_browser_open', { url: 'data:text/html,<title>plugin</title><body style="margin:0;height:100vh">' }))
      .toMatchObject({ title: { content: 'plugin' } })
    const hooks = once.mock.calls.filter(([event]) => event === 'exit').map(([, listener]) => listener)
    expect(hooks).toHaveLength(1)
    expect(process.listeners('exit')).toEqual(expect.arrayContaining(hooks))

    expect(await app.call('headless_browser_click', { x: 20, y: 20 })).toMatchObject({ clicked: 'point (20, 20)' })
    expect(app.security).toEqual([expect.objectContaining({ kind: 'point', action: 'click', ref: 'point (20, 20)' })])
    const status = await (await fetch(`${origin}${STATUS_PATH}`)).json() as { launched: boolean; security: { events: unknown[] } }
    expect(status).toMatchObject({ launched: true, security: { events: [expect.objectContaining({ kind: 'point' })] } })

    await app.fiber.dispose()
    expect(app.toolNames()).toEqual([])
    for (const hook of hooks) expect(process.listeners('exit')).not.toContain(hook)
    // Playwright drops its own exit handler once the browser process has exited.
    await vi.waitFor(() => { expect(process.listeners('exit')).toEqual(before) }, { timeout: 10_000 })
  }, 120_000)

  it.skipIf(!AVAILABLE)('keeps a running agent\'s tab at the cap and frees it once that agent has ended', async () => {
    const page = 'data:text/html,<title>owned</title>'
    const agents = [{ id: 'other', status: 'running' }, { id: 'busy', status: 'running' }]
    const app = await mount({ web: false, config: () => ({ maxTabs: 1 }), agents })
    const first = await app.call('headless_browser_open', { url: page }, 'busy') as { tab: string }
    expect(await app.call('headless_browser_open', { url: page, newTab: true }, 'next'))
      .toMatchObject({ error: expect.stringContaining('at most 1 tabs') as string })
    agents[1] = { id: 'busy', status: 'idle' }
    const next = await app.call('headless_browser_open', { url: page, newTab: true }, 'next') as { tab: string }
    expect(next.tab).not.toBe(first.tab)
    expect(JSON.stringify(await app.call('headless_browser_tabs', {}))).not.toContain(first.tab)
  }, 120_000)
})
