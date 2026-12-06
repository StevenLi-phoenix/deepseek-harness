/**
 * `courses_run_collector`: run the courses collector's launcher with the Brightspace and Gradescope session cookies of
 * the shared headless browser. The cookies go from the browser service to the child's environment in this process and
 * never reach the model, the Session log, a log line, or a command line. The model chooses only the collector's own
 * options, each checked against a fixed pattern, and gets back the summary the collector printed and the report path.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { renderJson } from '@deepseek-ai/dsh-service-kit'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { errorText } from './tool-args.ts'

/** The collector's areas, in its own order. */
export const COLLECTOR_AREAS = ['assignments', 'announcements', 'content', 'grades', 'discussions', 'quizzes', 'materials', 'gradescope'] as const

/** The launcher file inside the collector's install directory. */
export const COLLECTOR_LAUNCHER = 'courses-collector-daily.sh'

/** The report files the runs write, by the run that owns them. */
export const COLLECTOR_REPORTS = { daily: 'collector-report.json', assignments: 'collector-report-assignments.json', check: 'collector-report-check.json' } as const

/** One report of {@link COLLECTOR_REPORTS}. */
export type CollectorReport = keyof typeof COLLECTOR_REPORTS

/**
 * The browser sessions the collector reads with: the environment variable the launcher reads and the cookie domain.
 * Brightspace is required for every reading run; without Gradescope cookies the collector's gradescope area fails.
 */
export const COLLECTOR_COOKIES = [
  { env: 'BS_COOKIE', domain: 'brightspace.nyu.edu', required: true },
  { env: 'GS_COOKIE', domain: 'gradescope.com', required: false },
] as const

/** A configured course slug, as the collector's configuration accepts it. */
const COURSE = /^[a-z0-9][a-z0-9-]{0,95}$/u

/** A pending change key, as the collector's snapshot store accepts it. */
const ACK_KEY = /^[a-z0-9][a-z0-9._-]{0,199}$/u

/** Most course slugs in one call. */
export const MAX_COURSES = 50

/** Most keys acknowledged in one call. */
export const MAX_ACK_KEYS = 200

/** Wait between SIGTERM and SIGKILL when a run is stopped, in milliseconds. */
export const COLLECTOR_KILL_GRACE_MS = 5000

/** Settings of the collector runs. */
export interface CollectorSettings {
  /** The collector's install directory, holding {@link COLLECTOR_LAUNCHER}. */
  readonly collectorDir: string
  /** Directory of the report files. */
  readonly reportsDir: string
  /** Directory of the page captures the collector reads. */
  readonly capturesDir: string
  /** The DSH home the collector reads its configuration, secrets and snapshots under. */
  readonly dshHome: string
  /** Longest run, in milliseconds; the run is stopped after it. */
  readonly timeoutMs: number
  /** Most bytes kept of each output stream. */
  readonly outputBytes: number
  /** Wait between SIGTERM and SIGKILL when a run is stopped, in milliseconds. */
  readonly graceMs: number
}

/** The cookies of one domain as the browser gives them: the values and the Cookie header. */
export interface DomainCookies {
  readonly cookies: ReadonlyArray<{ readonly value: string }>
  readonly toHeader: string
}

/** Reads the shared browser's cookies for one domain. */
export type CookieSource = (domain: string) => Promise<DomainCookies>

/** A refused argument or a run that cannot start; its message is for the model. */
export class CollectorProblem extends Error {}

/** A validated call: the launcher's arguments, and what the run needs. */
export interface CollectorRequest {
  /** Arguments after the launcher path; none can be read as anything but the collector's own option or value. */
  readonly argv: readonly string[]
  /** Whether the call only acknowledges keys: it reads nothing and needs no cookies. */
  readonly ack: boolean
  /** The report file a reading run writes; `undefined` for an acknowledgement. */
  readonly report: string | undefined
  /** Whether the run reads Gradescope. */
  readonly gradescope: boolean
}

/** Whether an argument is in the form a model sends for "not given": absent, null, empty text, an empty list, or false. */
function notGiven(value: unknown): boolean {
  return value === undefined || value === null || value === '' || value === false || (Array.isArray(value) && value.length === 0)
}

