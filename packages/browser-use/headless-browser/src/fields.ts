/**
 * Naming a form field the way a person finds it: by the words of its label, or
 * of the question it sits under when the page ties no label to it (Lever writes
 * each custom question as a `<div>` above a bare `<textarea>`). One page-side
 * reader gives those words, the field's kind, whether it is drawn, and a
 * selector that matches only it; the `field=` selector engine and the errors
 * that list fields both use it, so a field a refusal names is one `field=` finds.
 *
 * @module @deepseek-ai/dsh-headless-browser/fields
 */

import type { Selectors } from 'playwright-core'

/** Name of the selector engine: `field=How did you hear` names the field labelled or asked that way. */
export const FIELD_ENGINE = 'field'

/** The elements a person fills or chooses in a form: what `field=` searches and what a field listing reads. */
export const FIELD_SELECTOR = [
  'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image])',
  'textarea', 'select', '[contenteditable=""]', '[contenteditable="true"]',
  '[role="textbox"]', '[role="combobox"]', '[role="searchbox"]', '[role="spinbutton"]',
  '[role="checkbox"]', '[role="radio"]', '[role="switch"]', '[role="listbox"]',
  // Workday draws a choice as <button aria-haspopup="listbox">Select One</button> beside a hidden text input that holds it.
  '[aria-haspopup="listbox"]',
].join(', ')

/** What kind of control a field is, which decides the fields a refusal offers in its place. */
export type FieldKind = 'textbox' | 'combobox' | 'checkbox' | 'radio' | 'other'

/** One field as the page reports it. */
export interface FieldFacts {
  /** The words a person reads for it: its own label, the question around it, then its placeholder and title; folded. */
  readonly words: readonly string[]
  /** Its kind. */
  readonly kind: FieldKind
  /** Whether it is drawn: a box, no hiding style, and no `aria-hidden` ancestor. */
  readonly visible: boolean
  /** `#id`, or `tag[name="…"]`, when that matches only this field in its document. */
  readonly selector?: string
}

/**
 * Read one field. Playwright serialises this function and the `field=` engine
 * embeds its source, so it must not reference anything outside itself.
 *
 * Its own label comes first, then the question around it, then its placeholder
 * and title. The question is the text of the largest ancestor (six levels at
 * most) that holds no other field, without the field's own text; a radio or
 * checkbox gets its own label, and after it the question of its group (a fieldset's
 * legend, an ARIA group's name, or the text around the inputs that share its name)
 * with that label appended, since the question belongs to the whole group and only
 * its own label tells one choice from another.
 * @param element - the field.
 * @param fields - {@link FIELD_SELECTOR}.
 * @returns its words, kind, whether it is drawn, and a selector for it alone.
 */
