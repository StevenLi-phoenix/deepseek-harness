/**
 * Setting a checkbox or radio from the text a type carries: "true" checks it and
 * "false" clears it, as Claude in Chrome's form_input takes a boolean. The state
 * is read inside the page; the change itself is a guarded click, so the page's
 * own handlers run and the box it draws is what a person's click reaches.
 *
 * @module @deepseek-ai/dsh-headless-browser/toggle
 */

/** How long a checkbox or radio gets to show the state a click asked for, as Claude in Chrome waits. */
export const TOGGLE_SETTLE_MS = 750

/** How often the state is read again while it settles. */
export const TOGGLE_POLL_MS = 50

/** A checkbox or radio a type can set, as the page shows it. */
export interface ToggleState {
  /** A radio is cleared only by choosing another of its group. */
  readonly kind: 'checkbox' | 'radio'
  /** Whether it is checked or selected. */
  readonly checked: boolean
  /** Whether a checkbox shows the mixed state, which a click leaves. */
  readonly mixed: boolean
  /** Whether the page disabled it. */
  readonly disabled: boolean
}

/**
 * The state a type's text asks a checkbox or radio for.
 * @param text - what the model typed.
 * @returns true for "true", false for "false" (case and surrounding space folded), nothing for any other text.
 */
export function toggleWanted(text: string): boolean | undefined {
  const word = text.trim().toLowerCase()
  if (word === 'true') return true
  return word === 'false' ? false : undefined
}

/**
 * Read a checkbox or radio inside the page: a native one, the control a `<label>`
 * names, or an element whose ARIA role makes it one. Playwright serialises this
 * function, so it must not reference anything outside itself.
 * @param element - the element a type named.
 * @returns its state, or nothing for any other element.
 */
export function readToggle(element: Element): ToggleState | null {
  const control = element instanceof HTMLLabelElement ? element.control : element
  if (control === null) return null
  if (control instanceof HTMLInputElement) {
    if (control.type !== 'checkbox' && control.type !== 'radio') return null
    return { kind: control.type, checked: control.checked, mixed: control.indeterminate, disabled: control.matches(':disabled') }
  }
  const role = (control.getAttribute('role') ?? '').trim().split(/\s+/u)[0]
  const kind = role === 'radio' || role === 'menuitemradio' ? 'radio'
    : role === 'checkbox' || role === 'switch' || role === 'menuitemcheckbox' ? 'checkbox'
      : undefined
  if (kind === undefined) return null
  const state = control.getAttribute('aria-checked')
  return { kind, checked: state === 'true', mixed: state === 'mixed', disabled: control.getAttribute('aria-disabled') === 'true' }
}

/**
 * Validate a toggle state that crossed the page boundary.
 * @param value - whatever `evaluate` returned.
 * @returns the state; nothing for a page answer that names no checkbox or radio.
 * @throws Error - when the answer is not a state at all.
 */
export function parseToggle(value: unknown): ToggleState | undefined {
  if (value === null) return undefined
  const record = (typeof value === 'object' ? value : {}) as Record<string, unknown>
  const { kind, checked, mixed, disabled } = record
  if ((kind !== 'checkbox' && kind !== 'radio') || typeof checked !== 'boolean' || typeof mixed !== 'boolean' || typeof disabled !== 'boolean') {
    throw new Error('the checkbox probe returned an answer that is not a checkbox state')
  }
  return { kind, checked, mixed, disabled }
}

/**
 * Name a state the way a person reads the control.
 * @param kind - checkbox or radio.
 * @param checked - whether it is checked.
 * @returns checked or unchecked for a checkbox, selected or not selected for a radio.
 */
export function stateWord(kind: ToggleState['kind'], checked: boolean): string {
  if (kind === 'radio') return checked ? 'selected' : 'not selected'
  return checked ? 'checked' : 'unchecked'
}

/**
 * Name the state a control shows now.
 * @param state - the control's state.
 * @returns mixed for a mixed checkbox, else {@link stateWord}.
 */
export function shownState(state: ToggleState): string {
  return state.mixed ? 'mixed' : stateWord(state.kind, state.checked)
}
