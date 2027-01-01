import { mkdtemp, readdir, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CAPTURE_AREAS, CaptureFailure, capturePages, captureRequests, landingRequest, settleCapture, type CapturePage, type CaptureRequest,
} from '../src/capture-pages.ts'
import { CAPTURE_SOURCE, captureExpression } from '../src/capture-script.ts'
import * as ToolCourses from '../src/index.ts'

const ORIGIN = 'https://brightspace.nyu.edu'
const ROUTES: Record<string, string> = {
  content: `${ORIGIN}/d2l/le/content/627923/Home`,
  materials: `${ORIGIN}/d2l/le/content/627923/Home`,
  assignments: `${ORIGIN}/d2l/lms/dropbox/user/folders_list.d2l?ou=627923`,
  quizzes: `${ORIGIN}/d2l/lms/quizzing/user/quizzes_list.d2l?ou=627923`,
  discussions: `${ORIGIN}/d2l/le/627923/discussions/List`,
  grades: `${ORIGIN}/d2l/lms/grades/my_grades/main.d2l?ou=627923`,
}
const SECRET_ROW = 'Homework 5 — private row text'
const LOG = { info: vi.fn(), warn: vi.fn() }

function listCapture(rows: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    url: ROUTES['assignments'], main: true, auth_required: false, busy: false, paginated: false, notices: [],
    rows: Array.from({ length: rows }, (_, index) => ({ text: `${SECRET_ROW} ${index}`, cells: ['a', 'b'], header: false, links: [], grade_object_id: '', dom_id: '' })),
    ...extra,
  }
}

/** A page whose reads return `captures` in turn, then the last one again. */
class FakePage implements CapturePage {
  closed = 0
  gotos: string[] = []
  reads = 0
  #url = 'about:blank'
  constructor(
    readonly captures: unknown[],
    readonly options: { status?: number | undefined; landsOn?: string; movesTo?: string; gotoError?: string } = {},
  ) {}
  url(): string { return this.#url }
  async goto(url: string): Promise<number | undefined> {
    this.gotos.push(url)
    if (this.options.gotoError !== undefined) throw new Error(this.options.gotoError)
    this.#url = this.options.landsOn ?? url
    return 'status' in this.options ? this.options.status : 200
  }
  async evaluate(expression: string): Promise<unknown> {
    expect(expression).toContain(CAPTURE_SOURCE)
    const value = this.captures[Math.min(this.reads, this.captures.length - 1)]
    this.reads += 1
    if (this.options.movesTo !== undefined && this.reads > 1) this.#url = this.options.movesTo
    return value
  }
  async close(): Promise<void> { this.closed += 1 }
}

function request(area = 'assignments'): CaptureRequest {
  const parsed = landingRequest(area, ROUTES[area])
  if (parsed === undefined) throw new Error('fixture route refused')
  return parsed
}

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'courses-capture-'))
  LOG.info.mockClear()
  LOG.warn.mockClear()
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('landing routes', () => {
  it('accepts the landing route of every area and reads its org unit id', () => {
    for (const area of CAPTURE_AREAS) expect(landingRequest(area, ROUTES[area])).toEqual({ area, url: ROUTES[area], ou: '627923' })
    expect(landingRequest('grades', `${ORIGIN}/d2l/lms/grades/my_grades/main.d2l?ou=1234567890123456789`)?.ou).toBe('1234567890123456789')
  })

  it('refuses another host, scheme, port, credentials, path, query key, fragment, org unit id, or area', () => {
    const route = ROUTES['assignments'] as string
    for (const url of [
      route.replace('brightspace.nyu.edu', 'brightspace.nyu.edu.example.com'),
      route.replace('brightspace.nyu.edu', 'evil.example'),
      route.replace('https:', 'http:'),
      route.replace('brightspace.nyu.edu', 'brightspace.nyu.edu:8443'),
      route.replace('https://', 'https://user:pw@'),
      route.replace('folders_list', 'folder_submit_files'),
      `${route}&db=1`,
      `${route}#top`,
      route.replace('627923', '0627923'),
      route.replace('627923', '0'),
      route.replace('627923', '12345678901234567890'),
      ROUTES['content'],
    ]) expect(landingRequest('assignments', url)).toBeUndefined()
    expect(landingRequest('content', `${ROUTES['content']}?ou=1`)).toBeUndefined()
    expect(landingRequest('discussions', `${ORIGIN}/d2l/le/627923/discussions/List/`)).toBeUndefined()
    expect(landingRequest('announcements', `${ORIGIN}/d2l/lms/news/main.d2l?ou=627923`)).toBeUndefined()
    expect(landingRequest('announcement_detail', ROUTES['grades'])).toBeUndefined()
    expect(landingRequest(5, ROUTES['assignments'])).toBeUndefined()
    expect(landingRequest('grades', null)).toBeUndefined()
  })

  it('refuses the whole list by entry index, never echoing the url, and bounds its length', () => {
    expect(() => captureRequests([])).toThrow('give 1 to 20 pages')
    expect(() => captureRequests('x')).toThrow('give 1 to 20 pages')
    expect(() => captureRequests(Array.from({ length: 21 }, () => ({ area: 'grades', url: ROUTES['grades'] })))).toThrow('give 1 to 20 pages')
    const bad = `${ORIGIN}/d2l/home/secret-path`
    let message = ''
    try {
      captureRequests([{ area: 'grades', url: ROUTES['grades'] }, { area: 'grades', url: bad }, null])
    } catch (error: unknown) {
      message = (error as Error).message
    }
    expect(message).toContain('pages[1]')
    expect(message).not.toContain('secret-path')
    expect(() => captureRequests([null])).toThrow('pages[0]')
    expect(captureRequests([{ area: 'quizzes', url: ROUTES['quizzes'] }])).toEqual([request('quizzes')])
  })
})

