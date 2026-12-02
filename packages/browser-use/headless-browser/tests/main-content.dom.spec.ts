// @vitest-environment jsdom

/**
 * Choosing the main content element a whole-page read takes: the first
 * selector that matches a rendered element, the longest of its rendered
 * matches, and the numbers that name it once they are checked outside the page.
 * jsdom lays nothing out and has no innerText, so this spec gives every element
 * the box and text its inline style implies; the Chromium pass is in
 * forms.browser.spec.ts.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { MAIN_CONTENT_SELECTORS, mainContent, mainPlace, parseMainFacts } from '../src/main-content.ts'

const layout = Object.getOwnPropertyDescriptor(Element.prototype, 'getClientRects')

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'innerText', {
    configurable: true,
    get(this: HTMLElement) { return this.textContent },
  })
  Object.defineProperty(Element.prototype, 'getClientRects', {
    configurable: true,
    value(this: Element) { return this.closest('[style*="display: none"]') === null ? [new DOMRect(0, 0, 1, 1)] : [] },
  })
})

afterAll(() => {
  Reflect.deleteProperty(HTMLElement.prototype, 'innerText')
  if (layout !== undefined) Object.defineProperty(Element.prototype, 'getClientRects', layout)
})

afterEach(() => {
  document.body.innerHTML = ''
})

/** The element with this id in the current document. */
function byId(id: string): Element {
  const element = document.getElementById(id)
  if (element === null) throw new Error(`no element #${id}`)
  return element
}

describe('choosing the main content element', () => {
  it('takes the longest rendered match of the first selector that matches, passing over hidden ones', () => {
    document.body.innerHTML = [
      '<nav>Menu</nav><main id="main"><article id="short">Brief</article><article id="long">The whole story, at length</article>',
      '<article id="later">A shorter one</article>',
      '<article id="hidden" style="display: none">A much longer copy nobody can see on the page</article></main>',
    ].join('')
    expect(mainContent(MAIN_CONTENT_SELECTORS)).toBe(byId('long'))
    expect(mainPlace(byId('long'), MAIN_CONTENT_SELECTORS)).toEqual({ index: 0, matches: 3 })
  })

  it('moves to a later selector when every match of an earlier one is hidden, and finds nothing on a plain page', () => {
    document.body.innerHTML = '<article style="display: none">Template</article><div id="post" class="post-content-wrap">Post</div>'
    expect(mainContent(MAIN_CONTENT_SELECTORS)).toBe(byId('post'))
    expect(mainPlace(byId('post'), MAIN_CONTENT_SELECTORS)).toEqual({ index: 4, matches: 1 })
    document.body.innerHTML = '<p>Just a paragraph</p>'
    expect(mainContent(MAIN_CONTENT_SELECTORS)).toBeNull()
  })

  it('counts an element that is not HTML as having no text, and places an element no selector matches at -1', () => {
    document.body.innerHTML = '<svg id="drawing" class="content"></svg><div id="plain" class="content">Words</div>'
    expect(mainContent(MAIN_CONTENT_SELECTORS)).toBe(byId('plain'))
    document.body.innerHTML = '<svg id="drawing" class="content"></svg>'
    expect(mainContent(MAIN_CONTENT_SELECTORS)).toBe(byId('drawing'))
    expect(mainPlace(document.body, MAIN_CONTENT_SELECTORS)).toEqual({ index: -1, matches: 1 })
  })
})

describe('the place a page reported', () => {
  it('names a place by its selector and refuses anything that is not one', () => {
    expect(parseMainFacts({ index: 1, matches: 3 })).toEqual({ selector: 'main', matches: 3 })
    for (const answer of [null, 'article', { index: -1, matches: 1 }, { index: 1.5, matches: 1 }, { index: '0', matches: 1 },
      { index: MAIN_CONTENT_SELECTORS.length, matches: 1 }, { index: 0, matches: 0 }, { index: 0, matches: '2' }, { index: 0, matches: 1.5 }]) {
      expect(() => parseMainFacts(answer)).toThrow('the page changed its main content while it was read')
    }
  })
})
