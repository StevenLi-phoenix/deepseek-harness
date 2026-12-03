/** The console's use of the shared Host resource: its poll period and its action codes. */

import {
  createResourceStore as createKitStore, type Notice as KitNotice, type ResourceState as KitResourceState,
} from '@deepseek-ai/dsh-settings-kit/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ActionErrorCode } from '../views.ts'

/** How often an open section refreshes. */
export const POLL_INTERVAL_MS = 10_000

/** What the owner is told about the last action. */
export type Notice = KitNotice<ActionErrorCode>

/** What a section renders. */
export type ResourceState<T> = KitResourceState<T, ActionErrorCode>

/**
 * Create the store a console section reads from.
 * @returns a store holding the not-yet-loaded state.
 */
export function createResourceStore<T>(): SnapshotStore<ResourceState<T>> {
  return createKitStore<T, ActionErrorCode>()
}
