/**
 * `headless_browser_batch` runs several browser tool calls in one call, as
 * Claude in Chrome's browser_batch does: in order, each with the input the
 * tool takes on its own, stopping at the first one that fails or is blocked,
 * so a later step never runs on a page an earlier step did not reach. Each
 * step runs through its own tool, with that tool's control check, action
 * guard, and result wrapping. Batches do not nest.
 *
 * @module @deepseek-ai/dsh-headless-browser/batch-tool
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type InferValue, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { firstLine } from './error.ts'
import { ERROR_SCHEMA, registerTool, renderJson, withoutBlankOptionals } from './tools.ts'

/** The batch tool's own name, which no step may use. */
export const BATCH_TOOL = 'headless_browser_batch'

/** Most steps one batch runs. */
export const MAX_BATCH_ACTIONS = 20

/** What the batch tool runs: the browser tools registered beside it, by name. */
export interface BatchToolDeps {
  readonly tools: ReadonlyMap<string, ToolDefinition>
}

/** One step as the call names it. */
interface BatchAction {
  readonly name: string
  readonly input: Readonly<Record<string, unknown>>
}

/** One step ready to run: its tool and the input the call gave it. */
interface PlannedStep {
  readonly tool: ToolDefinition
  readonly input: Readonly<Record<string, unknown>>
}

/** A step's result: whatever JSON its own tool returned. */
type StepValue = InferValue<{ readonly type: 'json' }>

/** One step's result as the batch reports it. */
interface StepResult {
  readonly name: string
  readonly result: StepValue
}

/**
 * Copy a step's result as plain JSON, as its own call would have carried it.
 * @param result - what the step's tool returned.
 * @returns the JSON value.
 */
function jsonOf(result: unknown): StepValue {
  return JSON.parse(JSON.stringify(result)) as StepValue
}

/**
 * Whether a step's result stops the batch: an `error` or a `blocked` refusal.
 * @param result - what the step's tool returned.
 * @returns true when the step failed.
 */
function failed(result: unknown): boolean {
  return typeof result === 'object' && result !== null && ('error' in result || 'blocked' in result)
}

/**
 * Find the tool each step names before any of them runs.
 * @param actions - the steps.
 * @param tools - the tools a step may name.
 * @returns each step's tool and input, or why the batch cannot run.
 */
function plan(actions: readonly BatchAction[], tools: ReadonlyMap<string, ToolDefinition>): PlannedStep[] | string {
  if (actions.length === 0) return 'give at least one action'
  if (actions.length > MAX_BATCH_ACTIONS) return `give at most ${String(MAX_BATCH_ACTIONS)} actions; split the rest into another batch`
  const planned: PlannedStep[] = []
  for (const [index, action] of actions.entries()) {
    if (action.name === BATCH_TOOL) return `actions[${String(index)}]: ${BATCH_TOOL} cannot be nested, so none of the actions ran`
    const tool = tools.get(action.name)
    if (tool === undefined) {
      return `actions[${String(index)}]: unknown tool "${action.name}", so none of the actions ran; a batch runs the headless_browser_* tools`
    }
    planned.push({ tool, input: action.input })
  }
  return planned
}

/**
 * Register `headless_browser_batch`.
 * @param ctx - the mounting scope's context.
 * @param deps - the browser tools a step may name.
 * @param register - optional scoped registration decorator.
 */
export function registerBatchTool(ctx: Context, deps: BatchToolDeps, register = registerTool): void {
  register(ctx, defineTool({
    name: BATCH_TOOL,
    description: `Run up to ${String(MAX_BATCH_ACTIONS)} headless_browser_* tool calls in one call, in order, each with the input that tool takes on its own; the batch stops at the first step that returns an error or is blocked, so plan steps you can predict (open, click a field, type, press Enter, snapshot). Each step keeps its own checks and its result, including page data as {untrusted, content}. Points in a step refer to the page as it was before the batch. Batches do not nest.`,
    parameters: {
      actions: {
        type: 'array',
        required: true,
        description: 'The steps, for example [{"name":"headless_browser_click","input":{"selector":"#email"}},{"name":"headless_browser_type","input":{"selector":"#email","text":"ada@example.com"}}].',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', required: true, description: 'A headless_browser_* tool, not headless_browser_batch.' },
            input: { type: 'object', additionalProperties: true, required: true, description: 'That tool\'s input, as it takes it on its own.' },
          },
        },
      },
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              results: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    name: { type: 'string', required: true },
                    result: { type: 'json', description: 'The step\'s own result.' },
                  },
                },
              },
              stoppedAt: { type: 'integer' },
              skipped: { type: 'integer' },
            },
          },
          ERROR_SCHEMA,
        ],
      },
      render: renderJson,
    },
    execute: async (args: { actions: readonly BatchAction[] }, exec) => {
      const steps = plan(args.actions, deps.tools)
      if (typeof steps === 'string') return { error: steps }
      const results: StepResult[] = []
      const stop = (index: number, name: string, result: unknown): { results: StepResult[]; stoppedAt: number; skipped: number } => {
        results.push({ name, result: jsonOf(result) })
        return { results, stoppedAt: index, skipped: steps.length - index - 1 }
      }
      for (const [index, { tool, input }] of steps.entries()) {
        if (exec.signal.aborted) return stop(index, tool.name, { error: 'the batch was cancelled before this step' })
        let result: unknown
        try {
          result = await tool.execute(withoutBlankOptionals(tool.parameters, input), exec)
        } catch (error: unknown) {
          // A step's arguments that its schema refuses fail the step the way a call of its own would.
          return stop(index, tool.name, { error: firstLine(error) })
        }
        if (failed(result)) return stop(index, tool.name, result)
        results.push({ name: tool.name, result: jsonOf(result) })
      }
      return { results }
    },
    presentCall: args => ({
      card: 'generic',
      title: `Run ${String(args.actions.length)} browser step${args.actions.length === 1 ? '' : 's'}`,
      kind: 'execute',
    }),
  }))
}
