/** Turn a read spec or a write spec into a registered tool: the output shape, the logging, and the failure answer. */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Courses } from '@deepseek-ai/dsh-courses'
import { renderJson, renderWrapped } from '@deepseek-ai/dsh-service-kit'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { dataBlock } from './format.ts'
import type { ReadSpec } from './read-tools.ts'
import { errorText, text } from './tool-args.ts'
import type { WriteSpec } from './write-tools.ts'
import { requestId, writeOutcome } from './write-outcome.ts'

/**
 * Register a read tool: its answer is one text block, rendered as untrusted data.
 * @param scoped - the context with the courses service.
 * @param spec - the tool.
 */
export function registerRead(scoped: Context, spec: ReadSpec): void {
  scoped.tools.register(defineTool({
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    output: {
      schema: { type: 'json' },
      // The execute below answers `{ text }` or `{ error }`; renderWrapped shows the error and wraps the text.
      render: renderWrapped(value => dataBlock((value as { text: string }).text)),
    },
    async execute(args, exec): Promise<JsonValue> {
      try {
        const answer = await spec.run(args as Record<string, unknown>, exec.signal)
        scoped.logger.info(`tool-courses: ${spec.name} answered ${answer.length} chars`)
        return { text: answer }
      } catch (error: unknown) {
        scoped.logger.warn(`tool-courses: ${spec.name} failed: ${errorText(error)}`)
        return { error: errorText(error) }
      }
    },
    presentCall: args => ({ card: 'generic', title: spec.title(args as Record<string, unknown>), kind: 'read' }),
  }))
}

/** Called with a write the courses service refused: its operation, request body and error text. */
export type RefusalSink = (operation: string, body: Record<string, unknown>, error: string) => Promise<void>

/** Checks a built write before it is sent: a problem to answer instead of sending, or undefined to send it. */
export type WriteVet = (operation: string, body: Readonly<Record<string, unknown>>, agent: Agent | undefined) => string | undefined

/** What a write tool tells, or asks, the rest of the plugin. */
export interface WriteHooks {
  /** Told of each write the courses service refused (not of arguments the tool refused itself). */
  readonly refused?: RefusalSink
  /** Checks each built write before it is sent; its problem is the answer, and nothing is sent. */
  readonly vet?: WriteVet
  /** Told of each write the courses service saved (not of a version conflict); its failure costs only a log line. */
  readonly saved?: (operation: string) => Promise<void>
}

/**
 * Register a write tool: the request carries a request id, so an identical retry gets the first outcome again.
 * @param scoped - the context with the courses service.
 * @param courses - the courses service.
 * @param spec - the tool.
 * @param hooks - what the write tells, or asks, the rest of the plugin.
 */
export function registerWrite(scoped: Context, courses: Courses, spec: WriteSpec, hooks: WriteHooks = {}): void {
  const { refused, vet, saved } = hooks
  scoped.tools.register(defineTool({
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    output: { schema: { type: 'json' }, render: renderJson },
    async execute(args, exec): Promise<JsonValue> {
      let body: Record<string, unknown> | undefined
      try {
        body = spec.build(args as Record<string, unknown>, courses.timeZone)
        const problem = vet?.(spec.operation, body, exec.agent)
        if (problem !== undefined) {
          scoped.logger.info(`tool-courses: ${spec.operation} ${String(body['id'])} not sent: ${problem}`)
          return { error: problem }
        }
        const given = text((args as Record<string, unknown>)['request_id'])
        const request = given === '' ? requestId(spec.operation, body) : given
        const outcome = writeOutcome(await courses.api.call(spec.operation, { ...body, request_id: request }, exec.signal))
        scoped.logger.info(`tool-courses: ${spec.operation} ${String(body['id'])} (${request}): ${JSON.stringify(outcome)}`)
        const conflict = typeof outcome === 'object' && outcome !== null && !Array.isArray(outcome) && outcome['conflict'] === true
        if (!conflict && saved !== undefined) {
          await saved(spec.operation).catch((cause: unknown) => {
            scoped.logger.warn(`tool-courses: could not note the saved ${spec.operation}: ${errorText(cause)}`)
          })
        }
        return outcome
      } catch (error: unknown) {
        scoped.logger.warn(`tool-courses: ${spec.operation} failed: ${errorText(error)}`)
        if (body !== undefined && refused !== undefined) {
          await refused(spec.operation, body, errorText(error)).catch((cause: unknown) => {
            scoped.logger.warn(`tool-courses: could not keep the refusal of ${spec.operation}: ${errorText(cause)}`)
          })
        }
        return { error: errorText(error) }
      }
    },
    presentCall: args => ({ card: 'generic', title: spec.title(args as Record<string, unknown>), kind: 'edit' }),
  }))
}
