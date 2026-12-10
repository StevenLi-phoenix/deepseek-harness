/**
 * Choosing an option of a native `<select>` from the text a model typed. A
 * model names the option a person reads ("United States"), or sometimes the
 * value behind it ("US"); the label wins, then the value, then one option the
 * text uniquely starts or appears in, so "United" picks "United States" only
 * when no "United Kingdom" competes. Disabled options are never chosen.
 *
 * @module @deepseek-ai/dsh-headless-browser/select
 */

import { stripInvisible } from './visible-text.ts'

/** One option as the page lists it. */
export interface SelectOption {
  /** The text a person reads. */
  readonly label: string
  /** The value the form submits. */
  readonly value: string
  /** Whether the option is disabled. */
  readonly disabled: boolean
}

/**
 * Read the options of a `<select>` inside the page. Playwright serialises this
 * function, so it must not reference anything outside itself.
 * @param element - the select element.
 * @returns every option, in order; nothing for any other element.
 */
export function readOptions(element: Element): SelectOption[] {
  if (!(element instanceof HTMLSelectElement)) return []
  return Array.from(element.options).map(option => ({ label: option.label, value: option.value, disabled: option.disabled }))
}

/**
 * Whether an element is a searchable dropdown's text input: an `input` that
 * names itself a combobox or autocompletes from a list (react-select carries
 * only `aria-autocomplete="list"`). Playwright serialises this function.
 * @param element - the element a type resolved to.
 * @returns true for a combobox input.
 */
export function isComboboxInput(element: Element): boolean {
  if (!(element instanceof HTMLInputElement)) return false
  return element.getAttribute('role') === 'combobox' || ['list', 'both'].includes(element.getAttribute('aria-autocomplete') ?? '')
}

/**
 * The visible options of the list a combobox input controls, read inside the
 * page. The list is the element `aria-controls` (or `aria-owns`) names, and an
 * option is a visible `[role=option]` in it; its `value` carries the option's
 * id so the host can click it. Playwright serialises this function.
 * @param input - the combobox input.
 * @param useLocalList - allow an unlinked listbox inside the title input's wrapper.
 * @returns the options in order; nothing while the list is closed or empty.
 */
export function readComboboxOptions(input: Element, useLocalList = false): SelectOption[] {
  const id = input.getAttribute('aria-controls') ?? input.getAttribute('aria-owns')
  const root = input.getRootNode()
  const linked = !id ? null : (root instanceof ShadowRoot ? root.getElementById(id) : null) ?? input.ownerDocument.getElementById(id)
  const nearby = useLocalList ? input.closest('.c-spl-input-wrapper')?.querySelectorAll('[role="listbox"]') : undefined
  const list = linked ?? (nearby?.length === 1 ? nearby[0] : undefined)
  if (list === undefined) return []
  return Array.from(list.querySelectorAll('[role="option"]'))
    .filter((option) => {
      const box = option.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && option.id !== ''
    })
    .map(option => ({
      label: option.textContent.replace(/\s+/gu, ' ').trim(),
      value: option.id,
      disabled: option.getAttribute('aria-disabled') === 'true',
    }))
    .filter(option => !useLocalList || !/^no suggestions available\.?$/iu.test(option.label))
}

/**
 * Whether a type's target is a button or combobox that opens a list instead of taking text: Workday's "How Did You Hear
 * About Us?" is a `<button aria-haspopup="listbox">` that opens a searchable, layered multiselect. Playwright serialises
 * this function.
 * @param element - the element a type resolved to.
 * @returns true for a non-editable element that names itself a listbox button or a combobox.
 */
export function isPickerTrigger(element: Element): boolean {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return false
  return element.closest('[contenteditable=""], [contenteditable="true"]') === null
    && element.matches('[aria-haspopup="listbox"], [aria-haspopup="true"], [role="combobox"]')
}

/**
 * Whether a picker's list is already open (an earlier type opened it and chose a group with a deeper list).
 * Playwright serialises this function.
 * @param element - the picker's trigger.
 * @returns true when the trigger reports `aria-expanded="true"`.
 */
export function isPickerOpen(element: Element): boolean {
  return element.getAttribute('aria-expanded') === 'true'
}

/**
 * The visible choices of the list a picker opened, wherever the page draws it (a popup is often a sibling of `<body>`).
 * Each is tagged `data-dsh-option="<value>"` so the host can click it; the tags of the previous read are removed first,
 * since a list closed since (iCIMS hides its phone-code list and keeps it in the page) would otherwise still answer to
 * the same value. Playwright serialises this function.
 * @returns the choices in order; nothing while the list is closed.
 */
export function readPickerOptions(): SelectOption[] {
  for (const node of Array.from(document.querySelectorAll('[data-dsh-option]'))) node.removeAttribute('data-dsh-option')
  const found: SelectOption[] = []
  for (const node of Array.from(document.querySelectorAll(
    '[role="option"], [role="menuitem"], [role="menuitemradio"], [data-automation-id="promptOption"]',
  ))) {
    const box = node.getBoundingClientRect()
    const label = node.textContent.replace(/\s+/gu, ' ').trim()
    if (box.width <= 0 || box.height <= 0 || label === '') continue
    const value = String(found.length)
    node.setAttribute('data-dsh-option', value)
    found.push({ label, value, disabled: node.getAttribute('aria-disabled') === 'true' })
  }
  return found
}

