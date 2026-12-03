/**
 * What the watch tools and the flow tools share: the refusal schema, the pending card, the owner audit note, and the limits and
 * Session settings a new row starts with.
 */

import type { Context } from '@deepseek-ai/cordis'
import { errorText } from '@deepseek-ai/dsh-service-kit'
import type { GenericCallView } from '@deepseek-ai/dsh-tools'
import type { Config } from './index.ts'

/** The output schema of a refused call whose code is one of `Codes`. */
export interface ErrorSchema<Codes extends readonly string[]> {
  readonly type: 'object'
  readonly additionalProperties: false
  readonly properties: {
    readonly code: { readonly type: 'string'; readonly required: true; readonly enum: Codes }
    readonly message: { readonly type: 'string'; readonly required: true }
  }
}

/**
 * The output schema of a refused call: `{ code, message }`.
 * @param codes - the error codes the tool answers with.
 * @returns the object schema.
 */
export function errorSchema<const Codes extends readonly string[]>(codes: Codes): ErrorSchema<Codes> {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      code: { type: 'string', required: true, enum: codes },
      message: { type: 'string', required: true },
    },
  } as const
}

/**
 * The pending card of a tool call.
 * @param title - the card title.
 * @param kind - whether the call only reads.
 * @param rawInput - the call's arguments as shown on the card.
 * @returns a generic card.
 */
export function present(title: string, kind: 'read' | 'other', rawInput?: string): GenericCallView {
  return { card: 'generic', title, kind, ...rawInput === undefined ? {} : { rawInput } }
}

/**
 * Whether a number is a safe integer within the bounds.
 * @param value - the number.
 * @param min - the lowest accepted value.
 * @param max - the highest accepted value.
 * @returns true when `value` is a safe integer from `min` to `max`.
 */
export function isIntegerIn(value: number, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max
}

/**
 * A failure handler that logs and never throws.
 * @param ctx - the scope whose logger is used.
 * @param what - what failed, as the log line names it.
 * @returns the handler.
 */
export function warnFailure(ctx: Context, what: string): (error: unknown) => void {
  return (error) => { ctx.logger.warn(`tool-watch: ${what} failed: ${errorText(error)}`) }
}

/**
 * The function that tells the owner about a change made from a Session the notifier does not relay itself, such as an
 * event-started Session acting on untrusted input. It never fails the tool call.
 * @param ctx - the scope whose notifier is used.
 * @returns the function; it takes the calling Session's id, the id of the watch or route, the note's title, and its body.
 */
export function ownerAudit(ctx: Context): (sessionId: string | undefined, id: string, title: string, body: string) => void {
  return (sessionId, id, title, body) => {
    const notifier = ctx.get('ownerNotifier')
    if (notifier === undefined || (sessionId !== undefined && notifier.ownsSession?.(sessionId) === true)) return
    void Promise.resolve()
      .then(() => notifier.send({ title, body: `${body}\nSession: ${sessionId ?? 'unknown'}` }))
      .catch(warnFailure(ctx, `audit note for ${id}`))
  }
}

/** The Session settings a new `session` watch or route starts with. */
export interface SessionDefaults {
  readonly workspacePath: Config['defaultWorkspacePath']
  readonly agentPreset: Config['defaultAgentPreset']
  readonly permissionPreset: Config['defaultPermissionPreset']
  readonly maxPromptEvents: Config['defaultMaxPromptEvents']
  readonly maxTextChars: Config['defaultMaxTextChars']
}

/**
 * The Session settings of a new `session` watch or route that a call does not give.
 * @param config - the plugin's defaults.
 * @returns workspace, agent preset, permission preset, and the prompt's event and character limits.
 */
export function sessionDefaults(config: Config): SessionDefaults {
  return {
    workspacePath: config.defaultWorkspacePath,
    agentPreset: config.defaultAgentPreset,
    permissionPreset: config.defaultPermissionPreset,
    maxPromptEvents: config.defaultMaxPromptEvents,
    maxTextChars: config.defaultMaxTextChars,
  }
}

/**
 * The limits of a new watch or route.
 * @param config - the plugin's defaults.
 * @param action - what the row does with a batch.
 * @param given - the call's own `coalesce_seconds` and `max_per_hour`.
 * @returns the coalesce window and the hourly batch limit.
 */
export function newLimits(
  config: Config,
  action: 'notify' | 'session',
  given: { coalesce_seconds?: number; max_per_hour?: number },
): { coalesceMs: number; maxPerHour: number } {
  return {
    coalesceMs: (given.coalesce_seconds ?? config.defaultCoalesceSeconds) * 1000,
    maxPerHour: given.max_per_hour ?? (action === 'session' ? config.defaultSessionMaxPerHour : config.defaultNotifyMaxPerHour),
  }
}
