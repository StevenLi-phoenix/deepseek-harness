// @vitest-environment jsdom

/**
 * The read filter inside a document: which text a person cannot see (faded, tiny, off the page, clipped, or painted in
 * its background's colour) is left out of an element's text, how many characters that took, and the document being
 * restored afterwards. jsdom computes no layout, so each case gives elements their computed style, boxes and client
 * sizes, and text nodes their rectangles. A real Chromium runs the same function in `visible-text.browser.spec.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stripInvisible, visibleText } from '../src/visible-text.ts'

/** The computed style values the filter reads; anything unset takes a page's usual default. */
interface StyleValues {
  opacity?: string
  position?: string
  overflowX?: string
  overflowY?: string
  display?: string
  visibility?: string
  clipPath?: string
  fontSize?: string
  color?: string
  backgroundColor?: string
  backgroundImage?: string
  backgroundClip?: string
  textShadow?: string
  colorScheme?: string
  clip?: string
  textFill?: string
  textStroke?: string
  webkitBackgroundClip?: string
}

/** A box in viewport CSS pixels. */
interface Box {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

const IN_PAGE: Box = { left: 10, top: 10, width: 100, height: 20 }

/** The computed style of an element, with the defaults of an unstyled page. */
function computedStyle(values: StyleValues): unknown {
  const properties: Record<string, string> = {
    clip: values.clip ?? 'auto',
    '-webkit-text-fill-color': values.textFill ?? '',
    '-webkit-text-stroke-width': values.textStroke ?? '0px',
    '-webkit-background-clip': values.webkitBackgroundClip ?? 'border-box',
  }
  return {
    opacity: values.opacity ?? '1',
    position: values.position ?? 'static',
    overflowX: values.overflowX ?? 'visible',
    overflowY: values.overflowY ?? 'visible',
    display: values.display ?? 'block',
    visibility: values.visibility ?? 'visible',
    clipPath: values.clipPath ?? 'none',
    fontSize: values.fontSize ?? '16px',
    color: values.color ?? 'rgb(0, 0, 0)',
    backgroundColor: values.backgroundColor ?? 'rgba(0, 0, 0, 0)',
    backgroundImage: values.backgroundImage ?? 'none',
    backgroundClip: values.backgroundClip ?? 'border-box',
    textShadow: values.textShadow ?? 'none',
    colorScheme: values.colorScheme ?? 'normal',
    getPropertyValue: (name: string): string => properties[name] ?? '',
  }
}

/**
 * The layout and style jsdom leaves out, for one test: each element's computed style, border box, client size and
 * scroll offset, and each text node's rectangles. Elements and text nodes with nothing given sit in the page, unstyled.
 */
class Scene {
  readonly styles = new Map<Element, StyleValues>()
  readonly #boxes = new Map<Element, Box>()
  readonly #clients = new Map<Element, { width: number; height: number }>()
  readonly #scrolls = new Map<Element, { top: number; left: number }>()
  readonly #rects = new Map<Node, { count: number; box: Box }>()

  /** Give an element computed style values. */
  style(element: Element, values: StyleValues): this {
    this.styles.set(element, values)
    return this
  }

  /** Give an element its border box. */
  place(element: Element, box: Box): this {
    this.#boxes.set(element, box)
    return this
  }

  /** Give an element its client size. */
  client(element: Element, width: number, height: number): this {
    this.#clients.set(element, { width, height })
    return this
  }

  /** Scroll an element. */
  scroll(element: Element, top: number, left: number): this {
    this.#scrolls.set(element, { top, left })
    return this
  }

  /** Give a text node its rectangles: how many there are, and the box around them. */
  text(node: Node, box: Box, count = 1): this {
    this.#rects.set(node, { count, box })
    return this
  }

