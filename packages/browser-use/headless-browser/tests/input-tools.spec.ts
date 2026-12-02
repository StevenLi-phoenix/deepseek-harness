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
import type { TargetRequest, ViewportPoint } from '../src/session.ts'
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
  readonly hovers: [TargetRequest, string | undefined][]
  readonly drags: [ViewportPoint, ViewportPoint, string | undefined, boolean | undefined][]
  readonly resizes: [{ readonly width: number; readonly height: number }, string | undefined][]
  readonly focuses: string[]
}

function setup(overrides: Partial<InputToolBrowser> = {}) {
  const calls: Calls = { presses: [], hovers: [], drags: [], resizes: [], focuses: [] }
  const browser: InputToolBrowser = {
    press: async (chords, repeat, tabId, allowOrigin) => { calls.presses.push([chords, repeat, tabId, allowOrigin]); return { url: URL } },
    hover: async (request, tabId) => {
      calls.hovers.push([request, tabId])
      return request.point === undefined ? { url: URL, target: { ref: request.selector ?? request.axId ?? '', index: 0, name: 'Account', score: 1 } } : { url: URL }
    },
    resize: async (size, tabId) => { calls.resizes.push([size, tabId]); return { ...size, url: URL } },
    focusTab: async (tabId, focusWindow) => {
      calls.focuses.push(tabId)
      return focusWindow ? { tab: tabId, url: URL, window: 'headless' } : { tab: tabId, url: URL }
    },
    drag: async (from, to, tabId, allowOrigin) => { calls.drags.push([from, to, tabId, allowOrigin]); return { url: URL, point: { ...from, name: 'Handle', score: 1 } } },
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
    expect([...bench.definitions.keys()]).toEqual(['headless_browser_key', 'headless_browser_hover', 'headless_browser_drag', 'headless_browser_wait', 'headless_browser_resize', 'headless_browser_focus_tab'])
    for (const definition of bench.definitions.values()) expect(() => { assertSupportedJsonSchema(definition.output.schema) }).not.toThrow()
    expect(bench.definitions.get('headless_browser_key')?.presentCall?.({ text: 'ctrl+a' })).toEqual({ card: 'generic', title: 'Press ctrl+a', kind: 'execute' })
    const hover = bench.definitions.get('headless_browser_hover')
    expect([{ selector: '#menu' }, { axId: 'ref_3' }, { x: 10, y: 20 }, { x: 10 }, {}].map(args => hover?.presentCall?.(args))).toEqual([
      'Hover over #menu', 'Hover over ref_3', 'Hover over (10, 20)', 'Hover over (10, 0)', 'Hover over a point',
    ].map(title => ({ card: 'generic', title, kind: 'execute' })))
    expect(bench.definitions.get('headless_browser_drag')?.presentCall?.({ x: 1, y: 2, toX: 3, toY: 4 })).toEqual({ card: 'generic', title: 'Drag (1, 2) to (3, 4)', kind: 'execute' })
    expect(bench.definitions.get('headless_browser_wait')?.presentCall?.({ seconds: 1.5 })).toEqual({ card: 'generic', title: 'Wait 1.5 s', kind: 'other' })
    const resize = bench.definitions.get('headless_browser_resize')
    expect(resize?.presentCall?.({ width: 390, height: 844 })).toEqual({ card: 'generic', title: 'Resize to 390x844', kind: 'execute' })
    expect(bench.definitions.get('headless_browser_focus_tab')?.presentCall?.({ tab: 't2' })).toEqual({ card: 'generic', title: 'Bring t2 to the front', kind: 'execute' })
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

describe('headless_browser_hover', () => {
  it('hovers over the one target it names and reports what it reached', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_hover', { selector: '#account', tab: 't2' })).toEqual({ hovered: '#account', url: URL })
    expect(await bench.call('headless_browser_hover', { x: 40, y: 12 })).toEqual({ hovered: 'point (40, 12)', url: URL })
    expect(bench.calls.hovers).toEqual([[{ selector: '#account' }, 't2'], [{ point: { x: 40, y: 12 } }, undefined]])
    const chose = setup({ hover: async () => ({ url: URL, target: { ref: '.menu', index: 1, name: 'Account', score: 1, runnerUpScore: 0 } }) })
    expect(await chose.call('headless_browser_hover', { selector: '.menu' })).toEqual({
      hovered: '.menu', url: URL, target: { index: 1, name: { untrusted: 'https://shop.example.com', content: 'Account' }, score: 1, runnerUpScore: 0 },
    })
  })

  it('answers a call without one target with an error, a hidden target as blocked, and the user\'s hold as an error', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_hover', {})).toEqual({ error: 'give a target: selector, axId, or x with y' })
    expect(bench.calls.hovers).toEqual([])
    const hidden = setup({
      hover: async () => {
        throw new ActionRefusedError({
          rule: 'visibility', url: URL, ref: '.menu', name: { untrusted: 'https://shop.example.com', content: 'Account' },
          reason: 'the element scored 0.00', hint: 'read the page', failing: ['display'],
        })
      },
    })
    expect(await hidden.call('headless_browser_hover', { selector: '.menu' })).toMatchObject({ blocked: { rule: 'visibility', ref: '.menu' } })
    const held = setup()
    held.takeover.take('sign in')
    expect(await held.call('headless_browser_hover', { selector: '.menu' })).toMatchObject({ error: expect.stringContaining('sign in') as string })
  })
})

