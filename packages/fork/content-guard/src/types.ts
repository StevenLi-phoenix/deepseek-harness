/** Who may read the text once it is written. */
export type GuardAudience = 'public' | 'channel'

/** What a caller says about the text it asks the guard to check. */
export interface GuardCheckOptions {
  /** What the text is for, as a short identifier such as `persona_update`, `style_note`, `qq_group_note`, or `bili_channel_note`. */
  readonly purpose: string
  /**
   * `public`: anyone can read it, so the model layer always runs. `channel`: the readers of one channel (a QQ group,
   * a Bilibili account's replies).
   */
  readonly audience: GuardAudience
  /** The Session that wrote the text, for the log line. */
  readonly sessionId?: string | undefined
}

/**
 * The guard's answer. A refusal names the rule that fired and a generic reason; the reason never contains any of the
 * text, so a caller can hand it to the model that wrote the text.
 */
export type GuardVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly rule: string; readonly publicReason: string }

/** What a caller says about page text it asks the guard to screen. */
export interface ScreenOptions {
  /** Origin of the page the text came from, for the log line. */
  readonly origin: string
  /** The Session that reads the page, for the log line. */
  readonly sessionId?: string | undefined
}

/**
 * The screen's answer: the text without the sentences written to an automated reader, or a refusal when the text could
 * not be screened. A refusal's reason never contains any of the text. `removedSentences` lets the caller hide the same
 * sentences elsewhere, such as in a screenshot; it must not reach a model or a log.
 */
export type ScreenVerdict =
  | { readonly ok: true; readonly text: string; readonly removed: number; readonly removedSentences: readonly string[] }
  | { readonly ok: false; readonly rule: string; readonly publicReason: string }

/** What a caller says about a text an agent is about to write into a page or a document. */
export interface WriteCheckOptions {
  /** Short identifier of the write (`browser_type`, `cover_letter`), for the log line. */
  readonly purpose: string
  /** Origin of the page written to, for the log line; absent for a document. */
  readonly origin?: string | undefined
  /** The Session that writes, for the log line. */
  readonly sessionId?: string | undefined
}

/**
 * The write check's answer: `ok` with the number of recently screened sentences the text was compared with (0 when
 * none were screened and no model call was made), or a refusal. A refusal's reason may quote words of the checked
 * text, never a page's sentence.
 */
export type WriteVerdict =
  | { readonly ok: true; readonly sentences: number }
  | { readonly ok: false; readonly rule: string; readonly publicReason: string }

/** Counts for the Settings overview, without any text. */
export interface GuardHealth {
  /** Checks answered in the last 24 hours. */
  readonly checked: number
  /** Of those, the refused ones. */
  readonly rejected: number
  /** Refusals by rule, last 24 hours. */
  readonly byRule: Readonly<Record<string, number>>
  /** The most recent layer failure (a model call, the canary file, the memory file), if any; the message is cut to 200 characters. */
  readonly lastError: { readonly at: number; readonly rule: string; readonly message: string } | null
  /** Epoch milliseconds of the latest check; null before the first. */
  readonly lastCheckAt: number | null
}
