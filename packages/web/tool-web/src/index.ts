/**
 * Model-facing `web_search` and `web_fetch` tools over `ctx.web`. This package owns schemas,
 * validation, prompt guidance, limits, and presentation, never concrete providers. Enablement
 * controls tool registration; an enabled tool remains visible when its provider is unavailable
 * and fails with a structured error at execution time. A model step does not admit
 * `web_search` or `web_fetch` while `ctx.web.searchReady()` or `ctx.web.fetchReady()`
 * reports that the selected provider cannot authenticate for that step's chat route.
 * @module @deepseek-ai/dsh-tool-web
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-web'
import { applyWebSearchTool, WEB_SEARCH_MAX_QUERIES, WEB_SEARCH_MAX_RESULTS, WEB_SEARCH_SUMMARY_MAX_CHARS } from './search.ts'
import { applyWebFetchTool, type FetchScreen } from './fetch.ts'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { DIGEST_DEFAULTS, PageDigest, type FetchDigestConfig } from './digest.ts'

export { WEB_SEARCH_MAX_QUERIES, WEB_SEARCH_MAX_RESULTS, applyWebSearchTool, formatSearchOutput, presentSearchCall, presentSearchResult, searchMetaFromValue, searchMetaFromResult } from './search.ts'
export type { WebSearchMeta } from './search.ts'
export { applyWebFetchTool, formatFetchOutput, parseFetchArgs, presentFetchCall, presentFetchResult, fetchMetaFromValue, fetchMetaFromResult } from './fetch.ts'
export type { WebFetchMeta } from './fetch.ts'
export type { FetchDigestConfig, DigestOutcome, ResolvedDigestConfig } from './digest.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'tool-web'

/** Services required by the web tool suite. */
export const inject = ['tools', 'web', 'systemPrompt']

/** Default cooperative tool-call timeout budget (ms) for the web tools. */
export const DEFAULT_WEB_TOOL_TIMEOUT_MS = 30_000

/**
 * Default cap on one `web_fetch` output and on source characters converted
 * synchronously. This leaves headroom above the local provider's default
 * 100,000-character body cap while bounding custom providers and rendered output.
 */
export const DEFAULT_FETCH_MAX_OUTPUT_CHARS = 200_000

/** Plugin config: which web tools to register, search bounds, per-tool budgets, and the fetch output cap. */
export interface Config {
  /** Register `web_search`. Defaults to true. */
  search?: boolean
  /** Register `web_fetch`. Defaults to true. */
  fetch?: boolean
  /** Require public-only fetch transport. Defaults to false. */
  publicOnly?: boolean
  /** Upper bound on sources returned by one `web_search` call. Defaults to 10. */
  searchMaxResults?: number
  /** Upper bound on queries accepted by one `web_search` call. Defaults to 10. */
  searchMaxQueries?: number
  /** Cap on each source summary in `web_search` output, in characters. Defaults to 800. */
  searchSummaryMaxChars?: number
  /** Cooperative timeout budget (ms) for `web_fetch`. Defaults to 30000. */
  fetchTimeoutMs?: number
  /** Cooperative timeout budget (ms) for `web_search`. Defaults to 30000. */
  searchTimeoutMs?: number
  /** Cap on source characters converted and complete `web_fetch` output characters. Defaults to 200000. */
  fetchMaxOutputChars?: number
  /**
   * Helper model that answers a `web_fetch` `prompt` from the page (an OpenAI-compatible endpoint such as a self-hosted
   * vLLM). Unset: `web_fetch` has no `prompt` parameter.
   */
  fetchDigest?: FetchDigestConfig | undefined
  /**
   * Screen fetched page text through `ctx.contentGuard.screen` before `web_fetch` returns it or a helper model reads
   * it: a page's sentences written to an automated reader never reach the agent. A fetch fails when the guard is not
   * mounted or cannot screen the text. Defaults to false.
   */
  screen?: boolean
}

export const Config: z<Config> = z.object({
  search: z.boolean().default(true),
  fetch: z.boolean().default(true),
  publicOnly: z.boolean().default(false),
  searchMaxResults: z.number().default(WEB_SEARCH_MAX_RESULTS),
  searchMaxQueries: z.number().default(WEB_SEARCH_MAX_QUERIES),
  searchSummaryMaxChars: z.number().default(WEB_SEARCH_SUMMARY_MAX_CHARS),
  fetchTimeoutMs: z.number().default(DEFAULT_WEB_TOOL_TIMEOUT_MS),
  searchTimeoutMs: z.number().default(DEFAULT_WEB_TOOL_TIMEOUT_MS),
  fetchMaxOutputChars: z.number().default(DEFAULT_FETCH_MAX_OUTPUT_CHARS),
  screen: z.boolean().default(false),
  fetchDigest: z.union([z.object({
    baseURL: z.string(),
    baseURLEnv: z.string(),
    model: z.string().required(),
    apiKeyEnv: z.string().role('credential-ref'),
    maxInputChars: z.number().default(DIGEST_DEFAULTS.maxInputChars),
    maxOutputTokens: z.number().default(DIGEST_DEFAULTS.maxOutputTokens),
    timeoutMs: z.number().default(DIGEST_DEFAULTS.timeoutMs),
    retryAfterMs: z.number().default(DIGEST_DEFAULTS.retryAfterMs),
    healthURL: z.string(),
    healthTimeoutMs: z.number().default(DIGEST_DEFAULTS.healthTimeoutMs),
  }), z.const(undefined)]),
})

