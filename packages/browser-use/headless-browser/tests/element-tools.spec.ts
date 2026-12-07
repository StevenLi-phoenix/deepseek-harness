/**
 * The element tools over a fake browser: what each call forwards, the result
 * fields the model reads, the page text wrapped as untrusted, and the errors a
 * call gets back.
 */

import { Context } from '@deepseek-ai/cordis'
import { assertSupportedJsonSchema, validateJsonSchemaValue, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import { FindMissError, StaleRefError, TreeRequestError, type ElementTree, type ElementTreeRequest } from '../src/ax-refs.ts'
import { registerElementTools, type ElementToolBrowser } from '../src/element-tools.ts'
import { TakeoverState } from '../src/takeover.ts'

/**
 * The run context a tool body receives. These tools read none of it; the ids are
 * minted here because the executor that normally brands them is not in the test.
 */
const EXEC: ToolRunContext = {
  callId: 'element-tools-call' as ToolRunContext['callId'],
  rootCallId: 'element-tools-call' as ToolRunContext['rootCallId'],
  name: 'element-tools',
  arguments: {},
  token: Symbol('element-tools') as ToolRunContext['token'],
  signal: new AbortController().signal,
  deferContext() {},
  concludeTurn() {},
}

const URL = 'https://jobs.example.com/apply'
const ORIGIN = 'https://jobs.example.com'

const TREE: ElementTree = {
  url: URL,
  text: 'heading "Apply" [ref_1]\n textbox "Email" [ref_2]',
  viewport: { width: 1280, height: 800 },
  elements: 2,
  notes: [],
}

interface Calls {
  readonly trees: [ElementTreeRequest, string | undefined][]
  readonly finds: [string, string | undefined][]
}

function setup(overrides: Partial<ElementToolBrowser> = {}) {
  const calls: Calls = { trees: [], finds: [] }
  const browser: ElementToolBrowser = {
    elementTree: async (request, tabId) => { calls.trees.push([request, tabId]); return TREE },
    findElements: async (query, tabId) => {
      calls.finds.push([query, tabId])
      return { url: URL, answer: { text: '1 element shares words with the query:\nref_2 textbox "Email"', refs: ['ref_2'], total: 1, notes: [] } }
    },
    ...overrides,
  }
  const definitions = new Map<string, ToolDefinition>()
  const ctx = new Context()
  ctx.provide('tools', {
    register(definition: ToolDefinition) {
      definitions.set(definition.name, definition)
      return () => { definitions.delete(definition.name) }
    },
  })
  const takeover = new TakeoverState()
  registerElementTools(ctx, { browser, takeover })
  return {
    calls,
    takeover,
    definitions,
    async call(name: string, args: object): Promise<unknown> {
      const definition = definitions.get(name)
      if (definition === undefined) throw new Error(`no tool named ${name}`)
      const value = await definition.execute(args, EXEC)
      // The pipeline refuses a result its output schema does not admit, so every call here is held to it too.
      expect(validateJsonSchemaValue(definition.output.schema, JSON.parse(JSON.stringify(value)))).toEqual([])
      return value
    },
  }
}

describe('element tool registration', () => {
  it('registers read_page and find with supported schemas and read cards', () => {
    const bench = setup()
    expect([...bench.definitions.keys()]).toEqual(['headless_browser_read_page', 'headless_browser_find'])
    for (const definition of bench.definitions.values()) expect(() => { assertSupportedJsonSchema(definition.output.schema) }).not.toThrow()
    const read = bench.definitions.get('headless_browser_read_page')
    expect(read?.presentCall?.({})).toEqual({ card: 'generic', kind: 'read', title: 'Read the page elements' })
    expect(read?.presentCall?.({ ref: 'ref_4' })).toEqual({ card: 'generic', kind: 'read', title: 'Read the elements in ref_4' })
    expect(bench.definitions.get('headless_browser_find')?.presentCall?.({ query: 'Apply button' }))
      .toEqual({ card: 'generic', kind: 'read', title: 'Find Apply button' })
  })
})

describe('headless_browser_read_page', () => {
  it('forwards only the fields the call gave and wraps the tree as page text', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_read_page', {})).toEqual({
      url: URL,
      tree: { untrusted: ORIGIN, content: TREE.text },
      viewport: { width: 1280, height: 800 },
      elements: 2,
    })
    await bench.call('headless_browser_read_page', { tab: 't2', filter: 'interactive', depth: 3, ref: 'ref_1', maxChars: 2000 })
    expect(bench.calls.trees).toEqual([[{}, undefined], [{ filter: 'interactive', depth: 3, ref: 'ref_1', maxChars: 2000 }, 't2']])
  })

  it('returns the embedded pages and the notes a tree carries', async () => {
    const bench = setup({
      elementTree: async () => ({ ...TREE, frames: [{ url: 'https://boards.example.com/form', width: 600, height: 400 }], notes: ['The tree was cut.'] }),
    })
    expect(await bench.call('headless_browser_read_page', {})).toMatchObject({
      frames: [{ url: 'https://boards.example.com/form', width: 600, height: 400 }],
      notes: ['The tree was cut.'],
    })
  })

  it('reports a Turnstile check the tree cannot show, with its box', async () => {
    const bench = setup({
      elementTree: async () => ({ ...TREE, captcha: [{ provider: 'turnstile', state: 'showing', box: [26, 235, 326, 300], seconds: 3 }] }),
    })
    expect(await bench.call('headless_browser_read_page', {})).toMatchObject({
      captcha: [{ provider: 'turnstile', state: 'showing', box: [26, 235, 326, 300], seconds: 3 }],
    })
  })

  it('reports a ref that names nothing, a bound the call broke, and a page the user holds', async () => {
    const stale = setup({ elementTree: async () => { throw new StaleRefError('ref_9') } })
    expect(await stale.call('headless_browser_read_page', { ref: 'ref_9' })).toEqual({ error: new StaleRefError('ref_9').message })
    const bounds = setup({ elementTree: async () => { throw new TreeRequestError('depth must be a whole number from 1 to 50') } })
    expect(await bounds.call('headless_browser_read_page', { depth: 99 })).toEqual({ error: 'depth must be a whole number from 1 to 50' })
    const broken = setup({ elementTree: async () => { throw new Error('Target closed\n  at stack') } })
    expect(await broken.call('headless_browser_read_page', { tab: 't3' })).toEqual({ error: 'reading the elements of t3 failed: Target closed' })
    const held = setup()
    held.takeover.take('用户从接管页取得控制')
    expect(await held.call('headless_browser_read_page', {})).toMatchObject({ error: expect.stringContaining('用户') as string })
    expect(held.calls.trees).toEqual([])
  })
})

