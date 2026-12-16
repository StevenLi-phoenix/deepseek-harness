/**
 * A courses sync held open until the collector's own report says it is done. A run of a configured schedule becomes a
 * goal (`ctx.goals`) whose completion check reads the collector report on disk: while the report lists work the agent
 * owns (a field that differs from its record, an item to link or create, a backfill, a vanished record, an unread
 * item, a failed area, a change to read), `ctx.goals.complete()` refuses and the goal driver continues the Session
 * with that list; when nothing is left but items whose reason the agent recorded with `courses_accept_outstanding` and
 * the run has saved its `courses_record_sync`, the driver completes the goal. A report older than the run counts as no
 * report.
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { GoalCheckVerdict, GoalCompletionCheck, GoalView } from '@deepseek-ai/dsh-goal'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import { renderJson } from '@deepseek-ai/dsh-service-kit'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { COLLECTOR_REPORTS } from './run-collector.ts'
import { errorText } from './tool-args.ts'
import { proposedWrite, type ProposedWrite } from './proposed-writes.ts'
import type { WriteVet } from './register.ts'
import { contradictions } from './report-guard.ts'

/** The reports a held run can be judged by: the daily run's and the six-hour run's. */
export const HELD_REPORTS = ['daily', 'assignments'] as const

/** One report of {@link HELD_REPORTS}. */
export type HeldReport = typeof HELD_REPORTS[number]

/** One schedule whose runs are held open, and the report that judges them. */
export interface HeldSchedule {
  /** The schedule task id, `schedule-<uuid>`. */
  readonly id: string
  /** The collector report that judges its runs. */
  readonly report: HeldReport
}

/** Settings of the held runs. */
export interface CompletionSettings {
  readonly schedules: readonly HeldSchedule[]
  /** Continuation rounds a run may take after its first turn. */
  readonly maxRounds: number
  /** Most characters of the outstanding list in one continuation, and of the summary. */
  readonly listChars: number
  /** Directory of the collector reports. */
  readonly reportsDir: string
}

/** Registration name of the check. */
export const COURSES_CHECK = 'courses-sync'

const OBJECTIVE = /^Courses sync \[courses-sync:(daily|assignments)\]/u

/**
 * The objective of a held run; its tag names the report that judges it, so the check finds it again after a restart.
 * @param report - the report that judges the run.
 * @returns the goal objective.
 */
export function heldObjective(report: HeldReport): string {
  return `Courses sync [courses-sync:${report}]: every item the collector's ${COLLECTOR_REPORTS[report]} lists as this sync's work is written into the course records or has its reason recorded with courses_accept_outstanding, shown by a collector run after the writes.`
}

/**
 * The report a goal objective names, or undefined for a goal this check does not own.
 * @param objective - the goal objective.
 * @returns the report.
 */
export function heldReportOf(objective: string): HeldReport | undefined {
  const match = OBJECTIVE.exec(objective)
  return match === null ? undefined : match[1] as HeldReport
}

/** One piece of outstanding work: a stable key and the line that says what is left. */
export interface OutstandingEntry {
  readonly key: string
  /** Outcome or kind, for the counts. */
  readonly kind: string
  readonly line: string
  /** The record a platform item is compared with, when it has one. */
  readonly recordId?: string
  /** The platform item's own page. */
  readonly url?: string
  /** The `courses_observe` call built from the report that resolves the entry, when one write does. */
  readonly write?: ProposedWrite
}

/**
 * Entry kinds the platform itself keeps from being resolved by a write: an unread or uncompared item, a course that
 * failed or needs a rendered page, a record the platform no longer lists. Any other entry is work a write resolves, so
 * it is accepted only after the courses service refused its write.
 */
export const UNRESOLVABLE_KINDS: ReadonlySet<string> = new Set(['not_read', 'not_compared', 'needs_ui', 'needs_action', 'failed', 'vanished'])

/** A reason the agent recorded for an entry it cannot resolve; it holds in the run that recorded it while the entry's line is unchanged. */
export interface Acceptance {
  readonly reason: string
  readonly fingerprint: string
  readonly at: string
  /** The courses service's refusal of the entry's write, for an entry a write would otherwise resolve. */
  readonly refused?: string
}

/** A write of a task the courses service refused, kept so an entry it leaves open can be accepted. */
export interface WriteRefusal {
  /** The task id the write named. */
  readonly record?: string
  /** The page URLs the write named (`url`, `source_url`). */
  readonly urls: readonly string[]
  readonly error: string
  readonly at: string
}

/** Most refusals kept. */
export const MAX_REFUSALS = 200

/** The accepted entries of one report, by key. */
export type Acceptances = Readonly<Record<string, Acceptance>>

/** A report the check could read. */
export interface ReadReport {
  readonly readAt: string
  readonly dryRun: boolean
  readonly entries: readonly OutstandingEntry[]
}