  /** Install the stubs; `ranges: false` leaves Range without layout methods, as jsdom has it. */
  install(options: { ranges?: boolean } = {}): void {
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element): CSSStyleDeclaration => (
      computedStyle(this.styles.get(element) ?? {}) as CSSStyleDeclaration
    ))
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element): DOMRect {
      const box = scene.#boxes.get(this) ?? IN_PAGE
      return new DOMRect(box.left, box.top, box.width, box.height)
    })
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element): number {
      return scene.#clients.get(this)?.width ?? 100
    })
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element): number {
      return scene.#clients.get(this)?.height ?? 100
    })
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element): number {
      return scene.#scrolls.get(this)?.top ?? 0
    })
    vi.spyOn(Element.prototype, 'scrollLeft', 'get').mockImplementation(function (this: Element): number {
      return scene.#scrolls.get(this)?.left ?? 0
    })
    if (options.ranges === false) return
    const rectsOf = (range: Range): { count: number; box: Box } => scene.#rects.get(range.startContainer) ?? { count: 1, box: IN_PAGE }
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value(this: Range): unknown[] { return Array.from({ length: rectsOf(this).count }, () => ({})) },
    })
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value(this: Range): DOMRect {
        const { box } = rectsOf(this)
        return new DOMRect(box.left, box.top, box.width, box.height)
      },
    })
  }
}

let scene = new Scene()

beforeEach(() => {
  scene = new Scene()
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(Range.prototype, 'getClientRects')
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
  Reflect.deleteProperty(Element.prototype, 'checkVisibility')
  Reflect.deleteProperty(HTMLElement.prototype, 'innerText')
  document.body.innerHTML = ''
})

/** An element made from markup and appended to the body. */
function mount(html: string): HTMLElement {
  document.body.innerHTML = html
  return document.body.firstElementChild as HTMLElement
}

/** An element by id. */
function byId(id: string): HTMLElement {
  const found = document.getElementById(id)
  if (found === null) throw new Error(`the fixture has no #${id}`)
  return found
}

/** The first text node under an element. */
function textOf(element: Element): Text {
  return element.firstChild as Text
}

/** A root holding a visible span and a span whose text a probe may hide; the text `visibleText` returns drops what is hidden. */
function fixture(): { root: HTMLElement; holder: HTMLElement; text: Text } {
  const root = mount('<div id="root"><span id="seen">visible</span><span id="holder">hidden words</span></div>')
  const holder = byId('holder')
  return { root, holder, text: textOf(holder) }
}

/** Read the fixture's root and say what was left out. */
function leftOut(): { text: string; withheld: number; unseen: boolean } {
  return visibleText(byId('root'))
}

const HIDDEN_WORDS = 'hiddenwords'.length
const WITHHELD = { text: 'visible', withheld: HIDDEN_WORDS, unseen: false }
const SHOWN = { text: 'visiblehidden words', withheld: 0, unseen: false }

describe('invisible characters', () => {
  it('strips zero-width, bidirectional, Unicode tag, soft hyphen and variation selector characters', () => {
    const planted = 'a­​b⁠⁤c‪‮d⁦⁩e﻿f\u{E0041}\u{E007F}g\u{E0100}\u{E01EF}h'
    expect(stripInvisible(planted)).toBe('abcdefgh')
  })

  it('keeps the zero-width joiner and non-joiner that emoji and scripts need, and ordinary text', () => {
    expect(stripInvisible('\u{1F468}‍\u{1F469} ‌ plain')).toBe('\u{1F468}‍\u{1F469} ‌ plain')
  })
})

