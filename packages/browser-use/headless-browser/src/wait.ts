/**
 * Waiting on a page condition in one tool call, so a model that waits for a page (a new chat message, an upload or a
 * job finishing, a result rendering) spends one turn instead of one per look. {@link pollPage} runs a check once per
 * interval and ends when the check's result is non-empty or has changed from its first value, when the timeout
 * passes (an ordinary outcome, not a failure), when a check throws, or when the call is cancelled. Only a check that
 * lost its page to a navigation is tried again, at most {@link MAX_TRANSIENT_FAILURES} times in a row.
 *
 * The loop runs here, beside the browser, and not as a timer inside the page: a page timer is throttled in a
 * background tab and dies with the page on a reload.
 *
 * @module @deepseek-ai/dsh-headless-browser/wait
 */

import { setTimeout as delay } from 'node:timers/promises'
import type { ScriptOutcome } from './javascript.ts'

/** How long a page wait lasts by default and at most, and how often it checks, in seconds. */
export const PAGE_WAIT_LIMITS = {
  defaultTimeout: 270,
  maxTimeout: 3_300,
  defaultInterval: 1,
  minInterval: 0.2,
  maxInterval: 300,
} as const

/** Checks in a row that may lose their page to a navigation before the wait ends. */
export const MAX_TRANSIENT_FAILURES = 3

/** When a wait is met: `non_empty` once the result is not empty, `changed` once it differs from the first check's. */
export type WaitUntil = 'non_empty' | 'changed'

/** What a page wait checks: the visible text of the elements a CSS selector matches, or a script's value. */
export type PageCheck =
  | { readonly kind: 'selector'; readonly selector: string }
  | { readonly kind: 'code'; readonly code: string }

/** One page wait as the browser runs it. */
export interface PageWaitRequest {
  readonly check: PageCheck
  readonly until: WaitUntil
  readonly timeoutMs: number
  readonly intervalMs: number
  /** Tab to watch; the active tab when the wait starts, when omitted. */
  readonly tabId?: string
  /** Whether the caller allowed a URL of another registrable domain in a code check. */
  readonly allowOrigin: boolean
}

/** How a page wait ended; `url` is the page the last check ran on. */
export type PageWaitOutcome =
  /** The check's result met the condition. */
  | { readonly kind: 'met'; readonly url: string; readonly text: string; readonly waitedMs: number }
  /** The timeout passed first; `last` is the last result, when the condition was a change. */
  | { readonly kind: 'timeout'; readonly url: string; readonly last?: string; readonly waitedMs: number }
  /** The check threw, which ends the wait at once. */
  | { readonly kind: 'threw'; readonly url: string; readonly text: string; readonly waitedMs: number }
  /** A check ran past the page's script limit, or the tab kept showing another site, so the wait ended. */
  | { readonly kind: 'stopped'; readonly reason: 'script-timeout' | 'moved'; readonly waitedMs: number }

/** One check as the browser ran it: the page it ran on and how it ended. */
export interface CheckRun {
  readonly url: string
  readonly outcome: ScriptOutcome
}

/** What {@link pollPage} needs besides the request. */
export interface PollOptions {
  /** Run the check once; throws when it could not run. */
  readonly check: () => Promise<CheckRun>
  /** Cancellation of the tool call: no check starts after it aborts, and a pause between checks ends at once. */
  readonly signal: AbortSignal
  /** Clock, for tests. */
  readonly now?: () => number
  /** The pause between checks; it rejects when the signal aborts. For tests. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

/**
 * Whether an error of one check says only that the page was replaced under it, so the next check runs on the new page.
 * @param error - what the check threw.
 * @returns true for a navigation that destroyed or detached the page's script context.
 */
export function isTransientCheckError(error: unknown): boolean {
  return error instanceof Error
    && /Execution context was destroyed|Cannot find context with specified id|navigated or closed/u.test(error.message)
}

/**
 * The script a selector check runs: the trimmed visible text of each matching element that shows any.
 * @param selector - the CSS selector.
 * @returns the script; an invalid selector makes it throw.
 */
export function selectorCheckScript(selector: string): string {
  return `[...document.querySelectorAll(${JSON.stringify(selector)})].map(e=>(e.innerText??e.textContent??'').trim()).filter(t=>t!=='')`
}

/**
 * Run a check until the condition holds, the timeout passes, a check fails, or the signal aborts. A check that lost its
 * page to a navigation (it threw {@link isTransientCheckError}, or the tab showed another site) is tried again at the
 * next interval, at most {@link MAX_TRANSIENT_FAILURES} times in a row and only before the timeout.
 * @param request - when the wait is met and how long it lasts.
 * @param options - the check, the cancellation, and the clock.
 * @returns how the wait ended.
 * @throws Error - the signal's reason when the call is cancelled, or what a check threw that is not transient.
 */
export async function pollPage(request: Pick<PageWaitRequest, 'until' | 'timeoutMs' | 'intervalMs'>, options: PollOptions): Promise<PageWaitOutcome> {
  const { check, signal } = options
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? (async (ms: number, abort: AbortSignal) => { await delay(ms, undefined, { signal: abort }) })
  const started = now()
  const deadline = started + request.timeoutMs
  let transient = 0
  let first: string | undefined
  for (;;) {
    signal.throwIfAborted()
    let run: CheckRun | undefined
    try {
      run = await check()
    } catch (error: unknown) {
      if (!isTransientCheckError(error) || transient >= MAX_TRANSIENT_FAILURES || now() >= deadline) throw error
    }
    const waitedMs = now() - started
    if (run === undefined || run.outcome.kind === 'moved') {
      if (transient >= MAX_TRANSIENT_FAILURES || now() >= deadline) return { kind: 'stopped', reason: 'moved', waitedMs }
      transient += 1
    } else {
      transient = 0
      const { url, outcome } = run
      if (outcome.kind === 'threw') return { kind: 'threw', url, text: outcome.text, waitedMs }
      if (outcome.kind === 'timeout') return { kind: 'stopped', reason: 'script-timeout', waitedMs }
      first ??= outcome.text
      if (request.until === 'changed' ? outcome.text !== first : !outcome.empty) return { kind: 'met', url, text: outcome.text, waitedMs }
      if (now() >= deadline) return { kind: 'timeout', url, ...request.until === 'changed' ? { last: outcome.text } : {}, waitedMs }
    }
    await sleep(Math.max(0, Math.min(request.intervalMs, deadline - now())), signal)
  }
}
