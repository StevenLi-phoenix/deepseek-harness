import type { ChildProcess } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as ToolCourses from '../src/index.ts'
import {
  COLLECTOR_LAUNCHER,
  CollectorProblem,
  collectorRequest,
  runCollector,
  runLauncher,
  withoutSecrets,
  type CollectorSettings,
  type DomainCookies,
} from '../src/run-collector.ts'

const BS_VALUE = 'bs-session-value-0123456789'
const GS_VALUE = 'gs-session-value-9876543210'
const LOG = { info: vi.fn(), warn: vi.fn() }

/** The fake launcher: what it does is the `mode` file beside it, since its environment is the tool's. */
const LAUNCHER = `#!/bin/sh
mode=$(cat mode)
case "$mode" in
  ok)
    printf 'Courses collector report\\nargs:'
    for a in "$@"; do printf ' [%s]' "$a"; done
    printf '\\nbs=%s gs=%s home=%s token=%s\\n' "\${BS_COOKIE:-none}" "\${GS_COOKIE:-none}" "$DSH_HOME" "\${TEST_COLLECTOR_TOKEN:-none}" ;;
  leak) echo "courses-collector: refused cookie $BS_COOKIE" >&2; exit 2 ;;
  stdout) echo "only on stdout"; exit 3 ;;
  silent) exit 4 ;;
  big) i=0; while [ $i -lt 400 ]; do echo "line $i of a long summary"; i=$((i+1)); done; i=0; while [ $i -lt 400 ]; do echo "err $i" >&2; i=$((i+1)); done; exit 5 ;;
  hang) sleep 30 ;;
  stubborn) trap '' TERM; sleep 30 ;;
  self) kill -9 $$ ;;
esac
`

let dir: string
let collectorDir: string

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'run-collector-'))
  collectorDir = join(dir, 'collector')
  await mkdir(collectorDir, { recursive: true })
  await writeFile(join(collectorDir, COLLECTOR_LAUNCHER), LAUNCHER, { mode: 0o755 })
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

afterEach(() => {
  LOG.info.mockClear()
  LOG.warn.mockClear()
})

async function mode(value: string): Promise<void> {
  await writeFile(join(collectorDir, 'mode'), value)
}

function settings(extra: Partial<CollectorSettings> = {}): CollectorSettings {
  return {
    collectorDir, reportsDir: join(dir, 'reports'), capturesDir: join(dir, 'captures'), dshHome: join(dir, 'home'),
    timeoutMs: 10_000, outputBytes: 16_384, graceMs: 100, ...extra,
  }
}

const SESSIONS: Record<string, DomainCookies> = {
  'brightspace.nyu.edu': { cookies: [{ value: BS_VALUE }, { value: '1' }], toHeader: `d2lSessionVal=${BS_VALUE}; flag=1` },
  'gradescope.com': { cookies: [{ value: GS_VALUE }], toHeader: `_gradescope_session=${GS_VALUE}` },
}

function cookiesFrom(sessions: Record<string, DomainCookies>) {
  return vi.fn(async (domain: string) => sessions[domain] ?? { cookies: [], toHeader: '' })
}

