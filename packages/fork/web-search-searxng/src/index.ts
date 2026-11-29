/**
 * Register a self-hosted SearXNG instance in `ctx.web` as the `searxng` search provider. It is free, needs
 * no account, and sets no rate limit or result cap of its own; `web.searchProvider: searxng` selects it.
 * @module @deepseek-ai/dsh-web-search-searxng
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type {} from '@deepseek-ai/dsh-web'
import { SearxngProvider } from './search.ts'
import type { SearxngSafeSearch } from './search.ts'

export type { SearxngLog, SearxngOptions, SearxngOutcome, SearxngSafeSearch } from './search.ts'

/** Cordis plugin name used by loader diagnostics and as the logger name. */
export const name = 'web-search-searxng'

/** The web seam this provider registers into. */
export const inject = ['web']

/** Settings of the SearXNG search provider. */
export interface Config {
  /** Instance base URL, with an optional path prefix; `/search` is appended. Defaults to `http://127.0.0.1:8888`. */
  baseURL?: string
  /** Results kept per search, from 1 through 50; a smaller request bound wins. Defaults to 10. */
  count?: number
  /** SearXNG categories, comma-separated. Defaults to `general`. */
  categories?: string
  /** Result language, or `auto`. Defaults to `auto`. */
  language?: string
  /** Safe-search level: 0 off, 1 moderate, 2 strict. Defaults to 0. */
  safesearch?: SearxngSafeSearch
  /** Comma-separated engines to query; omitted uses the instance defaults. */
  engines?: string
  /** Deadline of one search in milliseconds. Defaults to 15000. */
  timeoutMs?: number
}

export const Config: z<Config> = z.object({
  baseURL: z.string().default('http://127.0.0.1:8888'),
  count: z.number().step(1).min(1).max(50).default(10),
  categories: z.string().default('general'),
  language: z.string().default('auto'),
  safesearch: z.union([0, 1, 2] as const).default(0),
  engines: z.string(),
  timeoutMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS).default(15_000),
})

/** Register the SearXNG provider with `ctx.web`. */
export function apply(ctx: Context, config: Config): void {
  // schemastery (Config) has already filled every defaulted field.
  const resolved = config as Required<Omit<Config, 'engines'>> & Pick<Config, 'engines'>
  const provider = new SearxngProvider(resolved, {
    debug: (message) => { ctx.logger.debug(message) },
    warn: (message) => { ctx.logger.warn(message) },
  })
  ctx.logger.info(`web-search-searxng: ${provider.available() ? 'registered' : 'registered but unavailable (baseURL is not an http(s) URL)'} for ${resolved.baseURL}`)
  ctx.web.registerSearchProvider({
    id: provider.id,
    description: provider.description,
    available: () => provider.available(),
    search: (request, signal) => provider.search(request, signal),
  })
}
