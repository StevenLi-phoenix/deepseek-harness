/**
 * SearXNG search provider: one `GET /search?format=json` request per search against a self-hosted
 * metasearch instance. It needs no account and bills nothing, and it applies no rate limit or result
 * cap of its own: the request's `maxResults` and the configured `count` bound a search, nothing else.
 * @module @deepseek-ai/dsh-web-search-searxng/search
 */
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { WebError } from '@deepseek-ai/dsh-web'
import type { WebSearchProvider, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web'

/** Stable id the provider registers under in the search registry. */
export const SEARXNG_PROVIDER_ID = 'searxng'

/** Code stamped onto the timeout reason of one search. */
const TIMEOUT_CODE = 'WEB_SEARCH_TIMEOUT'

/** Longest body excerpt an error message carries, in characters. */
const EXCERPT_CHARS = 200

/** SearXNG's `safesearch` levels: 0 off, 1 moderate, 2 strict. */
export type SearxngSafeSearch = 0 | 1 | 2

/** Endpoint and request settings of one provider. */
export interface SearxngOptions {
  /** Instance base URL, with an optional path prefix; `/search` is appended. */
  baseURL: string
  /** Results requested per search; a smaller request bound wins. */
  count: number
  /** SearXNG categories, comma-separated. */
  categories: string
  /** Result language, or `auto`. */
  language: string
  /** Safe-search level. */
  safesearch: SearxngSafeSearch
  /** Comma-separated engines; undefined or blank leaves the instance defaults. */
  engines?: string | undefined
  /** Per-search deadline in milliseconds. */
  timeoutMs: number
}

/** Where one search reports; the plugin passes its own logger. */
export interface SearxngLog {
  /** Per-search record: counts and latency, the query's length only. */
  debug(message: string): void
  /** A failed search. */
  warn(message: string): void
}

/** True for a record-shaped JSON value. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Non-empty string, else undefined. */
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

/** Parse a result URL; only http(s) counts. */
function httpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:' ? value : undefined
  } catch {
    return undefined
  }
}

/** Provider error whose message the model reads. */
function providerError(message: string, cause?: unknown): WebError {
  return new WebError(message, 'WEB_PROVIDER_ERROR', cause === undefined ? undefined : { cause })
}

/** `WEB_ABORTED` carrying the caller's abort reason. */
function aborted(reason: unknown): WebError {
  return new WebError('SearXNG search aborted', 'WEB_ABORTED', { cause: reason })
}

