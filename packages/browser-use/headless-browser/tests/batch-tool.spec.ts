/**
 * The batch tool over stand-in browser tools: steps run in order through their
 * own tools, the batch stops at the first error, refusal, or cancellation, and
 * a batch that names no tool it can run runs nothing.
 */

import { Context } from '@deepseek-ai/cordis'
import { assertSupportedJsonSchema, defineTool, validateJsonSchemaValue, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import { BATCH_TOOL, MAX_BATCH_ACTIONS, registerBatchTool } from '../src/batch-tool.ts'

/**
 * The run context a tool body receives. The ids are minted here because the
 * executor that normally brands them is not in the test.
 */
const EXEC: ToolRunContext = {
  callId: 'batch-call' as ToolRunContext['callId'],
  rootCallId: 'batch-call' as ToolRunContext['rootCallId'],
  name: 'batch',
  arguments: {},
  token: Symbol('batch') as ToolRunContext['token'],
  signal: new AbortController().signal,
  deferContext() {},
  concludeTurn() {},
}

/** Stand-in browser tools that record what each step received. */
function steps(log: string[]): Map<string, ToolDefinition> {
  const echo = defineTool({
    name: 'headless_browser_echo',
    description: 'Echo.',
    parameters: { text: { type: 'string', required: true }, tab: { type: 'string' } },
    output: { schema: { type: 'object', additionalProperties: false, properties: { said: { type: 'string', required: true } } }, render: () => [] },
    execute: async (args) => { log.push(`echo ${args.text}${args.tab === undefined ? '' : ` in ${args.tab}`}`); return { said: args.text } },
  })
  const fail = defineTool({
    name: 'headless_browser_fail',
    description: 'Fail.',
    parameters: { kind: { type: 'string', required: true } },
    output: { schema: { type: 'json' }, render: () => [] },
    execute: async (args) => {
      log.push(`fail ${args.kind}`)
      if (args.kind === 'threw') return { url: 'https://example.com/', threw: { untrusted: 'https://example.com', content: 'Error: boom' } }
      return args.kind === 'blocked' ? { blocked: { rule: 'sensitive' } } : { error: 'the click failed' }
    },
  })
  return new Map([[echo.name, echo], [fail.name, fail]])
}

function setup() {
  const log: string[] = []
  const definitions = new Map<string, ToolDefinition>()
  const ctx = new Context()
  ctx.provide('tools', {
    register(definition: ToolDefinition) {
      definitions.set(definition.name, definition)
      return () => { definitions.delete(definition.name) }
    },
  })
  registerBatchTool(ctx, { tools: steps(log) })
  const batch = definitions.get(BATCH_TOOL)
  if (batch === undefined) throw new Error('no batch tool')
  return {
    log,
    batch,
    async call(actions: readonly object[], exec: ToolRunContext = EXEC): Promise<unknown> {
      const value = await batch.execute({ actions }, exec)
      // The pipeline refuses a result its output schema does not admit, so every call here is held to it too.
      expect(validateJsonSchemaValue(batch.output.schema, JSON.parse(JSON.stringify(value)))).toEqual([])
      return value
    },
  }
}

describe('headless_browser_batch', () => {
  it('declares an output schema the pipeline accepts and names its steps on the card', () => {
    const { batch } = setup()
    expect(() => { assertSupportedJsonSchema(batch.output.schema) }).not.toThrow()
    expect(batch.presentCall?.({ actions: [{ name: 'x', input: {} }] })).toEqual({ card: 'generic', title: 'Run 1 browser step', kind: 'execute' })
    expect(batch.presentCall?.({ actions: [{ name: 'x', input: {} }, { name: 'y', input: {} }] })?.title).toBe('Run 2 browser steps')
  })

  it('runs every step in order through its own tool, blank optional strings dropped as on a call of its own', async () => {
    const bench = setup()
    expect(await bench.call([
      { name: 'headless_browser_echo', input: { text: 'one', tab: '' } },
      { name: 'headless_browser_echo', input: { text: 'two', tab: 't2' } },
    ])).toEqual({ results: [{ name: 'headless_browser_echo', result: { said: 'one' } }, { name: 'headless_browser_echo', result: { said: 'two' } }] })
    expect(bench.log).toEqual(['echo one', 'echo two in t2'])
  })

  it('stops at the first step that fails, is blocked, runs a script that throws, or has arguments its tool refuses, and says how many it skipped', async () => {
    const bench = setup()
    expect(await bench.call([
      { name: 'headless_browser_echo', input: { text: 'one' } },
      { name: 'headless_browser_fail', input: { kind: 'error' } },
      { name: 'headless_browser_echo', input: { text: 'never' } },
    ])).toEqual({
      results: [{ name: 'headless_browser_echo', result: { said: 'one' } }, { name: 'headless_browser_fail', result: { error: 'the click failed' } }],
      stoppedAt: 1,
      skipped: 1,
    })
    expect(await bench.call([{ name: 'headless_browser_fail', input: { kind: 'blocked' } }, { name: 'headless_browser_echo', input: { text: 'never' } }]))
      .toMatchObject({ results: [{ result: { blocked: { rule: 'sensitive' } } }], stoppedAt: 0, skipped: 1 })
    expect(await bench.call([{ name: 'headless_browser_fail', input: { kind: 'threw' } }, { name: 'headless_browser_echo', input: { text: 'never' } }]))
      .toMatchObject({ results: [{ result: { threw: { content: 'Error: boom' } } }], stoppedAt: 0, skipped: 1 })
    expect(await bench.call([{ name: 'headless_browser_echo', input: { words: 'x' } }])).toMatchObject({
      results: [{ name: 'headless_browser_echo', result: { error: expect.stringContaining('text') as string } }], stoppedAt: 0, skipped: 0,
    })
    expect(bench.log).toEqual(['echo one', 'fail error', 'fail blocked', 'fail threw'])
  })

  it('stops before the next step once the call is cancelled', async () => {
    const bench = setup()
    const controller = new AbortController()
    controller.abort()
    expect(await bench.call([{ name: 'headless_browser_echo', input: { text: 'one' } }], { ...EXEC, signal: controller.signal })).toEqual({
      results: [{ name: 'headless_browser_echo', result: { error: 'the batch was cancelled before this step' } }], stoppedAt: 0, skipped: 0,
    })
    expect(bench.log).toEqual([])
  })

  it('runs nothing for no steps, too many, a nested batch, or a tool it does not know', async () => {
    const bench = setup()
    expect(await bench.call([])).toEqual({ error: 'give at least one action' })
    const many = Array.from({ length: MAX_BATCH_ACTIONS + 1 }, () => ({ name: 'headless_browser_echo', input: { text: 'x' } }))
    expect(await bench.call(many)).toEqual({ error: 'give at most 20 actions; split the rest into another batch' })
    expect(await bench.call([{ name: 'headless_browser_echo', input: { text: 'x' } }, { name: BATCH_TOOL, input: { actions: [] } }]))
      .toEqual({ error: 'actions[1]: headless_browser_batch cannot be nested, so none of the actions ran' })
    expect(await bench.call([{ name: 'bash', input: {} }])).toEqual({
      error: 'actions[0]: unknown tool "bash", so none of the actions ran; a batch runs the headless_browser_* tools',
    })
    expect(bench.log).toEqual([])
  })
})
