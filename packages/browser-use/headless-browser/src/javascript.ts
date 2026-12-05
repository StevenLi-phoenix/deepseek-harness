/**
 * Running a model's script in a page, as Claude in Chrome's javascript_tool
 * does it over `Runtime.evaluate`. The script runs with REPL semantics, so a
 * top-level `await` works and the last expression's value comes back; a script
 * that `return`s runs again inside an async function. Every run first checks
 * that the tab still shows the page the call was judged on (its origin, or the
 * whole address for a page without one), so a navigation between the check
 * and the run cannot hand the script to another site. What comes back is
 * screened as Claude in Chrome screens it: a value under a key that names a
 * credential, a cookie or query string, a JWT, a base64 blob (a hex one
 * included) is replaced, long strings and arrays are cut, and the text is capped.
 *
 * @module @deepseek-ai/dsh-headless-browser/javascript
 */

import { MAX_READ_LIMIT } from './read.ts'

/** Longest a script runs before the page stops it, in milliseconds, as Claude in Chrome allows. */
export const SCRIPT_TIMEOUT_MS = 40_000

/** Keys whose values a script's result never carries. */
const SENSITIVE_KEYS = [
  /password/iu, /token/iu, /secret/iu, /api[_-]?key/iu, /auth/iu, /credential/iu, /private[_-]?key/iu, /access[_-]?key/iu,
  /bearer/iu, /oauth/iu, /session/iu,
]

/** Deepest nesting a result keeps. */
const MAX_DEPTH = 5

/** Most items a result keeps of one array. */
const MAX_ITEMS = 100

/** Most characters a result keeps of one string. */
const MAX_STRING = 1_000

/** A value `Runtime.evaluate` returns; the CDP answer satisfies it. */
export interface RemoteValue {
  readonly type: string
  readonly subtype?: string
  readonly value?: unknown
  readonly unserializableValue?: string
  readonly description?: string
}

/** What `Runtime.evaluate` answers; the CDP answer satisfies it. */
export interface EvaluateAnswer {
  readonly result?: RemoteValue
  readonly exceptionDetails?: {
    readonly exception?: RemoteValue & { readonly className?: string }
    readonly stackTrace?: object
    readonly scriptId?: string
  }
}

/** How one run ended. */
export type ScriptOutcome =
  /** The last expression's value, screened and as text, and whether that value is empty ({@link isEmptyResult}). */
  | { readonly kind: 'value'; readonly text: string; readonly empty: boolean }
  /** What the script threw. */
  | { readonly kind: 'threw'; readonly text: string }
  /** The tab no longer showed the page the call was judged on, so nothing ran. */
  | { readonly kind: 'moved' }
  /** The script ran past {@link SCRIPT_TIMEOUT_MS} and the page stopped it. */
  | { readonly kind: 'timeout' }

/**
 * The expression one run evaluates: a check that the page is still the one judged, then the script in a labelled
 * block, so a stray brace in the script is reported instead of escaping it.
 * @param url - the page the call was judged on.
 * @param nonce - a fresh label, also thrown when the page changed.
 * @param body - the script, already wrapped for its run.
 * @returns the expression.
 */
export function pinnedExpression(url: string, nonce: string, body: string): string {
  const page = new URL(url)
  const key = page.protocol === 'http:' || page.protocol === 'https:' ? 'origin' : 'href'
  return `if(location.${key}!==${JSON.stringify(page[key])})throw"${nonce}";${nonce}:{${body};break ${nonce}}`
}

/**
 * Whether a run failed only because the script uses `return` at its top level, which the async-function retry allows.
 * @param answer - the REPL run's answer.
 * @returns true for that compile error.
 */
export function isIllegalReturn(answer: EvaluateAnswer): boolean {
  const thrown = answer.exceptionDetails
  // A compile error of the expression itself has a script id and no stack; one the script throws has a stack.
  return thrown?.exception?.className === 'SyntaxError' && thrown.stackTrace === undefined && thrown.scriptId !== undefined
    && /Illegal return statement/u.test(thrown.exception.description ?? '')
}

/**
 * Screen one value of a result as Claude in Chrome does.
 * @param value - a value the page returned.
 * @param depth - how deep in the result it sits.
 * @returns the value with credentials, cookie and query strings, tokens, and blobs replaced, and long parts cut.
 */