/** Collapse whitespace and bound an error-body excerpt. */
function excerpt(body: string): string {
  const flat = body.replace(/\s+/gu, ' ').trim()
  return flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}…` : flat
}

/** `answers` as text: strings and `{ answer }` objects, one per line. */
function answersText(answers: unknown): string | undefined {
  if (!Array.isArray(answers)) return undefined
  const lines = answers
    .map(answer => typeof answer === 'string' ? answer : isRecord(answer) ? answer.answer : undefined)
    .map(text)
    .filter((line): line is string => line !== undefined)
  return lines.length > 0 ? lines.join('\n') : undefined
}

/** `unresponsive_engines` as `engine: reason` entries; a missing or malformed list is empty. */
function unresponsiveEngines(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((entry: unknown) => {
    if (Array.isArray(entry)) {
      const [engine, reason] = entry as unknown[]
      return `${text(engine) ?? 'unknown engine'}: ${text(reason) ?? 'no reason given'}`
    }
    return typeof entry === 'string' ? entry : 'unknown engine'
  })
}

/** What one validated response carries. */
export interface SearxngOutcome {
  /** Citeable sources in the instance's order, de-duplicated by URL, before any cap. */
  sources: WebSearchSource[]
  /** Instant answers, one per line. */
  answers?: string
  /** Engines that did not answer, as `engine: reason`. */
  unresponsive: string[]
}

/**
 * Validate a SearXNG JSON response and project its results.
 * @param payload - untrusted parsed JSON.
 * @returns de-duplicated sources, instant answers, and the engines that failed.
 * @throws {@link WebError} `WEB_PROVIDER_ERROR` when the payload is not a SearXNG search response.
 */
export function mapSearxngResponse(payload: unknown): SearxngOutcome {
  if (!isRecord(payload) || !Array.isArray(payload.results)) {
    throw providerError('SearXNG returned JSON that is not a search response (no "results" array)')
  }
  const seen = new Set<string>()
  const sources: WebSearchSource[] = []
  for (const item of payload.results as unknown[]) {
    if (!isRecord(item)) continue
    const url = httpUrl(item.url)
    if (url === undefined || seen.has(url)) continue
    seen.add(url)
    const title = text(item.title), snippet = text(item.content), publishedAt = text(item.publishedDate)
    sources.push({
      url,
      ...title === undefined ? {} : { title },
      ...snippet === undefined ? {} : { snippet },
      ...publishedAt === undefined ? {} : { publishedAt },
    })
  }
  const answers = answersText(payload.answers)
  return { sources, ...answers === undefined ? {} : { answers }, unresponsive: unresponsiveEngines(payload.unresponsive_engines) }
}

/**
 * Build the search URL of one request.
 * @param options - endpoint and request settings.
 * @param query - the query text, URL-encoded by the URL API.
 * @returns the `/search` URL with every parameter set.
 */
export function searchUrl(options: SearxngOptions, query: string): URL {
  const url = new URL(`${options.baseURL.replace(/\/+$/u, '')}/search`)
  url.searchParams.set('q', query)
  url.searchParams.set('format', 'json')
  url.searchParams.set('categories', options.categories)
  url.searchParams.set('language', options.language)
  url.searchParams.set('safesearch', String(options.safesearch))
  url.searchParams.set('pageno', '1')
  const engines = options.engines?.trim()
  if (engines !== undefined && engines.length > 0) url.searchParams.set('engines', engines)
  return url
}

/** Search through a SearXNG instance. Redirects are errors, never followed. */
export class SearxngProvider implements WebSearchProvider {
  readonly id = SEARXNG_PROVIDER_ID
  /** Picker description: what this provider suits and what it costs. */
  readonly description: NonNullable<WebSearchProvider['description']> = {
    en: 'Free, self-hosted metasearch (SearXNG); no account or API key needed.',
    zh: '免费的自建元搜索（SearXNG），无需账号或 API Key。',
    ja: '無料のセルフホスト型メタ検索（SearXNG）。アカウントや API キーは不要です。',
    es: 'Metabuscador gratuito y autoalojado (SearXNG); no necesita cuenta ni clave de API.',
    fr: 'Métamoteur de recherche gratuit et auto-hébergé (SearXNG) ; aucun compte ni clé API requis.',
    de: 'Kostenlose, selbst gehostete Metasuche (SearXNG); kein Konto und kein API-Schlüssel nötig.',
    ru: 'Бесплатный собственный метапоисковик (SearXNG); аккаунт и ключ API не нужны.',
    pt: 'Metabuscador gratuito e auto-hospedado (SearXNG); não precisa de conta nem de chave de API.',
  }

  constructor(private readonly options: SearxngOptions, private readonly log: SearxngLog) {}

  /** True when the base URL is an http(s) URL; nothing is sent. */
  available(): boolean {
    try {
      const { protocol } = new URL(this.options.baseURL)
      return protocol === 'http:' || protocol === 'https:'
    } catch {
      return false
    }
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const { options } = this
    const count = Math.min(options.count, request.maxResults ?? options.count)
    const started = performance.now()
    const latency = () => Math.round(performance.now() - started)
    const label = `query ${String(Array.from(request.query).length)} chars`
    try {
      const { result, unresponsive } = await this.run(request.query, count, signal)
      this.log.debug(`web-search-searxng: ${label}, ${String(result.sources.length)} results (limit ${String(count)}), unresponsive engines: ${unresponsive.length === 0 ? 'none' : unresponsive.join('; ')}, ${String(latency())} ms`)
      return result
    } catch (error: unknown) {
      this.log.warn(`web-search-searxng: ${label} failed after ${String(latency())} ms: ${(error as WebError).message}`)
      throw error
    }
  }

  /** One request and its decoding; failures throw {@link WebError}. */
  private async run(
    query: string, count: number, signal: AbortSignal | undefined,
  ): Promise<{ result: WebSearchResult; unresponsive: string[] }> {
    const { options } = this
    if (signal?.aborted === true) throw aborted(signal.reason)
    using limit = deadline(signal, options.timeoutMs, TIMEOUT_CODE)
    const interrupted = (error: unknown): WebError | undefined => {
      const timeout = timeoutOf(limit.signal, TIMEOUT_CODE)
      if (timeout !== undefined) return providerError(`SearXNG did not answer within ${String(options.timeoutMs)} ms`, error)
      if (limit.signal.aborted) return aborted(limit.signal.reason)
      return undefined
    }
    const url = searchUrl(options, query)
    let response: Response
    try {
      response = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        headers: { accept: 'application/json', 'user-agent': 'deepseek-harness/0.0.1' },
        signal: limit.signal,
      })
    } catch (error: unknown) {
      throw interrupted(error) ?? providerError(`SearXNG request to ${options.baseURL} failed: ${String(error)}`, error)
    }
    let body: string
    try {
      body = await response.text()
    } catch (error: unknown) {
      throw interrupted(error) ?? providerError(`SearXNG response from ${options.baseURL} could not be read: ${String(error)}`, error)
    }
    if (response.status >= 300 && response.status < 400) {
      throw providerError(`SearXNG at ${options.baseURL} answered HTTP ${String(response.status)} with a redirect to ${response.headers.get('location') ?? 'an unknown location'}; redirects are not followed. Check the baseURL.`)
    }
    if (!response.ok) {
      const detail = excerpt(body)
      throw providerError(`SearXNG at ${options.baseURL} answered HTTP ${String(response.status)}${detail.length > 0 ? `: ${detail}` : ''}${response.status === 403 ? ' (the instance may not enable the json format: search.formats in settings.yml)' : ''}`)
    }
    let payload: unknown
    try {
      payload = JSON.parse(body)
    } catch (error: unknown) {
      throw providerError(`SearXNG at ${options.baseURL} did not return JSON (${excerpt(body) || 'empty body'}); the json format may be disabled in its settings.yml`, error)
    }
    const outcome = mapSearxngResponse(payload)
    if (outcome.sources.length === 0 && outcome.answers === undefined && outcome.unresponsive.length > 0) {
      throw providerError(`SearXNG found no results because its engines did not answer (${outcome.unresponsive.join('; ')}); this is a failed search, not proof that nothing exists. Retry later or reword the query.`)
    }
    const kept = outcome.sources.slice(0, count)
    return {
      result: {
        ...outcome.answers === undefined ? {} : { content: outcome.answers },
        sources: kept,
        truncated: kept.length < outcome.sources.length,
      },
      unresponsive: outcome.unresponsive,
    }
  }
}