export function readField(element: Element, fields: string): FieldFacts {
  const doc = element.ownerDocument
  const fold = (text: string | null | undefined): string => (text ?? '').replace(/\s+/gu, ' ').trim()
  const textOutside = (root: Element, ...skips: readonly Element[]): string => {
    const parts: string[] = []
    const walker = doc.createTreeWalker(root, 4)
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const parent = node.parentElement
      if (parent === null || skips.some(skip => skip.contains(parent)) || parent.closest('script, style, noscript, template, option') !== null) continue
      parts.push((node as Text).data)
    }
    return fold(parts.join(' '))
  }
  const tag = element.tagName.toLowerCase()
  const type = element instanceof HTMLInputElement ? element.type : ''
  const role = element.getAttribute('role')
  const kind: FieldKind = type === 'checkbox' || role === 'checkbox' || role === 'switch'
    ? 'checkbox'
    : type === 'radio' || role === 'radio'
      ? 'radio'
      : tag === 'select' || role === 'combobox' || role === 'listbox' || element.getAttribute('aria-haspopup') === 'listbox'
        || ['list', 'both'].includes(element.getAttribute('aria-autocomplete') ?? '')
        ? 'combobox'
        : tag === 'textarea' || tag === 'input'
          || role === 'textbox' || role === 'searchbox' || role === 'spinbutton'
          || (element instanceof HTMLElement && element.isContentEditable)
          ? 'textbox'
          : 'other'
  const words: string[] = []
  const push = (text: string | null | undefined): void => {
    const folded = fold(text)
    if (folded !== '' && !words.includes(folded)) words.push(folded)
  }
  const labelledBy = element.getAttribute('aria-labelledby')
  if (labelledBy !== null) push(labelledBy.split(/\s+/u).map(id => doc.getElementById(id)?.textContent ?? '').join(' '))
  push(element.getAttribute('aria-label'))
  const labels = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
    || element instanceof HTMLButtonElement
    ? Array.from(element.labels ?? [])
    : []
  for (const label of labels) push(textOutside(label, element))
  // Ashby's yes/no question points its label at the hidden checkbox's name, not at an id that exists.
  if (labels.length === 0 && element instanceof HTMLInputElement && element.name !== '' && doc.getElementById(element.name) === null) {
    for (const label of Array.from(doc.querySelectorAll('label[for]'))) {
      if (label.getAttribute('for') === element.name) push(label.textContent)
    }
  }
  const top = (candidate: Element): boolean => candidate === doc.body || candidate === doc.documentElement
  // The question a checkbox or radio belongs to: the name of its fieldset or ARIA group (a legend, `aria-labelledby`,
  // `aria-label`), else the text around all the inputs that share its name when no other field is among them (Workday's
  // Yes/No radios), without the choices' own labels.
  const groupQuestion = (): string => {
    const group = element.closest('fieldset, [role="radiogroup"], [role="group"]')
    if (group !== null) {
      const named = (group.getAttribute('aria-labelledby') ?? '').split(/\s+/u).map(id => doc.getElementById(id)?.textContent ?? '').join(' ')
      return fold(named) || fold(group.getAttribute('aria-label')) || fold(group.querySelector('legend')?.textContent)
    }
    if (!(element instanceof HTMLInputElement) || element.name === '') return ''
    const members = Array.from(doc.querySelectorAll('input')).filter(other => other.type === element.type && other.name === element.name)
    if (members.length < 2) return ''
    let around: Element = element
    while (around.parentElement !== null && !members.every(member => around.contains(member))) around = around.parentElement
    let question: Element | undefined
    for (let node: Element | null = around, depth = 0; node !== null && depth < 4 && !top(node); depth += 1, node = node.parentElement) {
      if (Array.from(node.querySelectorAll(fields)).some(other => !members.some(member => member === other))) break
      question = node
    }
    const choices = [...members, ...Array.from(doc.querySelectorAll('label')).filter(label => members.some(member => label.control === member))]
    return question === undefined ? '' : textOutside(question, ...choices).slice(0, 300)
  }
  if (kind !== 'checkbox' && kind !== 'radio') {
    let question: Element | undefined
    let node = element.parentElement
    // Some inputs ask no question of their own: a choice button's value input with no box (Workday keeps the choice
    // in one beside the button), and a widget's read-only presentation input (Dojo's validation icon at ADP).
    const chooser = element.getAttribute('aria-haspopup') === 'listbox'
    const boxed = (rect: DOMRect): boolean => rect.width > 0 && rect.height > 0
    const decor = (other: Element): boolean => other.getAttribute('role') === 'presentation' && other.hasAttribute('readonly')
    const drawn = (other: Element): boolean => !decor(other)
      && (!chooser || other.tagName !== 'INPUT' || boxed(other.getBoundingClientRect()))
    for (let depth = 0; node !== null && depth < 6 && !top(node); depth += 1, node = node.parentElement) {
      const others = Array.from(node.querySelectorAll(fields))
        .filter(other => other !== element && !element.contains(other) && !other.contains(element) && drawn(other))
      if (others.length > 0) break
      question = node
    }
    if (question !== undefined) push(textOutside(question, element).slice(0, 300))
  } else {
    // A choice is named by its own label first; the question its whole group answers follows, with each label after it
    // ("Have you worked here? No"), so `field=<question> No` names one choice and the question alone names the group.
    const answers = [...words]
    const question = groupQuestion()
    if (question !== '') {
      if (answers.length === 0) push(question)
      for (const answer of answers) push(`${question} ${answer}`)
    }
  }
  // A placeholder or tooltip names a field less surely than the question it sits under ("Type here..." at Ashby).
  push(element.getAttribute('placeholder'))
  push(element.getAttribute('title'))
  const box = element.getBoundingClientRect()
  const styled = !('checkVisibility' in element)
    || element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true })
  const visible = box.width > 0 && box.height > 0 && styled && element.closest('[aria-hidden="true"]') === null
  // A DOM without CSS.escape (a test document) gets a backslash before every character outside [\w-].
  const cssEscape = (globalThis as { CSS?: { escape?: (value: string) => string } }).CSS?.escape
  const escape = (value: string): string => (cssEscape === undefined ? value.replace(/[^\w-]/gu, '\\$&') : cssEscape(value))
  const only = (selector: string): boolean => {
    try {
      return doc.querySelectorAll(selector).length === 1
    } catch {
      return false
    }
  }
  const byId = element.id === '' ? undefined : `#${escape(element.id)}`
  const name = element.getAttribute('name')
  const byName = name === null || name === '' ? undefined : `${tag}[name="${name.replace(/["\\]/gu, '\\$&')}"]`
  // Inside a shadow root (SmartRecruiters' <spl-input id="first-name-input"> holds an <input id="first-name-input">)
  // an id is no address: Playwright's CSS pierces shadow roots and finds the host too.
  const inShadow = element.getRootNode() !== doc
  const selector = inShadow
    ? undefined
    : byId !== undefined && only(byId) ? byId : byName !== undefined && only(byName) ? byName : undefined
  return { words, kind, visible, ...selector === undefined ? {} : { selector } }
}

