/**
 * Reading the keys `headless_browser_key` presses, as Claude in Chrome's key
 * action names them: space-separated keys or chords (`Backspace Backspace`,
 * `ctrl+a`, `Page_Down`), each mapped to the name Playwright's keyboard takes.
 * A chord's role decides what the session asks the action guard before the
 * press: an Enter or Space press activates the focused element like a click,
 * a printable character types into it, and every other key only moves.
 *
 * @module @deepseek-ai/dsh-headless-browser/keys
 */

import type { ClickModifier } from './session.ts'

/** One key or chord: the key pressed and the modifiers held through it. */
export interface KeyChord {
  /** Playwright's name for the key, or the one character it types. */
  readonly key: string
  /** The modifiers held through the press, in the order named. */
  readonly modifiers: readonly ClickModifier[]
}

/** Most times one call repeats its key sequence, as Claude in Chrome caps it. */
export const MAX_KEY_REPEAT = 100

/** Most keys and chords one call names. */
export const MAX_KEY_CHORDS = 100

/** The modifier names a chord or a click takes, Claude in Chrome's spellings among them, and the key each holds. */
export const MODIFIER_NAMES: ReadonlyMap<string, ClickModifier> = new Map<string, ClickModifier>([
  ['ctrl', 'Control'], ['control', 'Control'], ['alt', 'Alt'], ['option', 'Alt'], ['shift', 'Shift'],
  ['cmd', 'Meta'], ['command', 'Meta'], ['meta', 'Meta'], ['win', 'Meta'], ['windows', 'Meta'],
])

/** Named keys by their folded spelling (lower case, no `_` or `-`): Claude in Chrome's and xdotool's names among them. */
const NAMED_KEYS = new Map<string, string>([
  ['enter', 'Enter'], ['return', 'Enter'], ['tab', 'Tab'], ['escape', 'Escape'], ['esc', 'Escape'],
  ['backspace', 'Backspace'], ['delete', 'Delete'], ['del', 'Delete'], ['insert', 'Insert'], ['space', 'Space'],
  ['arrowup', 'ArrowUp'], ['arrowdown', 'ArrowDown'], ['arrowleft', 'ArrowLeft'], ['arrowright', 'ArrowRight'],
  ['up', 'ArrowUp'], ['down', 'ArrowDown'], ['left', 'ArrowLeft'], ['right', 'ArrowRight'],
  ['home', 'Home'], ['end', 'End'], ['pageup', 'PageUp'], ['pagedown', 'PageDown'], ['prior', 'PageUp'], ['next', 'PageDown'],
  ['shift', 'Shift'], ['ctrl', 'Control'], ['control', 'Control'], ['alt', 'Alt'], ['option', 'Alt'], ['cmd', 'Meta'], ['meta', 'Meta'],
  ['plus', '+'], ['minus', '-'], ['equal', '='], ['period', '.'], ['comma', ','], ['slash', '/'],
  ...Array.from({ length: 12 }, (_, index): [string, string] => [`f${String(index + 1)}`, `F${String(index + 1)}`]),
])

/** One character (one code point, so an emoji counts once): a key that types itself. */
const ONE_CHARACTER = /^.$/su

/** Keys whose chord with ctrl or cmd zooms the page in Chrome. */
const ZOOM_KEYS = new Set(['+', '=', '-', '0'])

/** One call's chords, or why it has none. */
export type KeysParse = { readonly ok: true; readonly chords: readonly KeyChord[] } | { readonly ok: false; readonly error: string }

/**
 * Read the keys one call names.
 * @param text - space-separated keys or chords joined with `+`.
 * @returns the chords in order, or the one thing wrong with the text.
 */
export function parseKeys(text: string): KeysParse {
  const parts = text.split(/\s+/u).filter(part => part !== '')
  if (parts.length === 0) return { ok: false, error: 'give the keys to press, separated by spaces, such as Enter or ctrl+a' }
  if (parts.length > MAX_KEY_CHORDS) return { ok: false, error: `give at most ${String(MAX_KEY_CHORDS)} keys; use repeat to press a sequence again` }
  const chords: KeyChord[] = []
  for (const part of parts) {
    const chord = parseChord(part)
    if (typeof chord === 'string') return { ok: false, error: chord }
    chords.push(chord)
  }
  return { ok: true, chords }
}

/**
 * Read one key or chord.
 * @param part - one space-free word of the call's text.
 * @returns the chord, or why it names no key.
 */
function parseChord(part: string): KeyChord | string {
  // A chord that ends in + presses the plus key itself (ctrl++); a lone + is that key too.
  const plus = part.length > 1 && part.endsWith('++')
  const names = plus ? [...part.slice(0, -2).split('+'), '+'] : part === '+' ? ['+'] : part.split('+')
  const modifiers: ClickModifier[] = []
  let key: string | undefined
  for (const [index, name] of names.entries()) {
    const modifier = index < names.length - 1 ? MODIFIER_NAMES.get(name.toLowerCase()) : undefined
    if (modifier !== undefined) {
      if (!modifiers.includes(modifier)) modifiers.push(modifier)
      continue
    }
    if (index < names.length - 1) return `unknown modifier "${name}" in ${part}: join ctrl, shift, alt, or cmd with + before the key, as in ctrl+shift+t`
    key = keyName(name)
  }
  if (key === undefined) return `unknown key "${part}": name a key such as Enter, Tab, Escape, Backspace, ArrowDown, PageDown, F5, or one character`
  if (ZOOM_KEYS.has(key) && (modifiers.includes('Control') || modifiers.includes('Meta'))) {
    return `${part} would zoom the page, which a key press does not do here; take a snapshot with a region to see part of the page larger`
  }
  return { key, modifiers }
}

/**
 * Playwright's name for one key.
 * @param name - the key as the call spelled it.
 * @returns the key's name, the one character itself, or nothing for a word that names no key.
 */
function keyName(name: string): string | undefined {
  if (ONE_CHARACTER.test(name)) return name
  const named = NAMED_KEYS.get(name.toLowerCase().replaceAll(/[_-]/gu, ''))
  if (named !== undefined) return named
  // Playwright's own code names: KeyA, Digit1, Numpad5, and the rest of its US layout.
  return /^(?:Key[A-Z]|Digit\d|Numpad\d)$/u.test(name) ? name : undefined
}

/** What a chord does to the element that has the focus. */
export type KeyRole = 'activate' | 'type' | 'move'

/**
 * What one chord does to the focused element, so the session asks the guard the right question first.
 * @param chord - one parsed chord.
 * @returns `activate` for Enter or Space (they press a focused button or link), `type` for a character typed with
 *   at most Shift held, and `move` for everything else.
 */
export function keyRole(chord: KeyChord): KeyRole {
  if (chord.key === 'Enter' || chord.key === 'Space' || chord.key === ' ') return 'activate'
  const typing = chord.modifiers.every(modifier => modifier === 'Shift')
  return typing && ONE_CHARACTER.test(chord.key) ? 'type' : 'move'
}

/**
 * The text a sequence types into a field, for the write check.
 * @param chords - the parsed chords.
 * @returns the characters of every `type` chord, in order.
 */
export function typedText(chords: readonly KeyChord[]): string {
  return chords.filter(chord => keyRole(chord) === 'type').map(chord => chord.key).join('')
}

/**
 * The name Playwright's `keyboard.press` takes for one chord.
 * @param chord - one parsed chord.
 * @returns the modifiers and the key joined with `+`, such as `Control+a`.
 */
export function chordName(chord: KeyChord): string {
  return [...chord.modifiers, chord.key].join('+')
}
