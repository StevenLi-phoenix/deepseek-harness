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
 * them to capture files the collector parses.
 */

import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Courses } from '@deepseek-ai/dsh-courses'
// Type-only: ctx.headlessBrowserJobBridge.
import type {} from '@deepseek-ai/dsh-headless-browser'
import { dshPath } from '@deepseek-ai/dsh-home-paths'
import z from '@deepseek-ai/schemastery'
import { registerCapture } from './capture-pages.ts'
import { deadlinesTool, findTool, getTool, syncTool } from './read-tools.ts'
import { registerRead, registerWrite } from './register.ts'
import { memoTool, observeTool, progressTool, syncRunTool } from './write-tools.ts'


/** Plugin name. */
export const name = 'tool-courses'

/** Mounted inside an agent preset's scope, like other tool plugins. */
export const inject = ['tools']

/** Plugin configuration; it only affects `courses_capture_pages`. */
export interface Config {
  /** Absolute directory of the capture files; defaults to `$DSH_HOME/data/courses/captures`. */
  capturesDir?: string
  /** Deadline of one page, from opening it to a stable capture, in milliseconds. */
  timeoutMs: number
}

/** Configuration schema. */
export const Config: z<Config> = z.object({
  capturesDir: z.string().description('Absolute directory the page captures are written to, owner-only. Default: <DSH_HOME>/data/courses/captures.'),
  timeoutMs: z.natural().min(1000).max(120_000).default(20_000).description('Deadline of one page capture, from opening the page to a stable capture, in milliseconds.'),
})

/**
 * Register the course tools once `ctx.courses` is mounted, and `courses_capture_pages` once the shared headless
 * browser is mounted as well.
 * @param ctx - the preset scope's context.
 * @param config - validated configuration.
 */
export function apply(ctx: Context, config: Config): void {
  if (config.capturesDir !== undefined && !isAbsolute(config.capturesDir)) throw new Error('tool-courses: capturesDir must be an absolute path')
  const settings = { capturesDir: config.capturesDir ?? dshPath('data', 'courses', 'captures'), timeoutMs: config.timeoutMs }
  ctx.inject(['courses'], (scoped) => {
    const courses: Courses = scoped.courses
    for (const spec of [deadlinesTool(courses), findTool(courses), getTool(courses), syncTool(courses)]) registerRead(scoped, spec)
    for (const spec of [progressTool(), memoTool(), observeTool(), syncRunTool()]) registerWrite(scoped, courses, spec)
  })
  ctx.inject(['courses', 'headlessBrowserJobBridge'], (scoped) => {
    const { browser } = scoped.headlessBrowserJobBridge
    registerCapture(scoped, async () => await browser.keepalivePage(), settings)
  })
}
