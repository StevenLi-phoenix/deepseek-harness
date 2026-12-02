/**
 * Reading the keys a key press names: Claude in Chrome's and xdotool's key
 * names, chords, the zoom chords it refuses, and what each chord does to the
 * focused element.
 */

import { describe, expect, it } from 'vitest'
import { chordName, keyRole, MAX_KEY_CHORDS, parseKeys, typedText, type KeyChord } from '../src/keys.ts'

/** The chords a text names, or the test fails with the parse error. */
function chords(text: string): readonly KeyChord[] {
  const parsed = parseKeys(text)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.chords
}

describe('reading keys', () => {
  it('maps Claude in Chrome and xdotool names to the keys Playwright presses', () => {
    expect(chords('Return BackSpace Page_Down page-up esc Del  space Up F5 KeyA Digit1 Numpad5 plus').map(chordName)).toEqual([
      'Enter', 'Backspace', 'PageDown', 'PageUp', 'Escape', 'Delete', 'Space', 'ArrowUp', 'F5', 'KeyA', 'Digit1', 'Numpad5', '+',
    ])
    expect(chords('a A é 中 😀').map(chordName)).toEqual(['a', 'A', 'é', '中', '😀'])
  })

  it('joins modifiers to the key in the order named, once each, and presses a lone modifier or + as a key', () => {
    expect(chords('ctrl+a cmd+shift+T Alt+Tab option+left ctrl+ctrl+c win+d').map(chordName)).toEqual([
      'Control+a', 'Meta+Shift+T', 'Alt+Tab', 'Alt+ArrowLeft', 'Control+c', 'Meta+d',
    ])
    expect(chords('shift ctrl+shift + shift++').map(chordName)).toEqual(['Shift', 'Control+Shift', '+', 'Shift++'])
  })

  it('refuses an empty text, too many keys, an unknown key or modifier, and the page zoom chords', () => {
    expect(parseKeys('  ')).toEqual({ ok: false, error: 'give the keys to press, separated by spaces, such as Enter or ctrl+a' })
    expect(parseKeys(Array.from({ length: MAX_KEY_CHORDS + 1 }, () => 'a').join(' '))).toMatchObject({ ok: false, error: expect.stringContaining('at most 100 keys') as string })
    expect(parseKeys('Enter Bogus')).toMatchObject({ ok: false, error: expect.stringContaining('unknown key "Bogus"') as string })
    expect(parseKeys('ctrl+')).toMatchObject({ ok: false, error: expect.stringContaining('unknown key "ctrl+"') as string })
    expect(parseKeys('hyper+a')).toMatchObject({ ok: false, error: expect.stringContaining('unknown modifier "hyper" in hyper+a') as string })
    for (const zoom of ['ctrl+=', 'cmd+-', 'ctrl+0', 'cmd++', 'ctrl+plus', 'ctrl+shift+=']) {
      expect(parseKeys(zoom)).toMatchObject({ ok: false, error: expect.stringContaining('would zoom the page') as string })
    }
    expect(chords('shift+= alt+0').map(chordName)).toEqual(['Shift+=', 'Alt+0'])
  })
})

describe('what a chord does to the focused element', () => {
  it('activates on Enter or Space, types a character with at most Shift held, and moves otherwise', () => {
    expect(chords('Enter ctrl+Enter Space a shift+A 中 ctrl+a Tab Shift').map(keyRole)).toEqual([
      'activate', 'activate', 'activate', 'type', 'type', 'type', 'move', 'move', 'move',
    ])
    expect(keyRole({ key: ' ', modifiers: [] })).toBe('activate')
    expect(typedText(chords('h i Tab ctrl+c ! Enter'))).toBe('hi!')
  })
})
