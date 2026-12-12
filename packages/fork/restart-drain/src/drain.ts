/** One drain: the deploy run that owns it, its deadline, and the turns that hold at a step boundary while it lasts. */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { RestartDrainRunId } from './types.ts'

/** A turn that holds before its next model request. */
export interface Held {
  readonly agent: Agent
  /** The turn and step whose model request waits. */
  readonly turn: number
  readonly step: number
  /** The Session's log length when the turn parked. */
  readonly parkedSeq: number
}

/** What a drain reports to its owner. */
export interface DrainHooks {
  /** A turn parked; it holds until {@link Drain.release} or its own cancellation. */
  readonly parked: (held: Held) => void
  /** The drain's time ran out. */
  readonly expired: () => void
}

/**
 * The state of one drain. Every hold ends when the drain is released or when the turn's own signal aborts (a cancel by
 * the owner, by a parent, by the drain's commit, or the process stopping), whichever comes first.
 */
export class Drain {
  private readonly held = new Map<SessionId, Held & { readonly done: () => void }>()
  private readonly timer: NodeJS.Timeout
  /** Whether `commit` has run. */
  committed = false
  /** Whether the drain has been seen quiesced; the first time is logged. */
  quiescedOnce = false
  /** The wait-tool calls the commit already woke, as `<session id> <call id>`. */
  readonly woken = new Set<string>()

  /**
   * @param runId - the deploy run that owns the drain.
   * @param expiresAt - Unix epoch milliseconds at which it releases itself.
   * @param hooks - where parks and the expiry are reported.
   */
  constructor(readonly runId: RestartDrainRunId, readonly expiresAt: number, private readonly hooks: DrainHooks) {
    this.timer = setTimeout(() => { hooks.expired() }, Math.max(0, expiresAt - Date.now()))
    this.timer.unref()
  }

  /**
   * Hold one turn at its step boundary.
   * @param held - the turn and where it stands; {@link heldBy} and the `parked` hook answer a copy of it.
   * @param signal - the turn's signal; its abort ends the hold.
   * @returns settlement once the drain is released or the signal aborts; it never rejects.
   */
  hold(held: Held, signal: AbortSignal): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>()
    const id = held.agent.id
    const done = (): void => {
      signal.removeEventListener('abort', done)
      this.held.delete(id)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
    const entry = { ...held, done }
    this.held.set(id, entry)
    this.hooks.parked(entry)
    return promise
  }

  /**
   * The turn a Session holds, if it holds one.
   * @param id - the Session.
   * @returns the held turn, or undefined.
   */
  heldBy(id: SessionId): Held | undefined {
    return this.held.get(id)
  }

  /**
   * Every held turn.
   * @returns a snapshot, in parking order.
   */
  parked(): Held[] {
    return [...this.held.values()]
  }

  /** End the timer and keep every hold: the process stops, and a held turn ends at its boundary instead of going on. */
  disarm(): void {
    clearTimeout(this.timer)
  }

  /** End every hold and the timer: the held turns go on to their model request. */
  release(): void {
    clearTimeout(this.timer)
    for (const held of [...this.held.values()]) held.done()
  }
}
