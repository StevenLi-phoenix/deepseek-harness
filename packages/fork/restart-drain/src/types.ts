/**
 * Wire types of the `restartDrain` Remote namespace, which the deploy scripts call through the process's `/api` route.
 * @module @deepseek-ai/dsh-restart-drain/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'

/** The deploy run that owns a drain: letters, digits and `_.:-`, at most 128 characters, minted by the deploy script. */
export type RestartDrainRunId = Branded<'restart-drain-run-id'>

/** Names the deploy run a call speaks for. */
export interface RestartDrainRunRequest {
  readonly runId: RestartDrainRunId
}

/**
 * Where a running Session stands during a drain: `parked` holds at a step boundary (its last model response and that
 * step's tool calls are complete, and no model request is in flight); `waiting` has only delegation or wait tool calls
 * in flight, on descendants that are all parked or waiting themselves; `busy` has a model request or another tool call in flight,
 * or is between a step's end and its next boundary.
 */
export type RestartDrainSessionState = 'parked' | 'waiting' | 'busy'

/** One running Session in a drain's status. */
export interface RestartDrainSession {
  readonly sessionId: SessionId
  readonly state: RestartDrainSessionState
  readonly kind: 'root' | 'subagent'
  /** Direct creator of a subagent; `null` for a root Session. */
  readonly parentSessionId: SessionId | null
  /** The agent preset the Session runs; `null` when it records none. */
  readonly preset: string | null
}

/** The active drain and every running Session. */
export interface RestartDrainStatus {
  readonly runId: RestartDrainRunId
  /** Whether `commit` has run: every turn that reaches a step boundary from then on ends there and is recorded. */
  readonly committed: boolean
  /** Unix epoch milliseconds at which the drain releases itself unless `release` or a restart comes first. */
  readonly expiresAt: number
  /** Every running Session is parked or waiting. */
  readonly quiesced: boolean
  readonly sessions: readonly RestartDrainSession[]
}

/**
 * The state of one recorded Session: `pending` waits for the next start (or a release) to continue it; `resuming` has
 * been asked to continue and is confirmed from its log on the next look; `resumed` continues from its step boundary;
 * `superseded` took a model step again before the resume (another prompt continued it); `left-to-parent` is a subagent
 * the subagent runtime could not suspend, whose parent was told it stopped and decides whether to continue it; `failed`
 * could not be continued. A suspended subagent is `pending` like a root and is continued under its tree root.
 */
export type RestartDrainEntryState = 'pending' | 'resuming' | 'resumed' | 'superseded' | 'left-to-parent' | 'failed'

/** One recorded Session of a run. */
export interface RestartDrainEntry {
  readonly sessionId: SessionId
  readonly kind: 'root' | 'subagent'
  readonly parentSessionId: SessionId | null
  /** Top ancestor of a subagent among the live Sessions when it was recorded; `null` for a root Session. */
  readonly rootSessionId: SessionId | null
  readonly preset: string | null
  readonly state: RestartDrainEntryState
  /** Why a `failed` entry could not be continued; `null` otherwise. */
  readonly error: string | null
}

/** What `commit` recorded, and what it could not. */
export interface RestartDrainCommitResult {
  readonly runId: RestartDrainRunId
  /** Every Session the run recorded, the ones ended by earlier calls included. */
  readonly parked: readonly RestartDrainEntry[]
  /** Sessions still running when the commit settled; the coming restart cuts them. */
  readonly busy: readonly RestartDrainSession[]
}

/** What `release` did. */
export interface RestartDrainReleaseResult {
  /** Whether the call ended the run's drain; `false` when the run had none. */
  readonly released: boolean
  /** How many recorded Sessions the release asked to continue in this process. */
  readonly resuming: number
}

/** The recorded Sessions of a run and what became of them. */
export interface RestartDrainOutcome {
  readonly runId: RestartDrainRunId
  /** No entry of the run is `pending` or `resuming`. */
  readonly settled: boolean
  readonly entries: readonly RestartDrainEntry[]
}