/**
 * The search box a picker's popup opened: the focused text input, else a visible search input. Playwright serialises
 * this function.
 * @returns the input, or nothing when the popup has no search box.
 */
export function findPickerSearch(): Element | null {
  const typable = (node: Element | null): boolean => node instanceof HTMLInputElement && !node.readOnly
    && /^(?:text|search)$/u.test(node.type) && node.getBoundingClientRect().width > 0
  if (typable(document.activeElement)) return document.activeElement
  return Array.from(document.querySelectorAll('input[data-automation-id="searchBox"], input[type="search"], input[role="searchbox"]'))
    .find(node => typable(node)) ?? null
}

/** Where a choice stands after it was clicked. */
export type PickerChoice = 'selected' | 'deeper' | 'unconfirmed'

/**
 * What a click on a picker's option did: the option reads selected (`aria-selected` or `aria-checked`), or the list closed and
 * the control now shows the option's words (the trigger's own text, or the pill Workday draws beside it); else a list
 * still open means the choice has children to pick from, and a closed list that shows nothing means the click chose
 * nothing. Playwright serialises this function.
 * @param trigger - the picker's trigger.
 * @param label - the option's text.
 * @returns the state.
 */
export function readPickerChoice(trigger: Element, label: string): PickerChoice {
  const options = Array.from(document.querySelectorAll(
    '[role="option"], [role="menuitem"], [role="menuitemradio"], [data-automation-id="promptOption"]',
  )).filter(node => node.getBoundingClientRect().width > 0)
  const wanted = label.toLowerCase()
  const read = (node: Node): string => {
    if (!(node instanceof Element)) return node instanceof Text ? node.data : ''
    if (node.matches('[role="listbox"], [role="menu"], [role="option"], [role="menuitem"], script, style') || getComputedStyle(node).display === 'none') return ''
    return Array.from(node.childNodes).map(read).join(' ')
  }
  const named = options.find(node => node.textContent.replace(/\s+/gu, ' ').trim().toLowerCase() === wanted)
  if (named !== undefined && ['aria-selected', 'aria-checked'].some(name => named.getAttribute(name) === 'true')) return 'selected'
  if (options.length > 0) return 'deeper'
  const container = trigger.closest('[data-automation-id="multiSelectContainer"]') ?? trigger.parentElement ?? trigger
  return read(container).replace(/\s+/gu, ' ').toLowerCase().includes(wanted) ? 'selected' : 'unconfirmed'
}

/**
 * The suggestions of a web-component autocomplete whose list lives in a shadow root above the input (SmartRecruiters'
 * `spl-autocomplete`: the input sits in the shadow root of an `spl-input`, the listbox in that of the autocomplete
 * around it, and each entry is a `spl-select-option` host whose `role=option` is one more shadow root down, so neither
 * `aria-controls` looked up beside the input nor a `[role=option]` query reaches it). Playwright serialises this
 * function, so it must not reference anything outside itself: it answers both questions below.
 * @param input - the combobox input.
 * @param wanted - nothing to read the list; with one, the suggestion's place in the list and its text, to get its element.
 * @returns the visible suggestions in order (nothing while the list is closed or says "No suggestions available"), or
 *   with `wanted` that suggestion's element, or nothing when the list changed since it was read.
 */
export function suggestionList(input: Element, wanted?: SuggestionPlace): Suggestion[] | Element | undefined {
  const id = input.getAttribute('aria-controls')
  const none = wanted === undefined ? [] : undefined
  if (id === null || id === '') return none
  let scope: Node | null = input.getRootNode()
  let list: Element | null = null
  while (list === null && (scope instanceof ShadowRoot || scope instanceof Document)) {
    list = scope.getElementById(id)
    scope = scope instanceof ShadowRoot ? scope.host.getRootNode() : null
  }
  if (list === null || list.getAttribute('role') !== 'listbox') return none
  const read = (host: Element): string => host.textContent.replace(/\s+/gu, ' ').trim()
  const hosts = Array.from(list.querySelectorAll('spl-select-option')).filter((host) => {
    const box = host.getBoundingClientRect()
    const label = read(host)
    return box.width > 0 && box.height > 0 && label !== '' && !/^no suggestions available\.?$/iu.test(label)
  })
  if (wanted !== undefined) {
    const host = hosts[wanted.index]
    return host !== undefined && read(host) === wanted.label ? host : undefined
  }
  // SmartRecruiters marks the entry that offers the typed text as it stands with this value.
  return hosts.map(host => ({ label: read(host), custom: host.getAttribute('value') === '#spl-custom-option' }))
}

/** Where an entry of the list stands, and what it said there. */
export interface SuggestionPlace {
  /** Its place in the list. */
  readonly index: number
  /** Its text. */
  readonly label: string
}