describe('collector arguments', () => {
  const where = { reportsDir: '/r', capturesDir: '/c' }

  it('builds the daily run, the six-hour run, a narrowed merge rerun, and an acknowledgement', () => {
    expect(collectorRequest({}, where)).toEqual({ argv: ['--report', '/r/collector-report.json', '--captures', '/c'], ack: false, report: '/r/collector-report.json', gradescope: true })
    expect(collectorRequest({ report: 'assignments', areas: ['assignments', 'quizzes', 'gradescope'] }, where)).toMatchObject({
      argv: ['--report', '/r/collector-report-assignments.json', '--captures', '/c', '--areas', 'assignments,quizzes,gradescope'], gradescope: true,
    })
    expect(collectorRequest({ areas: ['content'], courses: ['ml', 'cs-101'], merge_report: true, dry_run: true }, where)).toEqual({
      argv: ['--report', '/r/collector-report.json', '--captures', '/c', '--areas', 'content', '--course', 'ml', '--course', 'cs-101', '--merge-report', '--dry-run'],
      ack: false, report: '/r/collector-report.json', gradescope: false,
    })
    expect(collectorRequest({ ack: ['announcement-123.v2', 'x_1'], dry_run: false }, where)).toEqual({ argv: ['--ack', 'announcement-123.v2', 'x_1'], ack: true, report: undefined, gradescope: false })
    expect(collectorRequest({ ack: ['k'], dry_run: true }, where).argv).toEqual(['--ack', 'k', '--dry-run'])
  })

  it('refuses anything that could be an option, a shell fragment, or a path, naming the argument', () => {
    const refused = (args: Record<string, unknown>) => {
      try {
        collectorRequest(args, where)
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(CollectorProblem)
        return (error as Error).message
      }
      throw new Error('accepted')
    }
    expect(refused({ courses: ['--config=/etc/x'] })).toBe('courses[0] is not valid: each entry is a configured course slug (lowercase letters, digits and hyphens); send [] for all courses')
    expect(refused({ courses: ['ml', 'a;rm -rf ~'] })).toBe('courses[1] is not valid: each entry is a configured course slug (lowercase letters, digits and hyphens); send [] for all courses')
    expect(refused({ courses: ['../x'] })).toBe('courses[0] is not valid: each entry is a configured course slug (lowercase letters, digits and hyphens); send [] for all courses')
    expect(refused({ courses: [7] })).toBe('courses[0] is not valid: each entry is a configured course slug (lowercase letters, digits and hyphens); send [] for all courses')
    expect(refused({ courses: ['ml', 'ml'] })).toBe('courses repeats an entry; send each once')
    expect(refused({ courses: 'ml' })).toBe('courses takes a list of at most 50 entries, each a configured course slug (lowercase letters, digits and hyphens); send [] for all courses')
    expect(refused({ areas: ['assignments', 'everything'] })).toMatch(/^areas\[1\] is not valid: each entry is one of assignments, .*; send \[\] for all areas$/u)
    expect(refused({ ack: ['-x'] })).toBe('ack[0] is not valid: each entry is a to_read key from the report; send [] when not acknowledging')
    expect(refused({ ack: Array.from({ length: 201 }, (_, i) => `k${i}`) })).toMatch(/^ack takes a list of at most 200 entries/u)
    const ackOnly = 'ack only acknowledges keys: send areas [], courses [] and merge_report false with it, or run the collector without ack first'
    expect(refused({ ack: ['k'], areas: ['content'] })).toBe(ackOnly)
    expect(refused({ ack: ['k'], courses: ['ml'] })).toBe(ackOnly)
    expect(refused({ ack: ['k'], merge_report: true })).toBe(ackOnly)
    expect(refused({ report: '../../etc/passwd' })).toBe('report must be one of daily, assignments, check, or left out for daily')
    expect(refused({ report: 'toString' })).toBe('report must be one of daily, assignments, check, or left out for daily')
    expect(refused({ dry_run: 'yes' })).toBe('dry_run must be true or false')
    expect(refused({ captures: '/tmp' })).toBe('unknown argument "captures"; the arguments are report, areas, courses, merge_report, dry_run, ack')
  })

  it('reads the empty forms a model sends for every optional argument as not given', () => {
    const daily = collectorRequest({}, where)
    // The exact argument objects the deployed agent sent on 2026-12-05 (Session session-d74761f2), refused then.
    expect(collectorRequest({ ack: [], areas: [], courses: [], dry_run: false, merge_report: false, report: 'daily' }, where)).toEqual(daily)
    expect(collectorRequest({ ack: [], areas: ['assignments'], courses: [], dry_run: true, merge_report: false, report: 'daily' }, where)).toEqual({
      argv: ['--report', '/r/collector-report.json', '--captures', '/c', '--areas', 'assignments', '--dry-run'], ack: false, report: '/r/collector-report.json', gradescope: false,
    })
    expect(collectorRequest({ ack: [], areas: ['assignments'], courses: ['pt'], dry_run: false, merge_report: false, report: 'daily' }, where).argv)
      .toEqual(['--report', '/r/collector-report.json', '--captures', '/c', '--areas', 'assignments', '--course', 'pt'])
    expect(collectorRequest({ ack: [''], areas: ['assignments'], courses: ['pt'], dry_run: false, merge_report: false, report: 'daily' }, where).ack).toBe(false)
    const all = ['assignments', 'announcements', 'content', 'grades', 'discussions', 'quizzes', 'materials', 'gradescope']
    expect(collectorRequest({ ack: [], areas: all, courses: ['pt', 'gd', 'hci', 'ml', 'dp', 'els', 'tch'], dry_run: false, merge_report: false, report: 'daily' }, where).argv)
      .toEqual(['--report', '/r/collector-report.json', '--captures', '/c', '--areas', all.join(','), ...['pt', 'gd', 'hci', 'ml', 'dp', 'els', 'tch'].flatMap(c => ['--course', c])])
    // The merge rerun DAILY.md describes after courses_capture_pages, as a model fills it.
    expect(collectorRequest({ ack: [], areas: ['assignments', 'discussions'], courses: ['hci', 'ml'], dry_run: false, merge_report: true, report: 'daily' }, where).argv)
      .toEqual(['--report', '/r/collector-report.json', '--captures', '/c', '--areas', 'assignments,discussions', '--course', 'hci', '--course', 'ml', '--merge-report'])
    // An acknowledgement with every other argument empty, and with the report filled in; null and empty text are not given either.
    expect(collectorRequest({ ack: ['k1'], areas: [], courses: [], dry_run: false, merge_report: false, report: 'daily' }, where).argv).toEqual(['--ack', 'k1'])
    expect(collectorRequest({ ack: null, areas: null, courses: [''], dry_run: null, merge_report: null, report: '' }, where)).toEqual(daily)
  })

  it('replaces every cookie value and header in a text, but not a short flag value', () => {
    expect(withoutSecrets(`a d2l=${BS_VALUE}; flag=1 b ${BS_VALUE}`, [`d2l=${BS_VALUE}; flag=1`, BS_VALUE, '1'])).toBe('a ‹cookie› b ‹cookie›')
    expect(withoutSecrets('nothing here', [])).toBe('nothing here')
  })
})

