// @vitest-environment jsdom

/**
 * Which elements a humanized type reaches key by key: editable text fields,
 * text areas, and editable content; a written value fills the rest.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { acceptsTyping } from '../src/humanize.ts'

afterEach(() => {
  document.body.innerHTML = ''
})

/**
 * The element with an id.
 * @param id - the id.
 * @returns the element.
 */
function byId(id: string): Element {
  const element = document.getElementById(id)
  if (element === null) throw new Error(`no #${id}`)
  return element
}

describe('fields typed key by key', () => {
  it('takes editable text-like inputs, text areas, and editable content', () => {
    document.body.innerHTML = `
      <input id="text"><input id="email" type="email"><input id="number" type="number"><input id="password" type="password">
      <textarea id="area"></textarea><div id="editor" contenteditable="true"><p id="inner">x</p></div>`
    for (const id of ['text', 'email', 'number', 'password', 'area', 'editor', 'inner']) expect(acceptsTyping(byId(id))).toBe(true)
  })

  it('leaves read-only, disabled, and non-text fields to a written value', () => {
    document.body.innerHTML = `
      <input id="readonly" readonly><input id="disabled" disabled><input id="date" type="date"><input id="box" type="checkbox">
      <textarea id="frozen" readonly></textarea><textarea id="off" disabled></textarea>
      <div id="plain">text</div><div contenteditable="false"><span id="locked">x</span></div><select id="select"></select>`
    for (const id of ['readonly', 'disabled', 'date', 'box', 'frozen', 'off', 'plain', 'locked', 'select']) {
      expect(acceptsTyping(byId(id))).toBe(false)
    }
  })
})
