/**
 * The host side of the element tree over scripted frames: the bounds a request
 * must keep, how a tree joins the embedded pages and says what it left out,
 * the frames a find or a tree gets past, a ref map whose document went away,
 * the lookup click and type resolve a ref through, and one tab's walks taking
 * turns. Real documents run the walk in `ax-tree.dom.spec.ts` and
 * `elements.browser.spec.ts`.
 */

import type { ElementHandle, Frame, JSHandle, Page } from 'playwright-core'
import { describe, expect, it, vi } from 'vitest'
import {
  AxRefs, DEFAULT_TREE_CHARS, DEFAULT_TREE_DEPTH, FindMissError, StaleRefError, TreeRequestError, resolveTreeRequest,
} from '../src/ax-refs.ts'
import { createAxState, lookupRef, walkElements, type AxNode, type AxWalkInput, type AxWalkOutput } from '../src/ax-tree.ts'

const URL = 'https://jobs.example.com/apply'

/** What one scripted walk returns, before the counter is advanced by its element count. */
type Script = (input: AxWalkInput) => Partial<AxWalkOutput> | Promise<Partial<AxWalkOutput>>

/** One scripted document: its walks, its lookups, and whether it detached. */
interface FakeFrame {
  readonly url: string
  readonly box?: { readonly width: number; readonly height: number }
  detached: boolean
  /** Answers each walk; throwing makes the walk fail. */
  walk: Script
  /** Answers each lookup; throwing makes the lookup fail. */
  lookup: (ref: string) => ElementHandle<Element> | null
  /** Ref-map handles this document handed out. */
  readonly states: JSHandle[]
  /** Handles whose document went away, so a walk with one fails. */
  readonly dead: Set<JSHandle>
  readonly frame: Frame
}

function fakeFrame(url: string, walk: Script = () => ({}), box?: { width: number; height: number }): FakeFrame {
  const spec: FakeFrame = {
    url, detached: false, walk, lookup: () => null, states: [], dead: new Set(), ...box === undefined ? {} : { box },
    frame: undefined as never,
  }
  const frame = {
    url: () => spec.url,
    isDetached: () => spec.detached,
    childFrames: (): Frame[] => [],
    frameElement: async () => ({ boundingBox: async () => ({ x: 0, y: 0, ...spec.box ?? { width: 600, height: 400 } }) }),
    evaluate: async (fn: unknown, input: AxWalkInput) => {
      expect(fn).toBe(walkElements)
      if (spec.dead.has(input.state as never)) throw new Error('JSHandle@object: Execution context was destroyed')
      const out = await spec.walk(input)
      const elements = out.elements ?? (out.text === undefined || out.text === '' ? 0 : out.text.split('\n').length)
      return {
        text: '', capped: false, cut: false, total: out.text?.length ?? 0, viewport: { width: 1280, height: 800 }, nodes: [], partial: false,
        elements, next: input.next + elements, ...out,
      }
    },
    evaluateHandle: async (fn: unknown, arg?: { ref: string }) => {
      if (fn === createAxState) {
        const state = { dispose: async () => {} } as Partial<JSHandle> as JSHandle
        spec.states.push(state)
        return state
      }
      expect(fn).toBe(lookupRef)
      const element = spec.lookup(String(arg?.ref))
      return { asElement: () => element, dispose: vi.fn(async () => {}) }
    },
  }
  Object.assign(spec, { frame: frame as Partial<Frame> as Frame })
  return spec
}

/** A page whose main document is `main` and whose embedded pages are `children`. */
function fakePage(main: FakeFrame, children: FakeFrame[] = []): Page {
  Object.assign(main.frame, { childFrames: () => children.map(child => child.frame) })
  return { url: () => URL, mainFrame: () => main.frame } as Partial<Page> as Page
}

function refs() {
  const log = { debug: vi.fn(), info: vi.fn() }
  return { log, ax: new AxRefs(log) }
}

/** An element handle standing for the element a ref names. */
const ELEMENT = { id: 'element' } as Partial<ElementHandle<Element>> as ElementHandle<Element>