type Json = Record<string, unknown>

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function records(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

function count(value: unknown): number {
  return Array.isArray(value) ? value.length : 0
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** A field value cut to `max` characters on one line. */
function short(value: unknown, max = 80): string {
  const text = (typeof value === 'string' ? value : value === undefined ? 'none' : JSON.stringify(value)).replace(/\s+/gu, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** What differs in one field: values for short fields, names for text and attachments. */
function fieldLine(name: string, diff: unknown): string {
  if (!isRecord(diff)) return name
  if (name === 'requirements') return 'requirements (text differs)'
  if (name === 'attachments') return `attachments (+${count(diff['added'])} −${count(diff['removed'])})`
  return `${name}: ${short(diff['before'], 60)} → ${short(diff['after'], 60)}`
}

function fieldsLine(fields: unknown): string {
  return isRecord(fields) ? Object.entries(fields).map(([name, diff]) => fieldLine(name, diff)).join('; ') : ''
}

/** The outstanding line of one platform item that is not unchanged. */
function itemEntry(area: string, course: string, item: Json, readAt: string, reportPath: string): OutstandingEntry {
  const outcome = str(item['outcome'])
  const record = isRecord(item['record']) ? ` · record ${str(item['record']['id'])}` : ''
  const candidates = records(item['candidates']).map(candidate => str(candidate['id'])).filter(id => id !== '')
  const parts = [fieldsLine(item['fields'])]
  const platform = isRecord(item['platform_changes']) ? Object.keys(item['platform_changes']) : []
  if (platform.length > 0) parts.push(`platform changed ${platform.join(', ')}`)
  if (isRecord(item['not_compared'])) {
    parts.push(...Object.entries(item['not_compared']).map(([field, reason]) => `${field} not compared (${short(reason, 60)})`))
  }
  if (candidates.length > 0) parts.push(`candidates ${candidates.join(', ')}`)
  const detail = parts.filter(part => part !== '').join('; ')
  const recordId = isRecord(item['record']) ? str(item['record']['id']) : ''
  const url = str(item['url'])
  const write = proposedWrite(course, item, readAt, reportPath)
  return {
    key: str(item['key']),
    kind: outcome,
    line: `${outcome} · ${area}/${course} · "${short(item['title'])}"${record}${detail === '' ? '' : `: ${detail}`}`,
    ...recordId === '' ? {} : { recordId },
    ...url === '' ? {} : { url },
    ...write === undefined ? {} : { write },
  }
}

/**
 * Whether an acceptance covers an entry: it was recorded in this run (at or after `since`), the entry is unchanged, and
 * the platform or a refused write keeps it open. Without `since` any recorded acceptance counts.
 */
function covers(acceptance: Acceptance | undefined, entry: OutstandingEntry, since?: number): acceptance is Acceptance {
  if (acceptance?.fingerprint !== fingerprintOf(entry)) return false
  if (since !== undefined && !(Date.parse(acceptance.at) >= since)) return false
  return UNRESOLVABLE_KINDS.has(entry.kind) || acceptance.refused !== undefined
}

/**
 * The file that keeps when the courses service last saved a `courses_record_sync`, beside the reports, so a restarted
 * Host still knows whether a held run recorded itself.
 * @param reportsDir - directory of the reports.
 * @returns the path.
 */
export function syncRecordPath(reportsDir: string): string {
  return join(reportsDir, 'collector-sync-recorded.json')
}

/**
 * When the newest saved `courses_record_sync` was saved.
 * @param path - the file of {@link syncRecordPath}.
 * @returns epoch milliseconds, or 0 when the file is missing, cut by a crash, or not of version 1.
 */
export function readSyncRecordedAt(path: string): number {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    const at = isRecord(parsed) && parsed['version'] === 1 ? Date.parse(str(parsed['at'])) : Number.NaN
    return Number.isNaN(at) ? 0 : at
  } catch {
    // No sync recorded yet, or a file cut by a crash: no run counts as recorded, so a held run asks for its record.
    return 0
  }
}

/**
 * Keep the time of a saved `courses_record_sync`.
 * @param reportsDir - directory of the reports.
 * @param now - the time the courses service saved it.
 */
export async function noteSyncRecorded(reportsDir: string, now: Date): Promise<void> {
  await writeFileAtomic(syncRecordPath(reportsDir), `${JSON.stringify({ version: 1, at: now.toISOString() })}\n`, { mode: 0o600, dirMode: 0o700 })
}

/**
 * Every piece of work a collector report leaves to the agent, in report order: items that are not unchanged,
 * vanished records, unread items, courses that failed or need a rendered page or action, and changes to read.
 * @param report - the parsed report JSON.
 * @param reportPath - the report file, named in a proposed write for text too long to copy.
 * @returns the entries, each item with the write that resolves it when one does.
 * @throws Error when the value is not a collector report.
 */
export function outstandingOf(report: unknown, reportPath = 'the collector report'): ReadReport {
  if (!isRecord(report) || typeof report['read_at'] !== 'string' || !isRecord(report['areas'])) {
    throw new Error('the file is not a collector report (no read_at or areas)')
  }
  const readAt = report['read_at']
  const entries: OutstandingEntry[] = []
  for (const [area, areaValue] of Object.entries(report['areas'])) {
    if (!isRecord(areaValue) || !isRecord(areaValue['courses'])) continue
    for (const [course, value] of Object.entries(areaValue['courses'])) {
      if (!isRecord(value)) continue
      const before = entries.length
      for (const item of records(value['items'])) {
        if (str(item['outcome']) !== 'unchanged') entries.push(itemEntry(area, course, item, readAt, reportPath))
      }
      for (const gone of records(value['vanished'])) {
        const record = isRecord(gone['record']) ? gone['record'] : {}
        entries.push({ key: `vanished:${str(record['id']) || str(gone['key'])}`, kind: 'vanished', line: `vanished · ${area}/${course} · record ${str(record['id'])} "${short(record['title'])}"` })
      }
      for (const unread of records(value['uncompared'])) {
        entries.push({ key: `not_read:${str(unread['key'])}`, kind: 'not_read', line: `not read · ${area}/${course} · "${short(unread['title'])}": ${short(unread['reason'], 120)}` })
      }
      const status = str(value['status'])
      if (status === 'failed' || status === 'needs_ui' || (status === 'needs_action' && entries.length === before)) {
        entries.push({ key: `${status}:${area}/${course}`, kind: status, line: `${status} · ${area}/${course}: ${short(value['reason'] ?? 'no reason given', 160)}` })
      }
    }
  }
  for (const change of records(report['to_read'])) {
    const what = str(change['action']) || (Array.isArray(change['changed']) ? `changed ${change['changed'].map(field => str(field)).join(', ')}` : '')
    entries.push({ key: `to_read:${str(change['key'])}`, kind: 'to_read', line: `to read · ${str(change['area'])}/${str(change['course'])} · ${str(change['kind'])} ${what} · "${short(change['title'])}" (ack key ${str(change['key'])})` })
  }
  return { readAt, dryRun: report['dry_run'] === true, entries }
}

/**
 * The fingerprint an acceptance is tied to: a new difference in the same item needs a new reason.
 * @param entry - the entry.
 * @returns a short hash of its line.
 */
export function fingerprintOf(entry: OutstandingEntry): string {
  return createHash('sha256').update(entry.line).digest('hex').slice(0, 16)
}

/**
 * The file that keeps the accepted entries of one report, beside it.
 * @param reportsDir - directory of the reports.
 * @param report - the report.
 * @returns the path.
 */
export function acceptancesPath(reportsDir: string, report: HeldReport): string {
  return join(reportsDir, COLLECTOR_REPORTS[report].replace(/\.json$/u, '.accepted.json'))
}

/**
 * The accepted entries of one report; a missing file holds none.
 * @param path - the acceptance file.
 * @returns the acceptances by entry key.
 * @throws Error when the file is not an acceptance file of version 1, or cannot be read for another reason.
 */
export function readAcceptances(path: string): Acceptances {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error: unknown) {
    if (isRecord(error) && error['code'] === 'ENOENT') return {}
    throw error
  }
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed) || parsed['version'] !== 1 || !isRecord(parsed['accepted'])) throw new Error(`${path} is not an acceptance file of version 1`)
  const accepted: Record<string, Acceptance> = {}
  for (const [key, value] of Object.entries(parsed['accepted'])) {
    if (isRecord(value) && typeof value['reason'] === 'string' && typeof value['fingerprint'] === 'string' && typeof value['at'] === 'string') {
      const refused = value['refused']
      accepted[key] = { reason: value['reason'], fingerprint: value['fingerprint'], at: value['at'], ...typeof refused === 'string' ? { refused } : {} }
    }
  }
  return accepted
}