describe('headless_browser_drag', () => {
  it('drags between the two points it names and notes a start point that hit nothing', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_drag', { x: 10, y: 20, toX: 300, toY: 20, tab: 't2', allowOrigin: true })).toEqual({ dragged: '(10, 20) to (300, 20)', url: URL })
    expect(bench.calls.drags).toEqual([[{ x: 10, y: 20 }, { x: 300, y: 20 }, 't2', true]])
    const blank = setup({ drag: async () => ({ url: URL, point: { x: 0, y: 0, name: '', note: 'the point hit no element; the click reaches the page itself' } }) })
    expect(await blank.call('headless_browser_drag', { x: 0, y: 0, toX: 5, toY: 5 })).toEqual({
      dragged: '(0, 0) to (5, 5)', url: URL, note: 'the point hit no element; the click reaches the page itself',
    })
  })

  it('refuses a negative coordinate before the mouse moves, and reports a refused point as blocked', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_drag', { x: 10, y: 20, toX: -1, toY: 20 })).toEqual({ error: 'x, y, toX, and toY must not be negative' })
    expect(bench.calls.drags).toEqual([])
    const refused = setup({
      drag: async () => {
        throw new ActionRefusedError({
          rule: 'sensitive', url: URL, ref: 'point (300, 20)', name: { untrusted: 'https://shop.example.com', content: 'Delete' },
          reason: 'the element under the point "Delete" matches the sensitive action "delete"', hint: 'hand the browser to the user', failing: [],
        })
      },
    })
    expect(await refused.call('headless_browser_drag', { x: 10, y: 20, toX: 300, toY: 20 })).toMatchObject({ blocked: { rule: 'sensitive' } })
  })
})

describe('headless_browser_wait', () => {
  it('waits the seconds it names, while the user holds control too, and refuses a wait out of range', async () => {
    const bench = setup()
    bench.takeover.take('sign in')
    const started = Date.now()
    expect(await bench.call('headless_browser_wait', { seconds: 0.05 })).toEqual({ waited: 0.05 })
    expect(Date.now() - started).toBeGreaterThanOrEqual(40)
    for (const seconds of [-1, 10.5]) {
      expect(await bench.call('headless_browser_wait', { seconds })).toEqual({ error: 'seconds must be 0 to 10' })
    }
  })

  it('stops waiting when the call is cancelled', async () => {
    const bench = setup()
    const definition = bench.definitions.get('headless_browser_wait')
    if (definition === undefined) throw new Error('no wait tool')
    const controller = new AbortController()
    const waiting = definition.execute({ seconds: 10 }, { ...EXEC, signal: controller.signal })
    controller.abort()
    expect(await waiting).toMatchObject({ error: expect.stringContaining('waiting failed') as string })
  })
})

describe('headless_browser_resize', () => {
  it('sets the size it names, refuses one out of range, and answers the user\'s hold with an error', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_resize', { width: 390, height: 844, tab: 't2' })).toEqual({ width: 390, height: 844, url: URL })
    expect(bench.calls.resizes).toEqual([[{ width: 390, height: 844 }, 't2']])
    for (const [width, height] of [[319, 800], [3841, 800], [800, 239], [800, 2161]]) {
      const size = { width, height }
      expect(await bench.call('headless_browser_resize', size)).toEqual({ error: 'width must be 320 to 3840 and height 240 to 2160' })
    }
    bench.takeover.take('sign in')
    const held = await bench.call('headless_browser_resize', { width: 390, height: 844 })
    expect(held).toMatchObject({ error: expect.stringContaining('sign in') as string })
    expect(bench.calls.resizes).toHaveLength(1)
  })
})

describe('headless_browser_focus_tab', () => {
  it('brings the tab it names to the front, and answers the user\'s hold with an error', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_focus_tab', { tab: 't2' })).toEqual({ tab: 't2', url: URL })
    expect(await bench.call('headless_browser_focus_tab', { tab: 't2', focusWindow: true })).toEqual({ tab: 't2', url: URL, window: 'headless' })
    bench.takeover.take('reviewing the cart')
    expect(await bench.call('headless_browser_focus_tab', { tab: 't1' })).toMatchObject({ error: expect.stringContaining('reviewing the cart') as string })
    expect(bench.calls.focuses).toEqual(['t2', 't2'])
  })
})