describe('capture script', () => {
  it('is one function expression called with the area as JSON', () => {
    expect(CAPTURE_SOURCE.startsWith('area => {')).toBe(true)
    const expression = captureExpression('grades')
    expect(expression.endsWith('("grades")')).toBe(true)
    expect(() => new Script(expression)).not.toThrow()
    expect(CAPTURE_SOURCE).not.toContain('announce')
  })
})

describe('settling a page', () => {
  const signal = new AbortController().signal

  it('accepts a capture only after it held unchanged, past loading and changing reads', async () => {
    const page = new FakePage([{ main: false, auth_required: false }, listCapture(1, { busy: true }), listCapture(1), listCapture(2)])
    const settled = await settleCapture(page, request(), 5000, signal)
    expect(settled).toMatchObject({ rows: 2, finalUrl: ROUTES['assignments'], status: 200 })
    expect(page.reads).toBeGreaterThanOrEqual(7)
    expect(page.gotos).toEqual([ROUTES['assignments']])
  })

  it('fails at the deadline when the capture never holds or stays busy', async () => {
    let tick = 0
    const changing = new FakePage([])
    changing.evaluate = async () => listCapture(1, { notices: [String(tick++)] })
    await expect(settleCapture(changing, request(), 1000, signal)).rejects.toThrow('did not show stable content before the timeout')
    await expect(settleCapture(new FakePage([listCapture(1, { busy: true })]), request(), 1000, signal)).rejects.toThrow('before the timeout')
  })

  it('never accepts a sign-in page or a page that left its route', async () => {
    await expect(settleCapture(new FakePage([{ main: true, auth_required: true }]), request(), 2000, signal)).rejects.toThrow('requires sign-in')
    await expect(settleCapture(new FakePage([listCapture(1)], { landsOn: 'https://shibboleth.nyu.edu/idp/profile/SAML2' }), request(), 2000, signal)).rejects.toThrow('requires sign-in')
    await expect(settleCapture(new FakePage([listCapture(1)], { landsOn: `${ORIGIN}/d2l/login?target=x` }), request(), 2000, signal)).rejects.toThrow('requires sign-in')
    await expect(settleCapture(new FakePage([listCapture(1)], { landsOn: `${ORIGIN}/d2l/home/627923` }), request(), 2000, signal)).rejects.toThrow('left the requested page')
    await expect(settleCapture(new FakePage([listCapture(1)], { landsOn: 'not a url' }), request(), 2000, signal)).rejects.toThrow('requires sign-in')
    await expect(settleCapture(new FakePage([listCapture(1)], { movesTo: `${ORIGIN}/d2l/home` }), request(), 2000, signal)).rejects.toThrow('left the requested page')
  })

  it('keeps a missing status as null, accepts a fragment the page adds, and refuses another status', async () => {
    expect((await settleCapture(new FakePage([listCapture(0)], { status: undefined }), request(), 5000, signal)).status).toBeNull()
    expect((await settleCapture(new FakePage([listCapture(0)], { landsOn: `${ROUTES['assignments']}#main` }), request(), 5000, signal)).finalUrl).toContain('#main')
    await expect(settleCapture(new FakePage([listCapture(1)], { status: 404 }), request(), 2000, signal)).rejects.toThrow('HTTP 404')
  })

  it('refuses a malformed capture and one past the collector\'s bounds', async () => {
    const row = (fields: Record<string, unknown>) => listCapture(0, { rows: [{ text: 'x', cells: [], links: [], ...fields }] })
    for (const value of [null, [], 'x', { main: 'yes', auth_required: false }, listCapture(0, { rows: 'none' }), listCapture(0, { busy: 'no' }), listCapture(0, { notices: null }), row({ text: 5 }), listCapture(0, { rows: [null] })]) {
      await expect(settleCapture(new FakePage([value]), request(), 2000, signal)).rejects.toThrow('the capture was malformed')
    }
    await expect(settleCapture(new FakePage([listCapture(1001)]), request(), 2000, signal)).rejects.toThrow('the page exceeded the capture bounds')
    await expect(settleCapture(new FakePage([listCapture(0, { notices: Array.from({ length: 5001 }, () => 'n') })]), request(), 2000, signal)).rejects.toThrow('the page exceeded')
    for (const fields of [{ text: 'x'.repeat(65_537) }, { cells: Array.from({ length: 65 }, () => 'c') }, { links: Array.from({ length: 129 }, () => ({ text: '', href: '' })) }]) {
      await expect(settleCapture(new FakePage([row(fields)]), request(), 2000, signal)).rejects.toThrow('a row exceeded the capture bounds')
    }
    expect((await settleCapture(new FakePage([listCapture(1000)]), request(), 5000, signal)).rows).toBe(1000)
  })
})