/** Join parts with `separator` until `max` characters, then say how many were left out and where the whole list is. */
function boundedList(parts: readonly string[], max: number, separator: string, whole: string): string {
  const kept: string[] = []
  let used = 0
  for (const part of parts) {
    if (used + part.length + separator.length > max && kept.length > 0) break
    kept.push(part)
    used += part.length + separator.length
  }
  const left = parts.length - kept.length
  return left === 0 ? kept.join(separator) : `${kept.join(separator)}${separator}… and ${left} more (${whole})`
}

/** `changed 3, backfill 40, to_read 2`. */
function countsLine(entries: readonly OutstandingEntry[]): string {
  const counts = new Map<string, number>()
  for (const entry of entries) counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1)
  return [...counts].map(([kind, count]) => `${kind} ${count}`).join(', ')
}

/** One entry of a continuation: its line, and the write that resolves it with any differences left to do by hand. */
function entryBlock(entry: OutstandingEntry): string {
  const head = `- ${entry.key} · ${entry.line}`
  if (entry.write === undefined) return head
  const call = `\n  ${entry.write.step}: courses_observe ${JSON.stringify(entry.write.args)}`
  return `${head}${call}${entry.write.byHand.map(note => `\n  by hand: ${note}`).join('')}`
}

/**
 * Judge one held run from its report, the recorded acceptances, and whether the run saved its sync record: a run whose
 * report lists nothing outstanding stays open until a `courses_record_sync` was saved after the run began, because the
 * records and the sync health see a run only through that record.
 * @param read - the report's entries, or the reason there is no usable report.
 * @param accepted - the acceptances of the report.
 * @param recordedAt - when the newest `courses_record_sync` was saved, in epoch milliseconds; 0 for none.
 * @param goal - the held run's goal.
 * @param report - the report that judges it.
 * @param settings - the list bound and the report directory.
 * @returns the verdict.
 */