describe('running the collector', () => {
  it('gives the cookies to the launcher in its environment only, without the service secrets, and answers the summary and report path', async () => {
    await mode('ok')
    process.env['TEST_COLLECTOR_TOKEN'] = 'service-secret'
    process.env['DSH_TEST_ONLY'] = 'x'
    try {
      const cookies = cookiesFrom(SESSIONS)
      const answer = await runCollector({ report: 'assignments', areas: ['assignments', 'gradescope'] }, cookies, settings(), new AbortController().signal, new Set(), LOG)
      expect(cookies.mock.calls.map(call => call[0])).toEqual(['brightspace.nyu.edu', 'gradescope.com'])
      expect(answer).toEqual({
        exit_code: 0,
        report: join(dir, 'reports', 'collector-report-assignments.json'),
        summary: [
          'Courses collector report',
          `args: [--report] [${join(dir, 'reports', 'collector-report-assignments.json')}] [--captures] [${join(dir, 'captures')}] [--areas] [assignments,gradescope]`,
          `bs=‹cookie› gs=‹cookie› home=${join(dir, 'home')} token=none`,
        ].join('\n'),
      })
      expect(JSON.stringify(answer)).not.toContain(BS_VALUE)
      expect(LOG.info.mock.calls[0]?.[0])
        .toMatch(/^tool-courses: courses_run_collector run ended with 0 after \d+s \(timed out: false, cancelled: false\)$/u)
    } finally {
      delete process.env['TEST_COLLECTOR_TOKEN']
      delete process.env['DSH_TEST_ONLY']
    }
  })

  it('needs no Gradescope session when the run leaves Gradescope out, and notes a missing one when it does not', async () => {
    await mode('ok')
    const brightspaceOnly = cookiesFrom({ 'brightspace.nyu.edu': SESSIONS['brightspace.nyu.edu']! })
    const narrow = await runCollector({ areas: ['content'] }, brightspaceOnly, settings(), new AbortController().signal, new Set(), LOG)
    expect(brightspaceOnly).toHaveBeenCalledTimes(1)
    expect(narrow).not.toHaveProperty('notes')
    const all = await runCollector({}, brightspaceOnly, settings(), new AbortController().signal, new Set(), LOG)
    expect(all).toMatchObject({ exit_code: 0, notes: [expect.stringContaining('no session for gradescope.com') as string] })
    expect((all as { summary: string }).summary).toContain('gs=none')
  })

  it('does not start without a Brightspace session, and says which site to sign in to', async () => {
    await mode('ok')
    const answer = await runCollector({}, cookiesFrom({}), settings(), new AbortController().signal, new Set(), LOG)
    expect(answer).toEqual({ error: expect.stringContaining('no session for brightspace.nyu.edu, so the collector did not run') as string })
    expect(LOG.warn).toHaveBeenCalledWith('tool-courses: courses_run_collector found no browser session for brightspace.nyu.edu')
  })

  it('answers a browser that cannot give cookies with the site and its reason', async () => {
    const failing = vi.fn(async () => { throw new Error('browser is closed') })
    expect(await runCollector({}, failing, settings(), new AbortController().signal, new Set(), LOG))
      .toEqual({ error: expect.stringContaining('could not give the session of brightspace.nyu.edu (browser is closed)') as string })
  })

  it('acknowledges keys without reading any cookie and without a report path', async () => {
    await mode('ok')
    const cookies = cookiesFrom(SESSIONS)
    const answer = await runCollector({ ack: ['k1', 'k2'] }, cookies, settings(), new AbortController().signal, new Set(), LOG)
    expect(cookies).not.toHaveBeenCalled()
    expect(answer).toEqual({ exit_code: 0, summary: expect.stringContaining('args: [--ack] [k1] [k2]\nbs=none gs=none') as string })
  })

  it('refuses bad arguments before it touches the browser or the launcher', async () => {
    const cookies = cookiesFrom(SESSIONS)
    expect(await runCollector({ courses: ['$(id)'] }, cookies, settings(), new AbortController().signal, new Set(), LOG)).toEqual({ error: 'courses[0] is not valid: each entry is a configured course slug (lowercase letters, digits and hyphens); send [] for all courses' })
    expect(cookies).not.toHaveBeenCalled()
    expect(LOG.warn).toHaveBeenCalledWith('tool-courses: courses_run_collector refused: courses[0] is not valid: each entry is a configured course slug (lowercase letters, digits and hyphens); send [] for all courses')
  })

  it('answers a missing or broken launcher with its path', async () => {
    const missing = await runCollector({}, cookiesFrom(SESSIONS), settings({ collectorDir: join(dir, 'absent') }), new AbortController().signal, new Set(), LOG)
    expect(missing).toEqual({ error: expect.stringContaining(`${join(dir, 'absent', COLLECTOR_LAUNCHER)} is missing or not executable`) as string })
    const broken = join(dir, 'broken')
    await mkdir(broken, { recursive: true })
    await writeFile(join(broken, COLLECTOR_LAUNCHER), '#!/nonexistent/interpreter\n')
    await chmod(join(broken, COLLECTOR_LAUNCHER), 0o755)
    expect(await runCollector({}, cookiesFrom(SESSIONS), settings({ collectorDir: broken }), new AbortController().signal, new Set(), LOG))
      .toEqual({ error: expect.stringMatching(/^The collector could not start: .*ENOENT/u) as string })
  })

  it('answers a failed run with the launcher\'s message and exit code, never a cookie it repeats', async () => {
    await mode('leak')
    const leak = await runCollector({}, cookiesFrom(SESSIONS), settings(), new AbortController().signal, new Set(), LOG)
    expect(leak).toEqual({ error: 'The collector exited with 2: courses-collector: refused cookie ‹cookie›', exit_code: 2 })
    await mode('stdout')
    expect(await runCollector({}, cookiesFrom(SESSIONS), settings(), new AbortController().signal, new Set(), LOG)).toEqual({ error: 'The collector exited with 3: only on stdout', exit_code: 3 })
    await mode('silent')
    expect(await runCollector({}, cookiesFrom(SESSIONS), settings(), new AbortController().signal, new Set(), LOG)).toEqual({ error: 'The collector exited with 4', exit_code: 4 })
    await mode('self')
    expect(await runCollector({}, cookiesFrom(SESSIONS), settings(), new AbortController().signal, new Set(), LOG)).toEqual({ error: 'The collector exited with a signal' })
  })

  it('keeps the head of stdout and the tail of stderr within the output bound', async () => {
    await mode('big')
    const exit = await runLauncher(join(collectorDir, COLLECTOR_LAUNCHER), [], { PATH: process.env['PATH'] ?? '' }, settings({ outputBytes: 1024 }), new AbortController().signal, new Set())
    expect(exit.code).toBe(5)
    expect(exit.stdout.startsWith('line 0 of a long summary')).toBe(true)
    expect(exit.stdout).toMatch(/\n\[\d+ more bytes cut\]$/u)
    expect(exit.stderr).toMatch(/^\[\d+ more bytes cut\]\n/u)
    expect(exit.stderr.endsWith('err 399')).toBe(true)
    expect(Buffer.byteLength(exit.stdout)).toBeLessThan(1100)
  })

  it('stops a run at its deadline, escalating to SIGKILL for a process group that ignores SIGTERM', async () => {
    await mode('stubborn')
    const started = performance.now()
    const answer = await runCollector({}, cookiesFrom(SESSIONS), settings({ timeoutMs: 300 }), new AbortController().signal, new Set(), LOG)
    expect(answer).toEqual({ error: expect.stringContaining('did not finish within 0 minutes and was stopped') as string })
    expect(performance.now() - started).toBeLessThan(5000)
  })

  it('stops a run the caller cancels, and refuses to start one already cancelled', async () => {
    await mode('hang')
    const controller = new AbortController()
    const running = new Set<ChildProcess>()
    const pending = runCollector({}, cookiesFrom(SESSIONS), settings(), controller.signal, running, LOG)
    await vi.waitFor(() => { expect(running.size).toBe(1) })
    controller.abort(new Error('stop'))
    expect(await pending).toEqual({ error: 'The collector run was cancelled; its report is not usable.' })
    expect(running.size).toBe(0)
    expect(await runCollector({}, cookiesFrom(SESSIONS), settings(), controller.signal, running, LOG)).toEqual({ error: 'The collector run was cancelled before it started.' })
  })
})

