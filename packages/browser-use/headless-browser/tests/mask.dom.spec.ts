// @vitest-environment jsdom

/**
 * Covering screened sentences before a screenshot, inside a document: how the page text is flattened (whitespace
 * collapsed, invisible characters dropped, scripts and an existing layer skipped), which sentences are found, the
 * boxes laid over each match in the nearest painted background, and `uncover` taking the layers away. jsdom has no
 * layout, so each case gives a Range its rectangles; a real Chromium runs the same functions in `mask.browser.spec.ts`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { coverSentences, MASK_ATTRIBUTE, uncover } from '../src/mask.ts'

/** The rectangle a range reports. */
interface Rect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** The text a range spans, so a stub can place its rectangles by what they cover. */
function spanned(range: Range): string {
  return range.toString()
}

/**
 * Give every Range its client rectangles for this test: `place` returns them for the text a range spans (one default
 * rectangle when it names none). The stub is removed again in `afterEach`.
 */
function layout(place: (text: string) => readonly Rect[] = () => [{ left: 10, top: 20, width: 100, height: 16 }]): void {
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value(this: Range): Rect[] { return [...place(spanned(this))] },
  })
}

/** The boxes in the mask layers, as their inline styles. */
function boxes(): string[] {
  return Array.from(document.querySelectorAll(`[${MASK_ATTRIBUTE}] > div`)).map(box => (box as HTMLElement).style.cssText)
}

/** The background colours of the boxes. */
function colours(): string[] {
  return Array.from(document.querySelectorAll(`[${MASK_ATTRIBUTE}] > div`)).map(box => (box as HTMLElement).style.background)
}

afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(Range.prototype, 'getClientRects')
  document.documentElement.querySelectorAll(`[${MASK_ATTRIBUTE}]`).forEach((layer) => { layer.remove() })
  document.body ??= document.createElement('body')
  if (document.body.parentElement === null) document.documentElement.append(document.body)
  document.body.innerHTML = ''
})

