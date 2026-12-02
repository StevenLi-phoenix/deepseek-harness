/**
 * The debugging tools over a fake browser: what each call forwards, the result
 * fields the model reads, the page data wrapped as untrusted, and the errors a
 * call gets back.
 */

import { Context } from '@deepseek-ai/cordis'
import { assertSupportedJsonSchema, validateJsonSchemaValue, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import { registerDebugTools, type DebugToolBrowser } from '../src/debug-tools.ts'
import type { ConsoleQuery, LogView, NetworkQuery } from '../src/page-log.ts'
import { TakeoverState } from '../src/takeover.ts'

/**
 * The run context a tool body receives. These tools read none of it; the ids are
 * minted here because the executor that normally brands them is not in the test.
 */
const EXEC: ToolRunContext = {
  callId: 'debug-tools-call' as ToolRunContext['callId'],
  rootCallId: 'debug-tools-call' as ToolRunContext['rootCallId'],
  name: 'debug-tools',
  arguments: {},
  token: Symbol('debug-tools') as ToolRunContext['token'],
  signal: new AbortController().signal,
  deferContext() {},
  concludeTurn() {},
}

const URL = 'https://shop.example.com/cart'
const VIEW: LogView = { url: URL, found: 3, shown: 3, text: '[1] [12:00:00.000] [ERROR]\nboom' }

function setup(overrides: Partial<DebugToolBrowser> = {}) {
  const calls = { consoles: [] as [ConsoleQuery, string | undefined][], networks: [] as [NetworkQuery, string | undefined][] }
  const browser: DebugToolBrowser = {
    consoleMessages: async (query, tabId) => { calls.consoles.push([query, tabId]); return VIEW },
    networkRequests: async (query, tabId) => { calls.networks.push([query, tabId]); return { ...VIEW, shown: 1 } },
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
  registerDebugTools(ctx, { browser, takeover })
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

describe('debug tool registration', () => {
  it('registers the console and network tools with output schemas the pipeline accepts', () => {
    const bench = setup()
    expect([...bench.definitions.keys()]).toEqual(['headless_browser_console', 'headless_browser_network'])
    for (const definition of bench.definitions.values()) expect(() => { assertSupportedJsonSchema(definition.output.schema) }).not.toThrow()
    const titles = [
      bench.definitions.get('headless_browser_console')?.presentCall?.({}),
      bench.definitions.get('headless_browser_console')?.presentCall?.({ onlyErrors: true }),
      bench.definitions.get('headless_browser_network')?.presentCall?.({}),
      bench.definitions.get('headless_browser_network')?.presentCall?.({ urlPattern: '/api/' }),
    ].map(card => card?.title)
    expect(titles).toEqual(['Read the console', 'Read console errors', 'Read the requests', 'Read requests to /api/'])
  })
})

describe('reading a tab\'s logs', () => {
  it('forwards the console filters and returns the messages as page data', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_console', { tab: 't2', pattern: 'boom', onlyErrors: true, limit: 0, clear: true })).toEqual({
      url: URL, found: 3, messages: { untrusted: 'https://shop.example.com', content: VIEW.text },
    })
    await bench.call('headless_browser_console', { limit: 5 })
    expect(bench.calls.consoles).toEqual([[{ limit: 100, pattern: 'boom', onlyErrors: true, clear: true }, 't2'], [{ limit: 5 }, undefined]])
  })

  it('forwards the network filters and says how many it listed when fewer than matched', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_network', { urlPattern: '/api/', clear: false, tab: 't3' })).toEqual({
      url: URL, found: 3, shown: 1, requests: { untrusted: 'https://shop.example.com', content: VIEW.text },
    })
    await bench.call('headless_browser_network', {})
    expect(bench.calls.networks).toEqual([[{ limit: 100, urlPattern: '/api/', clear: false }, 't3'], [{ limit: 100 }, undefined]])
  })

  it('refuses a limit out of range and answers the user\'s hold with an error', async () => {
    const bench = setup()
    for (const limit of [-1, 1_001]) {
      expect(await bench.call('headless_browser_console', { limit })).toEqual({ error: 'limit must be 1 to 1000' })
      expect(await bench.call('headless_browser_network', { limit })).toEqual({ error: 'limit must be 1 to 1000' })
    }
    bench.takeover.take('paying')
    expect(await bench.call('headless_browser_network', {})).toMatchObject({ error: expect.stringContaining('paying') as string })
    expect(bench.calls.networks).toEqual([])
  })
})
