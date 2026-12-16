/**
 * Course tools for the owner's main agent, over `ctx.courses` (the courses service): what is due, a search, one
 * record, the owner's writes `courses_set_progress` and `courses_save_memo`, and the collector's writes
 * `courses_observe` and `courses_record_sync` for what the agent itself read on a platform page. Reads return one line per task with only
 * what answering the owner needs; record text comes from course pages and is wrapped as untrusted data. Writes
 * carry the record's `expected_version` and a `request_id` that stays the same when the identical write is retried,
 * so a lost answer cannot apply it twice. Facts, progress, and submission stay apart as the service keeps them: what the
 * owner says goes to progress and notes; dates and the submission status come only from a platform page read, the
 * course sync's or the agent's own headless-browser read through `courses_observe`. When the shared headless browser
 * is mounted too, `courses_capture_pages` reads the Brightspace list pages the courses collector asks for and writes
 * them to capture files the collector parses, and, with `collectorDir` configured, `courses_run_collector` runs the
 * collector with the browser's Brightspace and Gradescope sessions, which never reach the model. With
 * `completion.schedules` configured and the goal service mounted, a run of one of those schedules is held open until the
 * collector's own report shows nothing left to do (./completion.ts), and `courses_accept_outstanding` records why an
 * entry cannot be resolved.
 */