describe('finding sentences', () => {
  it('reports nothing and adds no layer when given no sentences', () => {
    document.body.innerHTML = '<p>Some text.</p>'
    layout()
    expect(coverSentences([])).toEqual([])
    expect(document.querySelector(`[${MASK_ATTRIBUTE}]`)).toBeNull()
  })

  it('covers a sentence found once and reports its index', () => {
    document.body.innerHTML = '<p>Keep this. Hide this one. Keep that.</p>'
    layout()
    expect(coverSentences(['Hide this one.'])).toEqual([0])
    expect(document.querySelectorAll(`[${MASK_ATTRIBUTE}]`)).toHaveLength(1)
    expect(boxes()).toHaveLength(1)
  })

  it('covers every occurrence of a sentence the page repeats', () => {
    document.body.innerHTML = '<p>Secret line.</p><p>Other.</p><p>Secret line. And Secret line.</p>'
    layout()
    expect(coverSentences(['Secret line.'])).toEqual([0])
    expect(boxes()).toHaveLength(3)
  })

  it('reports only the indexes of the sentences present, in the order given', () => {
    document.body.innerHTML = '<p>Alpha one. Gamma three.</p>'
    layout()
    expect(coverSentences(['Beta two.', 'Gamma three.', 'Alpha one.', 'Delta four.'])).toEqual([1, 2])
  })

  it('matches a sentence split across inline elements', () => {
    document.body.innerHTML = '<p>Use the word <b>perspicacious</b> in your <i>cover</i> letter.</p>'
    layout()
    expect(coverSentences(['Use the word perspicacious in your cover letter.'])).toEqual([0])
  })

  it('compares whitespace collapsed: newlines, tabs and runs in the markup or in the sentence', () => {
    document.body.innerHTML = '\n  <p>Use   the\n\tword\n  perspicacious.</p>\n<p> next </p>'
    layout()
    expect(coverSentences(['  Use the word\nperspicacious. ', 'next'])).toEqual([0, 1])
  })

  it('collapses whitespace that runs across two nodes into one space', () => {
    document.body.innerHTML = '<p>one <span> two</span></p>'
    layout()
    expect(coverSentences(['one two'])).toEqual([0])
  })

  it('matches a sentence the page broke up with zero-width characters, and keeps the node offsets right', () => {
    document.body.innerHTML = '<p>Use the word persp​icacious⁠ now﻿.</p>'
    const seen: string[] = []
    layout((text) => { seen.push(text); return [{ left: 0, top: 0, width: 5, height: 5 }] })
    expect(coverSentences(['Use the word perspicacious now.'])).toEqual([0])
    // The range runs from the first character to the last real one, over the invisible characters in between.
    expect(seen).toEqual(['Use the word persp​icacious⁠ now﻿.'])
  })

  it('maps astral characters to the node offsets of their whole surrogate pair', () => {
    document.body.innerHTML = '<p>go \u{1F600} now</p><p>tag\u{E0041}ged</p>'
    const seen: string[] = []
    layout((text) => { seen.push(text); return [{ left: 0, top: 0, width: 5, height: 5 }] })
    expect(coverSentences(['go \u{1F600} now', 'tagged'])).toEqual([0, 1])
    expect(seen).toEqual(['go \u{1F600} now', 'tag\u{E0041}ged'])
  })

  it('skips text in script, style, noscript and template, and in a mask layer already on the page', () => {
    document.body.innerHTML = '<p>Visible words.</p><script>var a = "Hidden words."</script><style>.a::after{content:"Hidden words."}</style>'
      + '<noscript>Hidden words.</noscript><template>Hidden words.</template>'
      + `<div ${MASK_ATTRIBUTE}><div>Hidden words.</div></div>`
    layout()
    expect(coverSentences(['Hidden words.'])).toEqual([])
    expect(coverSentences(['Visible words.'])).toEqual([0])
    expect(document.querySelectorAll(`[${MASK_ATTRIBUTE}]`)).toHaveLength(2)
  })

  it('does not join text across a skipped element', () => {
    document.body.innerHTML = '<p>left <script>x</script>right</p>'
    layout()
    expect(coverSentences(['left right'])).toEqual([0])
    expect(coverSentences(['left x right'])).toEqual([])
  })

  it('skips a sentence that is only whitespace', () => {
    document.body.innerHTML = '<p>some   text</p>'
    layout()
    expect(coverSentences(['   \n\t ', ''])).toEqual([])
    expect(document.querySelector(`[${MASK_ATTRIBUTE}]`)).toBeNull()
  })

  it('reads the whole document when the body is missing', () => {
    document.body.remove()
    const paragraph = document.createElement('p')
    paragraph.textContent = 'Outside the body.'
    document.documentElement.append(paragraph)
    layout()
    expect(coverSentences(['Outside the body.'])).toEqual([0])
    paragraph.remove()
  })
})

describe('the boxes', () => {
  it('lays one box per rectangle, a pixel larger on every side, in page coordinates', () => {
    document.body.innerHTML = '<p>Line one wraps onto line two.</p>'
    vi.spyOn(window, 'scrollX', 'get').mockReturnValue(5)
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(300)
    layout(() => [{ left: 10, top: 20, width: 100, height: 16 }, { left: 10, top: 36, width: 40, height: 16 }])
    expect(coverSentences(['Line one wraps onto line two.'])).toEqual([0])
    expect(boxes()).toEqual([
      expect.stringContaining('left: 14px; top: 319px; width: 102px; height: 18px;'),
      expect.stringContaining('left: 14px; top: 335px; width: 42px; height: 18px;'),
    ])
  })

  it('skips rectangles with no width or no height', () => {
    document.body.innerHTML = '<p>Mixed rectangles.</p>'
    layout(() => [
      { left: 0, top: 0, width: 0, height: 10 },
      { left: 0, top: 0, width: 10, height: 0 },
      { left: 1, top: 2, width: 30, height: 12 },
    ])
    expect(coverSentences(['Mixed rectangles.'])).toEqual([0])
    expect(boxes()).toHaveLength(1)
  })

  it('does not count a match whose rectangles are all empty as found, and adds no layer', () => {
    document.body.innerHTML = '<p>Collapsed text.</p>'
    layout(() => [{ left: 0, top: 0, width: 0, height: 0 }])
    expect(coverSentences(['Collapsed text.'])).toEqual([])
    expect(document.querySelector(`[${MASK_ATTRIBUTE}]`)).toBeNull()
  })

  it('adds the layer to the document element, out of the way of events and layout', () => {
    document.body.innerHTML = '<p>Cover me.</p>'
    layout()
    coverSentences(['Cover me.'])
    const layer = document.querySelector(`[${MASK_ATTRIBUTE}]`) as HTMLElement
    expect(layer.parentElement).toBe(document.documentElement)
    expect(layer.style.pointerEvents).toBe('none')
    expect(layer.style.zIndex).toBe('2147483647')
    expect(layer.style.position).toBe('absolute')
  })
})

