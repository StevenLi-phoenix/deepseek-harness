/**
 * Model-facing `watch_create`, `watch_list`, and `watch_delete` tools over the
 * fork event bus and GitHub sensor, and `flow_read` and `flow_edit` over the bus's notification flow.
 * Mounting the plugin registers them in the
 * mounting scope, so a preset decides which agents may change what the
 * service monitors; watches are global to the instance, not to a Session.
 * @module @deepseek-ai/dsh-tool-watch
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { SubscriptionError } from '@deepseek-ai/dsh-event-bus'
import { type CredentialStatus, type RepoProbe, type RepoStream } from '@deepseek-ai/dsh-github-sensor'
import { REPO_STREAMS } from '@deepseek-ai/dsh-github-sensor/streams'
import { BackgroundWork, errorText, renderJson } from '@deepseek-ai/dsh-service-kit'
import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { isIntegerIn, newLimits, ownerAudit, present, sessionDefaults, warnFailure } from './common.ts'
import { registerFlowTools } from './flow.ts'
import { ID_PATTERN, MAX_COALESCE_SECONDS, MAX_PER_HOUR } from './limits.ts'
import {
  CREATE_DESCRIPTION, CREATE_OUTPUT_SCHEMA, DELETE_DESCRIPTION, DELETE_OUTPUT_SCHEMA, LIST_DESCRIPTION, LIST_OUTPUT_SCHEMA, type WatchError,
} from './schemas.ts'
import { auditLines, deletedLines, KIND_OF_STREAM, NOTIFICATION_KINDS, REPO_NAME, viewOf, type SensorSnapshot, type WatchView } from './views.ts'

export type { WatchError, WatchErrorCode } from './schemas.ts'
export type { WatchView } from './views.ts'

/** Plugin name registered with the Loader. */
export const name = 'tool-watch'

/** Host services this plugin consumes; the bus and the sensor are resolved per scope. */
export const inject = ['tools']

/** Defaults applied to watches the model creates. */
export interface Config {
  /** Absolute Workspace of Sessions that `session` watches start, unless the call names one. */
  defaultWorkspacePath: string
  /** Agent preset of those Sessions. */
  defaultAgentPreset: string
  /** Permission preset of those Sessions. */
  defaultPermissionPreset: string
  /** Seconds after the first new event during which later events join the same batch. */
  defaultCoalesceSeconds: number
  /** Batches per rolling hour of a `notify` watch. */
  defaultNotifyMaxPerHour: number
  /** Batches per rolling hour of a `session` watch. */
  defaultSessionMaxPerHour: number
  /** Events embedded in the prompt of a Session that a watch or route starts. */
  defaultMaxPromptEvents: number
  /** Characters of each event's text in that prompt. */
  defaultMaxTextChars: number
  /** Days a route's long-running Session lives before the next batch replaces it. */
  defaultRolloverDays: number
  /** Characters of the summary carried into the replacement. */
  defaultMaxSeedChars: number
  /** Changes of the notification flow that `flow_read` returns. */
  flowHistoryShown: number
  /** Event kinds without a route that `flow_read` returns. */
  flowUnroutedShown: number
}

/** Configuration schema. */
export const Config: z<Config> = z.object({
  defaultWorkspacePath: z.string().default('/Users/dsh-runtime/work'),
  defaultAgentPreset: z.string().default('unattended'),
  defaultPermissionPreset: z.string().default('danger-full-access'),
  defaultCoalesceSeconds: z.natural().max(MAX_COALESCE_SECONDS).default(60),
  defaultNotifyMaxPerHour: z.natural().min(1).max(MAX_PER_HOUR).default(12),
  defaultSessionMaxPerHour: z.natural().min(1).max(MAX_PER_HOUR).default(4),
  defaultMaxPromptEvents: z.natural().min(1).default(50),
  defaultMaxTextChars: z.natural().min(1).default(2000),
  defaultRolloverDays: z.natural().min(1).default(30),
  defaultMaxSeedChars: z.natural().min(1).default(20_000),
  flowHistoryShown: z.natural().min(1).default(20),
  flowUnroutedShown: z.natural().min(1).default(20),
})

const CREATE_KEYS = [
  'id', 'github_repo', 'streams', 'branch', 'github_notifications', 'action', 'instructions', 'workspace_path', 'coalesce_seconds', 'max_per_hour',
] as const


/** Arguments of `watch_create` after schema validation. */
interface CreateArgs {
  id: string
  github_repo?: string
  streams?: RepoStream[]
  branch?: string
  github_notifications?: boolean
  action?: 'notify' | 'session'
  instructions?: string
  workspace_path?: string
  coalesce_seconds?: number
  max_per_hour?: number
}

