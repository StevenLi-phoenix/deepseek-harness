/**
 * What the recorder remembers about its connection across restarts, in `connection-state.json`: when it was last alive, when it
 * last read the group list, and when it last backfilled. A restart that follows a drop closely uses it to skip repeated work.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { errorText, type RecorderLogger } from './recorder-env.ts'

/** The times the file keeps, in epoch milliseconds. */
export type ConnectionStateKey = 'lastAliveAt' | 'lastGroupListAt' | 'lastBackfillAt'

const KEYS: readonly ConnectionStateKey[] = ['lastAliveAt', 'lastGroupListAt', 'lastBackfillAt']

/** The saved connection times. */
export class ConnectionState {
  private readonly values: Partial<Record<ConnectionStateKey, number>> = {}
  private warned = false

  /**
   * Load the file; a missing or unreadable one means nothing is known.
   * @param file - path of `connection-state.json`.
   * @param logger - receives one error line when saving fails.
   */
  constructor(private readonly file: string, private readonly logger: Pick<RecorderLogger, 'error'>) {
    let saved: Record<string, unknown> | null = null
    try {
      saved = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, unknown> | null
    } catch (_error) {
      // A first start, or an unreadable file: nothing is known, so nothing is skipped.
    }
    for (const key of KEYS) {
      const value = saved?.[key]
      if (typeof value === 'number' && Number.isFinite(value)) this.values[key] = value
    }
  }

  /**
   * One remembered time.
   * @param key - which time.
   * @returns epoch milliseconds, or undefined when it was never recorded.
   */
  get(key: ConnectionStateKey): number | undefined {
    return this.values[key]
  }

  /**
   * Remember a time and save the file; a failed save is reported once.
   * @param key - which time.
   * @param at - epoch milliseconds.
   */
  set(key: ConnectionStateKey, at: number): void {
    this.values[key] = at
    try {
      writeFileSync(this.file, JSON.stringify(this.values), { mode: 0o600 })
    } catch (error: unknown) {
      if (!this.warned) this.logger.error(`qq-recorder: could not remember the connection state: ${errorText(error)}`)
      this.warned = true
    }
  }
}
