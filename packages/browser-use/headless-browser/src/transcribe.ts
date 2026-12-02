/**
 * Transcribing a teach recording's narration, as Claude in Chrome's recorder
 * does with OpenAI's transcription API: each audio segment goes to an
 * OpenAI-compatible `/audio/transcriptions` endpoint with segment timestamps,
 * a rate limit or server error is retried, and a failure becomes one short
 * clause the owner can act on. The utterances land on the recording's clock.
 *
 * @module @deepseek-ai/dsh-headless-browser/transcribe
 */

import { firstLine } from './error.ts'

/** Largest audio segment the API takes, in bytes. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024

/** Statuses worth one more attempt. */
const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504])

/** Attempts per segment. */
const MAX_ATTEMPTS = 3

/** Where and how audio is transcribed. */
export interface TranscribeTarget {
  /** The API's base URL, such as `https://api.openai.com/v1`. */
  readonly baseUrl: string
  readonly model: string
  readonly apiKey: string
}

/** One timed stretch of speech, in seconds from the segment's start. */
export interface SpokenSegment {
  readonly start: number
  readonly end: number
  readonly text: string
}

/** One utterance on the recording's clock, in milliseconds from its start. */
export interface Utterance {
  readonly t: number
  readonly end: number
  readonly text: string
}

/** What a transcription call needs from the runtime. */
export interface TranscribeDeps {
  readonly fetch: typeof fetch
  readonly sleep: (ms: number) => Promise<void>
}

/**
 * One short clause for a failed call, which the trace and the take-over page show.
 * @param status - the HTTP status, or 0 when no answer came.
 * @param body - the answer's text.
 * @returns the cause.
 */
export function describeFailure(status: number, body: string): string {
  if (/insufficient_quota|credit_balance_exhausted/iu.test(body)) return 'the transcription account has no credits left'
  if (/model_not_found|does not have access/iu.test(body)) return 'this key cannot use the transcription model'
  if (status === 401) return 'the transcription API key is invalid'
  if (status === 429) return 'the transcription API rate-limited the request'
  if (status === 413) return 'the audio segment was rejected as too large'
  if (status >= 500) return `the transcription API had a server error (${String(status)})`
  if (status !== 0) return `the transcription API returned ${String(status)}`
  return 'the request to the transcription API failed'
}

/**
 * The timed segments of a verbose transcription answer.
 * @param answer - the parsed answer.
 * @returns its segments; text-only answers have none.
 */
function segmentsOf(answer: unknown): SpokenSegment[] {
  const segments: unknown = typeof answer === 'object' && answer !== null ? Reflect.get(answer, 'segments') : undefined
  if (!Array.isArray(segments)) return []
  return segments.flatMap((segment: unknown): SpokenSegment[] => {
    const start: unknown = Reflect.get(Object(segment), 'start')
    const end: unknown = Reflect.get(Object(segment), 'end')
    const text: unknown = Reflect.get(Object(segment), 'text')
    return typeof start === 'number' && typeof end === 'number' && typeof text === 'string' ? [{ start, end, text }] : []
  })
}

/**
 * Transcribe one audio segment with segment timestamps, retrying a rate limit or server error twice.
 * @param audio - the segment's bytes, WebM.
 * @param filename - the name it is sent under.
 * @param target - the endpoint, model, and key.
 * @param deps - the HTTP client and the wait between attempts.
 * @returns the timed segments.
 * @throws Error - with a cause from {@link describeFailure} when the segment cannot be transcribed.
 */
export async function transcribe(
  audio: Buffer,
  filename: string,
  target: TranscribeTarget,
  deps: TranscribeDeps,
): Promise<SpokenSegment[]> {
  if (audio.length > MAX_AUDIO_BYTES) {
    throw new Error(`the audio segment is ${(audio.length / 1_048_576).toFixed(1)} MB, over the 25 MB the transcription API takes`)
  }
  let last = new Error(describeFailure(0, ''))
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await deps.sleep(1_500 * attempt)
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/webm' }), filename)
    form.append('model', target.model)
    form.append('response_format', 'verbose_json')
    form.append('timestamp_granularities[]', 'segment')
    let response: Response
    try {
      response = await deps.fetch(`${target.baseUrl.replace(/\/+$/u, '')}/audio/transcriptions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${target.apiKey}` },
        body: form,
      })
    } catch (error: unknown) {
      // A network blip is worth another attempt.
      last = new Error(`could not reach the transcription API (${firstLine(error)})`)
      continue
    }
    if (response.ok) return segmentsOf(await response.json())
    last = new Error(describeFailure(response.status, await response.text()))
    if (!RETRY_STATUS.has(response.status)) throw last
  }
  throw last
}

/**
 * Place a segment's speech on the recording's clock; speech wholly before the recording began (the microphone warming
 * up) is dropped.
 * @param segments - the timed segments.
 * @param offsetMs - when the audio segment began, in milliseconds after the recording began.
 * @returns the utterances.
 */
export function utterancesOf(segments: readonly SpokenSegment[], offsetMs: number): Utterance[] {
  return segments
    .map(segment => ({
      t: Math.round(segment.start * 1_000 + offsetMs),
      end: Math.round(segment.end * 1_000 + offsetMs),
      text: segment.text.trim(),
    }))
    .filter(utterance => utterance.end > 0)
    .map(utterance => ({ ...utterance, t: Math.max(0, utterance.t) }))
}

/** Where the transcription endpoint, model, and key come from. */
export interface TranscriptionSettings {
  readonly baseUrl: string
  readonly model: string
  /** The environment variable that holds the key. */
  readonly keyEnv: string
}

/**
 * The transcription target the settings name, reading the key from the environment when a transcript runs.
 * @param settings - the endpoint, model, and key variable.
 * @param env - the environment.
 * @returns the target, or the reason there is none.
 */
export function transcriptionFrom(settings: TranscriptionSettings, env: NodeJS.ProcessEnv): TranscribeTarget | string {
  const apiKey = env[settings.keyEnv]
  if (apiKey === undefined || apiKey.trim() === '') return `no transcription key: set ${settings.keyEnv} for the browser plugin`
  return { baseUrl: settings.baseUrl, model: settings.model, apiKey: apiKey.trim() }
}
