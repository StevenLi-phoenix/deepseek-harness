/**
 * Hiding screened sentences from a screenshot. A read leaves out the sentences a page wrote to an automated reader; a
 * screenshot of the same page would still show them, so before a capture each such sentence is covered by a box in
 * the page's own background colour, and the boxes are removed right after.
 *
 * {@link coverSentences} and {@link uncover} run inside the page, so each is self-contained: Playwright serialises the
 * function source and nothing from this module's scope reaches the page.
 *
 * @module @deepseek-ai/dsh-headless-browser/mask
 */

/** The data attribute that marks the layer of boxes, so {@link uncover} finds it. */
export const MASK_ATTRIBUTE = 'data-dsh-screen-mask'

/**
 * Cover every occurrence of the sentences in this document. Whitespace is compared collapsed, so a sentence split
 * across inline elements or line breaks in the markup still matches.
 * @param sentences - the sentences to cover, as the read returned them.
 * @returns the indexes of the sentences found and covered at least once.
 */
export function coverSentences(sentences: readonly string[]): number[] {
  const attribute = 'data-dsh-screen-mask'
  const doc = document
  const root = doc.body ?? doc.documentElement
  if (root === null || sentences.length === 0) return []
  // The characters a read keeps (visible-text.ts strips the same invisible ones), so a sentence a page broke up with
  // zero-width characters still matches.
  const invisible = /[\u00AD\u200B\u2060-\u2064\u202A-\u202E\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u
  // The text of the document with whitespace runs collapsed, and for each UTF-16 unit of it the node and the span of
  // the character it came from.
  const nodes: Text[] = []
  const starts: number[] = []
  const ends: number[] = []
  let flat = ''
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
    const parent = node.parentElement
    if (parent !== null && (parent.closest('script, style, noscript, template') !== null || parent.closest(`[${attribute}]`) !== null)) continue
    const data = node.data
    for (let index = 0; index < data.length;) {
      const character = String.fromCodePoint(data.codePointAt(index) ?? 0)
      const next = index + character.length
      const white = /\s/u.test(character)
      if (!invisible.test(character) && !(white && (flat.length === 0 || flat.endsWith(' ')))) {
        const kept = white ? ' ' : character
        flat += kept
        for (let unit = 0; unit < kept.length; unit += 1) {
          nodes.push(node)
          starts.push(index)
          ends.push(next)
        }
      }
      index = next
    }
  }
  const layer = doc.createElement('div')
  layer.setAttribute(attribute, '')
  layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483647'
  const backgroundOf = (element: Element | null): string => {
    for (let current = element; current !== null; current = current.parentElement) {
      const colour = getComputedStyle(current).backgroundColor
      if (colour !== '' && colour !== 'transparent' && !/rgba\([^)]*,\s*0\)$/u.test(colour)) return colour
    }
    return 'rgb(255, 255, 255)'
  }
  const found: number[] = []
  for (const [position, sentence] of sentences.entries()) {
    const wanted = sentence.replace(/\s+/gu, ' ').trim()
    // A sentence the read returned has no invisible characters left, so neither does the text it is looked up in.
    if (wanted === '') continue
    let matched = false
    for (let at = flat.indexOf(wanted); at !== -1; at = flat.indexOf(wanted, at + wanted.length)) {
      const startNode = nodes[at]
      const endNode = nodes[at + wanted.length - 1]
      const startOffset = starts[at]
      const endOffset = ends[at + wanted.length - 1]
      if (startNode === undefined || endNode === undefined || startOffset === undefined || endOffset === undefined) continue
      const range = doc.createRange()
      range.setStart(startNode, startOffset)
      range.setEnd(endNode, endOffset)
      const colour = backgroundOf(startNode.parentElement)
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width === 0 || rect.height === 0) continue
        const box = doc.createElement('div')
        box.style.cssText = `position:absolute;left:${String(rect.left + window.scrollX - 1)}px;top:${String(rect.top + window.scrollY - 1)}px;`
          + `width:${String(rect.width + 2)}px;height:${String(rect.height + 2)}px;background:${colour}`
        layer.append(box)
        matched = true
      }
    }
    if (matched) found.push(position)
  }
  if (layer.childElementCount > 0) doc.documentElement.append(layer)
  return found
}

/**
 * Remove every layer of boxes {@link coverSentences} added to this document.
 * @returns how many layers were removed.
 */
export function uncover(): number {
  const layers = Array.from(document.querySelectorAll('[data-dsh-screen-mask]'))
  for (const layer of layers) layer.remove()
  return layers.length
}