describe('a tree request', () => {
  it('takes the defaults for what the call left out and keeps a ref', () => {
    expect(resolveTreeRequest({})).toEqual({ filter: 'all', depth: DEFAULT_TREE_DEPTH, maxChars: DEFAULT_TREE_CHARS })
    expect(resolveTreeRequest({ filter: 'interactive', depth: 50, maxChars: 1000, ref: 'ref_2' }))
      .toEqual({ filter: 'interactive', depth: 50, maxChars: 1000, ref: 'ref_2' })
  })

  it('refuses a depth or a character budget out of bounds', () => {
    for (const depth of [0, 51, 1.5]) expect(() => resolveTreeRequest({ depth })).toThrow(new TreeRequestError('depth must be a whole number from 1 to 50'))
    for (const maxChars of [999, 50_001, 2000.5]) {
      expect(() => resolveTreeRequest({ maxChars })).toThrow(new TreeRequestError('maxChars must be a whole number from 1000 to 50000'))
    }
    expect(new TreeRequestError('x').name).toBe('TreeRequestError')
  })
})

describe('a tree of a page with embedded pages', () => {
  it('joins the page and each embedded page that lists something, and gets past one that fails', async () => {
    const main = fakeFrame(URL, () => ({ text: 'heading "Careers" [ref_1]' }))
    const empty = fakeFrame('https://ads.example.com/', () => ({ text: '' }))
    const form = fakeFrame('https://boards.example.com/form', input => ({ text: `textbox "Name" [ref_${String(input.next + 1)}]` }), { width: 600.4, height: 399.6 })
    const broken = fakeFrame('https://widgets.example.com/', () => { throw new Error('frame.evaluate: Frame was detached\n  at x') })
    const { ax, log } = refs()
    const tree = await ax.tree(fakePage(main, [empty, form, broken]), {})
    expect(tree).toEqual({
      url: URL,
      text: 'heading "Careers" [ref_1]\n\n[frame https://boards.example.com/form]\ntextbox "Name" [ref_2]',
      viewport: { width: 1280, height: 800 },
      elements: 2,
      notes: [],
      frames: [{ url: 'https://boards.example.com/form', width: 600, height: 400 }],
    })
    expect(log.debug).toHaveBeenCalledWith('headless-browser: walking an embedded page of %s failed: %s', 'https://jobs.example.com',
      'frame.evaluate: Frame was detached')
  })

  it('says what a tree left out: the cut, the element cap, and an empty page or viewport', async () => {
    const { ax } = refs()
    const long = 'x'.repeat(700)
    const own = fakeFrame(URL, () => ({ text: `${long}\n${long}`, cut: true, total: 3000 }))
    const cut = await ax.tree(fakePage(own), { maxChars: 1000 })
    expect(cut.notes).toEqual(['The tree was cut at 1000 of 3000 characters; pass ref to list one part, a smaller depth, or a larger maxChars (at most 50000).'])
    const capped = await ax.tree(fakePage(fakeFrame(URL, () => ({ text: 'list [ref_1]', capped: true }))), {})
    expect(capped.notes).toEqual(['Only the first 10000 elements were listed; pass ref to list one part, a smaller depth.'])
    expect((await ax.tree(fakePage(fakeFrame(URL)), { filter: 'interactive' })).notes)
      .toEqual(['No visible control is inside the viewport; scroll, or pass filter "all" for the whole page.'])
    expect((await ax.tree(fakePage(fakeFrame(URL)), {})).notes).toEqual(['The page lists no visible element yet; it may still be loading.'])
    const hidden = await ax.tree(fakePage(fakeFrame(URL, () => ({ text: 'heading "Jobs" [ref_1]', ariaHiddenShown: true }))), {})
    expect(hidden.notes).toEqual(['The page marks the content listed here aria-hidden though nothing covers it; it is listed as a person sees it.'])
  })

  it('cuts the joined tree at a line end, or at the budget when an embedded page address alone is longer', async () => {
    const { ax } = refs()
    const own = fakeFrame(URL, () => ({ text: 'a'.repeat(900) }))
    const frame = fakeFrame('https://boards.example.com/form', () => ({ text: 'b'.repeat(900) }))
    const joined = await ax.tree(fakePage(own, [frame]), { maxChars: 1000 })
    expect(joined.text).toBe(`${'a'.repeat(900)}\n\n[frame https://boards.example.com/form]`)
    expect(joined.notes[0]).toMatch(/^The tree was cut at 1000 of 1800 characters/u)
    const address = `https://boards.example.com/${'p'.repeat(1200)}`
    const lone = await ax.tree(fakePage(fakeFrame(URL), [fakeFrame(address, () => ({ text: 'button "Go" [ref_1]' }))]), { maxChars: 1000 })
    expect(lone.text).toBe(`[frame ${address}]`.slice(0, 1000))
  })
})

