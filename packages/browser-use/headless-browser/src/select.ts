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