describe('courses_run_collector tool', () => {
  const contexts: Context[] = []
  afterEach(async () => {
    await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  })

  async function mount(config: Partial<ToolCourses.Config>) {
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('systemPrompt', { tools: () => () => {} } as never)
    await ctx.use(ToolRuntime)
    await ctx.use(NativeToolRegistry)
    ctx.provide('courses', { api: { call: vi.fn() }, timeZone: 'America/New_York' } as never)
    const cookies = cookiesFrom(SESSIONS)
    ctx.provide('headlessBrowserJobBridge', { browser: { keepalivePage: vi.fn(), cookies } } as never)
    const fiber = ctx.use(ToolCourses, config as ToolCourses.Config)
    await fiber
    const run = async (args: unknown) => {
      const outcome = await ctx.tools.execute({ signal: new AbortController().signal, calls: [{ type: 'tool-call', id: ToolCallId('collector-call'), name: 'courses_run_collector', arguments: JSON.stringify(args) }] })
      return outcome.results[0]!.result
    }
    return { ctx, fiber, run, cookies }
  }

  it('registers only with collectorDir set, describes each call, and goes away with the plugin', async () => {
    const without = await mount({})
    expect(without.ctx.tools.get('courses_run_collector')).toBeUndefined()
    const { ctx, fiber } = await mount({ collectorDir, reportsDir: join(dir, 'reports') })
    const tool = ctx.tools.get('courses_run_collector')
    expect(tool?.presentCall?.({})).toEqual({ card: 'generic', title: 'Run the courses collector (all areas)', kind: 'execute' })
    expect(tool?.presentCall?.({ areas: ['assignments', 'quizzes'], dry_run: true })).toEqual({ card: 'generic', title: 'Run the courses collector (assignments, quizzes), dry run', kind: 'execute' })
    expect(tool?.presentCall?.({ areas: [] })).toEqual({ card: 'generic', title: 'Run the courses collector (all areas)', kind: 'execute' })
    expect(tool?.presentCall?.({ ack: ['k'] })).toEqual({ card: 'generic', title: 'Acknowledge 1 course change', kind: 'execute' })
    expect(tool?.presentCall?.({ ack: ['k', 'j'] })).toEqual({ card: 'generic', title: 'Acknowledge 2 course changes', kind: 'execute' })
    const description = ctx.tools.getAll().find(schema => schema.name === 'courses_run_collector')?.description ?? ''
    expect(description).toContain('You never see or pass a cookie')
    await fiber.dispose()
    expect(ctx.tools.get('courses_run_collector')).toBeUndefined()
  })

  it('answers the model with the summary and report path, never a cookie value', async () => {
    await mode('ok')
    const { run, cookies } = await mount({ collectorDir, reportsDir: join(dir, 'reports'), capturesDir: join(dir, 'captures') })
    const result = await run({ areas: ['assignments'] })
    expect(cookies).toHaveBeenCalledWith('brightspace.nyu.edu')
    expect(result).toMatchObject({ value: { exit_code: 0, report: join(dir, 'reports', 'collector-report.json') } })
    expect(JSON.stringify(result)).not.toContain(BS_VALUE)
    expect(JSON.stringify(result)).not.toContain(GS_VALUE)
  })

  it('runs the calls the deployed agent made, with every optional argument filled in empty, and the no-argument daily call', async () => {
    await mode('ok')
    const { run } = await mount({ collectorDir, reportsDir: join(dir, 'reports'), capturesDir: join(dir, 'captures') })
    const report = join(dir, 'reports', 'collector-report.json')
    const production = await run({ ack: [], areas: ['assignments'], courses: [], dry_run: true, merge_report: false, report: 'daily' })
    expect(production).toMatchObject({ value: { exit_code: 0, report, summary: expect.stringContaining('[--areas] [assignments] [--dry-run]') as string } })
    expect(await run({ ack: [], areas: [], courses: [], dry_run: false, merge_report: false, report: 'daily' })).toMatchObject({ value: { exit_code: 0, report } })
    expect(await run({})).toMatchObject({ value: { exit_code: 0, report } })
    const merge = await run({ ack: [], areas: ['assignments'], courses: ['hci'], dry_run: false, merge_report: true, report: 'daily' })
    expect(merge).toMatchObject({ value: { exit_code: 0, summary: expect.stringContaining('[--course] [hci] [--merge-report]') as string } })
    expect(JSON.stringify([production, merge])).not.toContain(BS_VALUE)
  })

  it('writes the report under the DSH home when no reports directory is configured', async () => {
    await mode('ok')
    const home = process.env['DSH_HOME']
    process.env['DSH_HOME'] = join(dir, 'home')
    try {
      const { run } = await mount({ collectorDir })
      expect(await run({})).toMatchObject({ value: { report: join(dir, 'home', 'data', 'courses', 'collector-report.json') } })
    } finally {
      if (home === undefined) delete process.env['DSH_HOME']
      else process.env['DSH_HOME'] = home
    }
  })

  it('stops a running collector when the plugin is disposed', async () => {
    await mode('hang')
    const { ctx, fiber, run } = await mount({ collectorDir, reportsDir: join(dir, 'reports') })
    const pending = run({})
    // The launcher is running once the browser was asked for its cookies and the spawn had a moment.
    await new Promise(resolve => setTimeout(resolve, 300))
    await fiber.dispose()
    expect(ctx.tools.get('courses_run_collector')).toBeUndefined()
    expect(await pending).toMatchObject({ value: { error: 'The collector exited with a signal' } })
  })

  it('fails loud at load on a relative collector or reports directory and validates its bounds', async () => {
    await expect(mount({ collectorDir: 'collector' })).rejects.toThrow('collectorDir must be an absolute path')
    await expect(mount({ collectorDir, reportsDir: 'reports' })).rejects.toThrow('reportsDir must be an absolute path')
    expect(ToolCourses.Config({} as ToolCourses.Config))
      .toEqual({
        timeoutMs: 20_000,
        collectorTimeoutMs: 1_200_000,
        collectorOutputBytes: 65_536,
        completion: { schedules: [], maxRounds: 8, listChars: 8000 },
      })
    expect(() => ToolCourses.Config({ collectorTimeoutMs: 59_999 } as ToolCourses.Config)).toThrow()
    expect(() => ToolCourses.Config({ collectorOutputBytes: 1023 } as ToolCourses.Config)).toThrow()
  })
})