describe('capturing pages', () => {
  it('writes the versioned capture file owner-only and atomically, and answers counts only', async () => {
    const captures = join(dir, 'nested', 'captures')
    const page = new FakePage([listCapture(3)])
    const settings = { capturesDir: captures, timeoutMs: 5000 }
    const result = await capturePages(async () => page, [request()], settings, new AbortController().signal, LOG)
    expect(result).toEqual({ captured: [{ area: 'assignments', url: ROUTES['assignments'], rows: 3 }], failed: [] })
    expect(JSON.stringify(result)).not.toContain(SECRET_ROW)
    expect(page.closed).toBe(1)
    const file = join(captures, 'assignments-627923.json')
    const body = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    expect(Object.keys(body)).toEqual(['schema_version', 'area', 'url', 'final_url', 'status', 'captured_at', 'capture'])
    expect(body).toMatchObject({ schema_version: 1, area: 'assignments', url: ROUTES['assignments'], final_url: ROUTES['assignments'], status: 200, capture: listCapture(3) })
    expect(String(body['captured_at'])).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u)
    if (process.platform !== 'win32') {
      expect((await stat(file)).mode & 0o777).toBe(0o600)
      expect((await stat(captures)).mode & 0o777).toBe(0o700)
    }
    expect(await readdir(captures)).toEqual(['assignments-627923.json'])
    const logged = /^tool-courses: courses_capture_pages assignments ou=627923 captured 3 rows in \d+ms$/u
    expect(LOG.info).toHaveBeenCalledWith(expect.stringMatching(logged))
    expect(JSON.stringify(LOG.info.mock.calls)).not.toContain(SECRET_ROW)
  })

  it('removes the old capture of a page that fails, closes the page, and logs the reason', async () => {
    await writeFile(join(dir, 'grades-627923.json'), '{"stale":true}')
    const page = new FakePage([{ main: true, auth_required: true }])
    const result = await capturePages(async () => page, [request('grades')], { capturesDir: dir, timeoutMs: 2000 }, new AbortController().signal, LOG)
    expect(result).toEqual({ captured: [], failed: [{ area: 'grades', url: ROUTES['grades'], error: 'requires sign-in' }] })
    expect(page.closed).toBe(1)
    expect(await readdir(dir)).toEqual([])
    expect(LOG.warn).toHaveBeenCalledWith('tool-courses: courses_capture_pages grades ou=627923 failed: requires sign-in')
  })

  it('reports a browser that cannot open a page or load it, and goes on with the next page', async () => {
    const broken = new FakePage([listCapture(1)], { gotoError: `net::ERR_CONNECTION_RESET\n${'x'.repeat(400)}` })
    const opens = [async () => { throw new Error('the browser could not start') }, async () => broken, async () => new FakePage([listCapture(1)])]
    const result = await capturePages(async () => await (opens.shift() as () => Promise<CapturePage>)(), [request('grades'), request('quizzes'), request('content')], { capturesDir: dir, timeoutMs: 5000 }, new AbortController().signal, LOG)
    expect(result.failed).toEqual([
      { area: 'grades', url: ROUTES['grades'], error: 'the browser could not start' },
      { area: 'quizzes', url: ROUTES['quizzes'], error: 'net::ERR_CONNECTION_RESET' },
    ])
    expect(result.captured).toEqual([{ area: 'content', url: ROUTES['content'], rows: 1 }])
    expect(broken.closed).toBe(1)
  })

  it('cuts a long failure line and logs a page that will not close or a stale file that will not go', async () => {
    const page = new FakePage([listCapture(1)], { gotoError: 'y'.repeat(400) })
    page.close = async () => { throw new Error('already gone') }
    await mkdir(join(dir, 'quizzes-627923.json', 'blocker'), { recursive: true })
    const result = await capturePages(async () => page, [request('quizzes')], { capturesDir: join(dir, 'quizzes-627923.json', 'blocker', 'x'), timeoutMs: 2000 }, new AbortController().signal, LOG)
    expect(result.failed[0]?.error).toHaveLength(160)
    expect(LOG.warn).toHaveBeenCalledWith('tool-courses: courses_capture_pages could not close the page: already gone')
    const blocked = new FakePage([{ main: true, auth_required: true }])
    await capturePages(async () => blocked, [request('quizzes')], { capturesDir: dir, timeoutMs: 2000 }, new AbortController().signal, LOG)
    expect(LOG.warn).toHaveBeenCalledWith(expect.stringContaining('could not remove the old quizzes-627923 capture'))
  })

  it('fails a capture it cannot write and leaves no temporary file', async () => {
    await writeFile(join(dir, 'file'), 'x')
    const result = await capturePages(async () => new FakePage([listCapture(1)]), [request()], { capturesDir: join(dir, 'file'), timeoutMs: 5000 }, new AbortController().signal, LOG)
    expect(result.failed).toHaveLength(1)
    const target = join(dir, 'assignments-627923.json')
    await mkdir(target)
    const open = async () => new FakePage([listCapture(1)])
    const again = await capturePages(open, [request()], { capturesDir: dir, timeoutMs: 5000 }, new AbortController().signal, LOG)
    expect(again.failed).toHaveLength(1)
    expect((await readdir(dir)).filter(name => name.endsWith('.tmp'))).toEqual([])
  })

  it('stops between reads when aborted, closes the page, and counts the rest as cancelled', async () => {
    await writeFile(join(dir, 'quizzes-627923.json'), '{"stale":true}')
    const controller = new AbortController()
    let tick = 0
    const page = new FakePage([])
    page.evaluate = async () => {
      if (tick === 2) setTimeout(() => { controller.abort(new Error('stopped')) }, 20)
      return listCapture(1, { notices: [String(tick++)] })
    }
    const second = new FakePage([listCapture(1)])
    const pages = [page, second]
    const result = await capturePages(async () => pages.shift() as FakePage, [request('grades'), request('quizzes')], { capturesDir: dir, timeoutMs: 10_000 }, controller.signal, LOG)
    expect(result.failed).toEqual([
      { area: 'grades', url: ROUTES['grades'], error: 'cancelled' },
      { area: 'quizzes', url: ROUTES['quizzes'], error: 'cancelled' },
    ])
    expect(page.closed).toBe(1)
    expect(second.gotos).toEqual([])
    expect(await readdir(dir)).toEqual([])
  })

  it('stops before opening a page when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const open = vi.fn(async () => new FakePage([listCapture(1)]))
    const page = new FakePage([listCapture(1)])
    await expect(settleCapture(page, request(), 1000, controller.signal)).rejects.toThrow()
    expect(page.gotos).toEqual([])
    expect((await capturePages(open, [request()], { capturesDir: dir, timeoutMs: 1000 }, controller.signal, LOG)).failed[0]?.error).toBe('cancelled')
    expect(open).not.toHaveBeenCalled()
  })
})