export function judgeRun(
  read: ReadReport | { readonly problem: string },
  accepted: Acceptances,
  recordedAt: number,
  goal: Pick<GoalView, 'createdAt'>,
  report: HeldReport,
  settings: Pick<CompletionSettings, 'listChars' | 'reportsDir'>,
): GoalCheckVerdict {
  const file = COLLECTOR_REPORTS[report]
  const call = `courses_run_collector${report === 'daily' ? '' : ` with report "${report}"`}`
  const rerun = `Run ${call} so the check can read this sync's result.`
  if ('problem' in read) {
    return { outstanding: true, summary: `no usable ${file}: ${read.problem}`, continuation: `The courses check cannot read ${file}: ${read.problem}. ${rerun}` }
  }
  const started = new Date(goal.createdAt).toISOString()
  if (read.dryRun || Date.parse(read.readAt) < goal.createdAt) {
    const why = read.dryRun ? `the newest ${file} is a dry run` : `the newest ${file} (collector run at ${read.readAt}) is older than this sync, which started at ${started}`
    return { outstanding: true, summary: why, continuation: `The courses check has no report of this sync yet: ${why}. ${rerun}` }
  }
  const open: OutstandingEntry[] = []
  const kept: string[] = []
  for (const entry of read.entries) {
    const acceptance = accepted[entry.key]
    if (covers(acceptance, entry, goal.createdAt)) kept.push(`${entry.key} (${acceptance.reason})`)
    else open.push(entry)
  }
  const keptLine = kept.length === 0 ? '' : `; ${kept.length} accepted with a reason: ${kept.join('; ')}`
  if (open.length === 0) {
    const clean = `${file} (collector run at ${read.readAt}) lists nothing outstanding${keptLine}`
    if (recordedAt >= goal.createdAt) return { outstanding: false, summary: clean }
    return {
      outstanding: true,
      summary: `${clean}, but this sync, which started at ${started}, saved no courses_record_sync`,
      continuation: `${file} (collector run at ${read.readAt}) lists nothing outstanding, but this sync has not recorded itself: no `
        + `courses_record_sync was saved since it started at ${started}. Call courses_record_sync once now, starting from the report's `
        + 'record_sync: the areas this run read as checked, the areas it could not read as failed, and in checked_ids the tasks it found '
        + 'unchanged. The course records and the sync health show a run only through that record.',
    }
  }
  const whole = `${join(settings.reportsDir, file)} has every item`
  const head = `${open.length} outstanding in ${file} (collector run at ${read.readAt}): ${countsLine(open)}`
  return {
    outstanding: true,
    summary: `${head}${kept.length === 0 ? '' : `; ${kept.length} accepted`}. Open: ${boundedList(open.map(entry => `${entry.key} (${short(entry.line, 160)})`), settings.listChars, '; ', whole)}`,
    continuation: `${head}. Each entry is its key and what is left, then, where one write resolves it, the courses_observe call `
      + 'built from the report (the record\'s id and version, the platform\'s values, "none" for a value the platform no longer shows):\n'
      + `${boundedList(open.map(entryBlock), settings.listChars, '\n', whole)}\n\n`
      + 'Send those calls as given, after the step each names; before a call replaces record text that is not the platform\'s, keep that text '
      + 'in a courses_save_memo. Write the other entries as the sync instructions say and acknowledge the to_read entries you handled. '
      + `When the round ends, the check runs the collector again itself if you wrote tasks after this report; run ${call} yourself only to `
      + 'see a result within the round. '
      + 'For an entry you cannot resolve (an item the platform does not let you read, a page that never loads, a sign-in only the owner can do, '
      + 'or a write the courses service refused), record why with courses_accept_outstanding; the check then counts it as accounted for and '
      + 'the final report names it with your reason. An entry a write resolves is accepted only after the courses service refused that write.',
  }
}