/** One entry of a web-component autocomplete's list. */
export interface Suggestion {
  /** The text a person reads. */
  readonly label: string
  /** Whether it offers the text the person typed, as typed, rather than a title the site suggests. */
  readonly custom: boolean
}

/**
 * The suggestion that names a typed title: the site's own entry with exactly that text, else the entry that offers
 * the typed text itself (SmartRecruiters drops a free-typed title on blur, and clicking that entry is what keeps it).
 * @param suggestions - the list, in order.
 * @param title - the title that was typed.
 * @returns the suggestion's index, or nothing when no entry reads as the title or several site entries do.
 */
export function matchSuggestion(suggestions: readonly Suggestion[], title: string): number | undefined {
  const wanted = normalise(title)
  const named = suggestions.flatMap((suggestion, index) => normalise(suggestion.label) === wanted ? [{ suggestion, index }] : [])
  const own = named.filter(entry => !entry.suggestion.custom)
  if (own.length > 0) return own.length === 1 ? own[0]?.index : undefined
  return named.length === 1 ? named[0]?.index : undefined
}

/**
 * Validate options that crossed the page boundary.
 * @param value - whatever `evaluate` returned.
 * @returns the options, when every entry is shaped like one.
 * @throws Error - when an entry is not an option.
 */
export function readSelectOptions(value: unknown): readonly SelectOption[] {
  if (!Array.isArray(value)) throw new Error('the option probe returned no list')
  return value.map((entry: unknown) => {
    const record = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>
    const { label, value: optionValue, disabled } = record
    if (typeof label !== 'string' || typeof optionValue !== 'string' || typeof disabled !== 'boolean') {
      throw new Error('the option probe returned an entry that is not an option')
    }
    return { label, value: optionValue, disabled }
  })
}

/**
 * The option a typed text names.
 * @param options - the select's options, in order.
 * @param text - what the model typed.
 * @returns the option's index, or nothing when no option, or more than one, matches.
 */
export function matchOption(options: readonly SelectOption[], text: string): number | undefined {
  const wanted = normalise(text)
  if (wanted === '') return undefined
  const enabled = options.map((option, index) => ({ option, index })).filter(entry => !entry.option.disabled)
  const unique = (found: readonly { readonly index: number }[]): number | undefined => (found.length === 1 ? found[0]?.index : undefined)
  const label = enabled.find(entry => normalise(entry.option.label) === wanted)
  if (label !== undefined) return label.index
  const value = enabled.find(entry => entry.option.value.trim().toLowerCase() === wanted)
  if (value !== undefined) return value.index
  return unique(enabled.filter(entry => normalise(entry.option.label).startsWith(wanted)))
    ?? unique(enabled.filter(entry => normalise(entry.option.label).includes(wanted)))
}

/** Most options a miss lists; a longer list ends with how many more there are. */
export const MAX_LISTED_OPTIONS = 20

/** Most characters of one listed option's label or value. */
const MAX_OPTION_TEXT = 60

/**
 * Say that no single option matches, and list the options in Claude in Chrome's words, so the next type can name one
 * without reading the select: the enabled options the text appears in when it named several, else every enabled
 * option, {@link MAX_LISTED_OPTIONS} at most, leaving out a placeholder with a blank value. A value follows its label
 * only when the two differ.
 * @param ref - the selector or accessibility id the type named.
 * @param options - the select's options, in order.
 * @param text - what the model typed.
 * @returns the error message.
 */
export function optionMiss(ref: string, options: readonly SelectOption[], text: string): string {
  const wanted = normalise(text)
  // A blank value is the placeholder ("Select…") a person reads as no answer.
  const enabled = options.filter(option => !option.disabled && option.value !== '')
  const missed = `Option ${JSON.stringify(text)} not found in ${ref}`
  if (enabled.length === 0) return `${missed}: it has no option that can be chosen.`
  const near = wanted === '' ? [] : enabled.filter(option => normalise(option.label).includes(wanted))
  const listed = near.length > 1 ? near : enabled
  const quoted = (words: string): string => JSON.stringify(clip(fold(words)))
  const shown = listed.slice(0, MAX_LISTED_OPTIONS).map(option => normalise(option.value) === normalise(option.label)
    ? quoted(option.label)
    : `${quoted(option.label)} (value: ${quoted(option.value)})`)
  const more = listed.length > MAX_LISTED_OPTIONS ? `, and ${String(listed.length - MAX_LISTED_OPTIONS)} more` : ''
  return `${missed}. ${near.length > 1 ? 'Options it appears in' : 'Available options'}: ${shown.join(', ')}${more}. Type one of them.`
}

/** Page text with what a person cannot see removed and runs of whitespace folded to one space. */
function fold(text: string): string {
  return stripInvisible(text).replace(/\s+/gu, ' ').trim()
}

/** Text cut to {@link MAX_OPTION_TEXT} characters. */
function clip(text: string): string {
  return text.length > MAX_OPTION_TEXT ? `${text.slice(0, MAX_OPTION_TEXT - 1)}…` : text
}

/** Lowercase text with runs of whitespace folded to one space. */
function normalise(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().toLowerCase()
}