/**
 * A list argument: not given, or at most `max` distinct strings that each match `pattern`. Empty strings in the list are
 * dropped, so `[""]` is not given too.
 * @param what - what one entry is and the value to send for "all", for the refusal.
 */
function listArg(
  args: Record<string, unknown>, name: string, pattern: (value: string) => boolean, max: number, what: string,
): string[] | undefined {
  const given = args[name]
  if (notGiven(given)) return undefined
  if (!Array.isArray(given)) throw new CollectorProblem(`${name} takes a list of at most ${max} entries, each ${what}`)
  const value = given.filter(entry => entry !== '')
  if (value.length === 0) return undefined
  if (value.length > max) throw new CollectorProblem(`${name} takes a list of at most ${max} entries, each ${what}`)
  const index = value.findIndex(entry => typeof entry !== 'string' || !pattern(entry))
  if (index >= 0) throw new CollectorProblem(`${name}[${index}] is not valid: each entry is ${what}`)
  const entries = value as string[]
  if (new Set(entries).size !== entries.length) throw new CollectorProblem(`${name} repeats an entry; send each once`)
  return entries
}

/** A boolean argument; not given is false. */
function flagArg(args: Record<string, unknown>, name: string): boolean {
  const value = args[name]
  if (notGiven(value)) return false
  if (value !== true) throw new CollectorProblem(`${name} must be true or false`)
  return true
}

const AREA_TEXT = `one of ${COLLECTOR_AREAS.join(', ')}; send [] for all areas`
const COURSE_TEXT = 'a configured course slug (lowercase letters, digits and hyphens); send [] for all courses'
const ACK_TEXT = 'a to_read key from the report; send [] when not acknowledging'

/**
 * Validate the model's arguments and build the launcher's arguments from them. Every optional argument in the form a
 * model sends for "not given" (absent, null, empty text, an empty list, false) means the same as leaving it out.
 * @param args - the tool call's arguments.
 * @param settings - the report and capture directories.
 * @returns the request.
 * @throws `CollectorProblem` naming the first argument that is not allowed and what to send instead.
 */
export function collectorRequest(args: Record<string, unknown>, settings: Pick<CollectorSettings, 'reportsDir' | 'capturesDir'>): CollectorRequest {
  const known = new Set(['report', 'areas', 'courses', 'merge_report', 'dry_run', 'ack'])
  const unknown = Object.keys(args).find(key => !known.has(key))
  if (unknown !== undefined) throw new CollectorProblem(`unknown argument ${JSON.stringify(unknown.slice(0, 40))}; the arguments are ${[...known].join(', ')}`)
  const dryRun = flagArg(args, 'dry_run')
  const ack = listArg(args, 'ack', key => ACK_KEY.test(key), MAX_ACK_KEYS, ACK_TEXT)
  const areas = listArg(args, 'areas', area => (COLLECTOR_AREAS as readonly string[]).includes(area), COLLECTOR_AREAS.length, AREA_TEXT)
  const courses = listArg(args, 'courses', course => COURSE.test(course), MAX_COURSES, COURSE_TEXT)
  const merge = flagArg(args, 'merge_report')
  const given = args['report']
  const report = notGiven(given) ? undefined : given
  if (report !== undefined && (typeof report !== 'string' || !Object.hasOwn(COLLECTOR_REPORTS, report))) {
    throw new CollectorProblem(`report must be one of ${Object.keys(COLLECTOR_REPORTS).join(', ')}, or left out for daily`)
  }
  if (ack !== undefined) {
    // An acknowledgement reads nothing, so the report it would write does not matter; areas, courses and a merge do.
    if (areas !== undefined || courses !== undefined || merge) {
      throw new CollectorProblem('ack only acknowledges keys: send areas [], courses [] and merge_report false with it, or run the collector without ack first')
    }
    return { argv: ['--ack', ...ack, ...dryRun ? ['--dry-run'] : []], ack: true, report: undefined, gradescope: false }
  }
  const path = join(settings.reportsDir, COLLECTOR_REPORTS[(report ?? 'daily') as CollectorReport])
  const argv = [
    '--report', path,
    '--captures', settings.capturesDir,
    ...areas === undefined ? [] : ['--areas', areas.join(',')],
    ...(courses ?? []).flatMap(course => ['--course', course]),
    ...merge ? ['--merge-report'] : [],
    ...dryRun ? ['--dry-run'] : [],
  ]
  return { argv, ack: false, report: path, gradescope: areas === undefined || areas.includes('gradescope') }
}