/**
 * Read and judge one held run.
 * @param goal - the goal of the run.
 * @param settings - reports directory and list bound.
 * @param counts - decides whether the round a report ends counts toward the cap; without it every round counts.
 * @returns the verdict, or undefined for a goal this check does not own.
 */
export function evaluateHeldRun(
  goal: GoalView, settings: Pick<CompletionSettings, 'listChars' | 'reportsDir'>, counts?: RoundCounter,
): GoalCheckVerdict | undefined {
  const report = heldReportOf(goal.objective)
  if (report === undefined) return undefined
  let read: ReadReport | { problem: string }
  try {
    const path = join(settings.reportsDir, COLLECTOR_REPORTS[report])
    read = outstandingOf(JSON.parse(readFileSync(path, 'utf8')), path)
  } catch (error: unknown) {
    read = { problem: errorText(error) }
  }
  const accepted = readAcceptances(acceptancesPath(settings.reportsDir, report))
  const verdict = judgeRun(read, accepted, readSyncRecordedAt(syncRecordPath(settings.reportsDir)), goal, report, settings)
  if (!verdict.outstanding || counts === undefined || 'problem' in read || read.dryRun || Date.parse(read.readAt) < goal.createdAt) return verdict
  const open = read.entries.filter(entry => !covers(accepted[entry.key], entry, goal.createdAt)).length
  return counts(goal.id, { readAt: read.readAt, open }) ? verdict : { ...verdict, countsTowardLimit: false }
}

/** How much a collector report of a held run left open. */
export interface RunMeasure {
  readonly readAt: string
  readonly open: number
}

/** Whether the round a measure ends counts toward the round cap. */
export type RoundCounter = (goalId: string, measure: RunMeasure) => boolean

/**
 * A round of a held run counts toward the round cap unless a collector report newer than the one before it leaves
 * fewer entries open: the cap stops a run that does not converge. The first report of a run has nothing to compare
 * with, so its round counts. Measures live in this process; after a restart the next round counts.
 * @returns the counter; one report judged several times gives the same answer.
 */
export function roundCounter(): RoundCounter {
  const runs = new Map<string, { previous: RunMeasure | undefined; last: RunMeasure }>()
  return (goalId, measure) => {
    const known = runs.get(goalId)
    const track = known === undefined || known.last.readAt !== measure.readAt ? { previous: known?.last, last: measure } : known
    runs.set(goalId, track)
    return track.previous === undefined || track.last.open >= track.previous.open
  }
}

/**
 * The collector run time of a report file.
 * @param path - the report file.
 * @returns epoch milliseconds, or 0 when the file has no run time or cannot be read.
 */
export function reportReadAt(path: string): number {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    const readAt = isRecord(parsed) ? Date.parse(str(parsed['read_at'])) : Number.NaN
    return Number.isNaN(readAt) ? 0 : readAt
  } catch {
    // No report yet, or one cut by a crash: every write is newer than it.
    return 0
  }
}

/** The arguments a held run's collector rerun uses, by report: those of the schedule's own run. */
export const HELD_RUN_ARGS: Readonly<Record<HeldReport, Readonly<Record<string, unknown>>>> = {
  daily: {},
  assignments: { report: 'assignments', areas: ['assignments', 'quizzes', 'gradescope'] },
}

/** A collector run outside a tool call; the scope holding the shared browser offers it. */
export type CollectorRerun = (args: Record<string, unknown>, signal: AbortSignal) => Promise<Readonly<Record<string, unknown>>>

/** What the held runs ask of the rest of the plugin. */
export interface HeldRunHooks {
  /** A task write was saved now, so the newest report may be stale. */
  wrote(): void
  /** A `courses_record_sync` was saved now; a held run with a clean report completes only after one. */
  recorded(): Promise<void>
  /**
   * Offer the collector run the completion check uses when task writes are newer than the report.
   * @param run - the run.
   * @returns the disposer that withdraws it.
   */
  offerRerun(run: CollectorRerun): () => void
}

/** The JSON value of the line `<name>: <json>` of a schedule framing, or undefined. */
function framingValue(text: string, name: string): unknown {
  const prefix = `${name}: `
  const line = text.split('\n').find(candidate => candidate.startsWith(prefix))
  if (line === undefined) return undefined
  try {
    const value: unknown = JSON.parse(line.slice(prefix.length))
    return value
  } catch {
    // An unparsable line names no schedule; the delivery is not held.
    return undefined
  }
}

/**
 * The schedule ids a schedule delivery names: the `schedule_id_json` line of one reminder (a manual run), or each
 * `schedule_id` of the `reminders_json` line of a batch (a recurring occurrence, even of one task).
 * @param event - a Session event.
 * @returns the ids; none for any other event.
 */