/** The kinds {@link readField} reports. */
const KINDS: readonly FieldKind[] = ['textbox', 'combobox', 'checkbox', 'radio', 'other']

/**
 * Validate a field that crossed the page boundary.
 * @param value - whatever `evaluate` returned.
 * @returns the field, when every part is shaped like one.
 * @throws Error - when a part is missing or mistyped.
 */
export function readFieldFacts(value: unknown): FieldFacts {
  if (typeof value !== 'object' || value === null) throw new Error('the field reader returned no object')
  const { words, kind, visible, selector } = value as Record<string, unknown>
  if (!Array.isArray(words) || !words.every((entry: unknown): entry is string => typeof entry === 'string')) {
    throw new Error('the field reader returned no words')
  }
  const known = KINDS.find(entry => entry === kind)
  if (known === undefined || typeof visible !== 'boolean') throw new Error('the field reader returned no kind or visibility')
  if (selector !== undefined && typeof selector !== 'string') throw new Error('the field reader returned a selector that is no string')
  return { words, kind: known, visible, ...selector === undefined ? {} : { selector } }
}

/** A Playwright selector engine: the elements one selector body names under a root. */
export interface SelectorEngine {
  query(root: Element | Document, body: string): Element | null
  queryAll(root: Element | Document, body: string): Element[]
}

/**
 * The `field=` engine: the fields under a root whose words, as {@link readField}
 * reads them, contain the selector's words, case-insensitively with whitespace
 * folded and asterisks (required markers) ignored, open shadow roots included; when some
 * field's words are exactly the selector's, only those fields match. A body
 * in quotes is taken without them. The engine runs in the page,
 * so this factory gets the reader and the field list as arguments and must not
 * reference anything outside itself.
 * @param read - {@link readField}.
 * @param fields - {@link FIELD_SELECTOR}.
 * @returns the engine.
 */
