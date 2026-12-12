/**
 * Where each running Session's open step stands, read from its live log events, and the drain state of every running
 * Session that follows from it.
 */

import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { RestartDrainSessionState } from './types.ts'

/** The open step of one Session: between steps, waiting for the model's response, or running the response's tool calls. */
export type StepPhase =
  | { readonly kind: 'between' }
  | { readonly kind: 'requesting' }
  | { readonly kind: 'tools'; readonly open: ReadonlyMap<ToolCallId, string> }

/**
 * The step phase of every Session whose turn this process watched since it opened. A Session whose turn opened before
 * the tracker saw it has no phase until its next turn: it counts as busy until it parks.
 */
export class StepTracker {
  private readonly phases = new Map<SessionId, StepPhase>()

  /**
   * Fold one appended Session event.
   * @param sessionId - the Session that appended it.
   * @param event - the appended event.
   */
  observe(sessionId: SessionId, event: SessionEvent): void {
    switch (event.type) {
      case 'turn/start':
      case 'step/end':
        this.phases.set(sessionId, { kind: 'between' })
        return
      case 'turn/end':
        this.phases.delete(sessionId)
        return
      case 'step/start':
        this.phases.set(sessionId, { kind: 'requesting' })
        return
      case 'assistant/message':
        this.withTools(sessionId, open => open)
        return
      case 'tool/call': {
        const { callId, name } = event.data
        this.withTools(sessionId, open => new Map(open).set(callId, name))
        return
      }
      case 'tool/result': {
        const { toolCallId } = event.data.message
        this.withTools(sessionId, (open) => {
          const next = new Map(open)
          next.delete(toolCallId)
          return next
        })
        return
      }
      default:
        // Other events do not move the open step.
        return
    }
  }

  /** Move a known Session's open step to its tool phase with the open calls `update` returns. */
  private withTools(sessionId: SessionId, update: (open: ReadonlyMap<ToolCallId, string>) => ReadonlyMap<ToolCallId, string>): void {
    const phase = this.phases.get(sessionId)
    if (phase === undefined) return
    this.phases.set(sessionId, { kind: 'tools', open: update(phase.kind === 'tools' ? phase.open : new Map()) })
  }

  /**
   * The open step of one Session.
   * @param sessionId - the Session.
   * @returns its phase, or undefined when no turn of it was watched since it opened.
   */
  phaseOf(sessionId: SessionId): StepPhase | undefined {
    return this.phases.get(sessionId)
  }
}

/**
 * A running Session as the classification reads it: `parked` while it holds at a step boundary, `parentId` for a
 * subagent.
 */
export interface RunningSession {
  readonly id: SessionId
  readonly parked: boolean
  readonly parentId: SessionId | undefined
  readonly phase: StepPhase | undefined
}

/**
 * The drain state of one running Session. Beside the wire states, `stepping` is on its way to the next boundary (its
 * step ended, or all its tool calls returned), and `delegating` has only delegation or wait tool calls in flight on
 * descendants that are not all parked or waiting.
 */
export type Activity = 'parked' | 'waiting' | 'delegating' | 'stepping' | 'busy'

/**
 * The activity of a Session on its own, before its descendants are read.
 * @param session - the running Session.
 * @param delegation - names of the tools that wait on a subagent or on inbox input.
 * @returns `parked`, `stepping`, `delegating`, or `busy`.
 */
function ownActivity(session: RunningSession, delegation: ReadonlySet<string>): Activity {
  if (session.parked) return 'parked'
  const phase = session.phase
  if (phase === undefined || phase.kind === 'requesting') return 'busy'
  if (phase.kind === 'between' || phase.open.size === 0) return 'stepping'
  return [...phase.open.values()].every(name => delegation.has(name)) ? 'delegating' : 'busy'
}

/**
 * Classify every running Session. A delegating Session is `waiting` when it has running children and each of them is
 * parked or waiting: then nothing below it makes progress until the drain ends.
 * @param sessions - every running Session.
 * @param delegation - names of the tools that wait on a subagent or on inbox input.
 * @returns the activity of each Session, by id.
 */
export function classify(sessions: readonly RunningSession[], delegation: ReadonlySet<string>): Map<SessionId, Activity> {
  const ids = new Set(sessions.map(session => session.id))
  const children = new Map<SessionId, RunningSession[]>()
  for (const session of sessions) {
    if (session.parentId === undefined || !ids.has(session.parentId)) continue
    children.set(session.parentId, [...children.get(session.parentId) ?? [], session])
  }
  const result = new Map<SessionId, Activity>()
  const resolve = (session: RunningSession): Activity => {
    const known = result.get(session.id)
    if (known !== undefined) return known
    let activity = ownActivity(session, delegation)
    const below = children.get(session.id) ?? []
    if (activity === 'delegating' && below.length > 0 && below.every(child => quiet(resolve(child)))) activity = 'waiting'
    result.set(session.id, activity)
    return activity
  }
  for (const session of sessions) resolve(session)
  return result
}

/**
 * Whether an activity holds still until the drain ends.
 * @param activity - a classified activity.
 * @returns true for `parked` and `waiting`.
 */
export function quiet(activity: Activity): boolean {
  return activity === 'parked' || activity === 'waiting'
}

/**
 * Whether an activity is about to change on its own once its parked descendants end: a commit waits for these.
 * @param activity - a classified activity.
 * @returns true for every activity but `busy`.
 */
export function converging(activity: Activity): boolean {
  return activity !== 'busy'
}

/**
 * The wire state of an activity.
 * @param activity - a classified activity.
 * @returns `parked` and `waiting` as they are, anything else `busy`.
 */
export function wireState(activity: Activity): RestartDrainSessionState {
  if (activity === 'parked' || activity === 'waiting') return activity
  return 'busy'
}