/**
 * Replace every cookie value and Cookie header in a text, so a launcher message that repeats one cannot carry it on.
 * @param text - the output.
 * @param secrets - the values the child was given.
 * @returns the text with each secret replaced by `‹cookie›`.
 */
export function withoutSecrets(text: string, secrets: readonly string[]): string {
  // Longest first, so a header is replaced whole before the values inside it; values shorter than 8 characters are
  // flags such as `1`, which would replace ordinary text and carry no session.
  return [...secrets].filter(secret => secret.length >= 8).sort((a, b) => b.length - a.length)
    .reduce((current, secret) => current.split(secret).join('‹cookie›'), text)
}

/** The bytes kept of one output stream: the head of stdout, the tail of stderr. */
class Bounded {
  #chunks: Buffer[] = []
  #kept = 0
  #dropped = 0

  constructor(private readonly limit: number, private readonly keep: 'head' | 'tail') {}

  add(chunk: Buffer): void {
    this.#chunks.push(chunk)
    this.#kept += chunk.length
    if (this.#kept <= this.limit) return
    const all = Buffer.concat(this.#chunks)
    const cut = this.keep === 'head' ? all.subarray(0, this.limit) : all.subarray(all.length - this.limit)
    this.#dropped += all.length - this.limit
    this.#chunks = [cut]
    this.#kept = cut.length
  }

  text(): string {
    // A cut may split a character; the decoder replaces the broken bytes at the cut.
    const body = Buffer.concat(this.#chunks).toString('utf8').trim()
    if (this.#dropped === 0) return body
    const note = `[${this.#dropped} more bytes cut]`
    return this.keep === 'head' ? `${body}\n${note}` : `${note}\n${body}`
  }
}

/** How one run ended. */
export interface CollectorExit {
  /** Exit code, or `null` when a signal ended it. */
  readonly code: number | null
  /** Whether the run was stopped at its deadline. */
  readonly timedOut: boolean
  /** Whether the caller's signal stopped the run. */
  readonly cancelled: boolean
  readonly stdout: string
  readonly stderr: string
}

/**
 * Stop a run's whole process group: SIGTERM, then SIGKILL after the grace period, also when the launcher itself has
 * exited, since a process it left behind keeps the output pipes and the run open.
 */
function stopGroup(child: ChildProcess, graceMs: number): void {
  const kill = (signal: NodeJS.Signals): void => {
    try {
      process.kill(-(child.pid as number), signal)
    } catch (error: unknown) {
      // ESRCH: the group is already gone, which is what stopping wants.
      void error
    }
  }
  kill('SIGTERM')
  setTimeout(() => { kill('SIGKILL') }, graceMs).unref()
}

/**
 * Run the launcher in its own process group with an explicit environment, and wait for it to end.
 * @param launcher - absolute path of the launcher.
 * @param argv - its arguments.
 * @param env - the child's whole environment.
 * @param settings - the install directory (the working directory), the deadline, the output bound, and the kill grace.
 * @param signal - stops the run.
 * @param running - holds the child while it runs, so the plugin can stop it when it is disposed.
 * @returns how the run ended and its bounded output.
 * @throws the spawn error when the launcher cannot start.
 */
export async function runLauncher(
  launcher: string,
  argv: readonly string[],
  env: Record<string, string>,
  settings: Pick<CollectorSettings, 'collectorDir' | 'timeoutMs' | 'outputBytes' | 'graceMs'>,
  signal: AbortSignal,
  running: Set<ChildProcess>,
): Promise<CollectorExit> {
  signal.throwIfAborted()
  const child = spawn(launcher, argv, { cwd: settings.collectorDir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  running.add(child)
  const stdout = new Bounded(settings.outputBytes, 'head')
  const stderr = new Bounded(settings.outputBytes, 'tail')
  child.stdout.on('data', (chunk: Buffer) => { stdout.add(chunk) })
  child.stderr.on('data', (chunk: Buffer) => { stderr.add(chunk) })
  let timedOut = false
  let cancelled = false
  const timer = setTimeout(() => {
    timedOut = true
    stopGroup(child, settings.graceMs)
  }, settings.timeoutMs)
  const abort = (): void => {
    cancelled = true
    stopGroup(child, settings.graceMs)
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (exit: number | null) => { resolve(exit) })
    })
    return { code, timedOut, cancelled, stdout: stdout.text(), stderr: stderr.text() }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    running.delete(child)
  }
}

/** The answer of one call. */
export type CollectorAnswer =
  | { exit_code: 0; summary: string; report?: string; notes?: string[] }
  | { error: string; exit_code?: number }

/**
 * Validate a call, read the cookies, run the launcher, and build the answer the model reads.
 * @param args - the tool call's arguments.
 * @param cookies - reads the shared browser's cookies for one domain.
 * @param settings - the run's directories and bounds.
 * @param signal - stops the run.
 * @param running - holds the child while it runs.
 * @param log - receives one line per call, never a cookie or output text.
 * @returns the summary and report path, or an error the model can act on.
 */
export async function runCollector(
  args: Record<string, unknown>,
  cookies: CookieSource,
  settings: CollectorSettings,
  signal: AbortSignal,
  running: Set<ChildProcess>,
  log: Pick<Context['logger'], 'info' | 'warn'>,
): Promise<CollectorAnswer> {
  let request: CollectorRequest
  try {
    request = collectorRequest(args, settings)
  } catch (error: unknown) {
    log.warn(`tool-courses: courses_run_collector refused: ${errorText(error)}`)
    return { error: errorText(error) }
  }
  const launcher = join(settings.collectorDir, COLLECTOR_LAUNCHER)
  try {
    await access(launcher, constants.X_OK)
  } catch (error: unknown) {
    log.warn(`tool-courses: courses_run_collector cannot run ${launcher}: ${errorText(error)}`)
    return { error: `The collector launcher ${launcher} is missing or not executable, so the collector did not run. Read the platforms yourself for this run and tell the owner the collector is not installed there.` }
  }
  const env: Record<string, string> = { ...scrubbedParentEnv(), DSH_HOME: settings.dshHome }
  const secrets: string[] = []
  const notes: string[] = []
  if (!request.ack) {
    for (const { env: name, domain, required } of COLLECTOR_COOKIES) {
      if (!required && !request.gradescope) continue
      let found: DomainCookies
      try {
        found = await cookies(domain)
      } catch (error: unknown) {
        log.warn(`tool-courses: courses_run_collector could not read the browser cookies of ${domain}: ${errorText(error)}`)
        return { error: `The headless browser could not give the session of ${domain} (${errorText(error)}), so the collector did not run. Read the platforms yourself for this run and tell the owner.` }
      }
      if (found.toHeader === '') {
        if (required) {
          log.warn(`tool-courses: courses_run_collector found no browser session for ${domain}`)
          return { error: `The headless browser has no session for ${domain}, so the collector did not run. The owner must sign in to ${domain} in the headless browser; read the platforms you can for this run and tell the owner.` }
        }
        notes.push(`The headless browser has no session for ${domain}: the gradescope area fails for courses on Gradescope until the owner signs in there.`)
        continue
      }
      env[name] = found.toHeader
      secrets.push(found.toHeader, ...found.cookies.map(cookie => cookie.value))
    }
  }
  const started = performance.now()
  let exit: CollectorExit
  try {
    exit = await runLauncher(launcher, request.argv, env, settings, signal, running)
  } catch (error: unknown) {
    log.warn(`tool-courses: courses_run_collector could not start: ${errorText(error)}`)
    return { error: signal.aborted ? 'The collector run was cancelled before it started.' : `The collector could not start: ${withoutSecrets(errorText(error), secrets)}` }
  }
  const seconds = Math.round((performance.now() - started) / 1000)
  log.info(`tool-courses: courses_run_collector ${request.ack ? 'ack' : 'run'} ended with ${exit.code ?? 'a signal'} after ${seconds}s (timed out: ${exit.timedOut}, cancelled: ${exit.cancelled})`)
  const stdout = withoutSecrets(exit.stdout, secrets)
  const stderr = withoutSecrets(exit.stderr, secrets)
  if (exit.timedOut) return { error: `The collector did not finish within ${Math.round(settings.timeoutMs / 60_000)} minutes and was stopped; its report is not usable. Read the platforms yourself for this run and tell the owner.` }
  if (exit.cancelled) return { error: 'The collector run was cancelled; its report is not usable.' }
  if (exit.code !== 0) {
    const message = stderr === '' ? stdout : stderr
    return { error: `The collector exited with ${exit.code ?? 'a signal'}${message === '' ? '' : `: ${message}`}`, ...exit.code === null ? {} : { exit_code: exit.code } }
  }
  return {
    exit_code: 0,
    summary: stdout,
    ...request.report === undefined ? {} : { report: request.report },
    ...notes.length === 0 ? {} : { notes },
  }
}

/** The call card's title: what the run reads or acknowledges. */
function callTitle(args: Record<string, unknown>): string {
  const ack = args['ack']
  if (Array.isArray(ack)) return `Acknowledge ${ack.length} course change${ack.length === 1 ? '' : 's'}`
  const areas = args['areas']
  const scope = Array.isArray(areas) && areas.length > 0 ? areas.join(', ') : 'all areas'
  return `Run the courses collector (${scope})${args['dry_run'] === true ? ', dry run' : ''}`
}

/**
 * Register `courses_run_collector`.
 * @param scoped - the preset scope's context with the shared headless browser.
 * @param cookies - reads the shared browser's cookies for one domain.
 * @param settings - the run's directories and bounds.
 * @returns a run of the collector outside a tool call, with the same arguments, bounds and cleanup.
 */
export function registerCollector(
  scoped: Context, cookies: CookieSource, settings: CollectorSettings,
): (args: Record<string, unknown>, signal: AbortSignal) => Promise<CollectorAnswer> {
  const running = new Set<ChildProcess>()
  scoped.effect(() => () => {
    for (const child of running) stopGroup(child, settings.graceMs)
  }, 'tool-courses: stop collector runs')
  scoped.tools.register(defineTool({
    name: 'courses_run_collector',
    description: `Run the courses collector, which reads every course on Brightspace and Gradescope with the headless browser's signed-in sessions, compares each item with its record, and writes the report. You never see or pass a cookie: the tool gives the sessions to the collector itself. The answer's summary is the collector's digest, what you need to act on: totals, area statuses and failures, then every item that is not unchanged with its record, the fields that differ (before → after, the changed passage of instructions) and what could not be compared and why, then the changes to read. The report path holds the full JSON for detail; a digest cut short is whole in the digest file it names. A run that cannot start (no browser session for a site, the collector missing) or that fails answers an error with the collector's message. Every argument is optional, and an empty list, empty text or false means the same as leaving it out: the daily run is {}, the six-hour run is {report: "assignments", areas: ["assignments", "quizzes", "gradescope"]}. With ack, it only removes handled changes from the report's to_read list. Areas: ${COLLECTOR_AREAS.join(', ')}.`,
    parameters: {
      report: { type: 'string', enum: Object.keys(COLLECTOR_REPORTS), description: 'Which report the run writes: daily (default) for the daily run, assignments for the six-hour run, check for a trial run after the collector changed.' },
      areas: { type: 'array', items: { type: 'string', enum: [...COLLECTOR_AREAS] }, description: 'Only these areas; [] or leaving it out reads all.' },
      courses: { type: 'array', items: { type: 'string' }, description: `Only these configured course slugs (lowercase letters, digits and hyphens), at most ${MAX_COURSES}; [] or leaving it out reads all courses.` },
      merge_report: { type: 'boolean', description: 'Fold this narrower rerun into the existing report instead of replacing it, as after courses_capture_pages.' },
      dry_run: { type: 'boolean', description: 'Read and compare, never write to the course records.' },
      ack: { type: 'array', items: { type: 'string' }, description: `Keys of to_read entries you handled, at most ${MAX_ACK_KEYS}: the call then only acknowledges them, reads no platform, and needs areas, courses and merge_report empty or left out. [] or leaving it out runs the collector.` },
    },
    output: { schema: { type: 'json' }, render: renderJson },
    async execute(args, exec): Promise<JsonValue> {
      return await runCollector(args as Record<string, unknown>, cookies, settings, exec.signal, running, scoped.logger)
    },
    presentCall: args => ({ card: 'generic', title: callTitle(args as Record<string, unknown>), kind: 'execute' }),
  }))
  return async (args, signal) => await runCollector(args, cookies, settings, signal, running, scoped.logger)
}