export function deliveredScheduleIds(event: SessionEvent): string[] {
  if (event.type !== 'user/message') return []
  // `schedule` is declared by the Host schedule service, which this package does not import.
  const kind: string = event.data.source.kind
  if (kind !== 'schedule') return []
  const text = extractTextContent(event.data.content, { separator: '\n' })
  const single = framingValue(text, 'schedule_id_json')
  if (typeof single === 'string') return [single]
  const batch = framingValue(text, 'reminders_json')
  return records(batch).map(item => str(item['schedule_id'])).filter(id => id !== '')
}

/**
 * Hold a run of a configured schedule open: replace a finished or stopped held goal with a new one, keep one that is
 * still running, and leave a goal this plugin does not own alone.
 * @param ctx - a context with `ctx.goals`.
 * @param agent - the live agent of the run's Session.
 * @param schedule - the delivered schedule and its report.
 * @param settings - the round cap.
 */
export function openHeldRun(ctx: Context, agent: Agent, schedule: HeldSchedule, settings: Pick<CompletionSettings, 'maxRounds'>): void {
  const current = ctx.goals.get(agent)
  if (current !== undefined && current.phase !== 'complete') {
    if (heldReportOf(current.objective) === undefined) {
      ctx.logger.warn(`tool-courses: schedule ${schedule.id} run in Session ${agent.session.id} is not held open: another goal is current (${current.id}, ${current.phase})`)
      return
    }
    if (current.phase === 'active' && current.activation === 'armed') {
      ctx.logger.info(`tool-courses: schedule ${schedule.id} run in Session ${agent.session.id} joins the held run ${current.id}`)
      return
    }
    ctx.goals.clear(agent, current)
  }
  const goal = ctx.goals.create(agent, { objective: heldObjective(schedule.report), maxGoalRounds: settings.maxRounds })
  ctx.logger.info(`tool-courses: schedule ${schedule.id} run in Session ${agent.session.id} is held open as goal ${goal.id} until the ${COLLECTOR_REPORTS[schedule.report]} rerun is clean (at most ${settings.maxRounds} continuation rounds)`)
}

/**
 * Register the check, the run opener, and `courses_accept_outstanding` once the goal service is mounted.
 * @param ctx - the preset scope's context.
 * @param settings - the held schedules and their bounds.
 * @returns the hooks the write tools and the collector scope report to: saved task writes and the collector run.
 */