describe('courses_capture_pages tool', () => {
  const contexts: Context[] = []
  afterEach(async () => {
    await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  })

  async function mount(options: { bridge: boolean; config?: Partial<ToolCourses.Config> }) {
    const ctx = new Context()
    contexts.push(ctx)
    const logs: string[] = []
    ctx.logger.exporter({ levels: { default: 3 }, export: (message) => { logs.push(`${message.type}: ${String(message.args[0])}`) } })
    ctx.provide('systemPrompt', { tools: () => () => {} } as never)
    await ctx.use(ToolRuntime)
    await ctx.use(NativeToolRegistry)
    ctx.provide('courses', { api: { call: vi.fn() }, timeZone: 'America/New_York' } as never)
    const pages: FakePage[] = []
    const keepalivePage = vi.fn(async () => {
      const page = new FakePage([listCapture(2)])
      pages.push(page)
      return page
    })
    if (options.bridge) ctx.provide('headlessBrowserJobBridge', { browser: { keepalivePage } } as never)
    const fiber = ctx.use(ToolCourses, (options.config ?? { capturesDir: dir, timeoutMs: 5000 }) as ToolCourses.Config)
    await fiber
    const run = async (args: unknown) => {
      const outcome = await ctx.tools.execute({ signal: new AbortController().signal, calls: [{ type: 'tool-call', id: ToolCallId('capture-call'), name: 'courses_capture_pages', arguments: JSON.stringify(args) }] })
      return outcome.results[0]!.result
    }
    return { ctx, fiber, run, keepalivePage, pages, logs }
  }

  it('registers only when the shared headless browser is mounted, and goes away with the plugin', async () => {
    const without = await mount({ bridge: false })
    expect(without.ctx.tools.get('courses_capture_pages')).toBeUndefined()
    expect(without.ctx.tools.get('courses_deadlines')).toBeDefined()
    const { ctx, fiber } = await mount({ bridge: true })
    expect(ctx.tools.get('courses_capture_pages')?.presentCall?.({ pages: [{ area: 'grades', url: ROUTES['grades'] }] })).toEqual({ card: 'generic', title: 'Capture 1 course page', kind: 'read' })
    expect(ctx.tools.get('courses_capture_pages')?.presentCall?.({ pages: [] })).toEqual({ card: 'generic', title: 'Capture 0 course pages', kind: 'read' })
    await fiber.dispose()
    expect(ctx.tools.get('courses_capture_pages')).toBeUndefined()
  })

  it('captures through the bridge\'s offscreen page and answers counts, never page text', async () => {
    const { run, keepalivePage, pages, logs } = await mount({ bridge: true })
    const result = await run({ pages: [{ area: 'assignments', url: ROUTES['assignments'] }] })
    expect(result).toMatchObject({ value: { captured: [{ area: 'assignments', url: ROUTES['assignments'], rows: 2 }], failed: [] } })
    expect(JSON.stringify(result)).not.toContain(SECRET_ROW)
    expect(keepalivePage).toHaveBeenCalledTimes(1)
    expect(pages[0]?.closed).toBe(1)
    expect(logs.some(line => line.startsWith('info: tool-courses: courses_capture_pages assignments ou=627923 captured 2 rows in '))).toBe(true)
  })

  it('refuses a page outside the allowed routes before it uses the browser', async () => {
    const { run, keepalivePage, logs } = await mount({ bridge: true })
    const result = await run({ pages: [{ area: 'assignments', url: ROUTES['assignments'] }, { area: 'grades', url: 'https://evil.example/grades' }] })
    expect(result).toMatchObject({ value: { error: expect.stringContaining('pages[1]') as string } })
    expect(JSON.stringify(result)).not.toContain('evil.example')
    expect(keepalivePage).not.toHaveBeenCalled()
    expect(logs.some(line => line.startsWith('warn: tool-courses: courses_capture_pages refused: pages[1]'))).toBe(true)
  })

  it('tells the model when to call it and that it only reads', async () => {
    const { ctx } = await mount({ bridge: true })
    const description = ctx.tools.getAll().find(schema => schema.name === 'courses_capture_pages')?.description ?? ''
    expect(description).toContain('pages_needed')
    expect(description).toContain('it clicks, types and submits nothing')
    expect(description).toContain('not to you')
  })

  it('fails loud at load on a relative captures directory and resolves the default under the DSH home', async () => {
    await expect(mount({ bridge: true, config: { capturesDir: 'captures', timeoutMs: 5000 } })).rejects.toThrow('capturesDir must be an absolute path')
    const home = process.env['DSH_HOME']
    process.env['DSH_HOME'] = dir
    try {
      const { run } = await mount({ bridge: true, config: { timeoutMs: 5000 } })
      await run({ pages: [{ area: 'grades', url: ROUTES['grades'] }] })
      expect(await readdir(join(dir, 'data', 'courses', 'captures'))).toEqual(['grades-627923.json'])
    } finally {
      if (home === undefined) delete process.env['DSH_HOME']
      else process.env['DSH_HOME'] = home
    }
  })

  it('validates its configuration bounds', () => {
    expect(ToolCourses.Config({} as ToolCourses.Config)).toMatchObject({ timeoutMs: 20_000 })
    expect(() => ToolCourses.Config({ timeoutMs: 999 } as ToolCourses.Config)).toThrow()
    expect(() => ToolCourses.Config({ timeoutMs: 120_001 } as ToolCourses.Config)).toThrow()
  })
})

describe('capture failure', () => {
  it('is an Error with the reason as its message', () => {
    expect(new CaptureFailure('requires sign-in')).toBeInstanceOf(Error)
  })
})
