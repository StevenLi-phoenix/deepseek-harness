/**
 * Cold storage policy of the projection cache: when an old checkpoint moves to compressed JSON in memory.
 * @module @deepseek-ai/dsh-session-projection-cache/cold
 */

/** Age in hours after which a checkpoint moves to cold storage when the composition names none. */
export const COLD_AFTER_HOURS_DEFAULT = 72
/** Delay of the first cold sweep after the cache opens, so it does not compete with a restart's Session loads. */
export const COLD_FIRST_SWEEP_MS = 60_000
/** Time between two cold sweeps. */
export const COLD_SWEEP_MS = 60 * 60_000
/** Checkpoints cooled between two yields to the event loop. */
export const COLD_SWEEP_BATCH = 200

/**
 * The age after which a checkpoint moves to cold storage.
 * @param config - the plugin config's `coldAfterHours`; a config the schema did not fill falls back to
 *   {@link COLD_AFTER_HOURS_DEFAULT}.
 * @returns milliseconds, or 0 when cold storage is off.
 */
export function coldAgeMs(config: { readonly coldAfterHours?: number }): number {
  return (config.coldAfterHours ?? COLD_AFTER_HOURS_DEFAULT) * 3_600_000
}
