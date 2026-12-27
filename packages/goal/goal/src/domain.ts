/**
 * Host-side vocabulary of the goal domain: live views, durable change
 * payloads, message attribution, replay folds, and the scoped `goal/changed`
 * event. Kept separate from ./types.ts (the pure client-safe outlet) because
 * these declarations pull dsh-agent, dsh-llm, and cordis into the program —
 * the one-program-per-side layout forbids that on client aggregates.
 * @module @deepseek-ai/dsh-goal
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GoalId, GoalRef, GoalSnapshot, GoalView } from './types.ts'

/** Goal state-changing verbs recorded in the durable source change. */
export type GoalOperation =
  | 'create'
  | 'edit'
  | 'pause'
  | 'resume'
  | 'complete'
  | 'block'
  | 'clear'

/** Full-snapshot goal mutation committed by a durable `goal/change` event. */
export interface GoalSnapshotChangeMeta {
  readonly kind: 'goal/change'
  readonly version: 1
  readonly operation: Exclude<GoalOperation, 'clear'>
  readonly goal: GoalSnapshot
  readonly roundsStarted: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** Tombstone retained when the current goal is cleared. */
export interface GoalClearChangeMeta {
  readonly kind: 'goal/change'
  readonly version: 1
  readonly operation: 'clear'
  readonly cleared: GoalRef
  readonly clearedAt: number
}

/** Durable change union carried by the goal domain's own session event. */
export type GoalChangeMeta = GoalSnapshotChangeMeta | GoalClearChangeMeta

/** Message attribution for admitted continuation rounds. */
export interface GoalMessageSource {
  readonly kind: 'goal'
  readonly goalId: GoalId
  readonly revision: number
  /** Positive admitted continuation round. */
  readonly round: number
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    goal: GoalMessageSource
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Complete post-mutation goal state or clear tombstone.
     */
    'goal/change': GoalChangeMeta
  }
}

/** Pure replay fold of durable goal facts. */
export interface FoldedGoal {
  /** Current goal, absent after a clear or before the first create. */
  readonly goal?: GoalSnapshot
  /** Highest admitted round for the current goal. */
  readonly roundsStarted: number
  /** Current goal creation time, absent without a current goal. */
  readonly createdAt?: number
  /** Current goal mutation time, absent without a current goal. */
  readonly updatedAt?: number
  /** Latest mutation ref, including a clear tombstone. */
  readonly lastRef?: GoalRef
}

/** Live notification after one durable goal mutation commits. */
export interface GoalChanged {
  readonly operation: GoalOperation
  readonly ref: GoalRef
  /** Absent for a clear tombstone. */
  readonly goal?: GoalView
}

/** Stable error codes for rejected goal reads and mutations. */
export type GoalErrorCode =
  | 'GOAL_AGENT_NOT_LIVE'
  | 'GOAL_NOT_FOUND'
  | 'GOAL_ALREADY_EXISTS'
  | 'GOAL_STALE_REVISION'
  | 'GOAL_INVALID_OBJECTIVE'
  | 'GOAL_INVALID_MAX_ROUNDS'
  | 'GOAL_INVALID_BLOCK_REASON'
  | 'GOAL_INVALID_EDIT'
  | 'GOAL_INVALID_TRANSITION'
  | 'GOAL_STATE_CORRUPT'
  | 'GOAL_COMPLETION_REFUSED'

/**
 * What a completion check reports about one current goal. `summary` names the outstanding work, or why nothing is
 * outstanding, in a few lines; `continuation` is the model-facing list of the outstanding work a continuation round
 * carries. `countsTowardLimit: false` says the check measured progress in the round that just ended, so that round
 * does not count toward `maxGoalRounds`; left out, it counts.
 */
export type GoalCheckVerdict =
  | { readonly outstanding: false; readonly summary: string }
  | { readonly outstanding: true; readonly summary: string; readonly continuation: string; readonly countsTowardLimit?: boolean }

/**
 * A plugin's code-owned completion criterion for the goals it recognizes. While a check reports outstanding work,
 * `ctx.goals.complete()` refuses; a continuation driver completes the goal when every applicable check reports
 * none. `evaluate` runs synchronously inside those operations and returns `undefined` for a goal it does not own;
 * the optional `refresh` brings the check's data up to date first, before a driver judges a goal at quiescence.
 */
export interface GoalCompletionCheck {
  /** Unique registration name, used in logs and in the verdict of a check that throws. */
  readonly name: string
  /**
   * Bring the data `evaluate` reads up to date for the current goal; it returns at once for a goal it does not own.
   * @param agent - exact live agent owning the goal.
   * @param goal - the current goal view.
   * @returns resolves when the data is current; a rejection is logged and the goal is judged on the data as it is.
   */
  refresh?(agent: Agent, goal: GoalView): Promise<void>
  /**
   * Judge the current goal from the plugin's own data.
   * @param agent - exact live agent owning the goal.
   * @param goal - the current goal view.
   * @returns the verdict, or `undefined` when this check does not own the goal.
   */
  evaluate(agent: Agent, goal: GoalView): GoalCheckVerdict | undefined
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Goal mutation accepted by one live agent. The matching `goal/change`
     * session event has already committed. Listener failures are contained.
     * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners receive only that agent.
     * @param payload.agent - agent whose session owns the goal.
     * @param payload.change - fresh current projection or clear tombstone.
     * @mode emit
     */
    'goal/changed'(this: import('@deepseek-ai/dsh-scope').Scoped<Agent>, payload: { agent: Agent; change: GoalChanged }): void
  }
}