export function createFieldEngine(read: typeof readField, fields: string): SelectorEngine {
  // A required marker drawn by CSS (`label::after { content: "*" }`) is in the accessible name a
  // snapshot shows ("First name *") but not in the label's text, so neither side keeps asterisks.
  const bare = (text: string): string => text.replace(/\*/gu, ' ').replace(/\s+/gu, ' ').trim().toLowerCase()
  const wanted = (body: string): string => {
    const trimmed = body.trim()
    return bare(trimmed.replace(/^(["'])(.*)\1$/su, (_whole: string, _quote: string, inner: string) => inner.replace(/\\(.)/gu, '$1')))
  }
  // Web-component forms (SmartRecruiters' spl-input) keep the input and its label in an open shadow root.
  const deep = (root: Element | Document | ShadowRoot): Element[] => {
    const found = Array.from(root.querySelectorAll(fields))
    const hosts = Array.from(root.querySelectorAll('*'))
    if (root instanceof Element) hosts.unshift(root)
    for (const host of hosts) if (host.shadowRoot !== null) found.push(...deep(host.shadowRoot))
    return found
  }
  const queryAll = (root: Element | Document, body: string): Element[] => {
    const want = wanted(body)
    if (want === '') return []
    const matched = deep(root).map(element => ({ element, words: read(element, fields).words.map(bare) }))
      .filter(entry => entry.words.some(words => words.includes(want)))
    // A field whose own words are exactly the selector's is the one meant: field=Email names the Email box, not a
    // question that mentions email further on (Lucid's SMS consent question).
    const exact = matched.filter(entry => entry.words.includes(want))
    return (exact.length > 0 ? exact : matched).map(entry => entry.element)
  }
  return { queryAll, query: (root, body) => queryAll(root, body)[0] ?? null }
}

/** The button that answers a yes/no question, and its words. */
export interface YesNoOption {
  readonly selector: string
  readonly label: string
}

/**
 * Runs in the page: the aria-pressed button beside a named hidden checkbox whose words are the answer.
 * @param node - the element a selector resolved to.
 * @param text - the answer.
 * @returns a selector for that button and its words, or null.
 */
export function yesNoOption(node: Element, text: string): YesNoOption | null {
  if (!node.matches('input[type=checkbox][name]:not([name=""])')) return null
  const name = node.getAttribute('name') as string
  const want = text.trim().toLowerCase()
  const button = Array.from((node.parentElement as HTMLElement).querySelectorAll<HTMLElement>(':scope > button[aria-pressed]'))
    .find(candidate => candidate.textContent.trim().toLowerCase() === want)
  if (button === undefined) return null
  const label = button.textContent.trim()
  return { selector: `*:has(> input[type=checkbox][name=${JSON.stringify(name)}]) > button:text-is(${JSON.stringify(label)})`, label }
}

/**
 * Quote a `field=` selector's words so Playwright reads them as one string. Its
 * selector parser takes a quote mark in the body of any engine but `text=` as the
 * start of a quoted string, so the apostrophe in `field=Roblox's Privacy Notice`
 * swallows the ` >> nth=0` that `locator.nth()` and `first()` append, and the
 * locator then matches nothing until it times out. A body without quote marks, a
 * body already in one pair of quotes, and every other selector pass unchanged.
 * @param selector - the model's selector.
 * @returns the selector Playwright is given.
 */
export function quoteFieldSelector(selector: string): string {
  const body = /^\s*field\s*=(.*)$/su.exec(selector)?.[1]?.trim()
  if (body === undefined || !/["'`]/u.test(body) || /^(["'])(?:\\.|(?!\1).)*\1$/su.test(body)) return selector
  return `${FIELD_ENGINE}="${body.replace(/["\\]/gu, '\\$&')}"`
}

/** Registrations already made in this process; Playwright refuses a second one under the same name. */
let registered: Promise<void> | undefined

/**
 * Register the `field=` engine with Playwright once per process, before the
 * first context opens. It runs as a content script, so the page's own script
 * cannot change what it sees of the page's functions.
 * @param selectors - Playwright's selector registry.
 * @returns when the engine is registered.
 */
export async function registerFieldEngine(selectors: Pick<Selectors, 'register'>): Promise<void> {
  registered ??= selectors.register(FIELD_ENGINE, {
    content: `(${createFieldEngine.toString()})(${readField.toString()}, ${JSON.stringify(FIELD_SELECTOR)})`,
  }, { contentScript: true }).catch((error: unknown) => {
    // Another copy of this module in the same process (a test runner's) registered it first.
    if (error instanceof Error && /already registered/u.test(error.message)) return
    registered = undefined
    throw error
  })
  await registered
}