export function screenValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return '[TRUNCATED: Max depth exceeded]'
  if (typeof value === 'string') {
    if (value.includes('=') && (value.includes(';') || value.includes('&'))) return '[BLOCKED: Cookie/query string data]'
    if (/^[\w-]+\.[\w-]+\.[\w-]+$/u.test(value)) return '[BLOCKED: JWT token]'
    // A hex credential is base64 text too, so this rule takes it; Claude in Chrome's separate hex rule never fires.
    if (/^[A-Za-z0-9+/]{20,}={0,2}$/u.test(value)) return '[BLOCKED: Base64 encoded data]'
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}[TRUNCATED]` : value
  }
  if (Array.isArray(value)) {
    const items: unknown[] = value.slice(0, MAX_ITEMS).map(item => screenValue(item, depth + 1))
    return value.length > MAX_ITEMS ? [...items, `[TRUNCATED: ${String(value.length - MAX_ITEMS)} more items]`] : items
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, SENSITIVE_KEYS.some(pattern => pattern.test(key))
      ? '[BLOCKED: Sensitive key]'
      : key === 'cookie' || key === 'cookies' ? '[BLOCKED: Cookie access]' : screenValue(item, depth + 1)]))
  }
  return value
}

/**
 * The text of a returned value: a string as it is, anything else as compact JSON, after {@link screenValue}.
 * @param result - the value the run returned.
 * @returns its text.
 */
function resultText(result: RemoteValue | undefined): string {
  if (result === undefined || result.type === 'undefined') return 'undefined'
  if (result.subtype === 'null') return 'null'
  if (result.type === 'function') return result.description ?? '[Function]'
  if (result.subtype === 'node') return result.description ?? '[DOM Node]'
  if (result.unserializableValue !== undefined) return result.unserializableValue
  // An object the page cannot copy out (a window, a cycle) comes back with a description and no value.
  if (result.value === undefined) return result.description ?? '[Object]'
  const value = screenValue(result.value)
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** Values `Runtime.evaluate` cannot copy out that still mean nothing: not-a-number, minus zero, and a zero bigint. */
const EMPTY_UNSERIALIZABLE = new Set(['NaN', '-0', '0n'])

/**
 * Whether a returned value means "nothing yet" to a wait: `undefined`, `null`, `false`, zero, not-a-number, a string of
 * only white space, an empty array, or an object with no keys. A DOM node, a function, or an object the page cannot
 * copy out counts as something.
 * @param result - the value the run returned.
 * @returns true for an empty value.
 */
export function isEmptyResult(result: RemoteValue | undefined): boolean {
  if (result === undefined || result.type === 'undefined' || result.subtype === 'null') return true
  if (result.subtype === 'node' || result.type === 'function') return false
  if (result.unserializableValue !== undefined) return EMPTY_UNSERIALIZABLE.has(result.unserializableValue)
  const value = result.value
  if (value === false || value === 0) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  return typeof value === 'object' && value !== null && Object.keys(value).length === 0
}

/**
 * Read how one run ended.
 * @param answer - the run's answer.
 * @param nonce - the run's label, thrown when the page changed.
 * @returns the value or what was thrown, as text cut to {@link MAX_READ_LIMIT} characters, or why nothing came back.
 */
export function scriptOutcome(answer: EvaluateAnswer, nonce: string): ScriptOutcome {
  const thrown = answer.exceptionDetails
  if (thrown === undefined) return { kind: 'value', text: capped(resultText(answer.result)), empty: isEmptyResult(answer.result) }
  const exception = thrown.exception
  if (exception?.value === nonce) return { kind: 'moved' }
  const description = exception?.description ?? ''
  if (description.includes('execution was terminated')) return { kind: 'timeout' }
  // The label shows up in a compile error only when the script's own braces broke the block around it.
  if (description.includes(nonce)) return { kind: 'threw', text: 'SyntaxError: unbalanced { or }' }
  return { kind: 'threw', text: capped(description === '' ? thrownValue(exception?.value) : description) }
}

/**
 * The text of a value a script threw with no description, such as a thrown string or plain object.
 * @param value - the thrown value.
 * @returns the string itself, other values as JSON, and a placeholder for none.
 */
function thrownValue(value: unknown): string {
  if (value === undefined) return 'Unknown error'
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/**
 * Cut a result's text to {@link MAX_READ_LIMIT} characters.
 * @param text - the text.
 * @returns the text, marked where it was cut.
 */
function capped(text: string): string {
  return text.length > MAX_READ_LIMIT ? `${text.slice(0, MAX_READ_LIMIT)}\n[OUTPUT TRUNCATED: past ${String(MAX_READ_LIMIT)} characters]` : text
}
