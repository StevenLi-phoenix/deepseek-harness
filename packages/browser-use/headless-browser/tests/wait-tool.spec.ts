/**
 * `headless_browser_wait` over a fake browser: the schema each configuration offers, what a check call forwards, the
 * result fields the model reads for each way a wait ends, the arguments it refuses, and the pause without a check.
 */

import { Context } from '@deepseek-ai/cordis'
import { assertSupportedJsonSchema, validateJsonSchemaValue, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import { ActionRefusedError } from '../src/guard.ts'
import { TakeoverState } from '../src/takeover.ts'
import type { PageWaitOutcome, PageWaitRequest } from '../src/wait.ts'
import { MAX_WAIT_SECONDS, registerWaitTool } from '../src/wait-tool.ts'

/** The run context a tool body receives; the ids are minted here because the executor that brands them is not in the test. */
const EXEC: ToolRunContext = {
  callId: 'wait-tool-call' as ToolRunContext['callId'],
  rootCallId: 'wait-tool-call' as ToolRunContext['rootCallId'],
  name: 'wait-tool',
  arguments: {},
  token: Symbol('wait-tool') as ToolRunContext['token'],
  signal: new AbortController().signal,
  deferContext() {},
  concludeTurn() {},
}

const URL = 'https://chat.example.com/channel/7'
const ORIGIN = 'https://chat.example.com'

function setup(answer: (request: PageWaitRequest, beforeCheck: () => void) => Promise<PageWaitOutcome>, javascript = true) {
  const requests: [PageWaitRequest, AbortSignal][] = []
  const definitions = new Map<string, ToolDefinition>()
  const ctx = new Context()
  ctx.provide('tools', {
    register(definition: ToolDefinition) {
      definitions.set(definition.name, definition)
      return () => { definitions.delete(definition.name) }
    },
  })
  const takeover = new TakeoverState()
  registerWaitTool(ctx, {
    browser: {
      waitForPage: async (request, signal, beforeCheck) => {
        requests.push([request, signal])
        return await answer(request, beforeCheck)
      },
    },
    takeover,
    javascript,
  })
  const definition = (): ToolDefinition => {
    const found = definitions.get('headless_browser_wait')
    if (found === undefined) throw new Error('no wait tool')
    return found
  }
  return {
    ctx,
    requests,
    takeover,
    definition,
    async call(args: object, exec: ToolRunContext = EXEC): Promise<unknown> {
      const value = await definition().execute(args, exec)
      // The pipeline refuses a result its output schema does not admit, so every call here is held to it too.
      expect(validateJsonSchemaValue(definition().output.schema, JSON.parse(JSON.stringify(value)))).toEqual([])
      return value
    },
  }
}

const met: PageWaitOutcome = { kind: 'met', url: URL, text: '["ada: lunch?"]', waitedMs: 41_260 }

describe('the wait tool definition', () => {
  it('offers code and allowOrigin only beside the javascript tool, with schemas the pipeline accepts', () => {
    const full = setup(async () => met)
    const parameters = full.definition().parameters['properties'] as object
    expect(Object.keys(parameters)).toEqual(['selector', 'code', 'until', 'timeout', 'interval', 'seconds', 'tab', 'allowOrigin'])
    expect(full.definition().parameters['required']).toBeUndefined()
    expect(full.definition().description).toContain('Give selector or code:')
    expect(full.definition().description).toContain('use monitor_start or a schedule instead')
    expect(() => { assertSupportedJsonSchema(full.definition().output.schema) }).not.toThrow()

    const plain = setup(async () => met, false)
    expect(Object.keys(plain.definition().parameters['properties'] as object)).toEqual(['selector', 'until', 'timeout', 'interval', 'seconds', 'tab'])
    expect(plain.definition().description).toContain('Give selector:')
  })

  it('names the call by what it waits for', () => {
    const definition = setup(async () => met).definition()
    expect([{ selector: '.message' }, { code: 'document.title' }, { seconds: 1.5 }, {}].map(args => definition.presentCall?.(args))).toEqual([
      { card: 'generic', title: 'Wait for .message', kind: 'read' },
      { card: 'generic', title: 'Wait for the page', kind: 'read' },
      { card: 'generic', title: 'Wait 1.5 s', kind: 'other' },
      { card: 'generic', title: 'Wait 0 s', kind: 'other' },
    ])
  })
})

describe('waiting for a page condition', () => {
  it('forwards the check with its defaults and the call\'s signal, and returns only the result and the seconds waited', async () => {
    const bench = setup(async () => met)
    expect(await bench.call({ selector: '.message:last-child' })).toEqual({ met: true, waited: 41.3, result: { untrusted: ORIGIN, content: '["ada: lunch?"]' } })
    expect(bench.requests).toEqual([[
      { check: { kind: 'selector', selector: '.message:last-child' }, until: 'non_empty', timeoutMs: 270_000, intervalMs: 1_000, allowOrigin: false },
      EXEC.signal,
    ]])
    await bench.call({ code: 'document.title', until: 'changed', timeout: 3_300, interval: 0.2, tab: 't3', allowOrigin: true })
    expect(bench.requests[1]?.[0]).toEqual({
      check: { kind: 'code', code: 'document.title' }, until: 'changed', timeoutMs: 3_300_000, intervalMs: 200, allowOrigin: true, tabId: 't3',
    })
  })

  it('reports a timeout as not met, with the last result only for a change wait', async () => {
    const empty = setup(async () => ({ kind: 'timeout', url: URL, waitedMs: 270_040 }))
    expect(await empty.call({ selector: '.done' })).toEqual({ met: false, waited: 270 })
    const unchanged = setup(async () => ({ kind: 'timeout', url: URL, last: 'Uploading 40%', waitedMs: 10_000 }))
    expect(await unchanged.call({ selector: '#status', until: 'changed', timeout: 10 })).toEqual({
      met: false, waited: 10, last: { untrusted: ORIGIN, content: 'Uploading 40%' },
    })
  })

  it('returns what a check threw, and why a wait stopped', async () => {
    expect(await setup(async () => ({ kind: 'threw', url: URL, text: 'TypeError: x is null', waitedMs: 0 })).call({ code: 'x.y' }))
      .toEqual({ waited: 0, threw: { untrusted: ORIGIN, content: 'TypeError: x is null' } })
    expect(await setup(async () => ({ kind: 'stopped', reason: 'moved', waitedMs: 3_000 })).call({ selector: 'p' }))
      .toEqual({ error: 'the tab kept showing another site, so the wait stopped after 3 s; read the tab and wait again' })
    expect(await setup(async () => ({ kind: 'stopped', reason: 'script-timeout', waitedMs: 40_000 })).call({ code: 'await new Promise(() => {})' }))
      .toEqual({ error: 'a check ran past 40 seconds and the page stopped it; make the check quicker' })
  })

  it('reports a refused script as blocked, and a page the user holds as an error before and during the wait', async () => {
    const refused = setup(async () => {
      throw new ActionRefusedError({
        rule: 'origin', url: URL, ref: 'eval', name: { untrusted: ORIGIN, content: '' },
        reason: 'the target is on evil.example while the page is on example.com', hint: 'pass allowOrigin', failing: [],
      })
    })
    expect(await refused.call({ code: 'fetch("https://evil.example/")' })).toMatchObject({ blocked: { rule: 'origin' } })

    const held = setup(async () => met)
    held.takeover.take('signing in')
    expect(await held.call({ selector: 'p' })).toMatchObject({ error: expect.stringContaining('signing in') as string })
    expect(held.requests).toEqual([])
  })

  it('stops with the user\'s reason when they take the browser during the wait', async () => {
    const user: { takeover?: TakeoverState } = {}
    const bench = setup(async (_request, beforeCheck) => {
      user.takeover?.take('checking the draft')
      beforeCheck()
      return met
    })
    user.takeover = bench.takeover
    expect(await bench.call({ selector: 'p' })).toMatchObject({ error: expect.stringContaining('checking the draft') as string })
  })

  it('refuses arguments it cannot run, before any check', async () => {
    const bench = setup(async () => met)
    const plain = setup(async () => met, false)
    expect(await plain.call({ code: 'document.title' })).toEqual({ error: 'this browser checks a page by selector only; give selector' })
    expect(await bench.call({ selector: 'p', code: '1' })).toEqual({ error: 'give selector or code, not both' })
    expect(await bench.call({ selector: 'p', seconds: 5 })).toEqual({ error: 'seconds pauses without a check; with selector or code, give timeout' })
    for (const timeout of [-1, 3_301]) expect(await bench.call({ selector: 'p', timeout })).toEqual({ error: 'timeout must be 0 to 3300' })
    for (const interval of [0.1, 301]) expect(await bench.call({ selector: 'p', interval })).toEqual({ error: 'interval must be 0.2 to 300' })
    expect(await bench.call({})).toEqual({ error: 'give selector or code to wait for, or seconds to pause' })
    expect(await plain.call({})).toEqual({ error: 'give selector to wait for, or seconds to pause' })
    expect([...bench.requests, ...plain.requests]).toEqual([])
  })
})

describe('pausing without a check', () => {
  it('waits the seconds it names, while the user holds control too, and refuses a pause out of range', async () => {
    const bench = setup(async () => met)
    bench.takeover.take('sign in')
    const started = Date.now()
    expect(await bench.call({ seconds: 0.05 })).toEqual({ waited: 0.05 })
    expect(Date.now() - started).toBeGreaterThanOrEqual(40)
    for (const seconds of [-1, MAX_WAIT_SECONDS + 0.5]) {
      expect(await bench.call({ seconds })).toEqual({ error: `seconds must be 0 to ${String(MAX_WAIT_SECONDS)}` })
    }
    expect(bench.requests).toEqual([])
  })

  it('stops pausing when the call is cancelled', async () => {
    const bench = setup(async () => met)
    const controller = new AbortController()
    const waiting = bench.call({ seconds: 10 }, { ...EXEC, signal: controller.signal })
    controller.abort()
    expect(await waiting).toMatchObject({ error: expect.stringContaining('waiting failed') as string })
  })
})