describe('a tree of the part a ref names', () => {
  it('walks each document for the ref and lists it from the one that has it', async () => {
    const main = fakeFrame(URL, () => ({ focus: 'unknown' }))
    const form = fakeFrame('https://boards.example.com/form', input => ({ text: `textbox "Name" [${String(input.focus)}]` }))
    const { ax } = refs()
    const tree = await ax.tree(fakePage(main, [form]), { ref: 'ref_7', maxChars: 1000 })
    expect(tree).toMatchObject({ text: 'textbox "Name" [ref_7]', notes: [] })
    expect(tree.frames).toBeUndefined()
  })

  it('refuses a ref whose element left its document, or that no document assigned', async () => {
    const { ax } = refs()
    const gone = fakeFrame(URL, () => ({ focus: 'gone' }))
    const later = fakeFrame('https://boards.example.com/form', () => { throw new Error('the walk stops at the document that had the ref') })
    await expect(ax.tree(fakePage(gone, [later]), { ref: 'ref_3' })).rejects.toThrow(new StaleRefError('ref_3'))
    await expect(ax.tree(fakePage(fakeFrame(URL, () => ({ focus: 'unknown' }))), { ref: 'ref_4' })).rejects.toBeInstanceOf(StaleRefError)
    expect(new StaleRefError('ref_4').name).toBe('StaleRefError')
  })

  it('names a smaller depth or a ref inside this one when the part was cut', async () => {
    const { ax } = refs()
    const tree = await ax.tree(fakePage(fakeFrame(URL, () => ({ text: 'list [ref_1]', cut: true, total: 9000 }))), { ref: 'ref_1', maxChars: 1000 })
    expect(tree.notes).toEqual(['The tree was cut at 1000 of 9000 characters; pass a smaller depth or a ref inside this one, or a larger maxChars (at most 50000).'])
  })
})

