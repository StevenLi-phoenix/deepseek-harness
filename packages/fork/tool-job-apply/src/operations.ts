import { z } from 'zod'
import type { IndexEntry, OwnerIndex } from './owner-index.ts'
import { validateText, type CommandRunner } from './repo.ts'

const REPO = 'StevenLi-phoenix/jobapplication'
/** The one repository the job tools read and write issues in. */
export const JOB_REPO = REPO
const LABELS = new Map([
  ['approval', 'needs-approval'], ['question', 'question'], ['owner', 'owner-action'], ['upload', 'upload'], ['browser', 'real-browser'],
])
const WORKFLOW_LABELS: ReadonlySet<string> = new Set(LABELS.values())
/** Kinds that ask the owner to do or answer something, and so open with what, by when, how long it takes and where to go. */
const OWNER_KINDS: ReadonlySet<string> = new Set(['owner', 'question'])
const USE_KINDS = 'approval, question, owner, upload or browser'
/** What an owner or question issue shows for a field the worker did not give and the call does not imply. */
const TO_ADD = '待补'
const NOT_STATED = '未写明'
/**
 * The only reasons an owner or question issue may ask the owner to act in person, each with the line the issue shows.
 * A site, CAPTCHA, rate-limit or tool block is none of them; it is a `browser` issue.
 */
const OWNER_REASONS = new Map([
  ['assessment_or_video', 'an assessment or video'],
  ['own_words_answer', 'an answer in the owner\u2019s own words'],
  ['personal_fact', 'a personal fact no source holds'],
  ['second_factor', 'a second factor on the owner\u2019s device'],
  ['mail_in_owner_name', 'a mail sent in the owner\u2019s name'],
  ['owner_decision', 'a decision only the owner can make'],
  ['interview_or_offer', 'an interview or offer'],
])
/** The `owner_reason` values, in the order the tool schema lists them. */
export const OWNER_REASON_VALUES = [...OWNER_REASONS.keys()]
/** The tracker API's own lifecycle states; an unfinished form is `queued` with a step. */
export const TRACKER_STATUSES = ['queued', 'applied', 'skipped', 'rejected', 'interviewing', 'offer'] as const
/** Posting sources the tracker accepts in a row's `source` field. */
export const TRACKER_SOURCES = ['handshake', 'linkedin', 'company_site', 'referral'] as const
const STATUSES = new Set<string>(TRACKER_STATUSES)
const SOURCES = new Set<string>(TRACKER_SOURCES)
const DAY = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u
const ISSUE = z.object({ number: z.number().int().positive(), title: z.string(), state: z.enum(['OPEN', 'CLOSED']), body: z.string(), labels: z.array(z.object({ name: z.string() })) })
const ISSUE_ID = ISSUE.pick({ number: true, state: true })
const COMMENT = z.object({ author: z.object({ login: z.string() }).nullable().optional(), body: z.string(), createdAt: z.string() })
const ISSUE_THREAD = ISSUE.extend({ comments: z.array(COMMENT) })
const MAX_COMMENTS = 20
const TRACKER_BASE = 'https://mcp.lishuyu.app/api/jobtracker/'
const TRACKER_MAX_RESPONSE = 50_000
// A list without a status reads every row (about 1 KB each), so it gets a larger read cap than a write. The table
// passed 8 MB on 2026-12-13 (8,444 rows, 8.2 MB) and every company or id lookup failed at that cap, so it sits at
// 16 MB and a read that outgrows even this falls back to the tracker's own pages (TRACKER_PAGE_ROWS).
const TRACKER_LIST_MAX_RESPONSE = 16_000_000
/** Rows per page for the paged fallback; the tracker refuses limit above 500 (validation_failed, 2026-12-13). */
const TRACKER_PAGE_ROWS = 500
/** Most pages one paged read walks, so a tracker that never reaches the end cannot hold the tool open. */
const TRACKER_MAX_PAGES = 100
const LIST_MAX_ROWS = 40
const LIST_FULL_NOTES = 5
const LIST_NOTE_CHARS = 300
/** A row UUID or its first 8 or more characters, as lanes quote them. */
const ID_PREFIX = /^[0-9a-f]{8}[0-9a-f-]{0,28}$/u
const ID_FILTER_MAX = 60
const TRACKER_ROW = z.object({
  id: z.string(), status: z.string(), company: z.string(), role: z.string(),
  url: z.string().nullish(), location: z.string().nullish(), source: z.string().nullish(),
  date_applied: z.string().nullish(), deadline: z.string().nullish(), notes: z.string().nullish(), updated_at: z.string().nullish(),
})
type TrackerRow = z.infer<typeof TRACKER_ROW>
const TRACKER_LIST = z.union([z.array(TRACKER_ROW), z.object({ result: z.array(TRACKER_ROW) }).transform(value => value.result)])
const WRITE_RESULT = z.object({ result: TRACKER_ROW })
/** One page of a paged list answer; `full_notes` keeps the notes the row's own logic reads. */
const TRACKER_PAGE = z.object({ result: z.object({ total: z.number().int().nonnegative().optional(), items: z.array(TRACKER_ROW) }) })
// The tracker allows the whole account 200 reads an hour, and every lookup reads every row (2026-11-28 11:41 ET, HTTP 429
// stopped every DSH lookup), so one read answers this process's lookups for two minutes and its own writes keep it current.
const SHARED_READ_MS = 120_000
let sharedRead: {
  readonly token: string | undefined
  readonly request: typeof fetch
  readonly at: number
  readonly rows: readonly TrackerRow[]
} | undefined

/** Forget the read of every row that lookups share, so the next lookup reads the tracker again. */
export function forgetTrackerRows(): void {
  sharedRead = undefined
}

/** A tracker answer other than 200; `status` is a number the tracker chose, safe to log. */
export class TrackerHttpError extends Error {
  /** HTTP status of the answer. */
  readonly status: number

  /**
   * @param status HTTP status of the answer.
   * @param retryAfter The answer's Retry-After header, if any.
   * @param write Whether the request was a write.
   * @param update Whether the request updated a row by its id.
   */
  constructor(status: number, retryAfter: string | null, write: boolean, update = false) {
    super(trackerRefusal(status, retryAfter, write, update))
    this.status = status
  }
}

/**
 * What a worker reads when jobtracker refuses a request.
 * @param status HTTP status of the answer.
 * @param retryAfter The answer's Retry-After header, if any.
 * @param write Whether the request was a write.
 * @param update Whether the request updated a row by its id.
 * @returns the message.
 */
