/**
 * `courses_capture_pages`: read the Brightspace list pages the courses collector asks for in the shared headless
 * browser's offscreen page and write each capture to `<capturesDir>/<area>-<ou>.json` for the collector to parse.
 * Only the fixed landing route of each area on `https://brightspace.nyu.edu` is opened; nothing is clicked, typed, or
 * followed. The model gets counts and failure reasons, never page text.
 */

import { randomBytes } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { captureExpression } from './capture-script.ts'
import { errorText } from './tool-args.ts'

/** The list pages the tool reads, by the collector's area names. */
export const CAPTURE_AREAS = ['assignments', 'discussions', 'quizzes', 'grades', 'content', 'materials'] as const

/** One area of {@link CAPTURE_AREAS}. */
export type CaptureArea = typeof CAPTURE_AREAS[number]

/** The only origin a capture opens. */
export const CAPTURE_ORIGIN = 'https://brightspace.nyu.edu'

/** Most pages in one call. */
export const MAX_CAPTURE_PAGES = 20

/** Interval between two reads of a loading page, in milliseconds (the collector's settle rule). */
const POLL_MS = 125

/** How long an identical capture must hold before it is accepted, in milliseconds (the collector's settle rule). */
const STABLE_MS = 450

/** Bounds the collector enforces on a capture; a larger one fails the page. */
const MAX_ROWS = 1000
const MAX_NOTICES = 5000
const MAX_CELLS = 64
const MAX_LINKS = 128
const MAX_ROW_CHARS = 65_536

/** Version of the capture file the collector parses. */
export const CAPTURE_SCHEMA_VERSION = 1

const OU = '([1-9][0-9]{0,18})'

/** The landing route of each area, as an exact pattern over the whole URL; group 1 is the org unit id. */
const ROUTES: Readonly<Record<CaptureArea, RegExp>> = {
  content: new RegExp(`^https://brightspace\\.nyu\\.edu/d2l/le/content/${OU}/Home$`, 'u'),
  materials: new RegExp(`^https://brightspace\\.nyu\\.edu/d2l/le/content/${OU}/Home$`, 'u'),
  assignments: new RegExp(`^https://brightspace\\.nyu\\.edu/d2l/lms/dropbox/user/folders_list\\.d2l\\?ou=${OU}$`, 'u'),
  quizzes: new RegExp(`^https://brightspace\\.nyu\\.edu/d2l/lms/quizzing/user/quizzes_list\\.d2l\\?ou=${OU}$`, 'u'),
  discussions: new RegExp(`^https://brightspace\\.nyu\\.edu/d2l/le/${OU}/discussions/List$`, 'u'),
  grades: new RegExp(`^https://brightspace\\.nyu\\.edu/d2l/lms/grades/my_grades/main\\.d2l\\?ou=${OU}$`, 'u'),
}

/** One page to capture, validated against its area's landing route. */
export interface CaptureRequest {
  readonly area: CaptureArea
  readonly url: string
  /** The org unit id from the URL, digits only. */
  readonly ou: string
}

/** The offscreen page a capture drives; the headless browser's keepalive page satisfies it. */
export interface CapturePage {
  url(): string
  goto(url: string, options: { waitUntil: 'load'; timeout: number }): Promise<number | undefined>
  evaluate(expression: string): Promise<unknown>
  close(): Promise<void>
}

/** Settings of one capture run. */
export interface CaptureSettings {
  /** Directory the capture files are written to. */
  readonly capturesDir: string
  /** Deadline of one page, from opening it to a stable capture, in milliseconds. */
  readonly timeoutMs: number
}

/** A page that could not be captured; its message is short and carries no page text. */
export class CaptureFailure extends Error {}

/** What one call answers: the counts per captured page and the reason per failed one. */
export interface CaptureResult {
  captured: Array<{ area: CaptureArea; url: string; rows: number }>
  failed: Array<{ area: CaptureArea; url: string; error: string }>
}