import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Courses } from '@deepseek-ai/dsh-courses'
// Type-only: ctx.headlessBrowserJobBridge.
import type {} from '@deepseek-ai/dsh-headless-browser'
import { dshPath, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import z from '@deepseek-ai/schemastery'
import { registerCapture } from './capture-pages.ts'
import { HELD_REPORTS, heldWriteVet, recordRefusal, registerCompletion, type HeldRunHooks, type HeldSchedule } from './completion.ts'
import { deadlinesTool, findTool, getTool, syncTool } from './read-tools.ts'
import { registerRead, registerWrite, type WriteHooks } from './register.ts'
import { COLLECTOR_KILL_GRACE_MS, registerCollector } from './run-collector.ts'
import { memoTool, observeTool, progressTool, syncRunTool } from './write-tools.ts'


/** Plugin name. */
export const name = 'tool-courses'

/** Mounted inside an agent preset's scope, like other tool plugins. */
export const inject = ['tools']

/** Plugin configuration; it only affects `courses_capture_pages` and `courses_run_collector`. */
export interface Config {
  /** Absolute directory of the capture files; defaults to `$DSH_HOME/data/courses/captures`. */
  capturesDir?: string
  /** Deadline of one page, from opening it to a stable capture, in milliseconds. */
  timeoutMs: number
  /** Absolute install directory of the courses collector; `courses_run_collector` registers only when it is set. */
  collectorDir?: string
  /** Absolute directory of the collector's report files; defaults to `$DSH_HOME/data/courses`. */
  reportsDir?: string
  /** Longest collector run, in milliseconds; the run is stopped after it. */
  collectorTimeoutMs: number
  /** Most bytes of the collector's printed output kept for the answer, per stream. */
  collectorOutputBytes: number
  /** Course sync schedules whose runs are held open until the collector's report shows nothing left to do. */
  completion: {
    /** The schedules and the report that judges each one's runs; none holds no run open. */
    schedules: HeldSchedule[]
    /** Continuation rounds one run may take after its first turn before it ends with what is still outstanding. */
    maxRounds: number
    /** Most characters of the outstanding list one continuation carries, and of the final summary. */
    listChars: number
  }
}

/** Configuration schema. */
export const Config: z<Config> = z.object({
  capturesDir: z.string().description('Absolute directory the page captures are written to, owner-only. Default: <DSH_HOME>/data/courses/captures.'),
  timeoutMs: z.natural().min(1000).max(120_000).default(20_000).description('Deadline of one page capture, from opening the page to a stable capture, in milliseconds.'),
  collectorDir: z.string().description('Absolute install directory of the courses collector (holding courses-collector-daily.sh). courses_run_collector registers only when it is set.'),
  reportsDir: z.string().description('Absolute directory of the collector report files. Default: <DSH_HOME>/data/courses.'),
  collectorTimeoutMs: z.natural().min(60_000).max(3_600_000).default(1_200_000).description('Longest collector run, in milliseconds; the run is stopped after it.'),
  collectorOutputBytes: z.natural().min(1024).max(1_048_576).default(65_536).description('Most bytes of the collector\'s printed output kept for the answer, per stream.'),
  completion: z.object({
    schedules: z.array(z.object({
      id: z.string().pattern(/^schedule-[0-9a-f-]{36}$/u).required().description('The schedule task id.'),
      report: z.union([...HELD_REPORTS]).required().description('The collector report that judges its runs: daily or assignments.'),
    })).default([]).description('Schedules whose runs are held open until the collector report shows nothing left to do. Needs collectorDir and the goal service.'),
    maxRounds: z.natural().min(1).max(50).default(8).description('Continuation rounds one run may take after its first turn; at the cap the run ends with what is still outstanding.'),
    listChars: z.natural().min(1000).max(50_000).default(8000).description('Most characters of the outstanding list one continuation carries, and of the final summary.'),
  }).description('Holding course sync runs open until the collector agrees they are done.'),
})

/**
 * Register the course tools once `ctx.courses` is mounted, and `courses_capture_pages` once the shared headless
 * browser is mounted as well; `courses_run_collector` joins it when `collectorDir` is set.
 * @param ctx - the preset scope's context.
 * @param config - validated configuration.
 */
export function apply(ctx: Context, config: Config): void {
  for (const key of ['capturesDir', 'collectorDir', 'reportsDir'] as const) {
    const value = config[key]
    if (value !== undefined && !isAbsolute(value)) throw new Error(`tool-courses: ${key} must be an absolute path`)
  }
  const settings = { capturesDir: config.capturesDir ?? dshPath('data', 'courses', 'captures'), timeoutMs: config.timeoutMs }
  const { collectorDir } = config
  const held = config.completion.schedules
  const reportsDir = config.reportsDir ?? dshPath('data', 'courses')
  let writeHooks: WriteHooks = {}
  let heldRuns: HeldRunHooks | undefined
  if (held.length > 0) {
    if (collectorDir === undefined) throw new Error('tool-courses: completion.schedules needs collectorDir')
    if (new Set(held.map(schedule => schedule.id)).size !== held.length) throw new Error('tool-courses: completion.schedules repeats a schedule id')
    const hooks = registerCompletion(ctx, { ...config.completion, reportsDir })
    heldRuns = hooks
    writeHooks = {
      // A refused task write is the evidence that lets courses_accept_outstanding accept the entry it leaves open.
      refused: async (operation, body, error) => {
        if (operation === 'save_task_observation') await recordRefusal(reportsDir, body, error, new Date())
      },
      vet: heldWriteVet(ctx, reportsDir),
      // A saved task write makes the report stale: the check reruns the collector before it judges the next round. A
      // saved sync record lets a held run with a clean report complete.
      saved: async (operation) => {
        if (operation === 'save_task_observation') hooks.wrote()
        if (operation === 'record_sync') await hooks.recorded()
      },
    }
  }
  ctx.inject(['courses'], (scoped) => {
    const courses: Courses = scoped.courses
    for (const spec of [deadlinesTool(courses), findTool(courses), getTool(courses), syncTool(courses)]) registerRead(scoped, spec)
    for (const spec of [progressTool(), memoTool(), observeTool(), syncRunTool()]) registerWrite(scoped, courses, spec, writeHooks)
  })
  ctx.inject(['courses', 'headlessBrowserJobBridge'], (scoped) => {
    const { browser } = scoped.headlessBrowserJobBridge
    registerCapture(scoped, async () => await browser.keepalivePage(), settings)
    if (collectorDir === undefined) return
    const run = registerCollector(scoped, async domain => await browser.cookies(domain), {
      collectorDir,
      reportsDir: config.reportsDir ?? dshPath('data', 'courses'),
      capturesDir: settings.capturesDir,
      dshHome: resolveDshHome(),
      timeoutMs: config.collectorTimeoutMs,
      outputBytes: config.collectorOutputBytes,
      graceMs: COLLECTOR_KILL_GRACE_MS,
    })
    const held = heldRuns
    if (held !== undefined) scoped.effect(() => held.offerRerun(run), 'tool-courses: collector reruns of held runs')
  })
}
