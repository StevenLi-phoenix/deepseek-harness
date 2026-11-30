/**
 * The content guard. One validator, `ctx.contentGuard.check(text, { purpose, audience })`, for every writer of text that
 * other people can read (a persona update, a style note, a QQ group note, a Bilibili channel note). Patterns, canaries,
 * overlap with the owner's memory, and a model each get a say, and any layer that cannot run refuses.
 * `ctx.contentGuard.screen(text, { origin })` removes the sentences of a web page written to an automated reader
 * before an agent reads the page, and `ctx.contentGuard.checkWrite(text, { purpose })` refuses a text an agent is about
 * to write when it carries out one of the sentences removed recently.
 *
 * @module @deepseek-ai/dsh-content-guard
 */

import { isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { defaultMemoryFile, MemoryStore } from '@deepseek-ai/dsh-owner-memory/store'
import z from '@deepseek-ai/schemastery'
import { CanarySet } from './canary.ts'
import { RawStore } from './classifier.ts'
import { createLlmModel } from './model.ts'
import { GuardService, type GuardSettings } from './service.ts'

export type { GuardModel, GuardModelAnswer, ParsedAnswer, RawRecord } from './classifier.ts'
export type { PatternOptions, PatternRule } from './patterns.ts'
export type { GuardDeps, GuardLogger, GuardService, GuardSettings } from './service.ts'
export type {
  GuardAudience, GuardCheckOptions, GuardHealth, GuardVerdict, ScreenOptions, ScreenVerdict, WriteCheckOptions, WriteVerdict,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The content guard: asks whether a text would leak private information into a place others can read. */
    contentGuard: GuardService
  }
}

/** Plugin name. */
export const name = 'content-guard'

/** Plugin configuration. */
export interface Config {
  /** Which layers run. The model layer ignores `false` for audience `public`. */
  layers: {
    /** Phone, email, ID, card, long-number, mention, address, and link patterns. */
    patterns: boolean
    /** The canary file and `extraCanaries`. */
    canary: boolean
    /** Overlap with the owner's memory entries. */
    memory: boolean
    /** The model's judgement; always runs for audience `public`. */
    llm: boolean
  }
  /** Refuse any link, not only one that carries a token or an account id. */
  blockLinks: boolean
  /** Absolute path of the canary file, one string per line (`#` comments); defaults to `<DSH_HOME>/content-guard/canaries.txt`. */
  canaryFile?: string
  /** Canary strings from the configuration, on top of the file: honeypot tokens. */
  extraCanaries: string[]
  /** Absolute path of owner-memory's memory file; defaults to `<DSH_HOME>/owner-memory/memory.jsonl`. */
  memoryFile?: string
  /** Provider of the model layer's route; set together with `model`. Unset uses the profile's default model. */
  provider?: string
  /** Model id of the model layer's route; set together with `provider`. */
  model?: string
  /** Deadline of one model call, in milliseconds. */
  timeoutMs: number
  /** Output cap of one model call, in tokens. */
  maxOutputTokens: number
  /** Longest text checked, in characters; a longer one is refused. */
  maxChars: number
  /** Hours a model verdict is reused for the same text, purpose, and audience. */
  cacheHours: number
  /** Directory of `canaries.txt` and `raw/`; defaults to `<DSH_HOME>/content-guard`. */
  dir?: string
  /** Days the model's raw responses are kept. */
  rawRetentionDays: number
  /** Screening of web page text before an agent reads it, and checks of text an agent writes against what it removed. */
  screen: {
    /** Provider of the screening route; set together with `model`. Unset uses the review route. */
    provider?: string
    /** Model id of the screening route; set together with `provider`. */
    model?: string
    /** Reasoning effort of a screening call, when the route's model offers it. */
    reasoningEffort: string
    /** Deadline of one screening call, in milliseconds. */
    timeoutMs: number
    /** Output cap of one screening call, in tokens. */
    maxOutputTokens: number
    /** Longest page text screened, or written text checked, in characters; a longer one is refused. */
    maxChars: number
    /** Hours a sentence screening removed is kept for checks of written text. */
    writeWindowHours: number
    /** Most removed sentences kept for checks of written text; the oldest go first. */
    writeMaxSentences: number
  }
}

