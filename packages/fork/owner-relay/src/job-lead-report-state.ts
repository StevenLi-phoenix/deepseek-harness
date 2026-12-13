/** Private on-disk state of the job lead's current report: what the main agent has and has not heard yet. */
import { readFileSync, renameSync } from 'node:fs'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'

/** Version of the saved report state; a file of another version is set aside and the state starts empty. */
export const JOB_LEAD_REPORT_VERSION = 1

/** One item only the owner can act on, as the job lead keeps it in its report. */
export interface JobLeadOwnerItem {
  /** Stable name the lead gives the item, such as `issue #1047`. */
  readonly key: string
  /** The employer, the step, and the deadline. */
  readonly text: string
  /** The text last forwarded to the main agent under this key; absent until the first forward succeeds. */
  readonly told?: string
}

/** The job lead's current report and what of it reached the main agent. */
export interface JobLeadReportState {
  readonly version: typeof JOB_LEAD_REPORT_VERSION
  /** The lead's newest summary; absent before its first report. */
  readonly summary?: string
  /** Whether the main agent has the newest summary. */
  readonly summaryForwarded: boolean
  /** The lead's current owner items, in its order. */
  readonly ownerItems: readonly JobLeadOwnerItem[]
  /** Keys the main agent was told about that the lead no longer lists, named once in the next owner forward. */
  readonly resolved: readonly string[]
}

/** The state before the lead's first report. */
export const EMPTY_JOB_LEAD_REPORT: JobLeadReportState = {
  version: JOB_LEAD_REPORT_VERSION, summaryForwarded: true, ownerItems: [], resolved: [],
}

/**
 * Locate the report state beside the job-lead route state.
 * @returns The private state location under the configured Harness home.
 */
export function jobLeadReportFile(): string {
  return dshHomePath('data', 'owner-relay', 'job-lead-report.json')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOwnerItem(value: unknown): value is JobLeadOwnerItem {
  return isRecord(value) && typeof value['key'] === 'string' && typeof value['text'] === 'string'
    && (value['told'] === undefined || typeof value['told'] === 'string')
}

/**
 * Validate parsed file data.
 * @param data - the parsed JSON.
 * @returns the state, or undefined when the data is not a version-1 report state.
 */
function parseState(data: unknown): JobLeadReportState | undefined {
  if (!isRecord(data) || data['version'] !== JOB_LEAD_REPORT_VERSION) return undefined
  const { summary, summaryForwarded, ownerItems, resolved } = data
  if ((summary !== undefined && typeof summary !== 'string') || typeof summaryForwarded !== 'boolean'
    || !Array.isArray(ownerItems) || !ownerItems.every(isOwnerItem)
    || !Array.isArray(resolved) || !resolved.every((key: unknown): key is string => typeof key === 'string')) return undefined
  return {
    version: JOB_LEAD_REPORT_VERSION, summaryForwarded,
    ...(summary === undefined ? {} : { summary }),
    ownerItems: ownerItems.map(({ key, text, told }) => ({ key, text, ...(told === undefined ? {} : { told }) })),
    resolved,
  }
}

/**
 * Load the report state at startup. A file that cannot be read as a version-1 state is renamed to
 * `<file>.invalid` so it is kept for inspection, and the state starts empty: owner items the main agent
 * already heard may then be forwarded once more, which is safer than losing them.
 * @param file - runtime state path.
 * @param warn - logs why a file was set aside.
 * @returns The saved state, or the empty state when there is no valid file.
 * @throws when the file exists but cannot be read for a reason other than its absence.
 */
export function readJobLeadReport(file: string, warn: (text: string) => void): JobLeadReportState {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return EMPTY_JOB_LEAD_REPORT
  }
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch (error: unknown) {
    // Invalid JSON is handled like any other invalid state below.
    data = error
  }
  const state = parseState(data)
  if (state !== undefined) return state
  renameSync(file, `${file}.invalid`)
  warn(`owner-relay: the job-lead report state was not a version-${JOB_LEAD_REPORT_VERSION} state; set it aside as ${file}.invalid and started empty`)
  return EMPTY_JOB_LEAD_REPORT
}

/**
 * Atomically replace the report state.
 * @param file - runtime state path.
 * @param state - complete replacement value.
 * @returns Once the same-directory rename has committed.
 */
export function writeJobLeadReport(file: string, state: JobLeadReportState): Promise<void> {
  return writeFileAtomic(file, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 })
}