/**
 * Validate a page entry against its area's fixed landing route.
 * @param area - the claimed area.
 * @param url - the URL to open.
 * @returns the request, or `undefined` when the area is unknown or the URL is not exactly that area's route.
 */
export function landingRequest(area: unknown, url: unknown): CaptureRequest | undefined {
  if (typeof area !== 'string' || typeof url !== 'string' || !(CAPTURE_AREAS as readonly string[]).includes(area)) return undefined
  const match = ROUTES[area as CaptureArea].exec(url)
  return match === null ? undefined : { area: area as CaptureArea, url, ou: match[1] as string }
}

/**
 * Validate the model's `pages` argument; nothing is opened when any entry fails.
 * @param pages - the argument.
 * @returns the requests in order.
 * @throws `CaptureFailure` naming the count rule or the index of the first entry that is not an allowed route.
 */
export function captureRequests(pages: unknown): CaptureRequest[] {
  if (!Array.isArray(pages) || pages.length === 0 || pages.length > MAX_CAPTURE_PAGES) {
    throw new CaptureFailure(`give 1 to ${MAX_CAPTURE_PAGES} pages`)
  }
  return pages.map((entry: unknown, index) => {
    const fields = typeof entry === 'object' && entry !== null ? entry as Record<string, unknown> : {}
    const request = landingRequest(fields['area'], fields['url'])
    if (request === undefined) throw new CaptureFailure(`pages[${index}] is not the landing page of its area on ${CAPTURE_ORIGIN}; pass the entries of the collector's pages_needed as they are`)
    return request
  })
}

/** Whether the settled page is still the requested route: same scheme, host, port, path, and query. */
function onRoute(actual: string, expected: string): boolean {
  const a = URL.parse(actual)
  const b = URL.parse(expected)
  return a !== null && b !== null && a.protocol === b.protocol && a.host === b.host && a.pathname === b.pathname && a.search === b.search
}

/** The reason for a page that settled elsewhere. */
function offRoute(actual: string): CaptureFailure {
  const landed = URL.parse(actual)
  const signIn = landed === null || landed.origin !== CAPTURE_ORIGIN || /login|signin|sso|saml|shibboleth/iu.test(landed.pathname)
  return new CaptureFailure(signIn ? 'requires sign-in' : 'left the requested page')
}

/** A capture's fields the loop reads; the whole object is written as returned. */
interface Capture {
  readonly main: boolean
  readonly auth_required: boolean
  readonly busy: boolean
  readonly rows: number
}

/** Check a capture the page returned against the script's fields and the collector's bounds. */
function checkedCapture(value: unknown): Capture {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new CaptureFailure('the capture was malformed')
  const raw = value as Record<string, unknown>
  if (typeof raw['main'] !== 'boolean' || typeof raw['auth_required'] !== 'boolean') throw new CaptureFailure('the capture was malformed')
  if (!raw['main'] || raw['auth_required']) return { main: raw['main'], auth_required: raw['auth_required'], busy: false, rows: 0 }
  const rows = raw['rows']
  const notices = raw['notices']
  if (!Array.isArray(rows) || !Array.isArray(notices) || typeof raw['busy'] !== 'boolean') throw new CaptureFailure('the capture was malformed')
  if (rows.length > MAX_ROWS || notices.length > MAX_NOTICES) throw new CaptureFailure('the page exceeded the capture bounds')
  for (const row of rows as unknown[]) {
    const fields = typeof row === 'object' && row !== null ? row as Record<string, unknown> : {}
    const { text, cells, links } = fields
    if (typeof text !== 'string' || !Array.isArray(cells) || !Array.isArray(links)) throw new CaptureFailure('the capture was malformed')
    if (text.length > MAX_ROW_CHARS || cells.length > MAX_CELLS || links.length > MAX_LINKS) throw new CaptureFailure('a row exceeded the capture bounds')
  }
  return { main: true, auth_required: false, busy: raw['busy'], rows: rows.length }
}