describe('headless_browser_find', () => {
  it('collapses the query, forwards it with the tab, and wraps the matches as page text', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_find', { query: '  email\n field ', tab: 't1' })).toEqual({
      url: URL,
      matches: { untrusted: ORIGIN, content: '1 element shares words with the query:\nref_2 textbox "Email"' },
      refs: ['ref_2'],
      total: 1,
    })
    expect(bench.calls.finds).toEqual([['email field', 't1']])
  })

  it('returns the notes an answer carries', async () => {
    const bench = setup({
      findElements: async () => ({ url: URL, answer: { text: 'x', refs: [], total: 30, notes: ['More elements match as well as these.'] } }),
    })
    expect(await bench.call('headless_browser_find', { query: 'row' })).toMatchObject({ total: 30, notes: ['More elements match as well as these.'] })
  })

  it('asks for words when the query is blank, and reports a miss and a page the user holds', async () => {
    const bench = setup({ findElements: async (query) => { throw new FindMissError(query) } })
    expect(await bench.call('headless_browser_find', { query: ' \n ' })).toEqual({ error: 'give a query: the words the element shows, and its kind if that helps' })
    expect(await bench.call('headless_browser_find', { query: 'payment' })).toEqual({ error: new FindMissError('payment').message })
    bench.takeover.take('用户从接管页取得控制')
    expect(await bench.call('headless_browser_find', { query: 'payment' })).toMatchObject({ error: expect.stringContaining('用户') as string })
  })
})
