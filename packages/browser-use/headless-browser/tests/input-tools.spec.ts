/**
 * The keyboard and pointer tools over a fake browser: what each call forwards,
 * the result fields the model reads, and the errors and refusals a call gets back.
 */

import { Context } from '@deepseek-ai/cordis'
import { assertSupportedJsonSchema, validateJsonSchemaValue, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import { ActionRefusedError } from '../src/guard.ts'
import { registerInputTools, type InputToolBrowser } from '../src/input-tools.ts'
import type { KeyChord } from '../src/keys.ts'
import { TakeoverState } from '../src/takeover.ts'

/**
 * The run context a tool body receives. These tools read none of it; the ids are
 * minted here because the executor that normally brands them is not in the test.
 */
const EXEC: ToolRunContext = {
  callId: 'input-tools-call' as ToolRunContext['callId'],
  rootCallId: 'input-tools-call' as ToolRunContext['rootCallId'],
  name: 'input-tools',
  arguments: {},
  token: Symbol('input-tools') as ToolRunContext['token'],
  signal: new AbortController().signal,
  deferContext() {},
  concludeTurn() {},
}

const URL = 'https://shop.example.com/cart'

interface Calls {
  readonly presses: [readonly KeyChord[], number, string | undefined, boolean | undefined][]
}

function setup(overrides: Partial<InputToolBrowser> = {}) {
  const calls: Calls = { presses: [] }
  const browser: InputToolBrowser = {
    press: async (chords, repeat, tabId, allowOrigin) => { calls.presses.push([chords, repeat, tabId, allowOrigin]); return { url: URL } },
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
  registerInputTools(ctx, { browser, takeover })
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

describe('input tool registration', () => {
  it('registers the key tool with output schemas the pipeline accepts, and removes it on dispose', () => {
    const bench = setup()
    expect([...bench.definitions.keys()]).toEqual(['headless_browser_key'])
    for (const definition of bench.definitions.values()) expect(() => { assertSupportedJsonSchema(definition.output.schema) }).not.toThrow()
    expect(bench.definitions.get('headless_browser_key')?.presentCall?.({ text: 'ctrl+a' })).toEqual({ card: 'generic', title: 'Press ctrl+a', kind: 'execute' })
  })
})

describe('headless_browser_key', () => {
  it('presses the keys it read, as Playwright names them, once unless asked to repeat', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_key', { text: 'Return  ctrl+a' })).toEqual({ pressed: 'Enter Control+a', url: URL })
    expect(await bench.call('headless_browser_key', { text: 'Down', repeat: 0, tab: 't2', allowOrigin: true })).toEqual({ pressed: 'ArrowDown', url: URL })
    expect(await bench.call('headless_browser_key', { text: 'Down', repeat: 3 })).toEqual({ pressed: 'ArrowDown', repeat: 3, url: URL })
    expect(bench.calls.presses.map(([chords, repeat, tab, allow]) => [chords.length, repeat, tab, allow])).toEqual([
      [2, 1, undefined, false], [1, 1, 't2', true], [1, 3, undefined, false],
    ])
  })

  it('answers a key it cannot read, a zoom chord, or a repeat out of range with an error and presses nothing', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_key', { text: 'Bogus' })).toMatchObject({ error: expect.stringContaining('unknown key "Bogus"') as string })
    expect(await bench.call('headless_browser_key', { text: 'cmd+=' })).toMatchObject({ error: expect.stringContaining('snapshot with a region') as string })
    for (const repeat of [-1, 101]) {
      expect(await bench.call('headless_browser_key', { text: 'Tab', repeat })).toEqual({ error: 'repeat must be 1 to 100' })
    }
    expect(bench.calls.presses).toEqual([])
  })

  it('returns the files and windows a press opened, a refusal as blocked, and the user\'s hold as an error', async () => {
    const opened = setup({
      press: async () => ({
        url: URL,
        downloads: [{ seq: 1, path: '/tmp/receipt.pdf', bytes: 3, filename: 'receipt.pdf', url: `${URL}/receipt`, savedAt: '2026-12-01T00:00:00.000Z' }],
        popups: [{ tab: 't3', opener: 't1', url: 'https://accounts.example.com/' }],
      }),
    })
    expect(await opened.call('headless_browser_key', { text: 'Enter' })).toEqual({
      pressed: 'Enter',
      url: URL,
      downloads: [{ path: '/tmp/receipt.pdf', bytes: 3, filename: { untrusted: 'https://shop.example.com', content: 'receipt.pdf' }, url: `${URL}/receipt`, savedAt: '2026-12-01T00:00:00.000Z' }],
      popups: [{ tab: 't3', opener: 't1', url: 'https://accounts.example.com/' }],
    })
    const refused = setup({
      press: async () => {
        throw new ActionRefusedError({
          rule: 'sensitive', url: URL, ref: 'focused element', name: { untrusted: 'https://shop.example.com', content: 'Pay now' },
          reason: 'the target "Pay now" matches the sensitive action "pay"', hint: 'hand the browser to the user', failing: [],
        })
      },
    })
    expect(await refused.call('headless_browser_key', { text: 'Enter' })).toMatchObject({ blocked: { rule: 'sensitive', ref: 'focused element' } })
    const held = setup()
    held.takeover.take('sign in')
    expect(await held.call('headless_browser_key', { text: 'Enter' })).toMatchObject({ error: expect.stringContaining('sign in') as string })
    expect(held.calls.presses).toEqual([])
  })
})
