/** What the recorder-side modules share: the log sink and the text of an error. Loads no `@deepseek-ai/*` package. */

/** The recorder's log sink; JSON lines in production. */
export interface RecorderLogger {
  debug(message: string): void
  info(message: string): void
  /** A fault that needs a person; AMS escalates these. */
  error(message: string): void
}

/**
 * Human-readable error text.
 * @param error - a caught value.
 * @returns its message when it is an `Error`, else its string form.
 */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