export function registerCompletion(ctx: Context, settings: CompletionSettings): HeldRunHooks {
  let lastWriteAt = 0
  // A rerun reads every write made before it starts, whatever time its report carries.
  let lastRerunAt = 0
  // The newest offer is used; a reloaded collector scope offers its run before the retiring one withdraws its own.
  const offers = new Set<CollectorRerun>()
  const stop = new AbortController()
  ctx.effect(() => () => {
    stop.abort()
  }, 'tool-courses: stop held-run collector reruns')
  const counts = roundCounter()
  ctx.inject(['goals', 'agents'], (scoped) => {
    const check: GoalCompletionCheck = {
      name: COURSES_CHECK,
      evaluate: (_agent, goal) => evaluateHeldRun(goal, settings, counts),
      refresh: async (_agent, goal) => {
        const report = heldReportOf(goal.objective)
        const run = [...offers].at(-1)
        if (report === undefined || run === undefined) return
        const file = COLLECTOR_REPORTS[report]
        const readAt = reportReadAt(join(settings.reportsDir, file))
        if (lastWriteAt <= Math.max(readAt, lastRerunAt)) return
        lastRerunAt = Date.now()
        scoped.logger.info(`tool-courses: task writes up to ${new Date(lastWriteAt).toISOString()} are newer than ${file}; running the collector for goal ${goal.id} before judging it`)
        const answer = await run(HELD_RUN_ARGS[report], stop.signal)
        if ('error' in answer) scoped.logger.warn(`tool-courses: the collector run for goal ${goal.id} failed: ${String(answer.error)}`)
        else scoped.logger.info(`tool-courses: the collector run for goal ${goal.id} rewrote ${file}`)
      },
    }
    scoped.effect(() => scoped.goals.registerCompletionCheck(check), 'tool-courses: courses sync completion check')
    scoped.on('session/event', (session: Session, event: SessionEvent) => {
      const ids = deliveredScheduleIds(event)
      const schedule = settings.schedules.find(candidate => ids.includes(candidate.id))
      if (schedule === undefined) return
      // The goal is written after the delivery's own event has committed, not inside its dispatch.
      queueMicrotask(() => {
        const agent = scoped.agents.get(session.id)
        try {
          if (agent?.session !== session) throw new Error('its Session has no live agent')
          openHeldRun(scoped, agent, schedule, settings)
        } catch (error: unknown) {
          scoped.logger.warn(`tool-courses: could not hold schedule ${schedule.id} run in Session ${session.id} open: ${errorText(error)}`)
        }
      })
    })
  })
  ctx.tools.register(defineTool({
    name: 'courses_accept_outstanding',
    description: 'Record why an entry the courses check still lists cannot be resolved in this sync, so the check counts it as accounted for. Only two kinds of entry can be accepted: one the platform keeps you from resolving (not read, not compared, needs a rendered page, needs action, failed, vanished: the page never loads, only the owner can sign in, the item is unreadable to the account), and one whose courses_observe write the courses service refused (answered an error) after the report was made. An entry a write resolves (changed, backfill, link, create, ambiguous, to read) is refused here until such a refusal exists: write it instead. Use the entry keys exactly as the check lists them. A reason holds for this sync while the entry stays the same; a new difference in it, or the next sync, needs a new reason. Every accepted entry and its reason is in the final report to the owner.',
    parameters: {
      report: { type: 'string', enum: [...HELD_REPORTS], description: 'The report the entries come from: daily (default) or assignments.' },
      items: {
        type: 'array',
        required: true,
        description: 'The entries, at most 100.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            key: { type: 'string', required: true, description: 'The entry key as the check lists it (a not_read:, vanished:, to_read: or course-status entry also by the key after its prefix).' },
            reason: { type: 'string', required: true, description: 'Why it cannot be resolved, with what you tried and saw.' },
          },
        },
      },
    },
    output: { schema: { type: 'json' }, render: renderJson },
    async execute(args, exec): Promise<JsonValue> {
      try {
        // The answer counts what stays open by the check's own rule: only acceptances of the held run count.
        const goal = exec.agent === undefined ? undefined : ctx.get('goals')?.get(exec.agent)
        const runStartedAt = goal !== undefined && heldReportOf(goal.objective) !== undefined ? goal.createdAt : undefined
        return await acceptOutstanding(args as Record<string, unknown>, settings, new Date(), runStartedAt)
      } catch (error: unknown) {
        ctx.logger.warn(`tool-courses: courses_accept_outstanding failed: ${errorText(error)}`)
        return { error: errorText(error) }
      }
    },
    presentCall: args => ({ card: 'generic', title: `Accept ${args.items.length} outstanding course entries`, kind: 'edit' }),
  }))
  return {
    wrote: () => {
      lastWriteAt = Date.now()
    },
    recorded: async () => {
      await noteSyncRecorded(settings.reportsDir, new Date())
    },
    offerRerun: (run) => {
      offers.add(run)
      return () => {
        offers.delete(run)
      }
    },
  }
}

/** Most entries in one acceptance call. */
export const MAX_ACCEPT = 100

/**
 * Record reasons for entries of the report's current outstanding list.
 * @param args - the tool call's arguments.
 * @param settings - the reports directory.
 * @param now - the time to record.
 * @param runStartedAt - when the held run began; only acceptances since then count toward what stays open, as in the
 *   check. Without it every recorded acceptance counts.
 * @returns what was accepted, the keys the report does not list, and how many entries stay open.
 */