function trackerRefusal(status: number, retryAfter: string | null, write: boolean, update: boolean): string {
  if (status === 429) {
    const wait = retryAfter !== null && /^\d{1,6}$/u.test(retryAfter.trim()) ? `; it says to retry after ${retryAfter.trim()} s` : ''
    return `Jobtracker is at its request limit (HTTP 429)${wait}. Every job worker shares that limit, so do not retry in a loop: `
      + `go on with steps that need no tracker call, then try once more${write ? '; the write did not land.' : '.'}`
  }
  // An update names a row that does not exist (an id from another listing, or mistyped): the lead retried one twice.
  if (status === 404 && update) {
    return 'Jobtracker has no row with that id (HTTP 404); the write did not land. List with company and role (or ids) to find the'
      + ' row\u2019s id and update that one; do not append a second row for a posting the tracker already has.'
  }
  return `Jobtracker returned an unsuccessful HTTP response (${status})${write ? '; do not assume the write landed.' : '.'}`
}

const TRACKING_PARAM = /^(?:utm_.*|gh_src|ref|src|source|lever-source|lever-origin|trk|trackingid|refid)$/iu

/** The marker a job-apply worker's attempt on a row leaves at the start of the row's notes; `held` past the worker attempts. */
const ATTEMPT_MARKER = /^\[attempt (\d{1,3})(?:, held)?\]\s*/u
/** Attempts after which a row that stays queued is held for the lead: its next attempt needs a different approach. */
const WORKER_ATTEMPTS = 2

/**
 * The number of recorded attempts at the start of a row's notes.
 * @param notes The row's stored notes.
 * @returns The attempt count, 0 when the notes carry no marker.
 */
export function attemptsIn(notes: string | null | undefined): number {
  return Number(ATTEMPT_MARKER.exec(notes ?? '')?.[1] ?? 0)
}

/** A write that keeps a stored `queued` row queued: its notes before the write, and whether it counts as a new attempt. */
export interface Requeue {
  readonly storedNotes: string | null | undefined
  /** The first write of a job-apply worker Session on this row; it adds one to the row's attempts. */
  readonly countsAttempt: boolean
}

interface TrackerArguments {
  operation: 'append' | 'update'
  id?: string | undefined
  company: string
  role: string
  url: string
  status: string
  step?: number | undefined
  note?: string | undefined
  location?: string | undefined
  source?: string | undefined
  date_applied?: string | undefined
  deadline?: string | undefined
  visa_flag?: boolean | undefined
  requires_cover_letter?: boolean | undefined
  /** Present when the update keeps a stored `queued` row queued. */
  requeue?: Requeue | undefined
}

/**
 * The notes of a write that keeps a queued row queued. Every such write carries the row's attempt count forward, and a
 * worker's first write on the row must say what happened. Past {@link WORKER_ATTEMPTS} attempts the write still lands,
 * marked `held`, so the outcome is recorded and the lead, not the queue, picks the next approach.
 * @param notes The validated notes of the write, or undefined when it leaves them as stored.
 * @param requeue The stored notes and whether this write counts as an attempt.
 * @returns The notes to send, with the attempt marker when the row has attempts.
 * @throws Error - when the attempt has no note.
 */
function requeuedNotes(notes: string | undefined, requeue: Requeue): string | undefined {
  const prior = attemptsIn(requeue.storedNotes)
  if (requeue.countsAttempt && notes === undefined) {
    throw new Error('This row is already queued from an earlier attempt. Record this attempt\u2019s outcome in note: what blocked it, quoted evidence, what you tried, and the next state (retry after a named condition that can be checked, or skipped with the reason).')
  }
  const attempt = prior + (requeue.countsAttempt ? 1 : 0)
  if (notes === undefined || attempt === 0) return notes
  const held = heldForLead(attempt) ? ', held' : ''
  return `[attempt ${attempt}${held}] ${notes}`
}

/**
 * Whether a queued row's attempts hold it for the lead, which then picks the next approach.
 * @param attempts A queued row's attempt count.
 * @returns true past {@link WORKER_ATTEMPTS} attempts.
 */
export function heldForLead(attempts: number): boolean {
  return attempts > WORKER_ATTEMPTS
}

