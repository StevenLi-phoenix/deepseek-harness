/**
 * Failure-safe teardown for a scenario that owns several resources.
 * @module
 */

/**
 * Run every cleanup in order, even after one fails.
 * @param cleanups - the teardown steps.
 * @param failure - the scenario failure that led to the teardown, if any.
 * @throws AggregateError when a cleanup failed; it lists the scenario failure first and keeps it as the cause, so the
 * teardown never hides why the scenario failed.
 */
export async function runCleanups(
  cleanups: readonly (() => unknown)[], failure?: { readonly error: unknown },
): Promise<void> {
  const cleanupFailures: unknown[] = []
  for (const cleanup of cleanups) {
    try { await cleanup() } catch (error) { cleanupFailures.push(error) }
  }
  if (cleanupFailures.length === 0) return
  if (failure === undefined) throw new AggregateError(cleanupFailures, 'snapshot cleanup failed')
  throw new AggregateError(
    [failure.error, ...cleanupFailures], `snapshot scenario and cleanup failed: ${String(failure.error)}`,
    { cause: failure.error },
  )
}
