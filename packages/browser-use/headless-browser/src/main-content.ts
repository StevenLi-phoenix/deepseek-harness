/**
 * Choosing the element a whole-page read takes its text from, as Claude in
 * Chrome's get_page_text does: the first selector of a list that matches
 * anything the page renders, and the match with the longest text, so
 * navigation, sidebars, and footers stay out of the read. An element with no
 * box (`display: none`, a template) is passed over, so a hidden copy cannot
 * stand in for the content a person sees. Both functions run inside the page; Playwright
 * serialises them, so neither may reference anything outside itself.
 *
 * @module @deepseek-ai/dsh-headless-browser/main-content
 */

/** Selectors for a page's main content, tried in this order, as Claude in Chrome lists them. */
export const MAIN_CONTENT_SELECTORS: readonly string[] = [
  'article', 'main', '[class*="articleBody"]', '[class*="article-body"]', '[class*="post-content"]',
  '[class*="entry-content"]', '[class*="content-body"]', '[role="main"]', '.content', '#content',
]

/** Fewest non-blank characters a person must see in the main content; with fewer, the read takes the whole body. */
export const MIN_MAIN_TEXT = 10

/** What a read names about the main content element it took its text from. */
export interface MainFacts {
  /** The selector of {@link MAIN_CONTENT_SELECTORS} that found it; never text the page wrote. */
  readonly selector: string
  /** Rendered elements that selector matches; the read took the one with the longest text. */
  readonly matches: number
}

/** {@link MainFacts} as the page reports them, before {@link parseMainFacts} checks them. */
export interface MainPlace {
  /** Index of the selector in {@link MAIN_CONTENT_SELECTORS}. */
  readonly index: number
  /** Rendered elements that selector matches. */
  readonly matches: number
}

/**
 * Find the page's main content element.
 * @param selectors - {@link MAIN_CONTENT_SELECTORS}.
 * @returns the rendered match with the longest text of the first selector that matches a rendered element, or nothing.
 */
export function mainContent(selectors: readonly string[]): Element | null {
  for (const selector of selectors) {
    const matches = [...document.querySelectorAll(selector)].filter(element => element.getClientRects().length > 0)
    // A selector that matches nothing leaves the pick to the next one.
    let best = matches[0]
    if (best === undefined) continue
    let longest = -1
    for (const element of matches) {
      const length = element instanceof HTMLElement ? element.innerText.length : 0
      if (length > longest) {
        longest = length
        best = element
      }
    }
    return best
  }
  return null
}

/**
 * Locate the main content element {@link mainContent} chose in the selector list.
 * @param element - the chosen element.
 * @param selectors - {@link MAIN_CONTENT_SELECTORS}.
 * @returns the index of the selector that found it, and how many rendered elements it matches; -1 and 1 for an element none matches.
 */
export function mainPlace(element: Element, selectors: readonly string[]): MainPlace {
  // Every selector before the one that found it matches nothing rendered, so the first it matches is that selector.
  const index = selectors.findIndex(candidate => element.matches(candidate))
  if (index === -1) return { index, matches: 1 }
  const matches = [...element.ownerDocument.querySelectorAll(selectors[index] as string)]
  return { index, matches: matches.filter(match => match.getClientRects().length > 0).length }
}

/**
 * Check a place the page reported and name it by its selector. Only the
 * numbers cross from the page, so no page-written text reaches the read's header.
 * @param value - whatever `evaluate` returned.
 * @returns the selector and its match count.
 * @throws Error - when the answer is not a place in {@link MAIN_CONTENT_SELECTORS}, as when the page changed between the probes.
 */
export function parseMainFacts(value: unknown): MainFacts {
  const { index, matches } = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const selector = typeof index === 'number' && Number.isInteger(index) ? MAIN_CONTENT_SELECTORS[index] : undefined
  if (selector === undefined || typeof matches !== 'number' || !Number.isInteger(matches) || matches < 1) {
    // -1 means the chosen element stopped matching every selector between the two probes.
    throw new Error('the page changed its main content while it was read; read the page again')
  }
  return { selector, matches }
}
