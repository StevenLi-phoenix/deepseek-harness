/**
 * One polled Host resource: a snapshot store, a loader that runs one request at a time and keeps the last answer through
 * failures, and the request helper that reads a Host route's failure body. Actions run through the same loader: the click
 * shows its effect at once (an optimistic patch, or a busy mark), the Host's answer replaces it, and a refusal puts the
 * previous data back and says why. Polling while the page is visible is {@link startPolling}'s.
 */

import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { shareInFlight } from './in-flight.ts'

/**
 * A section's own codes and the two every resource can fail with: `network` for a lost request, `internal_error` for a
 * failure body the Host did not write.
 */
export type FailureCode<Code extends string> = Code | 'network' | 'internal_error'

/** What the owner is told about the last action. */
export interface Notice<Code extends string = string> {
  readonly kind: 'error'
  readonly code: FailureCode<Code>
  readonly detail?: string | undefined
}

/** What a section renders. */
export interface ResourceState<T, Code extends string = string> {
  /** The last answer; a failed refresh keeps it. */
  data: T | null
  /** Time of the last settled read, answered or not. */
  checkedAt: number | null
  /** The last read failed, so `data` (if any) is older than `checkedAt`. */
  stale: boolean
  refreshing: boolean
  /** Actions in flight by key, for example `pause:octo-tags`; the row shows them as busy. */
  busy: Record<string, true>
  /** The last refused or failed action. */
  notice: Notice<Code> | null
}

/**
 * Create the store a resource view reads from.
 * @returns a store holding the not-yet-loaded state.
 */
export function createResourceStore<T, Code extends string = string>(): SnapshotStore<ResourceState<T, Code>> {
  return createSnapshotStore<ResourceState<T, Code>>({
    data: null, checkedAt: null, stale: false, refreshing: false, busy: {}, notice: null,
  })
}

/**
 * Whether any action is in flight.
 * @param state - a resource's state.
 * @returns true while a busy mark is set.
 */
export function isBusy(state: Pick<ResourceState<unknown>, 'busy'>): boolean {
  return Object.keys(state.busy).length > 0
}

/** A copy of the busy marks without one key. */
function without(busy: Record<string, true>, key: string): Record<string, true> {
  return Object.fromEntries(Object.entries(busy).filter(([name]) => name !== key))
}

/** A refusal or transport failure of a POST, with the Host's code when it sent one. */
export class ActionFailure<Code extends string = string> extends Error {
  override readonly name = 'ActionFailure'

  /**
   * @param code - the Host's code, or `network`.
   * @param detail - the Host's short reason.
   */
  constructor(readonly code: FailureCode<Code>, readonly detail?: string) {
    super(code)
  }
}

/**
 * Read a failed response whose JSON body is `{ error: code, detail? }` into an {@link ActionFailure}.
 * @param response - a non-2xx response.
 * @returns the failure; a body of another form is `internal_error`.
 */
export async function failureOf<Code extends string = string>(response: Response): Promise<ActionFailure<Code>> {
  const body = await response.json().catch(() => ({})) as { error?: unknown; detail?: unknown }
  const code = typeof body.error === 'string' ? body.error as Code : 'internal_error'
  return new ActionFailure<Code>(code, typeof body.detail === 'string' ? body.detail : undefined)
}

/** Reads one Host resource into a store, one request at a time. */
export class ResourceLoader<T, Code extends string = string> {
  /**
   * @param label - log prefix naming the section and the resource, for example `[event-console] subscriptions`.
   * @param store - the store the section renders.
   * @param read - one GET; rejects on transport failure.
   * @param now - clock, replaceable in tests.
   */
  constructor(
    private readonly label: string,
    private readonly store: SnapshotStore<ResourceState<T, Code>>,
    private readonly read: () => Promise<T>,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Reload the resource and publish the answer. An answer that arrives while an action is in flight is stamped but does
   * not replace the data: the action's own answer does.
   * @returns settlement after the answer is published; concurrent callers share the request in flight.
   */
  readonly refresh: () => Promise<void> = shareInFlight(() => {
    this.store.update((draft) => { draft.refreshing = true })
    return this.query()
  })

  private async query(): Promise<void> {
    let data: T | undefined
    try {
      data = await this.read()
    } catch {
      // Warn when the reading goes stale, not on every poll after that.
      if (!this.store.getSnapshot().stale) console.warn(`${this.label} read failed`)
    }
    const at = this.now()
    this.store.update((draft) => {
      draft.refreshing = false
      draft.checkedAt = at
      draft.stale = data === undefined
      if (data !== undefined && !isBusy(draft)) draft.data = data
    })
  }

  /**
   * Run one action: mark it busy and apply `optimistic` at once, then take the Host's answer or put the old data back.
   * @param key - what is acted on, for the busy mark; an action already in flight under the same key is not started again.
   * @param send - the POST; resolves to the fresh resource, rejects with an {@link ActionFailure} or a transport error.
   * @param optimistic - patch applied to the data before the answer arrives.
   * @returns true when the Host accepted the action.
   */
  async act(key: string, send: () => Promise<T>, optimistic?: (data: T) => T): Promise<boolean> {
    if (this.store.getSnapshot().busy[key] === true) return false
    const before = this.store.getSnapshot().data
    const started = this.now()
    this.store.update((draft) => {
      draft.busy[key] = true
      draft.notice = null
      if (optimistic !== undefined && draft.data !== null) draft.data = optimistic(draft.data)
    })
    try {
      const fresh = await send()
      this.store.update((draft) => {
        draft.busy = without(draft.busy, key)
        draft.data = fresh
        draft.checkedAt = this.now()
        draft.stale = false
      })
      console.info(`${this.label} ${key} ok (${this.now() - started} ms)`)
      return true
    } catch (error: unknown) {
      const failure = error instanceof ActionFailure ? error : new ActionFailure('network')
      console.warn(`${this.label} ${key} ${failure.code} (${this.now() - started} ms)`)
      this.store.update((draft) => {
        draft.busy = without(draft.busy, key)
        draft.data = before
        draft.notice = { kind: 'error', code: failure.code as FailureCode<Code>, detail: failure.detail }
      })
      return false
    }
  }

  /** Clear the notice. */
  dismiss(): void {
    this.store.update((draft) => { draft.notice = null })
  }
}

/**
 * GET or POST a Host route with the sign-in cookie.
 * @param route - document-relative route.
 * @param init - request options; a body is sent as JSON.
 * @returns the parsed JSON body.
 * @throws {ActionFailure} for a refusal, or on a transport failure (`network`).
 */
export async function requestJson<R>(route: string, init: { body?: unknown } = {}): Promise<R> {
  let response: Response
  try {
    response = await fetch(route, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...init.body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) },
    })
  } catch {
    throw new ActionFailure('network')
  }
  if (!response.ok) throw await failureOf(response)
  return await response.json() as R
}
