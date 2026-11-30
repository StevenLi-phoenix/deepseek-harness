/**
 * The text of a page as a person sees it. `innerText` already drops
 * `display:none` and `visibility:hidden`, but keeps text that is faded out,
 * tiny, moved off the page, clipped to nothing, or painted in its background's
 * colour: the places a page plants instructions meant only for a model. This
 * module withholds those, and the invisible characters that can spell a hidden
 * message inside visible text. Only the number withheld is reported; the text
 * itself never reaches the model.
 *
 * @module @deepseek-ai/dsh-headless-browser/visible-text
 */

/**
 * Soft hyphen, zero-width space, word joiner and invisible operators, byte-order
 * mark, bidirectional embeddings and isolates, Unicode tag characters (a whole
 * invisible ASCII alphabet), and supplementary variation selectors. The
 * zero-width joiner and non-joiner stay: emoji and several scripts need them.
 */
const INVISIBLE_CHARACTERS = /[­​⁠-⁤‪-‮⁦-⁩﻿\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu

/**
 * Remove invisible characters from page-derived text.
 * @param text - text taken from a page.
 * @returns the text without them.
 */
export function stripInvisible(text: string): string {
  return text.replace(INVISIBLE_CHARACTERS, '')
}

/** What one element reads as. */
export interface SeenText {
  /** The rendered text a person can see. */
  readonly text: string
  /** Non-blank characters left out because a person cannot see them. */
  readonly withheld: number
  /** Whether the element itself is painted where a person cannot see it. */
  readonly unseen: boolean
}

/**
 * Read one element's visible text inside its page. Playwright serialises this
 * function, so it must not reference anything outside itself. It blanks the
 * unseen text nodes, takes `innerText`, and restores them in one synchronous
 * task, so no page script runs while the document is changed.
 * @param element - the element to read.
 * @returns its visible text, how much was left out, and whether it is unseen itself.
 */
export function visibleText(element: Element): SeenText {
  const doc = element.ownerDocument
  const view = doc.defaultView
  if (view === null) throw new Error('the element has no window to read')
  const parentOf = (node: Element): Element | null => {
    if (node.parentElement !== null) return node.parentElement
    const root = node.getRootNode()
    return root instanceof ShadowRoot ? root.host : null
  }
  // Red, green, blue and alpha.
  type Rgba = readonly [number, number, number, number]
  const rgba = (value: string): Rgba | undefined => {
    if (value === 'transparent') return [0, 0, 0, 0]
    const match = /^rgba?\(([^)]*)\)$/u.exec(value)
    if (match === null) return undefined
    // The group always takes part in a match, so it is a string.
    const parts = (match[1] as string).split(/[\s,/]+/u).filter(part => part !== '').map(Number)
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1]
  }
  // Opacity, clipping, and scroll position come from the whole ancestor chain.
  const chains = new Map<Element, { faded: boolean; clipped: boolean; scrolled: boolean; fixed: boolean }>()
  const chainOf = (start: Element): { faded: boolean; clipped: boolean; scrolled: boolean; fixed: boolean } => {
    const known = chains.get(start)
    if (known !== undefined) return known
    let opacity = 1
    let clipped = false
    let scrolled = false
    let fixed = false
    for (let node: Element | null = start; node !== null; node = parentOf(node)) {
      const style = view.getComputedStyle(node)
      const value = Number.parseFloat(style.opacity)
      if (Number.isFinite(value)) opacity *= value
      if (style.position === 'fixed') fixed = true
      if (node === doc.documentElement || node === doc.body) continue
      if (node.scrollTop !== 0 || node.scrollLeft !== 0) scrolled = true
      if (style.getPropertyValue('clip') === 'rect(0px, 0px, 0px, 0px)' || /^inset\((?:50|100)%/u.test(style.clipPath)) clipped = true
      const clips = style.overflowX !== 'visible' || style.overflowY !== 'visible'
      if (clips && style.display !== 'inline' && style.display !== 'contents' && (node.clientWidth <= 1 || node.clientHeight <= 1)) clipped = true
    }
    const result = { faded: opacity <= 0.05, clipped, scrolled, fixed }
    chains.set(start, result)
    return result
  }
  // Off the page: a place no scrolling reaches. Content scrolled out of an inner box is still reachable.
  const offPage = (box: DOMRect, chain: { scrolled: boolean; fixed: boolean }): boolean => {
    if (chain.scrolled) return false
    if (chain.fixed) return box.right <= 0 || box.bottom <= 0 || box.left >= view.innerWidth || box.top >= view.innerHeight
    return box.right + view.scrollX <= 0 || box.bottom + view.scrollY <= 0
  }
  // Same colour as the background. Anything that makes the background uncertain (an image, a translucent
  // layer, a positioned box that may sit over something else, a dark default canvas) leaves the text in.
  const blendsIn = (start: Element, ink: Rgba): boolean => {
    let paper: Rgba | undefined
    for (let node: Element | null = start; node !== null && paper === undefined; node = parentOf(node)) {
      const style = view.getComputedStyle(node)
      if (style.backgroundImage !== 'none') return false
      const colour = rgba(style.backgroundColor)
      if (colour === undefined) return false
      const alpha = colour[3]
      if (alpha >= 0.95) paper = colour
      else if (alpha > 0.05 || style.position === 'absolute' || style.position === 'fixed') return false
    }
    if (paper === undefined && view.getComputedStyle(doc.documentElement).colorScheme.includes('dark')) return false
    const against: Rgba = paper ?? [255, 255, 255, 1]
    return ([0, 1, 2] as const).every(index => Math.abs(ink[index] - against[index]) <= 8)
  }
  const hiddenElement = (target: Element): boolean => {
    const chain = chainOf(target)
    const box = target.getBoundingClientRect()
    return chain.faded || chain.clipped || offPage(box, chain)
  }
  // `innerText` of an element that is not rendered falls back to all of its `textContent`.
  const rendered = typeof element.checkVisibility !== 'function' || element.checkVisibility()
    || view.getComputedStyle(element).display === 'contents'
  if (!rendered) return { text: '', withheld: element.textContent.replace(/\s+/gu, '').length, unseen: true }
  const unseenText = (node: Text, holder: Element): boolean => {
    const style = view.getComputedStyle(holder)
    // `innerText` already leaves hidden visibility out.
    if (style.visibility !== 'visible') return false
    const range = doc.createRange()
    range.selectNodeContents(node)
    if (typeof range.getClientRects !== 'function' || range.getClientRects().length === 0) return false
    const chain = chainOf(holder)
    if (chain.faded || chain.clipped) return true
    if (Number.parseFloat(style.fontSize) < 2) return true
    if (offPage(range.getBoundingClientRect(), chain)) return true
    // Gradient text paints its background through a transparent fill.
    if (style.backgroundClip === 'text' || style.getPropertyValue('-webkit-background-clip') === 'text') return false
    const ink = rgba(style.getPropertyValue('-webkit-text-fill-color') || style.color)
    if (ink === undefined) return false
    const stroked = Number.parseFloat(style.getPropertyValue('-webkit-text-stroke-width')) > 0
    if (stroked || style.textShadow !== 'none' && style.textShadow !== '') return false
    return ink[3] <= 0.05 || blendsIn(holder, ink)
  }
  const found: Text[] = []
  const walker = doc.createTreeWalker(element, 4)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node as Text
    const holder = text.parentElement
    if (holder !== null && text.data.trim() !== '' && unseenText(text, holder)) found.push(text)
  }
  const kept = found.map(node => node.data)
  let withheld = 0
  let text = ''
  try {
    for (const node of found) {
      withheld += node.data.replace(/\s+/gu, '').length
      node.data = ''
    }
    const own = (element as HTMLElement).innerText as string | undefined
    text = typeof own === 'string' ? own : element.textContent
  } finally {
    // `kept` is `found` mapped, so every index has its entry.
    found.forEach((node, index) => { node.data = kept[index] as string })
  }
  return { text, withheld, unseen: hiddenElement(element) }
}