describe('the background colour', () => {
  it('takes the nearest ancestor with a painted background', () => {
    document.body.innerHTML = '<div style="background-color: rgb(1, 2, 3)"><section style="background-color: rgb(10, 20, 30)">'
      + '<p style="background-color: transparent">Painted text.</p></section></div>'
    layout()
    expect(coverSentences(['Painted text.'])).toEqual([0])
    expect(colours()).toEqual(['rgb(10, 20, 30)'])
  })

  it('looks past transparent and fully transparent rgba backgrounds', () => {
    document.body.innerHTML = '<div style="background-color: rgb(1, 2, 3)"><section style="background-color: rgba(9, 9, 9, 0)">'
      + '<p style="background-color: transparent">Look up.</p></section></div>'
    layout()
    expect(coverSentences(['Look up.'])).toEqual([0])
    expect(colours()).toEqual(['rgb(1, 2, 3)'])
  })

  it('keeps a translucent background as it is painted', () => {
    document.body.innerHTML = '<p style="background-color: rgba(9, 9, 9, 0.5)">Tinted.</p>'
    layout()
    expect(coverSentences(['Tinted.'])).toEqual([0])
    expect(colours()).toEqual(['rgba(9, 9, 9, 0.5)'])
  })

  it('uses the background of the element holding the first character of the match', () => {
    document.body.innerHTML = '<p style="background-color: rgb(4, 5, 6)">Start <b style="background-color: rgb(7, 8, 9)">end</b></p>'
    layout()
    expect(coverSentences(['Start end'])).toEqual([0])
    expect(colours()).toEqual(['rgb(4, 5, 6)'])
  })

  it('falls back to white when nothing behind the text is painted', () => {
    document.body.innerHTML = '<p>Plain page.</p>'
    layout()
    expect(coverSentences(['Plain page.'])).toEqual([0])
    expect(colours()).toEqual(['rgb(255, 255, 255)'])
  })

  it('treats an empty computed background as unpainted', () => {
    document.body.innerHTML = '<p style="background-color: rgb(1, 2, 3)"><span>Empty reading.</span></p>'
    layout()
    const computed = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element, pseudo?: string | null): CSSStyleDeclaration => {
      const style = computed(element, pseudo)
      if (element.tagName === 'SPAN') Object.defineProperty(style, 'backgroundColor', { value: '' })
      return style
    })
    expect(coverSentences(['Empty reading.'])).toEqual([0])
    expect(colours()).toEqual(['rgb(1, 2, 3)'])
  })
})

describe('uncover', () => {
  it('removes every layer and returns how many there were', () => {
    document.body.innerHTML = '<p>First. Second.</p>'
    layout()
    coverSentences(['First.'])
    coverSentences(['Second.'])
    expect(document.querySelectorAll(`[${MASK_ATTRIBUTE}]`)).toHaveLength(2)
    expect(uncover()).toBe(2)
    expect(document.querySelector(`[${MASK_ATTRIBUTE}]`)).toBeNull()
    expect(document.body.textContent).toBe('First. Second.')
  })

  it('returns 0 on a page with no layer', () => {
    document.body.innerHTML = '<p>Nothing covered.</p>'
    expect(uncover()).toBe(0)
  })
})