/** Configuration schema. */
export const Config: z<Config> = z.object({
  layers: z.object({
    patterns: z.boolean().default(true).description('Run the patterns for phone, email, ID, card, long numbers, mentions, addresses, and links.'),
    canary: z.boolean().default(true).description('Refuse text that contains a canary string.'),
    memory: z.boolean().default(true).description('Refuse text that repeats a distinctive span of the owner\'s memory.'),
    llm: z.boolean().default(true).description('Ask a model whether the text reveals private information. Text for the public audience is always asked.'),
  }).description('Which layers run, in this order.'),
  blockLinks: z.boolean().default(true).description('Refuse any link, not only one that carries a token or an account id.'),
  canaryFile: z.string().description('Canary file, one string per line. Default: <DSH_HOME>/content-guard/canaries.txt.'),
  extraCanaries: z.array(z.string()).default([]).description('Canary strings kept in the configuration, on top of the file (honeypot tokens).'),
  memoryFile: z.string().description('The owner memory file to compare against. Default: <DSH_HOME>/owner-memory/memory.jsonl.'),
  provider: z.string().description('Provider of the model layer. Set together with model; unset uses the profile\'s default model.'),
  model: z.string().description('Model id of the model layer. Set together with provider.'),
  timeoutMs: z.natural().min(1000).default(20_000).description('Deadline of one model call, in milliseconds.'),
  maxOutputTokens: z.natural().min(64).default(400).description('Output cap of one model call, in tokens.'),
  maxChars: z.natural().min(100).default(20_000).description('Longest text checked, in characters. A longer text is refused.'),
  cacheHours: z.natural().min(1).default(24).description('Hours a model verdict is reused for the same text, purpose, and audience.'),
  dir: z.string().description('Directory for canaries.txt and raw responses. Default: <DSH_HOME>/content-guard.'),
  rawRetentionDays: z.natural().min(1).default(14).description('Days the model\'s raw responses are kept on disk.'),
  screen: z.object({
    provider: z.string().description('Provider of the screening model. Set together with model; unset uses the review route.'),
    model: z.string().description('Model id of the screening model. Set together with provider.'),
    reasoningEffort: z.string().default('medium').description('Reasoning effort of a screening call, used when the model offers it.'),
    timeoutMs: z.natural().min(1000).default(60_000).description('Deadline of one screening call, in milliseconds.'),
    maxOutputTokens: z.natural().min(64).default(2000).description('Output cap of one screening call, in tokens.'),
    maxChars: z.natural().min(1000).default(400_000).description('Longest page text screened, or written text checked, in characters. A longer one is refused.'),
    writeWindowHours: z.natural().min(1).default(24).description('Hours a removed sentence is kept to check what agents write against it.'),
    writeMaxSentences: z.natural().min(1).max(500).default(100).description('Most removed sentences kept for checks of written text; the oldest go first.'),
  }).description('Screening of web page text: the sentences written to an automated reader are removed before an agent reads the page, '
    + 'and text an agent writes is refused when it carries one of them out.'),
})

/** Fail at load on configuration that cannot work. */
function assertConfig(config: Config): void {
  for (const key of ['canaryFile', 'memoryFile', 'dir'] as const) {
    const value = config[key]
    if (value !== undefined && !isAbsolute(value)) throw new Error(`content-guard: ${key} must be an absolute path`)
  }
  if ((config.provider === undefined) !== (config.model === undefined)) throw new Error('content-guard: provider and model must be set together')
  if ((config.screen.provider === undefined) !== (config.screen.model === undefined)) {
    throw new Error('content-guard: screen.provider and screen.model must be set together')
  }
}

/**
 * Mount the guard at the root.
 * @param ctx - the root context.
 * @param config - resolved configuration.
 */
export function apply(ctx: Context, config: Config): void {
  assertConfig(config)
  const dir = config.dir ?? join(resolveDshHome(), 'content-guard')
  const settings: GuardSettings = {
    layers: config.layers,
    blockLinks: config.blockLinks,
    timeoutMs: config.timeoutMs,
    maxChars: config.maxChars,
    cacheMs: config.cacheHours * 3_600_000,
    screen: {
      timeoutMs: config.screen.timeoutMs, maxChars: config.screen.maxChars,
      writeWindowMs: config.screen.writeWindowHours * 3_600_000, writeMaxSentences: config.screen.writeMaxSentences,
    },
  }
  const raw = new RawStore(dir, config.rawRetentionDays)
  const service = new GuardService({
    settings,
    canaries: new CanarySet(config.canaryFile ?? join(dir, 'canaries.txt'), config.extraCanaries),
    memory: new MemoryStore(config.memoryFile ?? defaultMemoryFile()),
    model: createLlmModel(ctx, { provider: config.provider, model: config.model, maxOutputTokens: config.maxOutputTokens }),
    screenModel: createLlmModel(ctx, {
      provider: config.screen.provider ?? config.provider,
      model: config.screen.model ?? config.model,
      maxOutputTokens: config.screen.maxOutputTokens,
      reasoningEffort: config.screen.reasoningEffort,
    }),
    raw,
    logger: ctx.logger,
  })
  /* v8 ignore next 4 -- assertConfig sets provider and model together. */
  ctx.logger.info(
    'content-guard: layers patterns=%s canary=%s memory=%s llm=%s (always for public), model %s, raw responses in %s kept %d days',
    config.layers.patterns, config.layers.canary, config.layers.memory, config.layers.llm,
    config.provider === undefined ? 'the profile default' : `${config.provider}/${config.model ?? ''}`, join(dir, 'raw'), config.rawRetentionDays,
  )
  ctx.logger.info(
    'content-guard: page screening on %s at effort %s, %d characters at most; written text checked against removed sentences for %d hours',
    config.screen.provider !== undefined && config.screen.model !== undefined ? `${config.screen.provider}/${config.screen.model}` : 'the review route',
    config.screen.reasoningEffort, config.screen.maxChars, config.screen.writeWindowHours,
  )
  /* v8 ignore next -- prune rejects only with fs errors, which are Error instances. */
  void raw.prune().catch((error: unknown) => { ctx.logger.warn('content-guard: pruning raw responses failed: %s', error instanceof Error ? error.message : String(error)) })
  // ctx.provide is itself an effect: the service goes when this plugin unloads.
  ctx.provide('contentGuard', service)
}
