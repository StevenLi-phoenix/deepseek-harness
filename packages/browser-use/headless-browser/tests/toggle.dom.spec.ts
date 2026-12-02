// @vitest-environment jsdom

/**
 * Reading a checkbox or radio a type sets by "true" or "false": native inputs,
 * the control a label names, and elements whose ARIA role makes them one; the
 * state that crosses the page boundary, and the words a result names it with.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { parseToggle, readToggle, shownState, stateWord, toggleWanted } from '../src/toggle.ts'

afterEach(() => {
  document.body.innerHTML = ''
})

/** The element with this id in the current document. */
function byId(id: string): Element {
  const element = document.getElementById(id)
  if (element === null) throw new Error(`no element #${id}`)
  return element
}

describe('the state a type asks for', () => {
  it('reads true and false with case and space folded, and nothing else', () => {
    expect(toggleWanted(' TRUE ')).toBe(true)
    expect(toggleWanted('false')).toBe(false)
    expect(toggleWanted('yes')).toBeUndefined()
    expect(toggleWanted('')).toBeUndefined()
  })
})

describe('reading a checkbox or radio in the page', () => {
  it('reads native checkboxes and radios, a mixed box, and one a fieldset disables', () => {
    document.body.innerHTML = [
      '<input id="on" type="checkbox" checked><input id="mixed" type="checkbox">',
      '<fieldset disabled><input id="off" type="checkbox"></fieldset>',
      '<input id="radio" type="radio" name="size" checked>',
    ].join('')
    ;(byId('mixed') as HTMLInputElement).indeterminate = true
    expect(readToggle(byId('on'))).toEqual({ kind: 'checkbox', checked: true, mixed: false, disabled: false })
    expect(readToggle(byId('mixed'))).toEqual({ kind: 'checkbox', checked: false, mixed: true, disabled: false })
    expect(readToggle(byId('off'))).toEqual({ kind: 'checkbox', checked: false, mixed: false, disabled: true })
    expect(readToggle(byId('radio'))).toEqual({ kind: 'radio', checked: true, mixed: false, disabled: false })
  })

  it('reads the control a label names, and nothing for a label without one or another input', () => {
    document.body.innerHTML = [
      '<label id="wrap"><input type="radio" name="size"> Small</label>',
      '<label id="for" for="box">Remember me</label><input id="box" type="checkbox" checked>',
      '<label id="bare">Nothing here</label><label id="text-label">Name <input id="name"></label>',
    ].join('')
    expect(readToggle(byId('wrap'))).toMatchObject({ kind: 'radio', checked: false })
    expect(readToggle(byId('for'))).toMatchObject({ kind: 'checkbox', checked: true })
    expect(readToggle(byId('bare'))).toBeNull()
    expect(readToggle(byId('text-label'))).toBeNull()
    expect(readToggle(byId('name'))).toBeNull()
  })

  it('reads an element whose first ARIA role is a checkbox, switch, or radio, and nothing for any other', () => {
    document.body.innerHTML = [
      '<div id="box" role="checkbox" aria-checked="true"></div>',
      '<div id="switch" role=" switch button" aria-checked="mixed" aria-disabled="true"></div>',
      '<div id="menu-box" role="menuitemcheckbox"></div>',
      '<div id="radio" role="radio" aria-checked="false"></div><div id="menu-radio" role="menuitemradio" aria-checked="true"></div>',
      '<div id="button" role="button checkbox"></div><div id="plain"></div>',
    ].join('')
    expect(readToggle(byId('box'))).toEqual({ kind: 'checkbox', checked: true, mixed: false, disabled: false })
    expect(readToggle(byId('switch'))).toEqual({ kind: 'checkbox', checked: false, mixed: true, disabled: true })
    expect(readToggle(byId('menu-box'))).toEqual({ kind: 'checkbox', checked: false, mixed: false, disabled: false })
    expect(readToggle(byId('radio'))).toMatchObject({ kind: 'radio', checked: false })
    expect(readToggle(byId('menu-radio'))).toMatchObject({ kind: 'radio', checked: true })
    expect(readToggle(byId('button'))).toBeNull()
    expect(readToggle(byId('plain'))).toBeNull()
  })
})

describe('a state that crossed the page boundary', () => {
  it('keeps a state, reads null as no checkbox, and refuses anything else', () => {
    expect(parseToggle({ kind: 'radio', checked: true, mixed: false, disabled: false, extra: 1 }))
      .toEqual({ kind: 'radio', checked: true, mixed: false, disabled: false })
    expect(parseToggle(null)).toBeUndefined()
    expect(() => parseToggle('checked')).toThrow(/not a checkbox state/u)
    expect(() => parseToggle({ kind: 'switch', checked: true, mixed: false, disabled: false })).toThrow(/not a checkbox state/u)
    expect(() => parseToggle({ kind: 'checkbox', checked: 'yes', mixed: false, disabled: false })).toThrow(/not a checkbox state/u)
    expect(() => parseToggle({ kind: 'checkbox', checked: true, mixed: 0, disabled: false })).toThrow(/not a checkbox state/u)
    expect(() => parseToggle({ kind: 'checkbox', checked: true, mixed: false })).toThrow(/not a checkbox state/u)
  })

  it('names a state as a person reads the control', () => {
    expect([stateWord('checkbox', true), stateWord('checkbox', false), stateWord('radio', true), stateWord('radio', false)])
      .toEqual(['checked', 'unchecked', 'selected', 'not selected'])
    expect(shownState({ kind: 'checkbox', checked: false, mixed: true, disabled: false })).toBe('mixed')
    expect(shownState({ kind: 'radio', checked: true, mixed: false, disabled: false })).toBe('selected')
  })
})