function postingUrl(value: string): string {
  const parsed = URL.parse(value)
  if (value.length > 2048 || /[\s\\"'`<>\p{Cc}]/u.test(value) || parsed?.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '' || parsed.port !== '' || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/u.test(parsed.hostname)) {
    throw new Error('Use a public HTTPS posting URL, without credentials or an absolute file path.')
  }
  if (/(?:^|\.)(?:local|localhost|internal|invalid|test)$/u.test(parsed.hostname)) throw new Error('Use a public HTTPS posting URL.')
  return parsed.href
}

/**
 * Validate a single tracker row and produce a fixed endpoint selector and JSON body.
 * @param args Model-supplied row fields.
 * @returns The endpoint selector and JSON payload.
 */
export function trackerCall(args: TrackerArguments): ['add_application' | 'update_application', string] {
  const company = validateText(args.company, 'company', 180)
  const role = validateText(args.role, 'role', 240)
  const url = postingUrl(args.url)
  if (!STATUSES.has(args.status)) throw new Error('Unsupported tracker status.')
  if (args.operation === 'update' && (args.id === undefined || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(args.id))) throw new Error('Updating a row requires its existing row UUID.')
  if (args.operation === 'append' && args.id !== undefined) throw new Error('Do not supply an id when appending a new row.')
  if (args.step !== undefined && (!Number.isSafeInteger(args.step) || args.step < 1 || args.step > 999)) throw new Error('step must be an integer from 1 through 999.')
  const note = args.note === undefined ? undefined : validateText(args.note, 'note', 1500)
  const written = args.step === undefined ? note : `Step ${args.step}${note === undefined ? '' : `: ${note}`}`
  const notes = args.requeue === undefined ? written : requeuedNotes(written, args.requeue)
  // add_application requires location and source; update keeps the stored values when they are omitted.
  if (args.operation === 'append' && (args.location === undefined || args.source === undefined)) {
    throw new Error('Appending a row requires location (NYC, Remote, Hybrid or a city) and source.')
  }
  const location = args.location === undefined ? undefined : validateText(args.location, 'location', 200)
  if (args.source !== undefined && !SOURCES.has(args.source)) throw new Error('source must be handshake, linkedin, company_site or referral.')
  for (const [field, value] of [['date_applied', args.date_applied], ['deadline', args.deadline]] as const) {
    if (value !== undefined && !DAY.test(value)) throw new Error(`${field} must be a YYYY-MM-DD date.`)
  }
  if (args.status === 'applied' && args.operation === 'append' && args.date_applied === undefined) {
    throw new Error('An applied row needs date_applied (YYYY-MM-DD).')
  }
  const body = {
    id: args.id, company, role, url, status: args.status, notes, location, source: args.source,
    date_applied: args.date_applied, deadline: args.deadline, visa_flag: args.visa_flag, requires_cover_letter: args.requires_cover_letter,
  }
  return [args.operation === 'append' ? 'add_application' : 'update_application', JSON.stringify(body)]
}

class TrackerResponseError extends Error {}
/** The tracker answered more bytes than the read cap allows: a list read falls back to the tracker's pages. */
class TrackerResponseTooLarge extends TrackerResponseError {}

async function trackerResponse(response: Response, limit: number): Promise<string> {
  if (response.body === null) throw new TrackerResponseError('Jobtracker returned no response body.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let result = ''
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return result + decoder.decode()
      bytes += chunk.value.byteLength
      if (bytes > limit) {
        await reader.cancel()
        throw new TrackerResponseTooLarge('Jobtracker response exceeded the size limit.')
      }
      result += decoder.decode(chunk.value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

/**
 * Write a single row to the host-pinned tracker, without following redirects or using the job clone.
 * @param args Model-supplied row fields.
 * @param token Service-provisioned token, never supplied by the tool caller.
 * @param signal Cancellation from tool execution.
 * @param request HTTP transport.
 * @returns Bounded response text without the supplied bearer token.
 */
export async function writeTrackerRow(
  args: TrackerArguments, token: string | undefined, signal: AbortSignal, request = fetch,
): Promise<string> {
  const [endpoint, body] = trackerCall(args)
  let text: string
  try {
    text = await callTracker(endpoint, body, token, signal, request)
  } catch (error) {
    sharedRead = undefined
    throw error
  }
  // The tracker answers a write with the stored row; it replaces its older copy in the shared read, so a lookup right
  // after an append finds it. An answer that is not a row leaves the next lookup to read the tracker again.
  const read = sharedRead
  let written: TrackerRow | undefined
  try {
    written = WRITE_RESULT.parse(JSON.parse(text)).result
  } catch {
    written = undefined
  }
  sharedRead = read === undefined || written === undefined
    ? undefined
    : { ...read, rows: [written, ...read.rows.filter(stored => stored.id !== written.id)] }
  return text
}

/**
 * Read the rows a list body selects, in one answer when the answer fits the cap and through the tracker's pages
 * when it does not. A REST list whose body names neither limit nor offset answers with every matching row as a bare
 * array; the paged body the tracker accepts keeps the same filter and asks for full notes so a row's stored notes
 * read here are the stored ones, not a page's cut copy.
 * @param body The list body ({} for every row, {status} for one status).
 * @param token Service-provisioned token.
 * @param signal Cancellation from tool execution.
 * @param request HTTP transport.
 * @param unexpected The error to raise when the answer is not a list.
 * @returns The rows, in the tracker's order.
 */
async function readApplicationRows(
  body: string, token: string | undefined, signal: AbortSignal, request: typeof fetch,
  unexpected = 'Jobtracker returned an unexpected list response.',
): Promise<readonly TrackerRow[]> {
  try {
    const text = await callTracker('list_applications', body, token, signal, request, TRACKER_LIST_MAX_RESPONSE)
    return parseApplicationRows(text, unexpected)
  } catch (error) {
    if (!(error instanceof TrackerResponseTooLarge)) throw error
    return await pagedApplicationRows(body, token, signal, request, unexpected)
  }
}

/** Parse one list answer: the REST bare array, or an envelope whose result is the array. */
function parseApplicationRows(text: string, unexpected: string): readonly TrackerRow[] {
  try {
    return TRACKER_LIST.parse(JSON.parse(text))
  } catch {
    throw new Error(unexpected)
  }
}

/**
 * Read a list body's rows page by page, for a table whose whole answer no longer fits one response. Writes reorder
 * rows, so a read that spans pages is a snapshot only in the sense the tracker gives: newest updated_at first, and
 * each page continues from the offset after the rows it returned.
 */
async function pagedApplicationRows(
  body: string, token: string | undefined, signal: AbortSignal, request: typeof fetch, unexpected: string,
): Promise<readonly TrackerRow[]> {
  const filter = JSON.parse(body) as Record<string, unknown>
  const rows: TrackerRow[] = []
  // A write moves its row to the top of the tracker's order while this read walks the pages, so a row can land in
  // two pages; keep its first copy. A row moved the other way can be missed by the walk, which the tracker's own
  // page contract accepts ("writes reorder rows"), so a paged read is exact only while nothing writes.
  const seen = new Set<string>()
  let offset = 0
  for (let page = 0; page < TRACKER_MAX_PAGES; page += 1) {
    const pageBody = JSON.stringify({ ...filter, limit: TRACKER_PAGE_ROWS, offset, full_notes: true })
    const text = await callTracker('list_applications', pageBody, token, signal, request, TRACKER_LIST_MAX_RESPONSE)
    let answer: z.infer<typeof TRACKER_PAGE>
    try {
      answer = TRACKER_PAGE.parse(JSON.parse(text))
    } catch {
      throw new Error(unexpected)
    }
    const items = answer.result.items
    for (const item of items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      rows.push(item)
    }
    offset += items.length
    if (items.length === 0) return rows
    if (answer.result.total !== undefined && offset >= answer.result.total) return rows
  }
  throw new Error(`Jobtracker answered ${String(TRACKER_MAX_PAGES)} pages without reaching the end of the list; list by status or company instead.`)
}

/** The fields an update must send, taken from the row it names; undefined where the stored value cannot be used as is. */
export interface StoredRow {
  readonly company: string
  readonly role: string
  readonly url: string | undefined
  readonly status: string
  readonly notes: string | undefined
}

/**
 * Read the stored fields of the row an update names, through the same shared read the listings use, so a call that
 * names its row by id keeps what it does not restate.
 * @param id The row UUID the update names.
 * @param token Service-provisioned token, never supplied by the tool caller.
 * @param signal Cancellation from tool execution.
 * @param request HTTP transport.
 * @returns The stored company, role, URL, status and notes; undefined when the tracker has no such row.
 */
export async function storedTrackerRow(
  id: string | undefined, token: string | undefined, signal: AbortSignal, request = fetch,
): Promise<StoredRow | undefined> {
  if (id === undefined || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(id)) return undefined
  const now = Date.now()
  const shared = sharedRead !== undefined && sharedRead.token === token && sharedRead.request === request
    && now - sharedRead.at < SHARED_READ_MS ? sharedRead : undefined
  let rows: readonly TrackerRow[]
  if (shared === undefined) {
    rows = await readApplicationRows('{}', token, signal, request,
      'Jobtracker returned an unexpected list response; give company, role, URL and status with the update.')
    sharedRead = { token, request, at: Date.now(), rows }
  } else {
    rows = shared.rows
  }
  const row = rows.find(candidate => candidate.id.toLowerCase() === id.toLowerCase())
  if (row === undefined) return undefined
  return { company: row.company, role: row.role, url: row.url ?? undefined, status: row.status, notes: row.notes ?? undefined }
}

/** Optional list filters; company, role and URL search every status. */
export interface TrackerFilter {
  status?: string | undefined
  company?: string | undefined
  role?: string | undefined
  url?: string | undefined
  /** Row UUIDs or their first 8 or more characters, separated by spaces or commas; searches every status. */
  ids?: string | undefined
  /** Keep only rows whose notes contain this text, ignoring case and runs of spaces. */
  notesContain?: string | undefined
  /** Rows to skip before the shown page, so a queue longer than one page can be read through. */
  offset?: number | undefined
}

/** Lowercase letters and digits only, so "TikTok Inc." matches "tiktok" and "Software-Engineer" matches "software engineer". */
function fold(value: string | null | undefined): string {
  return (value ?? '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/** Host without www plus path without a trailing slash, the part two copies of a posting link share. */
function urlKey(value: string | null | undefined): string {
  const parsed = URL.parse(value ?? '')
  if (parsed === null) return fold(value)
  return `${parsed.hostname.replace(/^www\./u, '')}${parsed.pathname.replace(/\/$/u, '')}`.toLowerCase()
}

/** Lowercase with runs of whitespace collapsed, for a plain substring match on notes. */
function squash(value: string | null | undefined): string {
  return (value ?? '').toLowerCase().replace(/\s+/gu, ' ').trim()
}

/** Either side contains the other, so a role with or without its requisition number still matches. */
function overlaps(stored: string, wanted: string): boolean {
  return stored !== '' && wanted !== '' && (stored.includes(wanted) || wanted.includes(stored))
}

function compactRow(row: TrackerRow, fullNotes: boolean): Record<string, string | null | undefined> {
  const notes = row.notes ?? ''
  return {
    id: row.id, status: row.status, company: row.company, role: row.role, url: row.url, location: row.location, source: row.source,
    date_applied: row.date_applied, deadline: row.deadline, updated_at: row.updated_at,
    notes: fullNotes || notes.length <= LIST_NOTE_CHARS ? notes : `${notes.slice(0, 100)} … ${notes.slice(-(LIST_NOTE_CHARS - 100))}`,
  }
}

/**
 * List tracker rows. A company, role, URL or ids filter reads every status and matches ignoring case and punctuation;
 * otherwise the tracker filters by status. A notes filter narrows either kind of list.
 * Output is bounded: at most 40 rows from `offset`, with full notes only when 5 or fewer match.
 * @param filter Model-supplied filters, fillers already removed.
 * @param token Service-provisioned token.
 * @param signal Cancellation from tool execution.
 * @param request HTTP transport.
 * @param log Receives one line per read of the tracker (cache hit or fetch), for debugging.
 * @returns JSON text without the supplied bearer token.
 */
export async function listTrackerRows(
  filter: TrackerFilter, token: string | undefined, signal: AbortSignal, request = fetch, log?: (line: string) => void,
): Promise<string> {
  const { status } = filter
  if (status !== undefined && !STATUSES.has(status)) throw new Error('Unsupported tracker status.')
  // Filters are only compared locally and never sent, so they need bounds, not the write-side injection checks.
  const bounded = (value: string | undefined, field: string): string | undefined => {
    if (value === undefined) return undefined
    if (Buffer.byteLength(value) > 2048 || /[\p{Cc}\p{Cf}]/u.test(value)) throw new Error(`The ${field} filter must be plain text up to 2048 bytes.`)
    return value
  }
  const company = bounded(filter.company, 'company') === undefined ? undefined : fold(filter.company)
  const role = bounded(filter.role, 'role') === undefined ? undefined : fold(filter.role)
  const url = bounded(filter.url, 'url') === undefined ? undefined : urlKey(filter.url)
  const idPrefixes = bounded(filter.ids, 'ids')?.toLowerCase().split(/[\s,]+/u).filter(Boolean)
  if (idPrefixes !== undefined && (idPrefixes.length > ID_FILTER_MAX || idPrefixes.some(prefix => !ID_PREFIX.test(prefix)))) {
    throw new Error(`The ids filter takes up to ${String(ID_FILTER_MAX)} row UUIDs or their first 8 or more characters, separated by spaces or commas.`)
  }
  const notesContain = squash(bounded(filter.notesContain, 'notes_contain'))
  const search = company !== undefined || role !== undefined || url !== undefined || idPrefixes !== undefined
  const body = JSON.stringify(search || status === undefined ? {} : { status })
  const every = body === '{}'
  const now = Date.now()
  const shared = every && sharedRead !== undefined && sharedRead.token === token && sharedRead.request === request
    && now - sharedRead.at < SHARED_READ_MS ? sharedRead : undefined
  let rows: readonly TrackerRow[]
  if (shared === undefined) {
    rows = await readApplicationRows(body, token, signal, request)
    if (every) sharedRead = { token, request, at: Date.now(), rows }
    log?.(`tool-job-apply: jobtracker list read ${rows.length} rows${every ? '' : ` (${String(status)})`}`)
  } else {
    rows = shared.rows
    log?.(`tool-job-apply: jobtracker list answered by the shared read from ${Math.round((now - shared.at) / 1000)} s ago (${rows.length} rows)`)
  }
  let matched = rows
  let fallback: string | undefined
  if (search) {
    const byCompany = company === undefined ? rows : rows.filter(row => overlaps(fold(row.company), company))
    const roleMatches = (row: TrackerRow) => role === undefined || overlaps(fold(row.role), role)
    const idMatches = (row: TrackerRow) => idPrefixes === undefined || idPrefixes.some(prefix => row.id.toLowerCase().startsWith(prefix))
    matched = byCompany.filter(row => roleMatches(row) && idMatches(row) && (url === undefined || urlKey(row.url) === url))
    if (matched.length === 0 && company !== undefined && idPrefixes === undefined && byCompany.length > 0) {
      matched = byCompany
      fallback = 'No row matched the role or URL; these are every row for the company.'
    }
  }
  if (notesContain) matched = matched.filter(row => squash(row.notes).includes(notesContain))
  const offset = filter.offset ?? 0
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error(`Offset must be a whole number of rows from 0 (got ${String(offset)}).`)
  const shown = matched.slice(offset, offset + LIST_MAX_ROWS)
  const after = matched.length - offset - shown.length
  const fullNotes = matched.length <= LIST_FULL_NOTES
  return JSON.stringify({
    filter: {
      ...(search ? { company: filter.company, role: filter.role, url: filter.url, ids: filter.ids, statuses: 'all' } : { status: status ?? 'all' }),
      ...(notesContain ? { notes_contain: filter.notesContain } : {}),
    },
    matched: matched.length,
    ...(fallback === undefined ? {} : { note: fallback }),
    ...(offset > 0 ? { offset } : {}),
    ...(matched.length > shown.length ? {
      omitted: matched.length - shown.length,
      hint: after > 0
        ? `Newest first; list again with offset ${String(offset + shown.length)} for the next ${String(Math.min(after, LIST_MAX_ROWS))} rows, or add company, role or url to narrow.`
        : 'Newest first; add company, role or url to narrow.',
    } : {}),
    ...(fullNotes ? {} : {
      notes: `Notes are shortened when more than ${LIST_FULL_NOTES} rows match; list by company and role to read a row's full notes before an update.`,
    }),
    rows: shown.map(row => compactRow(row, fullNotes)),
  })
}

async function callTracker(
  endpoint: 'add_application' | 'update_application' | 'list_applications', body: string, token: string | undefined, signal: AbortSignal,
  request: typeof fetch, limit = TRACKER_MAX_RESPONSE,
): Promise<string> {
  if (token === undefined || !token.trim()) throw new Error('Jobtracker requires JOBTRACKER_PAT in the service environment.')
  signal.throwIfAborted()
  const write = endpoint !== 'list_applications'
  const unsure = write ? '; do not assume the write landed.' : '.'
  let refused: TrackerHttpError
  try {
    const response = await request(`${TRACKER_BASE}${endpoint}`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      redirect: 'error', body, signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    })
    if (response.status === 200) return (await trackerResponse(response, limit)).replaceAll(token, '[redacted]')
    await response.body?.cancel()
    refused = new TrackerHttpError(response.status, response.headers.get('retry-after'), write, endpoint === 'update_application')
  } catch (error) {
    // Fetch errors can retain the entire request, including the authorization header, so only our own messages pass.
    signal.throwIfAborted()
    if (error instanceof TrackerResponseTooLarge) throw new TrackerResponseTooLarge(`${error.message.replace(/\.$/u, '')}${unsure}`)
    if (error instanceof TrackerResponseError) throw new TrackerResponseError(`${error.message.replace(/\.$/u, '')}${unsure}`)
    throw new Error(`The fixed jobtracker request did not complete${unsure}`)
  }
  throw refused
}

function issueMarker(kind: string, ref: string): string {
  if (/^[a-z0-9][a-z0-9-]{0,79}$/u.test(ref)) return `<!-- job-apply-key: ${kind}:${ref} -->`
  const url = new URL(postingUrl(ref))
  const host = url.hostname.replace(/^www\./u, '')
  const path = url.pathname.replace(/\/$/u, '')
  const query = url.search.slice(1).split('&').filter((param) => {
    const name = /^[^=]+/u.exec(param)?.[0]
    return name !== undefined && !TRACKING_PARAM.test(name)
  }).join('&')
  return `<!-- job-apply-key: ${kind}:https://${host}${path}${query ? `?${query}` : ''} -->`
}

/** Drop the oldest entries of an insertion-ordered map until one more entry fits under `bound`. */
function makeRoom<K, V>(map: Map<K, V>, bound: number): void {
  for (const key of map.keys()) {
    if (map.size < bound) return
    map.delete(key)
  }
}

function labelOf(kind: string): string {
  const label = LABELS.get(kind)
  if (label === undefined) throw new Error(`Use ${USE_KINDS}. Record an unfinished posting in jobtracker with status queued and a step, not as an issue.`)
  return label
}

/** What the owner is asked to do, as an owner or question issue states it at the top of its body. */
export interface OwnerAction {
  /** What the owner must do or answer, one sentence. */
  readonly action?: string | undefined
  /** `YYYY-MM-DD HH:MM ET` (the time may be left out), or `none`. */
  readonly deadline?: string | undefined
  /** Whole minutes the owner's part takes. */
  readonly expectedMinutes?: number | undefined
  /** A link the owner can open to do it. */
  readonly entryUrl?: string | undefined
  /** The original mail's direct link, or `none`. */
  readonly sourceMailUrl?: string | undefined
  /** Why only the owner can do it: one of {@link OWNER_REASON_VALUES}; required for owner and question issues. */
  readonly ownerReason?: string | undefined
}

const DEADLINE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?: (?:[01]\d|2[0-3]):[0-5]\d)? ET$/u

/** A link the owner can open, or nothing when the value is not one. */
function ownerLink(value: string | undefined): string | undefined {
  if (value === undefined || value.length > 2048 || /[\s\\"'`<>\p{Cc}]/u.test(value)) return undefined
  const parsed = URL.parse(value)
  return (parsed?.protocol === 'https:' || parsed?.protocol === 'http:') && parsed.username === '' && parsed.password === '' ? parsed.href : undefined
}

/** The posting link a ref names, when it is one: the owner's way in when the worker gave no better. */
function refLink(ref: string): string | undefined {
  return /^https?:\/\//iu.test(ref) ? ownerLink(ref) : undefined
}

/**
 * The fixed opening of an owner or question issue: what to do, by when, how long it takes, where to click, and the
 * original mail. The call is never refused for a missing field: what the call implies is filled in (the title for the
 * action, the posting link for the entry, "未写明" for a deadline the worker did not state), and what it cannot imply is
 * listed as 待补 so the worker adds it in a comment.
 * @param given - the fields the worker supplied.
 * @param title - the issue title, which says what is asked when no action is given.
 * @param ref - the dedup reference, a posting link when it is one.
 * @returns the five-line block, what was filled in from the call, and the fields still to add.
 */
/** The opening block of an owner or question issue, what was filled in or is missing, and its to-do index entry. */
interface OwnerOpening {
  block: string
  filled: string[]
  missing: string[]
  entry: Omit<IndexEntry, 'number'>
}

function ownerOpening(given: OwnerAction, title: string, ref: string): OwnerOpening {
  const filled: string[] = []
  const missing: string[] = []
  const action = given.action === undefined ? undefined : validateText(given.action, 'action', 240)
  if (action === undefined) filled.push('action from the title')
  const due = given.deadline?.trim()
  const deadline = due === 'none' || (due !== undefined && DEADLINE.test(due)) ? due : NOT_STATED
  if (deadline === NOT_STATED) missing.push('deadline')
  const asked = given.expectedMinutes
  const minutes = asked !== undefined && Number.isSafeInteger(asked) && asked >= 1 && asked <= 480 ? asked : undefined
  if (minutes === undefined) missing.push('expected_minutes')
  const stated = ownerLink(given.entryUrl)
  const entry = stated ?? refLink(ref)
  if (stated === undefined && entry !== undefined) filled.push('entry_url from the posting link')
  if (entry === undefined) missing.push('entry_url')
  const mail = given.sourceMailUrl?.trim()
  const source = mail === 'none' ? 'none' : ownerLink(mail)
  if (source === undefined) missing.push('source_mail_url')
  const block = [
    `**Do:** ${action ?? title}`, `**By:** ${deadline}`, `**Time:** ${minutes === undefined ? TO_ADD : `about ${minutes} min`}`,
    `**Open:** ${entry ?? TO_ADD}`, `**Source mail:** ${source ?? TO_ADD}`,
  ].join('\n')
  const dated = deadline !== NOT_STATED && deadline !== 'none' ? deadline : undefined
  const mailLink = source === 'none' ? undefined : source
  return { block, filled, missing, entry: { task: action ?? title, deadline: dated, minutes, entryUrl: entry, sourceMailUrl: mailLink } }
}

/**
 * @param reason - the `owner_reason` the call gave.
 * @returns the issue line for it.
 * @throws Error - when it is not one of {@link OWNER_REASON_VALUES}, naming them and where a block goes instead.
 */
function ownerReasonLine(reason: string | undefined): string {
  const line = reason === undefined ? undefined : OWNER_REASONS.get(reason)
  if (line === undefined) {
    throw new Error(`An owner or question issue needs owner_reason, one of ${OWNER_REASON_VALUES.join(', ')}. A site, CAPTCHA, rate-limit or tool block asks the owner nothing: create it with kind browser.`)
  }
  return line
}

/** `text` cut at a character boundary so that `prefix` and it together stay within `max` UTF-8 bytes. */
function fit(prefix: string, text: string, max: number): string {
  const characters = Array.from(text)
  while (Buffer.byteLength(prefix + characters.join('')) > max) characters.pop()
  return prefix + characters.join('')
}

/** A deadline a title or body names: a date (with a time when given) after By, Deadline, Due or 截止. */
const DUE = /(?:\bby\b|\bdeadline\b|\bdue\b|截止)[^0-9\n]{0,24}(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/iu

/**
 * @param text - an issue's title and body.
 * @returns its deadline as `YYYY-MM-DD` or `YYYY-MM-DD HH:MM` in the zone it was written in, or undefined.
 */
function dueOf(text: string): string | undefined {
  const match = DUE.exec(text)
  if (match === null) return undefined
  return match[2] === undefined ? match[1] : `${String(match[1])} ${match[2]}`
}

/** Fixed issue commands for one repository; a Session comments on or closes any open workflow item. */
export class IssueItems {
  readonly #listed = new Map<string, Map<number, string>>()
  readonly #recent = new Map<string, number>()

  /**
   * @param run - the fixed `gh` runner.
   * @param index - the owner's to-do index that owner and question issues are added to and ticked in; none skips that step.
   */
  constructor(private readonly run: CommandRunner, private readonly index?: OwnerIndex) {}

  /**
   * List a bounded page, marking shown open items eligible for a later close.
   * @param session - trusted identity of the calling Session; its eligible-item set is updated.
   * @param kind - workflow kind: approval, question, owner, upload or browser.
   * @param state - which issue states to list.
   * @param limit - maximum issues to fetch, an integer from 1 through 50.
   * @param signal - cancellation of the GitHub command.
   * @returns a JSON array of issues (number, title, state, body cut to 2500 characters, labels, and `due` when the title or
   * body names a deadline), the ones with a deadline first, soonest first.
   * @throws Error - when the kind is unknown or the limit is out of range.
   */
  async list(session: string, kind: string, state: 'open' | 'closed' | 'all', limit: number, signal: AbortSignal): Promise<string> {
    const label = labelOf(kind)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new Error('Issue limit must be an integer from 1 through 50.')
    const result = await this.run('gh', ['issue', 'list', '-R', REPO, '--label', label, '--state', state, '--limit', String(limit), '--json', 'number,title,state,body,labels'], signal)
    const issues = ISSUE.array().parse(JSON.parse(result)).filter(issue => issue.labels.some(item => item.name === label))
    const allowed = this.#listed.get(session) ?? new Map<number, string>()
    if (!this.#listed.has(session)) makeRoom(this.#listed, 512)
    this.#listed.set(session, allowed)
    for (const issue of issues) {
      if (issue.state === 'CLOSED') { allowed.delete(issue.number); continue }
      makeRoom(allowed, 250)
      allowed.set(issue.number, label)
    }
    const shown = issues.map((issue) => {
      // JSON leaves `due` out when it is undefined.
      return { ...issue, body: issue.body.slice(0, 2500), due: dueOf(`${issue.title}\n${issue.body}`) }
    })
    // A deadline sorts first, soonest first, so a lead that works the list top down meets what is due before the rest.
    shown.sort((a, b) => (a.due ?? '\uffff').localeCompare(b.due ?? '\uffff'))
    return JSON.stringify(shown)
  }

  /**
   * Read one issue with its latest comments; the owner answers questions and approvals there.
   * An open item with a workflow label becomes eligible for a later comment or close in this Session.
   * @param session - trusted identity of the calling Session; its eligible-item set is updated.
   * @param number - GitHub issue number, a positive integer.
   * @param signal - cancellation of the GitHub command.
   * @returns a JSON object of the issue with its last 20 comments (each cut to 1500 characters) and the omitted-comment count.
   * @throws Error - when the number is invalid or GitHub returns a different issue.
   */
  async view(session: string, number: number, signal: AbortSignal): Promise<string> {
    if (!Number.isSafeInteger(number) || number < 1) throw new Error('Issue number must be a positive integer.')
    const result = await this.run('gh', ['issue', 'view', String(number), '-R', REPO, '--json', 'number,title,state,body,labels,comments'], signal)
    const issue = ISSUE_THREAD.parse(JSON.parse(result))
    if (issue.number !== number) throw new Error('GitHub returned an unexpected issue number.')
    const label = issue.labels.map(item => item.name).find(name => [...LABELS.values()].includes(name))
    if (issue.state === 'OPEN' && label !== undefined) {
      const allowed = this.#listed.get(session) ?? new Map<number, string>()
      this.#listed.set(session, allowed)
      allowed.set(number, label)
    }
    const comments = issue.comments.slice(-MAX_COMMENTS).map(comment => ({
      author: comment.author?.login ?? 'unknown', createdAt: comment.createdAt, body: comment.body.slice(0, 1500),
    }))
    const omittedComments = Math.max(0, issue.comments.length - MAX_COMMENTS)
    return JSON.stringify({ ...issue, body: issue.body.slice(0, 2500), comments, omittedComments })
  }

  /**
   * Post a bounded comment to any issue of the repository, open or closed, with or without a workflow label: an outcome
   * belongs on its issue whatever state the issue is in.
   * @param _session - trusted identity of the calling Session.
   * @param number - GitHub issue number.
   * @param text - comment body, validated to at most 1500 characters.
   * @param signal - cancellation of the GitHub command.
   * @returns a one-line confirmation naming the issue.
   * @throws Error - when the text or number is invalid or GitHub returns another issue.
   */
  async comment(_session: string, number: number, text: string, signal: AbortSignal): Promise<string> {
    const body = validateText(text, 'text', 1500)
    await this.#current(number, signal)
    await this.run('gh', ['issue', 'comment', String(number), '-R', REPO, `--body=${body}`], signal)
    return `Commented on #${number}.`
  }

  /**
   * Read an issue's current state from GitHub, so a Session needs no earlier list or view and a restart loses nothing.
   * @param number - GitHub issue number.
   * @param signal - cancellation of the GitHub command.
   * @returns the issue.
   * @throws Error - when the number is invalid or GitHub returns another issue.
   */
  async #current(number: number, signal: AbortSignal): Promise<z.infer<typeof ISSUE>> {
    if (!Number.isSafeInteger(number) || number < 1) throw new Error('Issue number must be a positive integer.')
    const current = await this.run('gh', ['issue', 'view', String(number), '-R', REPO, '--json', 'number,title,state,body,labels'], signal)
    const issue = ISSUE.parse(JSON.parse(current))
    if (issue.number !== number) throw new Error('GitHub returned an unexpected issue number.')
    return issue
  }

  /**
   * Close an open workflow item with its outcome: the outcome is posted as a comment first, and the item is closed only
   * once that comment landed, because the owner reads outcomes on GitHub and a bare close records nothing. Without an
   * outcome the comment states the reason and that the worker gave none, and the answer asks the worker to add it.
   * @param session - trusted identity of the calling Session; the item leaves its eligible set.
   * @param number - GitHub issue number.
   * @param reason - closure reason: `completed` or `not planned`.
   * @param text - the outcome comment, validated to at most 1500 characters; undefined when the worker gave none.
   * @param signal - cancellation of the GitHub commands.
   * @returns a one-line confirmation naming the issue and reason; for an issue already closed, says so (after adding a given
   * outcome as a comment).
   * @throws Error - when the reason or text is invalid, an open issue has no workflow label, or the comment did not post
   * (the issue then stays open).
   */
  async close(session: string, number: number, reason: string, text: string | undefined, signal: AbortSignal): Promise<string> {
    if (reason !== 'completed' && reason !== 'not planned') throw new Error('Closure reason must be completed or not planned.')
    const body = text === undefined ? `🤖 job-apply: closed as ${reason}; the worker gave no outcome note.` : validateText(text, 'text', 1500)
    const issue = await this.#current(number, signal)
    if (issue.state === 'CLOSED') {
      // Already closed: nothing to close, but a given outcome still goes on the issue.
      if (text === undefined) return `#${number} was already closed.`
      await this.run('gh', ['issue', 'comment', String(number), '-R', REPO, `--body=${body}`], signal)
      return `#${number} was already closed; the outcome comment was added.`
    }
    // An issue this Session listed must still carry the label it was listed under; others need any workflow label.
    const label = this.#listed.get(session)?.get(number)
    if (!issue.labels.some(item => label === undefined ? WORKFLOW_LABELS.has(item.name) : item.name === label)) {
      throw new Error(`#${number} has no approval, question, owner, upload or browser label, so the job tools do not close it; comment on it instead.`)
    }
    try {
      await this.run('gh', ['issue', 'comment', String(number), '-R', REPO, `--body=${body}`], signal)
    } catch (error) {
      throw new Error(`The outcome comment on #${number} did not post, so #${number} was left open; try the close again. `
        + `(${error instanceof Error ? error.message : String(error)})`, { cause: error })
    }
    await this.run('gh', ['issue', 'close', String(number), '-R', REPO, '--reason', reason], signal)
    this.#listed.get(session)?.delete(number)
    const asked = issue.labels.some(item => item.name === 'owner-action' || item.name === 'question')
    const indexed = asked && this.index !== undefined ? `\n${await this.index.settle(number, text ?? `closed as ${reason}`, signal)}` : ''
    if (text === undefined) {
      return `Closed #${number} as ${reason}. You gave no outcome, so its comment says only that: add the outcome now with `
        + `job_issue comment on #${number} (what happened, with the employer's confirmation or the evidence).${indexed}`
    }
    return `Closed #${number} as ${reason}.${indexed}`
  }

  /**
   * Find the workflow issue a kind and posting already have, without creating one; an open one becomes eligible for a
   * comment or close in this Session.
   * @param session - trusted identity of the calling Session; its eligible-item set is updated.
   * @param kind - workflow kind: approval, question, owner, upload or browser.
   * @param ref - dedup reference: a lowercase slug or a posting URL, as `create` takes it.
   * @param signal - cancellation of the GitHub commands.
   * @returns `open <number>` or `closed <number>`, or `none` when the key has no issue.
   * @throws Error - when an argument is invalid or GitHub returns an unexpected issue.
   */
  async find(session: string, kind: string, ref: string, signal: AbortSignal): Promise<string> {
    const label = labelOf(kind)
    const found = await this.#existing(issueMarker(kind, ref), label, signal)
    if (found === undefined) return 'none'
    this.#vouch(session, found, label)
    return `${found.state.toLowerCase()} ${found.number}`
  }

  /**
   * The issue GitHub reports for a workflow key, or the one this process created for it while the list catches up.
   * @param marker - the workflow key's body marker.
   * @param label - the workflow label.
   * @param signal - cancellation of the GitHub commands.
   * @returns the issue's number and state, or undefined when the key has none.
   */
  async #existing(marker: string, label: string, signal: AbortSignal): Promise<{ number: number; state: string } | undefined> {
    // Only base64 characters are inserted into jq source; the decoded value is used solely as a string.
    const encoded = Buffer.from(marker).toString('base64')
    const filter = `[.[] | select(.body | split("\\n") | index("${encoded}" | @base64d)) | {number,state}] | sort_by(.state != "OPEN") | .[:1]`
    const found = await this.run('gh', ['issue', 'list', '-R', REPO, '--label', label, '--state', 'all', '--limit', '2000', '--json', 'number,state,body', '--jq', filter], signal)
    const [existing] = ISSUE_ID.array().max(1).parse(JSON.parse(found))
    if (existing !== undefined) return existing
    // Cover the GitHub list's visibility lag without reading a worktree journal.
    const recent = this.#recent.get(marker)
    if (recent === undefined) return undefined
    const current = await this.run('gh', ['issue', 'view', String(recent), '-R', REPO, '--json', 'number,state'], signal)
    const issue = ISSUE_ID.parse(JSON.parse(current))
    if (issue.number !== recent) throw new Error('GitHub returned an unexpected issue number.')
    return issue
  }

  /** Make an open issue eligible for a comment or close in one Session. */
  #vouch(session: string, issue: { readonly number: number; readonly state: string }, label: string): void {
    if (issue.state !== 'OPEN') return
    const allowed = this.#listed.get(session) ?? new Map<number, string>()
    if (!this.#listed.has(session)) makeRoom(this.#listed, 512)
    this.#listed.set(session, allowed)
    makeRoom(allowed, 250)
    allowed.set(issue.number, label)
  }

  /**
   * Create a workflow issue, correcting rather than refusing: an owner or question issue opens with the five fixed lines
   * (what the call implies is filled in, the rest marked 待补) plus the stated `owner_reason`, which is required for those
   * two kinds and ignored for the others; and a posting that already has an open issue of that kind (owner and
   * question count as one) gets the content as a comment on it instead of a second issue. The issue it creates or
   * comments on becomes eligible for a comment or close in this Session.
   * @param session - trusted identity of the calling Session; its eligible-item set is updated.
   * @param kind - workflow kind: approval, question, owner, upload or browser.
   * @param ref - dedup reference: a lowercase slug of at most 80 characters, or a posting URL; it forms the workflow key with the kind.
   * @param title - issue title, validated to at most 200 characters.
   * @param text - issue body, validated to at most 1500 characters; the workflow key is appended to it.
   * @param owner - for owner and question: what to do, by when, how long it takes, where to go, the source mail, and why
   *   only the owner can do it.
   * @param signal - cancellation of the GitHub commands.
   * @returns `created <number>`, `open <number>` when the content went to the open issue as a
   *   comment, or `closed <number>` when the key only has a closed issue; each correction is explained on the lines after.
   * @throws Error - when an argument is invalid (including a missing or unknown `owner_reason` for owner and question)
   *   or GitHub does not return the expected issue URL.
   */
  async create(
    session: string, kind: string, ref: string, title: string, text: string, owner: OwnerAction, signal: AbortSignal,
  ): Promise<string> {
    labelOf(kind)
    const safeTitle = validateText(title, 'title', 200)
    const safeText = validateText(text, 'text', 1500)
    const why = OWNER_KINDS.has(kind) ? ownerReasonLine(owner.ownerReason) : undefined
    const notes: string[] = []
    const label = labelOf(kind)
    const marker = issueMarker(kind, ref)
    // An owner and a question issue for one posting ask the owner the same way, so either one covers the other.
    const covering = OWNER_KINDS.has(kind) ? [...OWNER_KINDS] : [kind]
    let closed: { number: number; state: string } | undefined
    for (const other of covering) {
      const existing = await this.#existing(other === kind ? marker : issueMarker(other, ref), labelOf(other), signal)
      if (existing === undefined) continue
      if (existing.state !== 'OPEN') { closed ??= existing; continue }
      this.#vouch(session, existing, labelOf(other))
      const comment = validateText(fit('🤖 Same request again: ', `${safeTitle}: ${safeText}`, 1500), 'text', 1500)
      await this.run('gh', ['issue', 'comment', String(existing.number), '-R', REPO, `--body=${comment}`], signal)
      return [`open ${existing.number}`, `#${existing.number} is already open for this posting (${other}), so this was added to it as a comment and no new issue was created.`].join('\n')
    }
    if (closed !== undefined) return `closed ${closed.number}`
    let opening = ''
    let indexEntry: Omit<IndexEntry, 'number'> | undefined
    if (why !== undefined) {
      const { block, filled, missing, entry } = ownerOpening(owner, safeTitle, ref)
      indexEntry = entry
      opening = `${block}\n**Why you:** ${why}\n\n`
      if (filled.length > 0) notes.push(`Filled in from the call: ${filled.join(', ')}.`)
      if (missing.length > 0) notes.push(`Marked ${TO_ADD} in the issue: ${missing.join(', ')}. Add a comment on it with them (job_issue comment).`)
    }
    const assignee = kind === 'browser' ? [] : ['--assignee', '@me']
    const body = `${opening}${safeText}\n\n${marker}`
    const output = await this.run('gh', ['issue', 'create', '-R', REPO, `--title=${safeTitle}`, `--body=${body}`, '--label', label, ...assignee], signal)
    const url = output.trim()
    const prefix = `https://github.com/${REPO}/issues/`
    const number = Number(url.slice(prefix.length))
    if (!url.startsWith(prefix) || !Number.isSafeInteger(number) || number < 1 || url !== `${prefix}${number}`) {
      throw new Error('GitHub did not return the expected issue URL; do not assume the action landed.')
    }
    makeRoom(this.#recent, 250)
    this.#recent.set(marker, number)
    this.#vouch(session, { number, state: 'OPEN' }, label)
    if (indexEntry !== undefined && this.index !== undefined) notes.push(await this.index.add({ number, ...indexEntry }, signal))
    return [`created ${number}`, ...notes].join('\n')
  }
}

/**
 * Strict-schema providers (Codex, the deployment's default route) send every declared property and fill the unused
 * ones with '', [], 0 or false. Treat those fillers as absent, so each operation reads only the fields it uses and
 * never fails because a field it does not use was sent (2026-11-27: the first job-lead run looped on read_runbook).
 * @param args - model-supplied arguments.
 * @param keepFalse - keep `false` booleans (an append states them; an update would overwrite a stored true).
 * @returns the arguments without filler values.
 */
export function present<T extends Record<string, unknown>>(args: T, keepFalse = true): Partial<T> {
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined && value !== null && value !== ''
    && value !== 0 && !(Array.isArray(value) && value.length === 0) && (keepFalse || value !== false))) as Partial<T>
}