/** Stable error for failures not safe to expose. */
function internalError(): WatchError {
  return { code: 'internal_error', message: 'The watch operation failed.' }
}

/** Validate `watch_create` arguments beyond the types and enums the parameter schema enforces. */
function validateCreate(args: CreateArgs): WatchError | undefined {
  const unknown = Object.keys(args).filter(key => !(CREATE_KEYS as readonly string[]).includes(key))
  if (unknown.length > 0) {
    return { code: 'invalid_arguments', message: `Unknown argument(s) ${unknown.join(', ')}; watch_create accepts ${CREATE_KEYS.join(', ')}.` }
  }
  if (!ID_PATTERN.test(args.id)) {
    return { code: 'invalid_id', message: 'id must be 1-63 lowercase letters, digits, or hyphens, starting with a letter or digit.' }
  }
  if (args.github_notifications === false) {
    return { code: 'invalid_target', message: 'github_notifications must be true when given; omit it to watch a repository.' }
  }
  if ((args.github_repo === undefined) === (args.github_notifications === undefined)) {
    return { code: 'invalid_target', message: 'Give exactly one target: github_repo or github_notifications: true.' }
  }
  if (args.github_notifications === true && (args.streams !== undefined || args.branch !== undefined)) {
    return { code: 'invalid_target', message: 'streams and branch apply only to github_repo.' }
  }
  if (args.github_repo !== undefined && !REPO_NAME.test(args.github_repo)) {
    return { code: 'invalid_target', message: 'github_repo must be owner/name, for example deepseek-ai/deepseek-harness.' }
  }
  const streams = args.streams ?? ['releases']
  if (streams.length === 0) {
    return { code: 'invalid_streams', message: `streams must list at least one of ${REPO_STREAMS.join(', ')}.` }
  }
  if (args.branch !== undefined && (args.branch.trim() === '' || !streams.includes('commits'))) {
    return { code: 'invalid_streams', message: 'branch must be a non-empty branch name and applies only to the commits stream; add "commits" to streams.' }
  }
  const action = args.action ?? 'notify'
  if (action === 'session' && (args.instructions === undefined || args.instructions.trim() === '')) {
    return { code: 'invalid_action', message: 'action "session" needs instructions for the agent it starts.' }
  }
  if (action === 'notify' && (args.instructions !== undefined || args.workspace_path !== undefined)) {
    return { code: 'invalid_action', message: 'instructions and workspace_path apply only to action "session".' }
  }
  if (args.workspace_path !== undefined && !args.workspace_path.startsWith('/')) {
    return { code: 'invalid_workspace', message: 'workspace_path must be an absolute path.' }
  }
  if (args.coalesce_seconds !== undefined && !isIntegerIn(args.coalesce_seconds, 0, MAX_COALESCE_SECONDS)) {
    return { code: 'invalid_limits', message: `coalesce_seconds must be a whole number from 0 to ${MAX_COALESCE_SECONDS}.` }
  }
  if (args.max_per_hour !== undefined && !isIntegerIn(args.max_per_hour, 1, MAX_PER_HOUR)) {
    return { code: 'invalid_limits', message: `max_per_hour must be a whole number from 1 to ${MAX_PER_HOUR}.` }
  }
  return undefined
}

/** Explain why a repository cannot be watched. */
function unavailableMessage(repo: string, probe: RepoProbe & { ok: false }, credentials: CredentialStatus): string {
  const hint = credentials.token.configured
    ? ''
    : ` ${credentials.token.ref} is not configured, so private repositories are invisible and requests share the 60/hour unauthenticated limit.`
  return `${repo} cannot be read: ${probe.message}${hint}`
}

/**
 * Register the three watch tools in the mounting scope once the bus and the
 * GitHub sensor resolve there.
 * @param ctx - Context owning the `tools` registry.
 * @param config - Defaults for watches the model creates.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.inject(['eventBus', 'githubSensor'], (scoped) => { registerWatchTools(scoped, config) })
  ctx.inject(['eventBus'], (scoped) => { registerFlowTools(scoped, config) })
}

/**
 * Register `watch_create`, `watch_list`, and `watch_delete`.
 * @param ctx - Scope whose bus and sensor the tools act through.
 * @param config - Defaults for watches the model creates.
 */
