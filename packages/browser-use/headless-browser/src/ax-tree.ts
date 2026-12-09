/**
 * The page side of the element tree: one walk over a document that lists the
 * elements a model reads and acts on, each with a ref that names the same
 * element in every later read of that document, and the records
 * `headless_browser_find` ranks.
 *
 * {@link walkElements}, {@link createAxState}, and {@link lookupRef} run inside
 * the page through `Frame.evaluate`, so they reference nothing outside their
 * own bodies. The ref map is an {@link AxPageState} the host holds through a
 * handle; it is never stored on `window`, so a page script can neither read the
 * map nor point a ref at another element.
 *
 * @module @deepseek-ai/dsh-headless-browser/ax-tree
 */

/** The refs one document assigned, held by the host through a handle. */
export interface AxPageState {
  /** Ref to the element it names; a collected element leaves a dead entry until the next walk prunes it. */
  readonly refs: Map<string, WeakRef<Element>>
  /** Element to the ref it already has, so a second walk reuses it. */
  readonly ids: WeakMap<Element, string>
}

/** Which elements a tree lists. */
export type AxFilter = 'interactive' | 'all'

/** One walk's settings. */
export interface AxWalkInput {
  /** The document's ref map. */
  readonly state: AxPageState
  /** Number the last ref took; the host keeps it per page, so a number is never reused within a tab. */
  readonly next: number
  /** `interactive`: visible controls inside the viewport; `all`: every visible element with a role or a name. */
  readonly filter: AxFilter
  /** Levels of listed elements below the start. */
  readonly depth: number
  /** Characters of tree text kept; the cut falls on a line end. */
  readonly maxChars: number
  /** Most elements listed. */
  readonly maxElements: number
  /** Most options listed under one select. */
  readonly maxOptions: number
  /** Ref whose element the walk starts at instead of the body. */
  readonly focus?: string
  /** Collect {@link AxNode} records for ranking instead of tree text; hidden elements are included. */
  readonly find: boolean
  /** Milliseconds the find detail may take before later nodes carry only their names. */
  readonly budgetMs: number
}

/** One element as `headless_browser_find` ranks it. */
export interface AxNode {
  readonly ref: string
  readonly role: string
  readonly name: string
  readonly href?: string
  readonly placeholder?: string
  readonly options?: readonly string[]
  /** Absent once the detail budget ran out, like every field below. */
  readonly visible?: boolean
  readonly inViewport?: boolean
  readonly disabled?: boolean
  readonly label?: string
  readonly aria?: string
  readonly title?: string
  readonly alt?: string
  readonly value?: string
  readonly text?: string
  /** Text of the repeated record (row, card, list item) the element sits in. */
  readonly container?: string
  readonly ids?: string
  readonly describedby?: string
}

/** One walk's result. */
export interface AxWalkOutput {
  /** Tree lines, cut at `maxChars`; empty in find mode. */
  readonly text: string
  /** Number the last ref took after this walk. */
  readonly next: number
  /** Elements listed. */
  readonly elements: number
  /** Whether the walk stopped at `maxElements`. */
  readonly capped: boolean
  /** Whether the text was cut at `maxChars`. */
  readonly cut: boolean
  /** Characters of tree text before the cut. */
  readonly total: number
  readonly viewport: { readonly width: number; readonly height: number }
  /** Set when `focus` was given: `unknown` names no ref this document assigned, `gone` an element no longer in it. */
  readonly focus?: 'unknown' | 'gone'
  /** The ranking records; empty outside find mode. */
  readonly nodes: readonly AxNode[]
  /** Whether the detail budget ran out, so later nodes carry only their names; false outside find mode. */
  readonly partial: boolean
  /** Set when the tree lists content the page marks aria-hidden, because it showed nothing else; see {@link walkElements}. */
  readonly ariaHiddenShown?: true
}

/**
 * A fresh ref map for one document. Runs inside the page.
 * @returns the empty map.
 */
export function createAxState(): AxPageState {
  return { refs: new Map(), ids: new WeakMap() }
}

/**
 * The element a ref names in this document, if it is still attached. Runs inside the page.
 * @param input - the document's ref map and the ref.
 * @returns the element, or `null`.
 */