/** Wait `ms`, or reject at once when the signal aborts. */
async function pause(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve()
    }, ms)
    const stop = (): void => {
      clearTimeout(timer)
      reject(signal.reason as Error)
    }
    signal.addEventListener('abort', stop, { once: true })
  })
}

/** A capture that held, with what the file records about the visit. */
export interface SettledCapture {
  /** The object the capture script returned. */
  readonly capture: JsonValue
  readonly rows: number
  readonly finalUrl: string
  readonly status: number | null
}

/**
 * Open one landing page and read it until the same capture holds for {@link STABLE_MS}.
 * @param page - the offscreen page; the caller closes it.
 * @param request - the validated page.
 * @param timeoutMs - deadline from opening the page to a stable capture.
 * @param signal - aborts between reads.
 * @returns the stable capture.
 * @throws `CaptureFailure` for sign-in, a page that left its route, a non-200 answer, a malformed or oversized capture, or
 *   the deadline; the signal's reason when it aborts; the browser's error when opening or reading fails.
 */
export async function settleCapture(
  page: CapturePage,
  request: CaptureRequest,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<SettledCapture> {
  const deadline = performance.now() + timeoutMs
  signal.throwIfAborted()
  const answered = await page.goto(request.url, { waitUntil: 'load', timeout: timeoutMs })
  const status = answered ?? null
  if (!onRoute(page.url(), request.url)) throw offRoute(page.url())
  if (status !== null && status !== 200) throw new CaptureFailure(`the page answered HTTP ${status}`)
  const expression = captureExpression(request.area)
  let previous: string | undefined
  let since = 0
  while (performance.now() < deadline) {
    signal.throwIfAborted()
    const value: unknown = await page.evaluate(expression)
    const capture = checkedCapture(value)
    if (!onRoute(page.url(), request.url)) throw offRoute(page.url())
    if (capture.auth_required) throw new CaptureFailure('requires sign-in')
    if (capture.main && !capture.busy) {
      const serialized = JSON.stringify(value)
      if (serialized !== previous) {
        previous = serialized
        since = performance.now()
      } else if (performance.now() - since >= STABLE_MS) {
        return { capture: value as JsonValue, rows: capture.rows, finalUrl: page.url(), status }
      }
    } else {
      previous = undefined
    }
    await pause(POLL_MS, signal)
  }
  throw new CaptureFailure('the page did not show stable content before the timeout')
}

/** The capture file of one page. */
function capturePath(dir: string, request: CaptureRequest): string {
  return join(dir, `${request.area}-${request.ou}.json`)
}

/**
 * Write a capture file atomically: owner-only, through a temporary file in the same directory.
 * @param dir - the captures directory, created owner-only when missing.
 * @param request - the page.
 * @param settled - the stable capture.
 * @param capturedAt - when the capture held.
 */
export async function writeCapture(dir: string, request: CaptureRequest, settled: SettledCapture, capturedAt: Date): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const body = {
    schema_version: CAPTURE_SCHEMA_VERSION,
    area: request.area,
    url: request.url,
    final_url: settled.finalUrl,
    status: settled.status,
    captured_at: capturedAt.toISOString(),
    capture: settled.capture,
  }
  const target = capturePath(dir, request)
  const temporary = join(dir, `.${request.area}-${request.ou}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    await writeFile(temporary, `${JSON.stringify(body)}\n`, { mode: 0o600, flag: 'wx' })
    await rename(temporary, target)
  } catch (error: unknown) {
    await rm(temporary, { force: true })
    throw error
  }
}

/** The short reason a page failed, without page text. */
function failureText(error: unknown): string {
  if (error instanceof CaptureFailure) return error.message
  const line = errorText(error).replace(/\n[\s\S]*$/u, '')
  return line.length > 160 ? `${line.slice(0, 159)}…` : line
}

/**
 * Capture each page in turn, writing a file per captured page and removing the file of every page not captured.
 * @param open - borrows an offscreen page of the shared browser.
 * @param requests - the validated pages.
 * @param settings - the directory and the per-page deadline.
 * @param signal - stops the run; the page being read and the pages after it count as failed.
 * @param log - receives one line per page, without page text.
 * @returns the counts and failures.
 */
export async function capturePages(
  open: () => Promise<CapturePage>,
  requests: readonly CaptureRequest[],
  settings: CaptureSettings,
  signal: AbortSignal,
  log: Pick<Context['logger'], 'info' | 'warn'>,
): Promise<CaptureResult> {
  const result: CaptureResult = { captured: [], failed: [] }
  for (const request of requests) {
    const started = performance.now()
    let page: CapturePage | undefined
    try {
      signal.throwIfAborted()
      page = await open()
      const settled = await settleCapture(page, request, settings.timeoutMs, signal)
      await writeCapture(settings.capturesDir, request, settled, new Date())
      result.captured.push({ area: request.area, url: request.url, rows: settled.rows })
      log.info(`tool-courses: courses_capture_pages ${request.area} ou=${request.ou} captured ${settled.rows} rows in ${Math.round(performance.now() - started)}ms`)
    } catch (error: unknown) {
      const reason = signal.aborted ? 'cancelled' : failureText(error)
      result.failed.push({ area: request.area, url: request.url, error: reason })
      log.warn(`tool-courses: courses_capture_pages ${request.area} ou=${request.ou} failed: ${reason}`)
      try {
        await rm(capturePath(settings.capturesDir, request), { force: true })
      } catch (removal: unknown) {
        log.warn(`tool-courses: courses_capture_pages could not remove the old ${request.area}-${request.ou} capture: ${failureText(removal)}`)
      }
    } finally {
      if (page !== undefined) {
        try {
          await page.close()
        } catch (closing: unknown) {
          log.warn(`tool-courses: courses_capture_pages could not close the page: ${failureText(closing)}`)
        }
      }
    }
  }
  return result
}

/**
 * Register `courses_capture_pages`.
 * @param scoped - the preset scope's context with the shared headless browser.
 * @param open - borrows an offscreen page of the shared browser.
 * @param settings - the directory and the per-page deadline.
 */
export function registerCapture(scoped: Context, open: () => Promise<CapturePage>, settings: CaptureSettings): void {
  scoped.tools.register(defineTool({
    name: 'courses_capture_pages',
    description: `Read Brightspace course list pages in the signed-in headless browser and save what each shows for the courses collector. Call it when the collector's report lists pages_needed: pass those entries as they are, each an area (${CAPTURE_AREAS.join(', ')}) and the url of that area's landing page on ${CAPTURE_ORIGIN}; any other page is refused. It only opens and reads those pages: it clicks, types and submits nothing. The page content goes to files the collector reads on its next run, not to you; the answer lists each captured page with its row count and each failed page with the reason. A page that "requires sign-in" means the browser's Brightspace session needs the owner to sign in again; do not retry it until then.`,
    parameters: {
      pages: {
        type: 'array',
        required: true,
        description: `The pages to read, 1 to ${MAX_CAPTURE_PAGES}, from the collector's pages_needed.`,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            area: { type: 'string', required: true, enum: [...CAPTURE_AREAS], description: 'The list page\'s area.' },
            url: { type: 'string', required: true, description: 'The landing page url exactly as pages_needed gives it.' },
          },
        },
      },
    },
    output: { schema: { type: 'json' }, render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }] },
    async execute(args, exec): Promise<JsonValue> {
      let requests: CaptureRequest[]
      try {
        requests = captureRequests((args as Record<string, unknown>)['pages'])
      } catch (error: unknown) {
        scoped.logger.warn(`tool-courses: courses_capture_pages refused: ${failureText(error)}`)
        return { error: failureText(error) }
      }
      const result = await capturePages(open, requests, settings, exec.signal, scoped.logger)
      return { captured: result.captured, failed: result.failed }
    },
    presentCall: (args) => {
      const count = (args as { pages: readonly unknown[] }).pages.length
      return { card: 'generic', title: `Capture ${count} course page${count === 1 ? '' : 's'}`, kind: 'read' }
    },
  }))
}
