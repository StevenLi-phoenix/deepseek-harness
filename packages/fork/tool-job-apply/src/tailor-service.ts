/**
 * What `job_resume_tailor` and `job_write` share when they call the owner's resume-tailor service: the credential check,
 * a JSON POST under a time budget, bounded reads, and turning every failure into a fallback answer with one log line.
 */

/** What a service call needs from its Host. */
export interface ServiceHost {
  /** The service credential, or undefined when the Host has none. */
  readonly token: string | undefined
  readonly signal: AbortSignal
  readonly request: typeof fetch
  /** Receives one line per call: the outcome, phase, HTTP status and duration, never the credential or posting text. */
  readonly log: (line: string, failed: boolean) => void
}

/** The step a call gave up in, as the Host log names it. */
export type ServicePhase = 'input' | 'request' | 'download' | 'save' | 'unexpected'

/** A JSON answer of the service carries an overlay, a report or one text; anything larger is not one. */
const MAX_ANSWER_BYTES = 1024 * 1024
const MAX_REASON_CHARS = 120

/** Why a call gave up; `reason` is this package's own wording or a {@link plainReason}, safe to show and log. */
export class Unavailable extends Error {
  override readonly name = 'Unavailable'

  /**
   * @param phase - the step that gave up.
   * @param reason - one phrase, shown to the worker and logged.
   * @param status - the HTTP status, when an answer arrived.
   * @param hint - a sentence added to the worker's answer only.
   */
  constructor(readonly phase: ServicePhase, readonly reason: string, readonly status?: number, readonly hint = '') {
    super(reason)
  }
}

/**
 * Reduce a reason the service wrote to plain characters, bounded.
 * @param text - the service's `fallback` text, if any.
 * @returns the cleaned reason, or `no reason given`.
 */
export function plainReason(text: string | undefined): string {
  const reason = (text ?? '').replace(/[^A-Za-z0-9 .,:;_()/'-]+/gu, ' ').replace(/ {2,}/gu, ' ').trim().slice(0, MAX_REASON_CHARS)
  return reason || 'no reason given'
}

/**
 * Read a response body up to a byte limit.
 * @param response - the answer whose body is read.
 * @param limit - the largest body accepted.
 * @returns the bytes, or undefined when the body is longer than `limit` (the rest is cancelled).
 */
export async function readCapped(response: Response, limit: number): Promise<Buffer | undefined> {
  if (response.body === null) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.byteLength
    if (size > limit) {
      await reader.cancel()
      return undefined
    }
    chunks.push(next.value)
  }
  return Buffer.concat(chunks)
}

/**
 * Run one network step; a network error or the time budget running out is the phase's unavailability.
 * @param phase - the step, for the log.
 * @param deadline - the step's time budget.
 * @param run - the step.
 * @returns what the step returned.
 * @throws Unavailable - when the step failed or ran out of time.
 */
export async function within<T>(phase: ServicePhase, deadline: AbortSignal, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (_error) {
    // The error can carry the request, credential included, so only this module's wording leaves here.
    throw new Unavailable(phase, deadline.aborted ? 'the service did not answer in time' : 'the service could not be reached')
  }
}

/**
 * POST a JSON body with the credential and read the JSON answer.
 * @param endpoint - the configured HTTPS endpoint.
 * @param body - the JSON request body.
 * @param token - the credential.
 * @param host - cancellation and fetch.
 * @param deadline - the request's time budget, answer body included.
 * @returns the parsed answer, or undefined when it is not JSON or too large.
 * @throws Unavailable - on an HTTP status other than 200, a network error or the budget running out.
 */
export async function postJson(endpoint: string, body: string, token: string, host: ServiceHost, deadline: AbortSignal): Promise<unknown> {
  const answered = await within('request', deadline, async () => await host.request(endpoint, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body, redirect: 'error',
    signal: AbortSignal.any([host.signal, deadline]),
  }))
  if (answered.status !== 200) {
    await answered.body?.cancel()
    throw new Unavailable('request', `the service answered HTTP ${String(answered.status)}`, answered.status)
  }
  const text = await within('request', deadline, async () => await readCapped(answered, MAX_ANSWER_BYTES))
  try {
    // JSON.parse skips the whitespace the service sends to keep a long request alive.
    const parsed: unknown = JSON.parse(text?.toString('utf8') ?? '')
    return parsed
  } catch (_error) {
    return undefined // the caller reports an answer of the wrong kind
  }
}

/**
 * Run one tool call against the service: check the credential, run it, and log and answer its outcome.
 * @param host - credential, cancellation and log.
 * @param label - what the call does, for the log (`resume tailoring`, `text writing`).
 * @param run - the call; it returns the success log line (without the duration) and the answer.
 * @param fallback - the answer when the call gave up.
 * @returns the answer, with the credential never in it.
 * @throws Error - only when `host.signal` aborts.
 */
export async function serviceCall(
  host: ServiceHost, label: string, run: (token: string) => Promise<{ readonly log: string; readonly answer: string }>,
  fallback: (failure: Unavailable) => string,
): Promise<string> {
  const started = Date.now()
  const elapsed = (): string => `${String(Date.now() - started)} ms`
  const token = host.token?.trim() ?? ''
  try {
    if (token === '') throw new Unavailable('input', 'the Host has no résumé-tailoring credential')
    const done = await run(token)
    host.log(`tool-job-apply: ${done.log}, ${elapsed()})`, false)
    return done.answer.replaceAll(token, '[redacted]')
  } catch (error) {
    host.signal.throwIfAborted()
    const failure = error instanceof Unavailable ? error : new Unavailable('unexpected', 'an unexpected error')
    const status = failure.status === undefined ? '' : `, HTTP ${String(failure.status)}`
    host.log(`tool-job-apply: ${label} unavailable (phase ${failure.phase}${status}, ${elapsed()}): ${failure.reason}`, true)
    return fallback(failure)
  }
}