function registerWatchTools(ctx: Context, config: Config): void {
  // Create and delete check one store and then change two; one call at a time keeps the check valid.
  const work = new BackgroundWork(warnFailure(ctx, 'background work'))
  const serialize = <T>(task: () => Promise<T>): Promise<T> => work.serialize(task)
  const audit = ownerAudit(ctx)

  const snapshot = async (): Promise<SensorSnapshot> => ({
    repos: ctx.githubSensor.watchedRepos(),
    credentials: await ctx.githubSensor.credentialStatus(),
    baseline: stream => ctx.githubSensor.cursor(stream)?.initialized === true,
    pollStatus: stream => ctx.githubSensor.pollStatus(stream),
  })

  type CreateResult = WatchView & { warnings: string[] } | WatchError
  const create = async (args: CreateArgs, sessionId: string | undefined, signal: AbortSignal): Promise<CreateResult> => {
    const existing = ctx.eventBus.listSubscriptions().find(subscription => subscription.id === args.id)
    if (existing !== undefined) {
      return existing.origin === 'config'
        ? { code: 'duplicate_id', message: `"${args.id}" is a watch from the deployment configuration; choose another id.` }
        : { code: 'duplicate_id', message: `A watch with id "${args.id}" already exists; watch_delete it first or choose another id.` }
    }
    const credentials = await ctx.githubSensor.credentialStatus()
    const warnings: string[] = []
    const action = args.action ?? 'notify'
    const base = {
      id: args.id,
      sources: ['github'],
      action,
      ...newLimits(config, action, args),
      ...(action === 'session' ? {
        session: {
          ...sessionDefaults(config),
          ...args.workspace_path === undefined ? {} : { workspacePath: args.workspace_path },
          // validateCreate already required non-blank instructions for a session watch.
          instructions: String(args.instructions).trim(),
        },
      } : {}),
    }
    const meta = sessionId === undefined ? {} : { createdBy: sessionId }

    if (args.github_repo === undefined) {
      await ctx.eventBus.subscribe({ ...base, kinds: NOTIFICATION_KINDS, subjects: [] }, meta)
      if (!credentials.notifications) {
        warnings.push('GitHub notification polling is turned off in the sensor configuration (notifications: false), so this watch receives nothing until the owner turns it on.')
      } else if (!credentials.notificationsToken.configured) {
        warnings.push(`${credentials.notificationsToken.ref} is not configured, so no notification events arrive until the owner sets it (a classic token with the notifications scope).`)
      }
    } else {
      const probe = await ctx.githubSensor.probe(args.github_repo, signal)
      if (!probe.ok) return { code: 'repo_unavailable', message: unavailableMessage(args.github_repo, probe, credentials) }
      const repo = probe.fullName
      const streams = [...new Set<RepoStream>(args.streams ?? ['releases'])]
      await ctx.githubSensor.watch(args.id, { repo, watch: streams, ...(args.branch === undefined ? {} : { branch: args.branch }) })
      try {
        await ctx.eventBus.subscribe({ ...base, kinds: streams.map(stream => KIND_OF_STREAM[stream]), subjects: [repo] }, meta)
      } catch (error: unknown) {
        await ctx.githubSensor.unwatch(args.id)
        if (error instanceof SubscriptionError && error.code === 'duplicate_id') return { code: 'duplicate_id', message: error.message }
        throw error
      }
      if (repo !== args.github_repo) warnings.push(`Watching ${repo}, GitHub's canonical name for ${args.github_repo}.`)
      if (!credentials.token.configured) {
        warnings.push(`${credentials.token.ref} is not configured: polling is unauthenticated, limited to 60 requests per hour for all watches together.`)
      }
    }
    ctx.logger.info(`tool-watch: created ${args.id}${sessionId === undefined ? '' : ` for Session ${sessionId}`}`)
    const subscription = ctx.eventBus.listSubscriptions().find(entry => entry.id === args.id)
    /* v8 ignore next -- subscribe() just stored it, and calls are serialized. */
    if (subscription === undefined) throw new Error(`subscription ${args.id} vanished`)
    return { ...viewOf(subscription, await snapshot()), warnings }
  }

  ctx.tools.register(defineTool({
    name: 'watch_create',
    description: CREATE_DESCRIPTION,
    parameters: {
      id: { type: 'string', required: true, description: 'Short unique id, e.g. "harness-releases": 1-63 lowercase letters, digits, or hyphens.' },
      github_repo: { type: 'string', description: 'Target: repository owner/name to watch.' },
      streams: {
        type: 'array',
        items: { type: 'string', enum: REPO_STREAMS },
        description: 'What to watch in github_repo: new releases, tags, and/or commits. Default ["releases"].',
      },
      branch: { type: 'string', description: 'Branch for the commits stream; the default branch when omitted.' },
      github_notifications: { type: 'boolean', description: 'Target: true to watch the owner\'s GitHub notification threads (issues, pull requests, mentions, reviews).' },
      action: { type: 'string', enum: ['notify', 'session'], description: 'notify (default) messages the owner; session starts an unattended agent with instructions.' },
      instructions: { type: 'string', description: 'Required for action "session": what the agent should do with the new events.' },
      workspace_path: { type: 'string', description: `Absolute working directory for action "session"; default ${config.defaultWorkspacePath}.` },
      coalesce_seconds: { type: 'number', description: `Seconds to wait after the first new event so later ones join the same batch; default ${config.defaultCoalesceSeconds}.` },
      max_per_hour: {
        type: 'number',
        description: `Most batches per rolling hour; later ones wait. Default ${config.defaultNotifyMaxPerHour} for notify, ${config.defaultSessionMaxPerHour} for session.`,
      },
    },
    output: { schema: CREATE_OUTPUT_SCHEMA, render: renderJson },
    async execute(args, exec) {
      const invalid = validateCreate(args)
      if (invalid !== undefined) return invalid
      const sessionId = exec.agent?.session.id
      let result: CreateResult
      try {
        result = await serialize(() => create(args, sessionId, exec.signal))
      } catch (error: unknown) {
        ctx.logger.warn(`tool-watch: watch_create ${args.id} failed: ${errorText(error)}`)
        return internalError()
      }
      if (!('code' in result)) audit(sessionId, args.id, `🆕 watch created: ${args.id}`, auditLines(result.target, result.action, result.instructions).join('\n'))
      return result
    },
    presentCall: args => present(args.github_repo === undefined ? 'Watch GitHub notifications' : `Watch ${args.github_repo}`, 'other', args.id),
  }))

  ctx.tools.register(defineTool({
    name: 'watch_list',
    description: LIST_DESCRIPTION,
    parameters: {},
    output: { schema: LIST_OUTPUT_SCHEMA, render: renderJson },
    async execute() {
      try {
        const state = await snapshot()
        const { credentials } = state
        return {
          watches: ctx.eventBus.listSubscriptions().map(subscription => viewOf(subscription, state)),
          credentials: {
            github_token: { name: credentials.token.ref, configured: credentials.token.configured },
            github_notifications_token: { name: credentials.notificationsToken.ref, configured: credentials.notificationsToken.configured },
            notifications_polling: credentials.notifications,
          },
        }
      } catch (error: unknown) {
        ctx.logger.warn(`tool-watch: watch_list failed: ${errorText(error)}`)
        return internalError()
      }
    },
    presentCall: () => present('List watches', 'read'),
  }))

  ctx.tools.register(defineTool({
    name: 'watch_delete',
    description: DELETE_DESCRIPTION,
    parameters: {
      id: { type: 'string', required: true, description: 'Id of the watch, as watch_list shows it.' },
    },
    output: { schema: DELETE_OUTPUT_SCHEMA, render: renderJson },
    async execute(args, exec): Promise<{ id: string; deleted: true } | WatchError> {
      if (args.id === '' || args.id.trim() !== args.id) {
        return { code: 'invalid_id', message: 'id must be non-empty without surrounding whitespace.' }
      }
      const sessionId = exec.agent?.session.id
      try {
        return await serialize(async (): Promise<{ id: string; deleted: true } | WatchError> => {
          const subscription = ctx.eventBus.listSubscriptions().find(entry => entry.id === args.id)
          const repoWatch = ctx.githubSensor.watchedRepos().find(repo => repo.origin === 'agent' && repo.ref === args.id)
          const outcome = await ctx.eventBus.unsubscribe(args.id)
          if (outcome === 'config_owned') {
            return { code: 'config_owned', message: `"${args.id}" is defined in the deployment configuration; only the owner can remove it there.` }
          }
          const unwatched = await ctx.githubSensor.unwatch(args.id)
          if (outcome === 'not_found' && !unwatched) {
            return { code: 'watch_not_found', message: `No watch has id "${args.id}"; watch_list shows the existing ones.` }
          }
          ctx.logger.info(`tool-watch: deleted ${args.id}${sessionId === undefined ? '' : ` for Session ${sessionId}`}`)
          audit(sessionId, args.id, `🗑 watch deleted: ${args.id}`, deletedLines(subscription, repoWatch).join('\n'))
          return { id: args.id, deleted: true }
        })
      } catch (error: unknown) {
        ctx.logger.warn(`tool-watch: watch_delete ${args.id} failed: ${errorText(error)}`)
        return internalError()
      }
    },
    presentCall: args => present('Delete watch', 'other', args.id),
  }))
}
