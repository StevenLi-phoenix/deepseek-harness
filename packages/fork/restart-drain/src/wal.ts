/**
 * The write-ahead record of a drain: one row per Session a restart drain ended at a step boundary, kept in the
 * `restart_drain` storage domain under the service home, which outlives the process and the container.
 */

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

const id = z.string().min(1).max(256)

const entrySchema = z.object({
  runId: id,
  sessionId: id,
  kind: z.enum(['root', 'subagent']),
  parentSessionId: id.nullable(),
  rootSessionId: id.nullable(),
  preset: z.string().max(256).nullable(),
  /** The turn and step the Session was parked before. */
  turn: z.number().int().nonnegative(),
  step: z.number().int().nonnegative(),
  /** The Session's log length when it was recorded: a model step after it means the Session went on without the resume. */
  recordedSeq: z.number().int().nonnegative(),
  recordedAt: z.number().int().nonnegative(),
  state: z.enum(['pending', 'resuming', 'resumed', 'superseded', 'left-to-parent', 'failed']),
  /** Request id of the continuation; written before it is sent, so a crash in between can be told from the log. */
  requestId: z.string().min(1).max(256),
  error: z.string().max(500).nullable(),
  updatedAt: z.number().int().nonnegative(),
}).strict()

/** One recorded Session. */
export type WalRecord = z.infer<typeof entrySchema>

/** Storage of the recorded Sessions: table `entries`, keyed by Session id. */
export const restartDrainDomain = defineDomain({
  name: 'restart_drain',
  version: 1,
  tables: {
    entries: domainTable<string, WalRecord>(entrySchema),
  },
})

/**
 * Whether a record still waits for its Session to be continued.
 * @param record - the stored record.
 * @returns true for `pending` and `resuming`.
 */
export function isOpen(record: WalRecord): boolean {
  return record.state === 'pending' || record.state === 'resuming'
}