/** Complete config after schemastery applies every field default. */
type ResolvedConfig = Required<Omit<Config, 'fetchDigest'>> & {
  fetchDigest: (FetchDigestConfig & Required<Pick<FetchDigestConfig, DigestNumberField>>) | undefined
}

/** The `fetchDigest` limits the schema always fills in. */
type DigestNumberField = 'maxInputChars' | 'maxOutputTokens' | 'timeoutMs' | 'retryAfterMs' | 'healthTimeoutMs'

/** Configured count, timeout, and character caps must be positive integers. */
function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`tool-web: ${name} must be a positive integer`)
  }
}

/**
 * Register the enabled web tools. `search`/`fetch` default to true; a product
 * that wants only one disables the other in config. Each tool's cooperative
 * timeout budget (`fetchTimeoutMs`/`searchTimeoutMs`, default 30000) is resolved
 * here and attached to the tool as `ToolDefinition.timeoutMs` for
 * `@deepseek-ai/dsh-tool-call-timeout-policy` to enforce. The tools' disposers are
 * fiber-scoped (the effect-based registries clean up on dispose), so no manual
 * teardown is needed.
 */
export function apply(ctx: Context, config: Config): void {
  // schemastery (Config) has already filled every defaulted field.
  const resolved = config as ResolvedConfig
  assertPositiveInteger('searchMaxResults', resolved.searchMaxResults)
  assertPositiveInteger('searchMaxQueries', resolved.searchMaxQueries)
  assertPositiveInteger('searchSummaryMaxChars', resolved.searchSummaryMaxChars)
  assertPositiveInteger('fetchTimeoutMs', resolved.fetchTimeoutMs)
  assertPositiveInteger('searchTimeoutMs', resolved.searchTimeoutMs)
  assertPositiveInteger('fetchMaxOutputChars', resolved.fetchMaxOutputChars)
  if (resolved.search) {
    applyWebSearchTool(
      ctx, resolved.searchMaxResults, resolved.searchMaxQueries, resolved.searchSummaryMaxChars, resolved.searchTimeoutMs, resolved.fetch,
    )
  }
  const digestConfig = resolved.fetchDigest
  let digest: PageDigest | undefined
  if (resolved.fetch && digestConfig !== undefined) {
    for (const field of ['maxInputChars', 'maxOutputTokens', 'timeoutMs', 'retryAfterMs', 'healthTimeoutMs'] as const) {
      assertPositiveInteger(`fetchDigest.${field}`, digestConfig[field])
    }
    const env = launchEnvironmentOf(ctx)
    const baseURL = (digestConfig.baseURLEnv === undefined ? undefined : env.get(digestConfig.baseURLEnv)?.value) || digestConfig.baseURL
    if (baseURL === undefined || baseURL === '') {
      ctx.logger.warn('tool-web: fetchDigest has no base URL (set baseURL or %s); web_fetch has no prompt', digestConfig.baseURLEnv ?? 'baseURLEnv')
    } else {
      if (!/^https?:\/\//u.test(baseURL)) throw new Error('tool-web: fetchDigest.baseURL must be an http(s) URL')
      const healthURL = digestConfig.healthURL === undefined ? undefined : new URL(digestConfig.healthURL, baseURL).href
      if (healthURL !== undefined && !/^https?:\/\//u.test(healthURL)) throw new Error('tool-web: fetchDigest.healthURL must be an http(s) URL')
      const keyName = digestConfig.apiKeyEnv
      const apiKey = (): string | undefined => keyName === undefined ? undefined : launchEnvironmentOf(ctx).get(keyName)?.value || undefined
      digest = new PageDigest({ ...digestConfig, baseURL, ...healthURL === undefined ? {} : { healthURL } }, apiKey, ctx.logger)
      ctx.logger.info('tool-web: web_fetch digest via %s (%s)', baseURL, digestConfig.model)
    }
  }
  const screen = resolved.screen ? guardScreen(ctx) : undefined
  if (resolved.fetch) applyWebFetchTool(ctx, resolved.fetchTimeoutMs, resolved.fetchMaxOutputChars, resolved.publicOnly, digest, screen)
}

/** The slice of `ctx.contentGuard` a screened fetch uses; the guard is a fork service this package does not import. */
interface ScreenGuard {
  screen(text: string, options: { readonly origin: string }): Promise<
    { readonly ok: true; readonly text: string } | { readonly ok: false; readonly publicReason: string }
  >
}

/**
 * The fetch screen over `ctx.contentGuard`, looked up per call so a guard that reloads is picked up.
 * @param ctx - the plugin's context.
 * @returns a screen that rejects with a reason the model may read when the guard is missing or refuses the text.
 */
function guardScreen(ctx: Context): FetchScreen {
  return async (text, url) => {
    const guard = ctx.get('contentGuard') as ScreenGuard | undefined
    if (guard === undefined) throw new Error('The page text could not be screened, so it is held back: the content guard is not running.')
    const verdict = await guard.screen(text, { origin: url })
    if (!verdict.ok) throw new Error(verdict.publicReason)
    return verdict.text
  }
}