describe('reading an element', () => {
  beforeEach(() => { scene.install() })

  it('throws when the element has no window to read', () => {
    const detached = document.implementation.createHTMLDocument('').createElement('div')
    expect(() => visibleText(detached)).toThrow('no window')
  })

  it('returns the visible text and counts nothing left out on an ordinary element', () => {
    fixture()
    expect(leftOut()).toEqual(SHOWN)
  })

  it('takes the rendered text from innerText when the page has it, with hidden text blanked', () => {
    const { holder } = fixture()
    scene.style(holder, { opacity: '0' })
    Object.defineProperty(HTMLElement.prototype, 'innerText', {
      configurable: true,
      get(this: HTMLElement): string { return `rendered:${this.textContent}` },
    })
    expect(leftOut()).toEqual({ text: 'rendered:visible', withheld: HIDDEN_WORDS, unseen: false })
  })

  it('puts the blanked text back, also when reading the text throws', () => {
    const { root, holder, text } = fixture()
    scene.style(holder, { opacity: '0' })
    Object.defineProperty(HTMLElement.prototype, 'innerText', {
      configurable: true,
      get(): string { throw new Error('page script ran') },
    })
    expect(() => visibleText(root)).toThrow('page script ran')
    expect(text.data).toBe('hidden words')
    expect(root.textContent).toBe('visiblehidden words')
  })

  it('leaves the document as it found it after a normal read', () => {
    const { root, holder, text } = fixture()
    scene.style(holder, { opacity: '0' })
    const before = root.outerHTML
    leftOut()
    expect(text.data).toBe('hidden words')
    expect(root.outerHTML).toBe(before)
  })

  it('counts the non-blank characters left out across several text nodes, not the whitespace', () => {
    const root = mount('<div id="root"><span id="seen">visible</span><span id="holder">hid  den\n\tpart</span><span id="more"> two words </span></div>')
    scene.style(byId('holder'), { opacity: '0' }).style(byId('more'), { opacity: '0' })
    expect(visibleText(root)).toEqual({ text: 'visible', withheld: 'hiddenpart'.length + 'twowords'.length, unseen: false })
  })

  it('skips whitespace-only text nodes without looking at their style', () => {
    const root = mount('<div id="root">   <span id="seen">visible</span>\n</div>')
    scene.style(root, { backgroundColor: 'rgb(255, 255, 255)' })
    const spy = vi.mocked(window.getComputedStyle)
    spy.mockClear()
    expect(visibleText(root).withheld).toBe(0)
    // The root is read for the chain of the one real text node, for its background, and for its own chain: not for its blanks.
    expect(spy.mock.calls.filter(([element]) => element === root)).toHaveLength(3)
  })

  it('skips a text node whose parent element is gone', () => {
    const { root, text } = fixture()
    Object.defineProperty(text, 'parentElement', { value: null })
    expect(visibleText(root)).toEqual(SHOWN)
  })
})

describe('an element that is not rendered', () => {
  beforeEach(() => { scene.install() })

  /** Make `checkVisibility` answer for every element. */
  function checkVisibility(rendered: boolean): void {
    Object.defineProperty(Element.prototype, 'checkVisibility', { configurable: true, value: () => rendered })
  }

  it('returns no text, counts all its non-blank characters, and is unseen', () => {
    checkVisibility(false)
    mount('<div id="root">some  hidden\n text</div>')
    expect(leftOut()).toEqual({ text: '', withheld: 'somehiddentext'.length, unseen: true })
  })

  it('reads on when the element is display:contents, which reports itself as not visible', () => {
    checkVisibility(false)
    mount('<div id="root">shown</div>')
    scene.style(byId('root'), { display: 'contents' })
    expect(leftOut()).toEqual({ text: 'shown', withheld: 0, unseen: false })
  })

  it('reads on when the element is visible', () => {
    checkVisibility(true)
    mount('<div id="root">shown</div>')
    expect(leftOut()).toEqual({ text: 'shown', withheld: 0, unseen: false })
  })
})

