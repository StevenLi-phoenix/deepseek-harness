/** Browser-only grouping of repeated schedule-format Session rows. */
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionNode } from '../tree.ts'

/** One collapsible batch of runs, newest scheduled minute first. */
export interface ScheduledSessionGroup {
  key: string
  title: string
  runs: readonly [SessionNode, ...SessionNode[]]
}

/** One top-level list entry; batches take a single workspace watermark slot. */
export type SidebarSessionRow = SessionNode | ScheduledSessionGroup

function scheduledTitle(summary: SessionSummary | undefined): { title: string; minute: string } | undefined {
  if (summary?.title === undefined || summary.projectionValues?.sessionListMetadata?.lastPromptAt !== null) return undefined
  const suffix = / · (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?![\s\S])/u.exec(summary.title)
  if (suffix === null || suffix.index === 0) return undefined
  const iso = `${suffix[1]}T${suffix[2]}:00.000Z`
  const time = new Date(iso)
  // UTC validates the calendar fields without interpreting the schedule's wall time in the browser's zone.
  if (!Number.isFinite(time.getTime()) || time.toISOString() !== iso) return undefined
  return { title: summary.title.slice(0, suffix.index), minute: `${suffix[1]} ${suffix[2]}` }
}

interface Run {
  row: SessionNode
  minute: string
}

interface Batch {
  key: string
  title: string
  runs: [Run, ...Run[]]
}

/**
 * Fold repeated automated titles without changing account order or any Session identity.
 * @param rows - ordered, visible Session nodes in the browser view.
 * @param summaries - the matching catalog summaries; an unknown prompt history is not evidence of automation.
 * @param scope - workspace account for each row; unassigned rows also distinguish their working directory.
 * @returns rows with batches occupying the position of their first member.
 */
export function groupScheduledSessions(
  rows: readonly SessionNode[],
  summaries: SessionListState['byId'],
  scope: (row: SessionNode) => string | undefined,
): SidebarSessionRow[] {
  const slots: (SessionNode | Batch)[] = []
  const batches = new Map<string, Batch>()
  for (const row of rows) {
    const summary = summaries[row.id]
    const parsed = row.blank ? undefined : scheduledTitle(summary)
    if (parsed === undefined) {
      slots.push(row)
      continue
    }
    const account = scope(row)
    // The catalog does not expose schedule IDs. Never combine distinct accounts, presets, or origins.
    const key = `schedule:${JSON.stringify([account, account === undefined ? row.cwd : undefined,
      summary?.projectionValues?.agentPreset, summary?.origin, parsed.title])}`
    const run = { row, minute: parsed.minute }
    const batch = batches.get(key)
    if (batch === undefined) {
      const created: Batch = { key, title: parsed.title, runs: [run] }
      batches.set(key, created)
      slots.push(created)
    } else {
      batch.runs.push(run)
    }
  }
  return slots.map((slot) => {
    if (!('runs' in slot)) return slot
    if (slot.runs.length === 1) return slot.runs[0].row
    slot.runs.sort((a, b) => a.minute === b.minute
      ? b.row.updatedAt - a.row.updatedAt || (a.row.id < b.row.id ? -1 : 1)
      : a.minute < b.minute ? 1 : -1)
    const [latest, ...older] = slot.runs
    return { key: slot.key, title: slot.title, runs: [latest.row, ...older.map(run => run.row)] }
  })
}

/**
 * Find the exact Session in a row or its collapsed members.
 * @param row - visible Session or scheduled batch.
 * @param id - Session to locate, if any.
 * @returns whether this row represents the Session.
 */
export function containsSession(row: SidebarSessionRow, id: SessionId | undefined): boolean {
  return id !== undefined && ('runs' in row ? row.runs.some(run => run.id === id) : row.id === id)
}