export function lookupRef(input: { readonly state: AxPageState; readonly ref: string }): Element | null {
  const element = input.state.refs.get(input.ref)?.deref()
  return element !== undefined && element.isConnected ? element : null
}

/**
 * Walk the document (or the element `focus` names) and list its elements with
 * refs, or collect their ranking records. Runs inside the page, so every
 * helper is local.
 * @param input - the ref map, the counter, and the walk's limits.
 * @returns the tree text or the records, and the counter after the walk.
 */
export function walkElements(input: AxWalkInput): AxWalkOutput {
  const { state, filter, depth: maxDepth, maxChars, maxElements, maxOptions, find } = input
  const viewport = { width: window.innerWidth, height: window.innerHeight }
  const MAX_DOM_DEPTH = 400
  const DETAIL_CHARS = 1_500_000
  const SKIP = new Set(['script', 'style', 'meta', 'link', 'title', 'noscript', 'template', 'head'])
  const NO_TEXT = new Set(['script', 'style', 'template', 'noscript', 'textarea', 'select', 'option', 'input'])
  const CONTROL_TAGS = new Set(['a', 'button', 'input', 'select', 'textarea', 'details', 'summary'])
  const CONTROL_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
    'option', 'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton', 'treeitem', 'listbox'])
  const LANDMARK_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'nav', 'main', 'header', 'footer', 'section', 'article', 'aside', 'form', 'dialog'])
  const RECORD_TAGS = new Set(['tr', 'li', 'article', 'dialog', 'fieldset', 'form', 'aside', 'section'])
  const RECORD_ROLES = new Set(['row', 'listitem', 'article', 'dialog', 'alertdialog'])
  const VALUELESS = new Set(['checkbox', 'radio', 'file', 'submit', 'button', 'reset', 'image', 'hidden', 'password'])
  const TAG_ROLES = new Map(Object.entries({
    a: 'link', button: 'button', textarea: 'textbox', img: 'image', nav: 'navigation', main: 'main',
    header: 'banner', footer: 'contentinfo', section: 'region', article: 'article', aside: 'complementary', form: 'form',
    table: 'table', ul: 'list', ol: 'list', li: 'listitem', label: 'label', dialog: 'dialog', summary: 'button',
    h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
  }))
  const INPUT_ROLES = new Map(Object.entries({
    submit: 'button', button: 'button', reset: 'button', image: 'button', checkbox: 'checkbox', radio: 'radio', file: 'file-input',
    search: 'searchbox', number: 'spinbutton', range: 'slider',
  }))
  // Letters a page can draw instead of r, e, and f, so "ʀеf_3" in a label cannot pass for a ref.
  const LOOKALIKE = new Map(Object.entries({
    'г': 'r', 'ʀ': 'r', 'ꭇ': 'r', 'ᚱ': 'r', 'Ꭱ': 'r', 'ɼ': 'r', 'ɽ': 'r', 'ɾ': 'r', 'ᵣ': 'r',
    'е': 'e', 'ε': 'e', 'Ε': 'e', 'Е': 'e', 'ҽ': 'e', 'ꬲ': 'e', 'ᴇ': 'e', 'ɛ': 'e', 'ә': 'e', 'ǝ': 'e', 'ₑ': 'e',
    'ƒ': 'f', 'ꞙ': 'f', 'Ϝ': 'f', 'ϝ': 'f', 'ғ': 'f', 'ꬵ': 'f',
  }))
  const started = Date.now()
  let next = input.next
  let elements = 0
  let capped = false
  let detail = 0
  let partial = false
  // Whether aria-hidden is read as shown, and whether a walk left out a region a person sees for it alone.
  let ariaShown = false
  const skipped = { hidden: false }
  const lines: string[] = []
  const nodes: AxNode[] = []
  const listedFiles = new Set<Element>()

  const clip = (text: string | null | undefined, max: number): string => {
    if (text === null || text === undefined) return ''
    const folded = text.slice(0, max * 4).replace(/\s+/gu, ' ').trim()
    return folded.length > max ? folded.slice(0, max) : folded
  }
  /** Rewrite a ref-like token in page text, so a page cannot name a ref for the model to act on. */
  const unref = (text: string): string => {
    const chars = Array.from(text.normalize('NFKC'))
    const folded = chars.map((char) => {
      if (/^\p{Nd}$/u.test(char)) return '0'
      if (/^[\p{M}\p{Cf}]$/u.test(char)) return '~'
      const mapped = LOOKALIKE.get(char) ?? char.toLowerCase()
      return mapped.length === 1 ? mapped : '?'
    }).join('')
    const pattern = /r~*e~*f[~\s\p{P}\p{S}]*(?=0)/gu
    let out = ''
    let last = 0
    for (let match = pattern.exec(folded); match !== null; match = pattern.exec(folded)) {
      out += `${chars.slice(last, match.index).join('')}ref no `
      last = match.index + match[0].length
    }
    return `${out}${chars.slice(last).join('')}`
  }
  const quote = (text: string): string =>
    `"${unref(text).replace(/[\s\p{Cc}]+/gu, ' ').replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')}"`
  const tagOf = (element: Element): string => element.tagName.toLowerCase()
  const typeOf = (element: Element): string => (element.getAttribute('type') ?? '').toLowerCase()
  const isFileInput = (element: Element): boolean => tagOf(element) === 'input' && typeOf(element) === 'file'
  const firstRole = (element: Element): string => (element.getAttribute('role') ?? '').trim().replace(/\s.*$/su, '')
  const roleOf = (element: Element): string => {
    const explicit = firstRole(element).replace(/[^A-Za-z-]/gu, '')
    if (explicit !== '') return explicit
    if (element instanceof HTMLInputElement) return INPUT_ROLES.get(typeOf(element)) ?? 'textbox'
    if (element instanceof HTMLSelectElement) return element.multiple ? 'listbox' : 'combobox'
    return TAG_ROLES.get(tagOf(element)) ?? 'generic'
  }
  const interactive = (element: Element): boolean => {
    if (CONTROL_TAGS.has(tagOf(element)) || CONTROL_ROLES.has(firstRole(element))) return true
    if (element.hasAttribute('onclick') || element.hasAttribute('tabindex')) return true
    const editable = element.getAttribute('contenteditable')
    return editable === '' || editable === 'true' || editable === 'plaintext-only'
  }
  const landmark = (element: Element): boolean => LANDMARK_TAGS.has(tagOf(element)) || element.hasAttribute('role')
  const ownText = (element: Element): string => {
    let text = ''
    for (const child of Array.from(element.childNodes)) if (child instanceof Text) text += child.data
    return text.trim()
  }
  /** Text under an element: aria-labels and alt texts stand for their subtrees; `skipControls` leaves nested controls out. */
  const textOf = (root: Element, max: number, skipControls = false): string => {
    if (NO_TEXT.has(tagOf(root))) return ''
    let text = ''
    let visited = 0
    const stack: Node[] = [root]
    for (let node = stack.pop(); node !== undefined && text.length < max && visited < 300; node = stack.pop()) {
      visited += 1
      if (node.nodeType === Node.TEXT_NODE) {
        const part = clip(node.nodeValue, max)
        if (part !== '') text += ` ${part}`
        continue
      }
      if (!(node instanceof Element)) continue
      if (node !== root) {
        const tag = tagOf(node)
        if (NO_TEXT.has(tag) || skipControls && interactive(node)) continue
        const aria = node.getAttribute('aria-label')
        if (aria !== null && aria.trim() !== '') {
          text += ` ${aria.slice(0, max)}`
          continue
        }
        if (tag === 'img') {
          text += ` ${(node.getAttribute('alt') ?? '').slice(0, max)}`
          continue
        }
      }
      stack.push(...Array.from(node.childNodes).slice(0, 50).reverse())
    }
    return clip(text, max)
  }
  const byIds = (element: Element, attribute: string, max: number): string => {
    const ids = (element.getAttribute(attribute) ?? '').split(/\s+/u).filter(id => id !== '').slice(0, 3)
    // A walked element is connected, so its root is a shadow root or the document.
    const root = element.getRootNode()
    const scope = root instanceof ShadowRoot ? root : document
    return clip(ids.map(id => scope.getElementById(id)).filter(found => found !== null).map(found => textOf(found, max)).join(' '), max)
  }
  const labelsOf = (element: Element): readonly HTMLLabelElement[] => {
    const labelled = element instanceof HTMLInputElement || element instanceof HTMLSelectElement
      || element instanceof HTMLTextAreaElement || element instanceof HTMLButtonElement
    // `labels` is null only on a hidden input, which the walk skips; other elements have none.
    const labels = labelled ? element.labels : null
    return labels === null ? [] : Array.from(labels).slice(0, 3)
  }
  const labelText = (element: Element, max: number): string =>
    clip([byIds(element, 'aria-labelledby', max), ...labelsOf(element).map(label => ownText(label) || textOf(label, max, true))].join(' '), max)
  /** The element's name, and whether it came from the text of its subtree. */
  const nameOf = (element: Element): { readonly name: string; readonly fromText: boolean } => {
    const tag = tagOf(element)
    const plain = (name: string): { name: string; fromText: boolean } => ({ name: clip(name, 100), fromText: false })
    const aria = element.getAttribute('aria-label')
    if (aria !== null && aria.trim() !== '') return plain(aria)
    const labelled = labelText(element, 100)
    if (labelled !== '') return plain(labelled)
    if (element instanceof HTMLSelectElement) {
      const chosen = element.selectedOptions.item(0)?.textContent ?? ''
      if (chosen.trim() !== '') return plain(chosen)
    }
    for (const attribute of ['placeholder', 'title', 'alt']) {
      const value = element.getAttribute(attribute)
      if (value !== null && value.trim() !== '') return plain(value)
    }
    if (element instanceof HTMLInputElement) {
      const type = typeOf(element)
      const value = element.getAttribute('value')
      if ((type === 'submit' || type === 'button' || type === 'reset') && value !== null && value.trim() !== '') return plain(value)
      // A password never becomes a name: it would reach the model.
      if (!VALUELESS.has(type) && element.value.length < 50 && element.value.trim() !== '') return plain(element.value)
      return plain('')
    }
    if (tag === 'img' || tag === 'textarea') return plain('')
    if (/^h[1-6]$/u.test(tag)) return { name: clip(element.textContent, 100), fromText: true }
    if (interactive(element)) {
      const text = textOf(element, 100)
      if (text !== '') return { name: text, fromText: true }
    }
    const own = ownText(element)
    if (own.length >= 3) return plain(own.length > 100 ? `${own.slice(0, 97)}...` : own)
    return plain('')
  }
  const shown = (element: Element, style: CSSStyleDeclaration): boolean => {
    if (style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return false
    const box = element.getBoundingClientRect()
    return box.width > 0 && box.height > 0
  }
  const onScreen = (element: Element): boolean => {
    const box = element.getBoundingClientRect()
    return box.top < viewport.height && box.bottom > 0 && box.left < viewport.width && box.right > 0
  }
  const refFor = (element: Element): string => {
    const known = state.ids.get(element)
    if (known !== undefined && state.refs.get(known)?.deref() === element) return known
    next += 1
    const ref = `ref_${String(next)}`
    state.refs.set(ref, new WeakRef(element))
    state.ids.set(element, ref)
    return ref
  }
  const hasTwin = (element: Element): boolean => {
    const parent = element.parentElement
    if (parent === null || typeof element.className !== 'string' || element.className === '') return false
    return Array.from(parent.children).slice(0, 30)
      .some(sibling => sibling !== element && sibling.tagName === element.tagName && sibling.className === element.className)
  }
  /** Text of the repeated record the element sits in, which tells apart controls that share a name. */
  const containerOf = (element: Element): string => {
    let current = element
    let found: Element | null = null
    let crowded = false
    for (let level = 0; level < 6; level += 1) {
      const parent = current.parentElement
      if (parent === null || parent === document.body) break
      const record = RECORD_TAGS.has(tagOf(parent)) || RECORD_ROLES.has(firstRole(parent))
        || (hasTwin(parent) && textOf(parent, 40, true).replace(/[\s\d\p{P}\p{S}]/gu, '').length >= 3)
      if (record) {
        found = parent
        break
      }
      crowded = crowded || parent.getElementsByTagName(element.tagName).length > 3
      if (!crowded) found = parent
      current = parent
    }
    return found === null ? '' : textOf(found, 200)
  }
  const disabledOf = (element: Element): boolean => element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true'
  const detailOf = (element: Element, role: string, visible: boolean): Omit<AxNode, 'ref' | 'role' | 'name'> => {
    const control = interactive(element)
    const type = typeOf(element)
    const button = element instanceof HTMLInputElement && (type === 'submit' || type === 'button' || type === 'reset')
    const ids = ['id', 'name', 'data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy']
      .map(attribute => clip(element.getAttribute(attribute), 60)).filter(value => value !== '')
    const fields: [string, string][] = [
      ['aria', clip(element.getAttribute('aria-label'), 120)],
      ['label', labelText(element, 160)],
      ['title', clip(element.getAttribute('title'), 120)],
      ['alt', clip(element.getAttribute('alt'), 120)],
      ['value', button ? clip(element.getAttribute('value'), 120) : ''],
      ['text', control && !['input', 'select', 'textarea'].includes(tagOf(element)) ? textOf(element, 150) : ''],
      ['container', control || role === 'image' ? containerOf(element) : ''],
      ['ids', clip(ids.join(' '), 160)],
      ['describedby', byIds(element, 'aria-describedby', 120)],
    ]
    return {
      ...Object.fromEntries(fields.filter(([, value]) => value !== '').map(([key, value]) => [key, unref(value)])),
      visible,
      inViewport: onScreen(element),
      disabled: disabledOf(element),
    }
  }
  const optionsOf = (element: Element, max: number): HTMLOptionElement[] =>
    element instanceof HTMLSelectElement ? Array.from(element.options).slice(0, max) : []
  const record = (element: Element, ref: string, role: string, name: string, visible: boolean): void => {
    const href = element.getAttribute('href')
    const placeholder = element.getAttribute('placeholder')
    const options = optionsOf(element, 300).map(option => unref(clip(option.textContent, 100))).filter(text => text !== '')
    const node: AxNode = {
      ref, role, name: unref(name),
      ...href === null ? {} : { href: unref(clip(href, 200)) },
      ...placeholder === null ? {} : { placeholder: unref(clip(placeholder, 120)) },
      ...options.length === 0 ? {} : { options },
    }
    if (!partial && (Date.now() - started > input.budgetMs || detail > DETAIL_CHARS)) partial = true
    if (partial) {
      nodes.push(node)
      return
    }
    const extra = detailOf(element, role, visible)
    detail += JSON.stringify(extra).length
    nodes.push({ ...node, ...extra })
  }
  const describe = (element: Element, ref: string, role: string, name: string, level: number): void => {
    const indent = ' '.repeat(level)
    let line = `${indent}${role}`
    if (name !== '') line += ` ${quote(name)}`
    line += ` [${ref}]`
    const href = element.getAttribute('href')
    if (href !== null) line += ` href=${quote(clip(href, 200))}`
    const type = element.getAttribute('type')
    if (type !== null) line += ` type=${quote(type)}`
    const placeholder = element.getAttribute('placeholder')
    if (placeholder !== null && placeholder !== name) line += ` placeholder=${quote(placeholder)}`
    const states: string[] = []
    if (element instanceof HTMLInputElement && typeOf(element) === 'password') {
      // A password reaches no tool result; the line says only whether one is there.
      if (element.value !== '') states.push('filled')
    } else if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement && !VALUELESS.has(typeOf(element))) {
      const value = clip(element.value, 80)
      if (value !== '' && value !== name) line += ` value=${quote(value)}`
    }
    if (element.matches(':checked') || element.getAttribute('aria-checked') === 'true') states.push('checked')
    if (element.getAttribute('aria-selected') === 'true') states.push('selected')
    const expanded = element.getAttribute('aria-expanded')
    if (expanded === 'true') states.push('expanded')
    if (expanded === 'false') states.push('collapsed')
    if (element.matches(':required') || element.getAttribute('aria-required') === 'true') states.push('required')
    if (disabledOf(element)) states.push('disabled')
    if (states.length > 0) line += ` (${states.join(', ')})`
    lines.push(line)
    if (!(element instanceof HTMLSelectElement)) return
    for (const option of optionsOf(element, maxOptions)) {
      const text = clip(option.textContent, 100)
      let entry = `${indent} option`
      if (text !== '') entry += ` ${quote(text)}`
      if (option.selected) entry += ' (selected)'
      if (option.value !== '' && option.value !== text) entry += ` value=${quote(option.value)}`
      lines.push(entry)
    }
    const more = element.options.length - maxOptions
    if (more > 0) lines.push(`${indent} … ${String(more)} more options; type an option's label into this select to choose it`)
  }
  const childrenOf = (element: Element): Element[] => {
    if (element instanceof HTMLSlotElement) return element.assignedElements()
    return Array.from((element.shadowRoot ?? element).children)
  }
  const walk = (element: Element, level: number, domDepth: number, root: boolean, quiet: boolean): void => {
    if (capped || level > maxDepth || domDepth > MAX_DOM_DEPTH) return
    if (elements >= maxElements) {
      capped = true
      return
    }
    const tag = tagOf(element)
    if (SKIP.has(tag) || tag === 'input' && typeOf(element) === 'hidden') return
    const style = window.getComputedStyle(element)
    const gone = style.display === 'none' || !ariaShown && element.getAttribute('aria-hidden') === 'true'
    if (gone && !find && !root) {
      if (style.display !== 'none' && shown(element, style)) skipped.hidden = true
      return
    }
    const visible = !gone && shown(element, style)
    const control = interactive(element)
    const role = roleOf(element)
    let listed: boolean
    if (root) listed = true
    else if (find) listed = control || landmark(element) || role !== 'generic' && role !== 'image'
    else if (!visible || quiet && !control) listed = false
    else if (filter === 'interactive') listed = control && onScreen(element)
    else listed = control || landmark(element) || role !== 'generic' && role !== 'image'
    // Text elements join the tree by their words, so a name is needed for every candidate `all` and find may list.
    const named = listed || filter === 'all' && visible && !quiet || find ? nameOf(element) : { name: '', fromText: false }
    if (!listed && named.name !== '' && (find || filter === 'all' && visible && !quiet)) listed = true
    if (listed) {
      const ref = refFor(element)
      elements += 1
      if (isFileInput(element)) listedFiles.add(element)
      if (find) record(element, ref, role, named.name, visible)
      else describe(element, ref, role, named.name, level)
    }
    if (element instanceof HTMLSelectElement) return
    const below = listed ? level + 1 : level
    // A control or heading named by its own text already says what its plain descendants would.
    const hush = quiet || !find && listed && named.fromText
    for (const child of childrenOf(element)) walk(child, below, domDepth + 1, false, hush)
  }

  let start: Element | null = document.body
  let focus: 'unknown' | 'gone' | undefined
  if (input.focus !== undefined) {
    const held = state.refs.get(input.focus)
    const element = held?.deref()
    if (held === undefined) focus = 'unknown'
    else if (element === undefined || !element.isConnected) focus = 'gone'
    start = focus === undefined && element !== undefined ? element : null
  }
  if (start !== null) walk(start, 0, 0, input.focus !== undefined, false)
  // Meta Careers marks the region holding its whole page aria-hidden with no dialog over it (2026-12-09), so a tree listed
  // nothing on a page a person reads. A tree that lists nothing yet left out a region a person sees for its aria-hidden
  // alone walks again reading aria-hidden as shown; with a dialog open, the dialog is listed and the page behind stays out.
  if (start !== null && !find && elements === 0 && skipped.hidden) {
    ariaShown = true
    walk(start, 0, 0, input.focus !== undefined, false)
  }

  // A file input the page hides behind a styled button is still where an upload goes, so a whole-page tree lists it.
  if (start !== null && input.focus === undefined && !find) {
    for (const file of Array.from(document.querySelectorAll('input[type=file]')).slice(0, 10)) {
      if (listedFiles.has(file) || elements >= maxElements) continue
      const ref = refFor(file)
      elements += 1
      const { name } = nameOf(file)
      lines.push(`file-input${name === '' ? '' : ` ${quote(name)}`} [${ref}] (hidden)`)
    }
  }
  for (const [ref, held] of Array.from(state.refs)) if (held.deref() === undefined) state.refs.delete(ref)

  const full = lines.join('\n')
  let text = full
  let cut = false
  if (full.length > maxChars) {
    const end = full.lastIndexOf('\n', maxChars)
    text = full.slice(0, end <= 0 ? maxChars : end)
    cut = true
  }
  return {
    text,
    next,
    elements,
    capped,
    cut,
    total: full.length,
    viewport,
    ...focus === undefined ? {} : { focus },
    nodes,
    partial,
    ...ariaShown ? { ariaHiddenShown: true as const } : {},
  }
}