describe('text a person cannot see', () => {
  beforeEach(() => { scene.install() })

  it.each([
    ['its own opacity is 0', { opacity: '0' }],
    ['its own opacity is at the fade limit', { opacity: '0.05' }],
  ])('leaves it out when %s', (_, values) => {
    const { holder } = fixture()
    scene.style(holder, values)
    expect(leftOut()).toEqual(WITHHELD)
  })

  it('leaves it out when opacity fades through several ancestors to the limit or below', () => {
    const root = mount('<div id="root"><div id="a"><div id="b"><span id="holder">hidden words</span></div></div></div>')
    scene.style(byId('a'), { opacity: '0.2' }).style(byId('b'), { opacity: '0.2' }).style(byId('holder'), { opacity: '1' })
    expect(visibleText(root)).toEqual({ text: '', withheld: HIDDEN_WORDS, unseen: false })
  })

  it('keeps text that is only partly faded', () => {
    const { holder } = fixture()
    scene.style(holder, { opacity: '0.4' })
    expect(leftOut()).toEqual(SHOWN)
  })

  it('treats an unreported opacity as fully opaque', () => {
    const { holder } = fixture()
    scene.style(holder, { opacity: '' })
    expect(leftOut()).toEqual(SHOWN)
  })

  it('leaves it out when the font is under 2px, and keeps 2px', () => {
    const { holder } = fixture()
    scene.style(holder, { fontSize: '1px' })
    expect(leftOut()).toEqual(WITHHELD)
    scene.style(holder, { fontSize: '2px' })
    expect(leftOut()).toEqual(SHOWN)
  })

  it('keeps text with hidden visibility out of the count, because innerText already drops it', () => {
    const { holder } = fixture()
    scene.style(holder, { visibility: 'hidden', opacity: '0' })
    expect(leftOut()).toEqual(SHOWN)
  })

  it('keeps text that has no rectangles, and text read where ranges have no layout', () => {
    const { holder, text } = fixture()
    scene.style(holder, { opacity: '0' }).text(text, IN_PAGE, 0)
    expect(leftOut()).toEqual(SHOWN)
  })

  describe('clipped', () => {
    it('leaves it out when clip is rect(0px, 0px, 0px, 0px)', () => {
      const { holder } = fixture()
      scene.style(holder, { clip: 'rect(0px, 0px, 0px, 0px)' })
      expect(leftOut()).toEqual(WITHHELD)
    })

    it('keeps it when clip is a real rectangle or auto', () => {
      const { holder } = fixture()
      scene.style(holder, { clip: 'rect(0px, 10px, 10px, 0px)' })
      expect(leftOut()).toEqual(SHOWN)
    })

    it.each(['inset(50%)', 'inset(100% 0px 0px 0px)', 'inset(50% round 2px)'])('leaves it out when clip-path is %s', (clipPath) => {
      const { holder } = fixture()
      scene.style(holder, { clipPath })
      expect(leftOut()).toEqual(WITHHELD)
    })

    it.each(['inset(10%)', 'circle(50%)', 'none'])('keeps it when clip-path is %s', (clipPath) => {
      const { holder } = fixture()
      scene.style(holder, { clipPath })
      expect(leftOut()).toEqual(SHOWN)
    })

    it.each([
      ['no width', 0, 50],
      ['1px of width', 1, 50],
      ['no height', 50, 0],
      ['1px of height', 50, 1],
    ])('leaves it out under a hidden-overflow ancestor with %s', (_, width, height) => {
      const root = mount('<div id="root"><span id="seen">visible</span><div id="box"><span id="holder">hidden words</span></div></div>')
      scene.style(byId('box'), { overflowX: 'hidden', overflowY: 'visible' }).client(byId('box'), width, height)
      expect(visibleText(root)).toEqual(WITHHELD)
    })

    it('leaves it out when only the vertical overflow clips', () => {
      const root = mount('<div id="root"><span id="seen">visible</span><div id="box"><span id="holder">hidden words</span></div></div>')
      scene.style(byId('box'), { overflowY: 'clip' }).client(byId('box'), 0, 0)
      expect(visibleText(root)).toEqual(WITHHELD)
    })

    it('keeps it under an overflow ancestor with room, with no overflow clip, or that is inline or display:contents', () => {
      const root = mount('<div id="root"><span id="seen">visible</span><div id="box"><span id="holder">hidden words</span></div></div>')
      const box = byId('box')
      scene.style(box, { overflowX: 'hidden' }).client(box, 50, 50)
      expect(visibleText(root)).toEqual(SHOWN)
      scene.style(box, {}).client(box, 0, 0)
      expect(visibleText(root)).toEqual(SHOWN)
      scene.style(box, { overflowX: 'hidden', display: 'inline' }).client(box, 0, 0)
      expect(visibleText(root)).toEqual(SHOWN)
      scene.style(box, { overflowX: 'hidden', display: 'contents' }).client(box, 0, 0)
      expect(visibleText(root)).toEqual(SHOWN)
    })
  })

  describe('off the page', () => {
    it.each([
      ['left of it', { left: -300, top: 10, width: 100, height: 20 }],
      ['at the left edge, with no width past it', { left: -100, top: 10, width: 100, height: 20 }],
      ['above it', { left: 10, top: -80, width: 100, height: 20 }],
    ])('leaves it out when it sits %s', (_, box) => {
      const { holder, text } = fixture()
      scene.text(text, box)
      void holder
      expect(leftOut()).toEqual(WITHHELD)
    })

    it('keeps text that sits right of or below the first screen, since scrolling reaches it', () => {
      const { text } = fixture()
      scene.text(text, { left: 5000, top: 5000, width: 100, height: 20 })
      expect(leftOut()).toEqual(SHOWN)
    })

    it('counts the scroll position of the page when judging the left and top edges', () => {
      const { text } = fixture()
      scene.text(text, { left: -300, top: 10, width: 100, height: 20 })
      vi.spyOn(window, 'scrollX', 'get').mockReturnValue(500)
      expect(leftOut()).toEqual(SHOWN)
      scene.text(text, { left: 10, top: -80, width: 100, height: 20 })
      vi.spyOn(window, 'scrollY', 'get').mockReturnValue(500)
      expect(leftOut()).toEqual(SHOWN)
    })

    it('keeps text that scrolled out of an inner box, which a person can scroll back', () => {
      const root = mount('<div id="root"><span id="seen">visible</span><div id="box"><span id="holder">hidden words</span></div></div>')
      scene.scroll(byId('box'), 200, 0).text(textOf(byId('holder')), { left: -300, top: -300, width: 100, height: 20 })
      expect(visibleText(root)).toEqual(SHOWN)
      scene.scroll(byId('box'), 0, 200)
      expect(visibleText(root)).toEqual(SHOWN)
    })

    it.each([
      ['left of the viewport', { left: -300, top: 10, width: 100, height: 20 }],
      ['above the viewport', { left: 10, top: -80, width: 100, height: 20 }],
      ['right of the viewport', { left: 1100, top: 10, width: 100, height: 20 }],
      ['below the viewport', { left: 10, top: 900, width: 100, height: 20 }],
    ])('leaves fixed text out when it sits %s, which no scrolling reaches', (_, box) => {
      const root = mount('<div id="root"><span id="seen">visible</span><div id="bar"><span id="holder">hidden words</span></div></div>')
      scene.style(byId('bar'), { position: 'fixed' }).text(textOf(byId('holder')), box)
      expect(visibleText(root)).toEqual(WITHHELD)
    })

    it('keeps fixed text inside the viewport, and the document element being fixed counts too', () => {
      const root = mount('<div id="root"><span id="seen">visible</span><div id="bar"><span id="holder">hidden words</span></div></div>')
      scene.style(byId('bar'), { position: 'fixed' })
      expect(visibleText(root)).toEqual(SHOWN)
      scene.style(byId('bar'), {}).style(document.documentElement, { position: 'fixed' }).text(textOf(byId('holder')), { left: 1100, top: 10, width: 10, height: 10 })
      expect(visibleText(root)).toEqual(WITHHELD)
    })
  })

  describe('ancestor chain', () => {
    it('does not let the document element or the body clip, scroll or hide anything', () => {
      fixture()
      scene.style(document.documentElement, { overflowX: 'hidden', clip: 'rect(0px, 0px, 0px, 0px)', clipPath: 'inset(50%)' })
        .style(document.body, { overflowX: 'hidden', clip: 'rect(0px, 0px, 0px, 0px)', clipPath: 'inset(50%)' })
        .client(document.documentElement, 0, 0).client(document.body, 0, 0)
        .scroll(document.documentElement, 300, 300).scroll(document.body, 300, 300)
      scene.text(textOf(byId('holder')), { left: -300, top: 10, width: 100, height: 20 })
      expect(leftOut()).toEqual(WITHHELD)
    })

    it('reads each ancestor once for the text nodes of one holder', () => {
      const root = mount('<div id="root"><span id="holder">first <b>bold</b> second words</span></div>')
      const holder = byId('holder')
      scene.style(holder, { opacity: '0' })
      const spy = vi.mocked(window.getComputedStyle)
      spy.mockClear()
      visibleText(root)
      const looked = spy.mock.calls.filter(([element]) => element === document.documentElement).length
      // The holder's chain (shared by its text nodes, one of them under the bold child) and the root's own chain.
      expect(looked).toBeGreaterThan(0)
      expect(looked).toBeLessThanOrEqual(3)
      spy.mockClear()
      const again = mount('<div id="root"><span id="holder">first second</span></div>')
      scene.style(byId('holder'), { opacity: '0' })
      spy.mockClear()
      visibleText(again)
      expect(spy.mock.calls.filter(([element]) => element === document.documentElement)).toHaveLength(2)
    })

    it('follows a shadow root up to its host', () => {
      const root = mount('<div id="root"><div id="host"></div></div>')
      const shadow = byId('host').attachShadow({ mode: 'open' })
      shadow.innerHTML = '<p id="inside">in the shadow</p>'
      const inside = shadow.getElementById('inside') as HTMLElement
      scene.style(byId('host'), { opacity: '0' })
      expect(visibleText(inside)).toEqual({ text: '', withheld: 'intheshadow'.length, unseen: true })
      scene.style(byId('host'), {})
      expect(visibleText(inside)).toEqual({ text: 'in the shadow', withheld: 0, unseen: false })
      void root
    })
  })

  describe('painted in the background colour', () => {
    it.each([
      ['transparent', 'transparent'],
      ['rgba with no alpha left', 'rgba(0, 0, 0, 0)'],
      ['rgba at the alpha limit', 'rgba(0, 0, 0, 0.05)'],
      ['modern rgb with a slash alpha of 0', 'rgb(0 0 0 / 0)'],
    ])('leaves it out when the text colour is %s', (_, color) => {
      const { holder } = fixture()
      scene.style(holder, { color })
      expect(leftOut()).toEqual(WITHHELD)
    })

    it('uses -webkit-text-fill-color over color', () => {
      const { holder } = fixture()
      scene.style(holder, { color: 'rgb(0, 0, 0)', textFill: 'transparent' })
      expect(leftOut()).toEqual(WITHHELD)
      scene.style(holder, { color: 'transparent', textFill: 'rgb(0, 0, 0)' })
      expect(leftOut()).toEqual(SHOWN)
    })

    it('leaves it out when it matches a plain white default background', () => {
      const { holder } = fixture()
      scene.style(holder, { color: 'rgb(255, 255, 255)' })
      expect(leftOut()).toEqual(WITHHELD)
    })

    it('allows a few units of difference per channel, but no more', () => {
      const { holder } = fixture()
      scene.style(holder, { color: 'rgb(247, 255, 255)' })
      expect(leftOut()).toEqual(WITHHELD)
      scene.style(holder, { color: 'rgb(246, 255, 255)' })
      expect(leftOut()).toEqual(SHOWN)
      scene.style(holder, { color: 'rgb(255, 255, 246)' })
      expect(leftOut()).toEqual(SHOWN)
    })

    it('leaves it out when it matches the nearest opaque background above it', () => {
      const root = mount('<div id="root"><div id="paper"><div id="glass"><span id="holder">hidden words</span></div></div></div>')
      scene.style(byId('paper'), { backgroundColor: 'rgb(18, 52, 86)' }).style(byId('glass'), { backgroundColor: 'rgba(0, 0, 0, 0.04)' })
        .style(byId('holder'), { color: 'rgb(18, 52, 86)' })
      expect(visibleText(root)).toEqual({ text: '', withheld: HIDDEN_WORDS, unseen: false })
      scene.style(byId('holder'), { color: 'rgb(255, 255, 255)' })
      expect(visibleText(root)).toEqual({ text: 'hidden words', withheld: 0, unseen: false })
    })

    it('takes a background at the opacity limit as opaque, and ignores the alpha of the text colour above it', () => {
      const root = mount('<div id="root"><div id="paper"><span id="holder">hidden words</span></div></div>')
      scene.style(byId('paper'), { backgroundColor: 'rgba(18, 52, 86, 0.95)' }).style(byId('holder'), { color: 'rgba(18, 52, 86, 0.5)' })
      expect(visibleText(root).withheld).toBe(HIDDEN_WORDS)
    })

    it('keeps white text on a dark background, and on a dark colour scheme with no painted background', () => {
      const { holder } = fixture()
      scene.style(holder, { color: 'rgb(255, 255, 255)', backgroundColor: 'rgb(0, 0, 0)' })
      expect(leftOut()).toEqual(SHOWN)
      scene.style(holder, { color: 'rgb(255, 255, 255)' }).style(document.documentElement, { colorScheme: 'light dark' })
      expect(leftOut()).toEqual(SHOWN)
    })

    it.each([
      ['an image behind it', { backgroundImage: 'linear-gradient(red, blue)' }],
      ['a translucent layer behind it', { backgroundColor: 'rgba(0, 0, 0, 0.5)' }],
      ['an absolutely positioned box that may sit over something else', { position: 'absolute' }],
      ['a fixed box that may sit over something else', { position: 'fixed' }],
      ['a background colour it cannot read', { backgroundColor: 'color(display-p3 1 1 1)' }],
    ])('keeps white text with %s', (_, values) => {
      const { holder } = fixture()
      scene.style(holder, { color: 'rgb(255, 255, 255)', ...values })
      expect(leftOut()).toEqual(SHOWN)
    })

    it('keeps text when an ancestor, not the holder, makes the background uncertain', () => {
      const root = mount('<div id="root"><div id="layer"><span id="holder">hidden words</span></div></div>')
      scene.style(byId('layer'), { backgroundImage: 'url(a.png)' }).style(byId('holder'), { color: 'rgb(255, 255, 255)' })
      expect(visibleText(root).withheld).toBe(0)
    })

    it.each([
      ['an outline stroke', { textStroke: '1px' }],
      ['a text shadow', { textShadow: 'rgb(0, 0, 0) 1px 1px 0px' }],
      ['a gradient clipped to the text', { backgroundClip: 'text' }],
      ['a gradient clipped to the text, vendor-prefixed', { webkitBackgroundClip: 'text' }],
      ['a colour it cannot read', { color: 'red' }],
    ])('keeps transparent-looking text with %s', (_, values) => {
      const { holder } = fixture()
      scene.style(holder, { color: 'rgb(255, 255, 255)', ...values })
      expect(leftOut()).toEqual(SHOWN)
    })

    it('treats an empty text shadow as none', () => {
      const { holder } = fixture()
      scene.style(holder, { color: 'rgb(255, 255, 255)', textShadow: '' })
      expect(leftOut()).toEqual(WITHHELD)
    })

    it('reads a colour with no channels as black, and a colour with three channels as opaque', () => {
      const { holder } = fixture()
      scene.style(holder, { color: 'rgb()' })
      expect(leftOut()).toEqual({ text: 'visiblehidden words', withheld: 0, unseen: false })
      scene.style(holder, { color: 'rgb(255, 255, 255)' })
      expect(leftOut()).toEqual(WITHHELD)
    })
  })
})

