/** The text a service logs or returns for a caught value. */

/**
 * The message of a caught value: an `Error`'s `message`, anything else as `String(value)`.
 * @param error - the caught value.
 * @returns its message text.
 */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