describe('the ref maps of a tab', () => {
  it('keeps one counter across documents, and starts a new map for a document whose old one went away', async () => {
    const main = fakeFrame(URL, () => ({ text: 'button "Go" [ref_x]' }))
    const page = fakePage(main)
    const { ax, log } = refs()
    const seen: number[] = []
    main.walk = (input) => {
      seen.push(input.next)
      return { text: 'button "Go" [ref_x]' }
    }
    await ax.tree(page, {})
    await ax.tree(page, {})
    expect(main.states).toHaveLength(1)
    main.dead.add(main.states[0] as JSHandle)
    await ax.tree(page, {})
    expect(main.states).toHaveLength(2)
    expect(seen).toEqual([0, 1, 2])
    expect(log.debug).toHaveBeenCalledWith('headless-browser: the ref map of %s is gone (%s); starting a new one', 'https://jobs.example.com',
      'JSHandle@object: Execution context was destroyed')
  })

  it('drops the map of an embedded page that detached, so a lookup no longer asks it', async () => {
    const main = fakeFrame(URL, () => ({ text: 'heading "Careers" [ref_1]' }))
    const form = fakeFrame('https://boards.example.com/form', () => ({ text: 'textbox "Name" [ref_2]' }))
    const children = [form]
    const page = fakePage(main, children)
    const { ax } = refs()
    await ax.tree(page, {})
    const asked: string[] = []
    form.lookup = (ref) => { asked.push(ref); return null }
    expect(await ax.resolve(page, 'ref_2')).toBeUndefined()
    expect(asked).toEqual(['ref_2'])
    form.detached = true
    children.length = 0
    await ax.tree(page, {})
    expect(await ax.resolve(page, 'ref_2')).toBeUndefined()
    expect(asked).toEqual(['ref_2'])
  })

  it('resolves a ref in the document that has it, past one that moved on, and nothing on a page never walked', async () => {
    const main = fakeFrame(URL, () => ({ text: 'heading "Careers" [ref_1]' }))
    const form = fakeFrame('https://boards.example.com/form', () => ({ text: 'textbox "Name" [ref_2]' }))
    const page = fakePage(main, [form])
    const { ax, log } = refs()
    expect(await ax.resolve(page, 'ref_2')).toBeUndefined()
    await ax.tree(page, {})
    main.lookup = () => { throw new Error('frame.evaluateHandle: Execution context was destroyed') }
    form.lookup = ref => ref === 'ref_2' ? ELEMENT : null
    expect(await ax.resolve(page, 'ref_2')).toBe(ELEMENT)
    expect(log.debug).toHaveBeenCalledWith('headless-browser: %s is not in a document of %s that moved on: %s', 'ref_2', 'https://jobs.example.com',
      'frame.evaluateHandle: Execution context was destroyed')
  })

  it('runs one tab\'s walks one at a time, and a failed walk does not hold up the next', async () => {
    const order: string[] = []
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const main = fakeFrame(URL, async () => {
      order.push('first starts')
      await gate
      order.push('first fails')
      throw new Error('first walk fails')
    })
    const page = fakePage(main)
    const { ax } = refs()
    const first = expect(ax.tree(page, {})).rejects.toThrow('first walk fails')
    await vi.waitFor(() => { expect(order).toEqual(['first starts']) })
    main.walk = () => { order.push('second'); return { text: 'button "Go" [ref_1]' } }
    const second = ax.tree(page, {})
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(order).toEqual(['first starts'])
    release()
    await first
    expect((await second).text).toBe('button "Go" [ref_1]')
    expect(order).toEqual(['first starts', 'first fails', 'second'])
  })
})

describe('a find over a page with embedded pages', () => {
  const node = (ref: string, name: string): AxNode => ({ ref, role: 'button', name, visible: true, inViewport: true, disabled: false })

  it('ranks the records of every document and gets past an embedded page that fails', async () => {
    const budgets: number[] = []
    const main = fakeFrame(URL, (input) => { budgets.push(input.budgetMs); return { nodes: [node('ref_1', 'Apply')], elements: 1 } })
    const form = fakeFrame('https://boards.example.com/form', () => ({ nodes: [node('ref_2', 'Apply now')], elements: 1, capped: true, partial: true }))
    const broken = fakeFrame('https://widgets.example.com/', () => { throw new Error('frame.evaluate: Frame was detached') })
    const { ax, log } = refs()
    const found = await ax.find(fakePage(main, [form, broken]), 'apply')
    expect(found.url).toBe(URL)
    expect(found.answer.refs).toEqual(['ref_1', 'ref_2'])
    expect(found.answer.notes).toContain('Only the first part of the page was searched, so an element further down may be missing.')
    expect(budgets[0]).toBeGreaterThan(0)
    expect(log.debug).toHaveBeenCalledWith('headless-browser: searching an embedded page of %s failed: %s', 'https://jobs.example.com',
      'frame.evaluate: Frame was detached')
    expect(log.info).toHaveBeenCalledWith('headless-browser: find on %s ranked %d elements, %d matched, in %dms', 'https://jobs.example.com', 2, 2,
      expect.any(Number))
  })

  it('reports a miss, and fails with the page itself', async () => {
    const { ax, log } = refs()
    await expect(ax.find(fakePage(fakeFrame(URL)), 'payment')).rejects.toThrow(new FindMissError('payment'))
    expect(log.info).toHaveBeenCalledWith('headless-browser: find on %s ranked %d elements, %d matched, in %dms', 'https://jobs.example.com', 0, 0,
      expect.any(Number))
    expect(new FindMissError('x').name).toBe('FindMissError')
    const down = fakeFrame(URL, () => { throw new Error('page.evaluate: Target closed') })
    await expect(ax.find(fakePage(down), 'apply')).rejects.toThrow('page.evaluate: Target closed')
  })
})