export async function acceptOutstanding(
  args: Record<string, unknown>, settings: Pick<CompletionSettings, 'reportsDir'>, now: Date, runStartedAt?: number,
): Promise<JsonValue> {
  const report: HeldReport = args['report'] === 'assignments' ? 'assignments' : 'daily'
  const items = records(args['items'])
  if (items.length === 0 || items.length > MAX_ACCEPT) throw new Error(`items takes 1 to ${MAX_ACCEPT} entries, each {key, reason}`)
  const read = outstandingOf(JSON.parse(readFileSync(join(settings.reportsDir, COLLECTOR_REPORTS[report]), 'utf8')))
  const path = acceptancesPath(settings.reportsDir, report)
  const accepted: Record<string, Acceptance> = { ...readAcceptances(path) }
  const since = Date.parse(read.readAt)
  const refusals = readRefusals(refusalsPath(settings.reportsDir)).filter(refusal => Date.parse(refusal.at) >= since)
  const byKey = new Map(read.entries.map(entry => [entry.key, entry]))
  // An entry with a kind prefix (not_read:, vanished:, to_read:, needs_ui:…) is also found by the key after it.
  const bySuffix = new Map<string, OutstandingEntry | undefined>()
  for (const entry of read.entries) {
    const colon = entry.key.indexOf(':')
    if (colon < 0) continue
    const suffix = entry.key.slice(colon + 1)
    bySuffix.set(suffix, bySuffix.has(suffix) ? undefined : entry)
  }
  const done: string[] = []
  const unknown: string[] = []
  const writable: string[] = []
  for (const item of items) {
    const key = str(item['key']).trim()
    const reason = str(item['reason']).trim()
    const entry = byKey.get(key) ?? bySuffix.get(key)
    if (entry === undefined || reason === '') {
      unknown.push(key === '' ? '(empty key)' : key)
      continue
    }
    const refusal = UNRESOLVABLE_KINDS.has(entry.kind) ? undefined : refusals.find(candidate => refusedFor(candidate, entry))
    if (!UNRESOLVABLE_KINDS.has(entry.kind) && refusal === undefined) {
      writable.push(entry.key)
      continue
    }
    const evidence = refusal === undefined ? {} : { refused: refusal.error }
    accepted[entry.key] = { reason, fingerprint: fingerprintOf(entry), at: now.toISOString(), ...evidence }
    done.push(entry.key)
  }
  // Acceptances of entries the report no longer lists are dropped, so the file only holds what can still apply.
  const current = Object.fromEntries(Object.entries(accepted).filter(([key]) => byKey.has(key)))
  await writeFileAtomic(path, `${JSON.stringify({ version: 1, accepted: current }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 })
  const open = read.entries.filter(entry => !covers(current[entry.key], entry, runStartedAt)).length
  return {
    accepted: done,
    ...(unknown.length === 0 ? {} : { not_listed: unknown, note: 'These keys are not outstanding in the report, or had no reason; use the keys exactly as the check lists them.' }),
    ...(writable.length === 0 ? {} : {
      write_instead: writable,
      write_note: 'A write resolves these entries, and the courses service refused none of their writes since this report: write them with courses_observe (a memo first for record text that is not the platform\'s), then run the collector again.',
    }),
    still_outstanding: open,
  }
}

/** Whether a refused write named the entry's record or page. */
function refusedFor(refusal: WriteRefusal, entry: OutstandingEntry): boolean {
  const byRecord = entry.recordId !== undefined && refusal.record === entry.recordId
  return byRecord || (entry.url !== undefined && refusal.urls.includes(entry.url))
}

/**
 * The file that keeps the refused task writes, beside the reports.
 * @param reportsDir - directory of the reports.
 * @returns the path.
 */
export function refusalsPath(reportsDir: string): string {
  return join(reportsDir, 'collector-write-refusals.json')
}

/**
 * The refused task writes; a missing or unreadable file holds none.
 * @param path - the refusal file.
 * @returns the refusals, oldest first.
 */
export function readRefusals(path: string): WriteRefusal[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    // No file yet, or one cut by a crash: no refusal is known, so no writable entry can be accepted.
    return []
  }
  return (isRecord(parsed) ? records(parsed['refusals']) : []).flatMap((value) => {
    const urls = Array.isArray(value['urls']) ? value['urls'].filter((url): url is string => typeof url === 'string') : []
    const record = str(value['record'])
    return typeof value['error'] === 'string' && typeof value['at'] === 'string'
      ? [{ ...record === '' ? {} : { record }, urls, error: value['error'], at: value['at'] }]
      : []
  })
}

/**
 * Keep one refused `courses_observe` write, so the entry it leaves open can be accepted with the refusal as evidence.
 * @param reportsDir - directory of the reports.
 * @param body - the write's request body.
 * @param error - the courses service's answer.
 * @param now - the time to record.
 */
export async function recordRefusal(reportsDir: string, body: Record<string, unknown>, error: string, now: Date): Promise<void> {
  const path = refusalsPath(reportsDir)
  const record = str(body['id'])
  const urls = [str(body['url']), str(body['source_url'])].filter(url => url !== '')
  const refusals = [...readRefusals(path), { ...record === '' ? {} : { record }, urls, error: error.slice(0, 500), at: now.toISOString() }]
  await writeFileAtomic(path, `${JSON.stringify({ version: 1, refusals: refusals.slice(-MAX_REFUSALS) }, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 })
}

/**
 * The write check of held runs: inside a run this plugin holds open, a task update that contradicts the run's
 * collector report (a date, the requirements, the title or the submission status the platform does not show) is
 * answered with the platform values instead of being sent.
 * @param ctx - a context whose `goals` service, when present, says whether the calling agent runs a held run.
 * @param reportsDir - directory of the reports.
 * @returns the check for `registerWrite`.
 */
export function heldWriteVet(ctx: Context, reportsDir: string): WriteVet {
  return (operation, body, agent) => {
    if (operation !== 'save_task_observation' || agent === undefined) return undefined
    const goal = ctx.get('goals')?.get(agent)
    const report = goal === undefined || goal.phase !== 'active' ? undefined : heldReportOf(goal.objective)
    if (report === undefined) return undefined
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(join(reportsDir, COLLECTOR_REPORTS[report]), 'utf8'))
    } catch (error: unknown) {
      ctx.logger.warn(`tool-courses: the write check could not read ${COLLECTOR_REPORTS[report]}: ${errorText(error)}; the write is sent unchecked`)
      return undefined
    }
    const problems = contradictions(body, parsed)
    return problems.length === 0 ? undefined : `Not saved: ${problems.join('; ')}.`
  }
}