describe('whether the element itself is unseen', () => {
  beforeEach(() => { scene.install() })

  it('is unseen when the element is faded, clipped, or off the page', () => {
    const root = mount('<div id="root">visible</div>')
    scene.style(root, { opacity: '0' })
    expect(visibleText(root).unseen).toBe(true)
    scene.style(root, { clip: 'rect(0px, 0px, 0px, 0px)' })
    expect(visibleText(root).unseen).toBe(true)
    scene.style(root, {}).place(root, { left: -500, top: 10, width: 100, height: 20 })
    expect(visibleText(root).unseen).toBe(true)
    scene.place(root, IN_PAGE)
    expect(visibleText(root).unseen).toBe(false)
  })

  it('is not unseen when the element sits off the page inside a scrolled ancestor', () => {
    const root = mount('<div id="outer"><div id="root">visible</div></div>')
    const inner = byId('root')
    scene.scroll(byId('outer'), 100, 0).place(inner, { left: -500, top: -500, width: 10, height: 10 })
    expect(visibleText(inner).unseen).toBe(false)
    void root
  })
})

describe('without layout for ranges', () => {
  it('keeps every text node, as jsdom gives a Range no rectangles', () => {
    scene.install({ ranges: false })
    const { holder } = fixture()
    scene.style(holder, { opacity: '0' })
    expect(leftOut()).toEqual(SHOWN)
  })
})
