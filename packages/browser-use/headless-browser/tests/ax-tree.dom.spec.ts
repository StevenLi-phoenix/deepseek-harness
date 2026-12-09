// @vitest-environment jsdom

/**
 * The element-tree walk inside a document: the line each element gets, the
 * refs a later walk keeps, what a tree leaves out, the records a find ranks,
 * and how page text that looks like a ref is rewritten. jsdom computes no
 * layout, so each case gives the boxes a page would draw; a real Chromium runs
 * the walk in `elements.browser.spec.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAxState, lookupRef, walkElements, type AxNode, type AxWalkInput } from '../src/ax-tree.ts'

/** Boxes a case draws; every other element is a 120×24 box at the top left. */
const boxes = new Map<Element, DOMRect>()

beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element): DOMRect {
    return boxes.get(this) ?? new DOMRect(0, 0, 120, 24)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  boxes.clear()
  document.body.innerHTML = ''
})

/** The element a selector names; a missing one fails the test. */
function the(selector: string): Element {
  const found = document.querySelector(selector)
  if (found === null) throw new Error(`the fixture has no ${selector}`)
  return found
}

/** A whole-page tree walk with roomy limits, changed by `overrides`. */
function walk(overrides: Partial<AxWalkInput> = {}): ReturnType<typeof walkElements> {
  return walkElements({
    state: createAxState(), next: 0, filter: 'all', depth: 15, maxChars: 20_000, maxElements: 10_000, maxOptions: 40,
    find: false, budgetMs: 60_000, ...overrides,
  })
}

/** The ranking records of a find walk. */
function records(overrides: Partial<AxWalkInput> = {}): readonly AxNode[] {
  return walk({ find: true, ...overrides }).nodes
}

/** The record a find walk gave the element with this name. */
function recordNamed(nodes: readonly AxNode[], name: string): AxNode | undefined {
  return nodes.find(node => node.name === name)
}

describe('the tree of a page', () => {
  it('gives each element its role, name, attributes, and states, and leaves out what the page does not show', () => {
    document.body.innerHTML = `<h1>Jobs <small>board</small> <a href="/rss">feed</a></h1>
<nav><a href="/jobs">All jobs</a></nav>
<form>
  <label for="email">Email address</label><input id="email" type="email" placeholder="you@example.com" required>
  <label>Password <input type="password" value="hunter22"></label>
  <input type="password" aria-label="Confirm">
  <input type="checkbox" checked aria-label="Terms">
  <select aria-label="Country"><option value="us">United States</option><option value="ca" selected>Canada</option>`
      + `<option value="">Other</option><option></option></select>
  <select multiple title="Languages"><option>English</option></select>
  <select><option value="x"> </option></select>
  <select></select>
  <select><option>Small</option></select>
  <textarea>Hello there</textarea>
  <input type="submit" value="Send">
  <input value="Paris">
  <input value="${'x'.repeat(60)}">
  <input type="hidden" value="secret">
  <input type="search" placeholder="Search" value="Search">
  <input type="number" title="Age">
  <span id="vol">Volume</span><input type="range" aria-labelledby="vol gone">
  <button type="button" aria-expanded="true">Menu</button>
  <button type="button" aria-expanded="false" disabled>More</button>
  <div role="  switch!  extra" aria-checked="true" aria-selected="true" aria-required="true" aria-disabled="true">Pick</div>
  <div role="@@">Odd role</div>
</form>
<p>${'w'.repeat(120)}</p>
<div>ab</div>
<img src="a.png" alt="Logo"><img src="b.png">
<script>var x</script>
<div style="display:none"><button>Gone</button></div>
<div aria-hidden="true"><button>Muted</button></div>
<button style="visibility:hidden">Ghost</button><button style="visibility:collapse">Folded</button><button style="opacity:0">Clear</button>
<button id="flat">Flat</button>
<button><span>Continue</span> <b>now</b></button>`
    boxes.set(the('#flat'), new DOMRect(0, 0, 0, 0))
    const tree = walk({ maxOptions: 2 })
    expect(tree.text).toBe([
      'heading "Jobs board feed" [ref_1]',
      ' link "feed" [ref_2] href="/rss"',
      'navigation [ref_3]',
      ' link "All jobs" [ref_4] href="/jobs"',
      'form [ref_5]',
      ' label "Email address" [ref_6]',
      ' textbox "Email address" [ref_7] type="email" placeholder="you@example.com" (required)',
      ' label "Password" [ref_8]',
      '  textbox "Password" [ref_9] type="password" (filled)',
      ' textbox "Confirm" [ref_10] type="password"',
      ' checkbox "Terms" [ref_11] type="checkbox" (checked)',
      ' combobox "Country" [ref_12]',
      '  option "United States" value="us"',
      '  option "Canada" (selected) value="ca"',
      '  … 2 more options; type an option\'s label into this select to choose it',
      ' listbox "Languages" [ref_13]',
      '  option "English"',
      ' combobox [ref_14]',
      '  option (selected) value="x"',
      ' combobox [ref_15]',
      ' combobox "Small" [ref_16]',
      '  option "Small" (selected)',
      ' textbox [ref_17] value="Hello there"',
      ' button "Send" [ref_18] type="submit"',
      ' textbox "Paris" [ref_19]',
      ` textbox [ref_20] value="${'x'.repeat(60)}"`,
      ' searchbox "Search" [ref_21] type="search"',
      ' spinbutton "Age" [ref_22] type="number"',
      ' generic "Volume" [ref_23]',
      ' slider "Volume" [ref_24] type="range" value="50"',
      ' button "Menu" [ref_25] type="button" (expanded)',
      ' button "More" [ref_26] type="button" (collapsed, disabled)',
      ' switch "Pick" [ref_27] (checked, selected, required, disabled)',
      ' generic "Odd role" [ref_28]',
      `generic "${'w'.repeat(97)}..." [ref_29]`,
      'image "Logo" [ref_30]',
      'button "Continue now" [ref_31]',
    ].join('\n'))
    expect(tree).toMatchObject({ next: 31, elements: 31, capped: false, cut: false, viewport: { width: 1024, height: 768 } })
    expect(tree.focus).toBeUndefined()
    expect(tree).toMatchObject({ nodes: [], partial: false })
  })

  it('reads names from labels, nested labels, alt texts, and the text a control holds', () => {
    document.body.innerHTML = '<label for="b1">Label for button</label><button id="b1">Inner</button>'
      + '<label><span>Nested words</span> <input></label>'
      + '<button><span aria-label="Close"></span></button>'
      + '<a href="/"><img alt="Home"></a>'
      + '<a href="/next"><img>Next</a>'
      + '<button><!-- note -->Go<noscript>hidden words</noscript></button>'
      + `<button id="many">${'<i></i>'.repeat(60)}Tail</button>`
      + `<button id="deep">${'<span><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>'.repeat(40)}</button>`
      + `<button id="long"><span>${'a '.repeat(80)}</span><span>Lost</span></button>`
      + '<button id="quoted">x</button>'
    the('#quoted').setAttribute('aria-label', 'Say "hi" \\ now\u0007ok')
    const lines = walk({ filter: 'interactive' }).text.split('\n')
    expect(lines.slice(0, 7)).toEqual([
      'button "Label for button" [ref_1]',
      'textbox "Nested words" [ref_2]',
      'button "Close" [ref_3]',
      'link "Home" [ref_4] href="/"',
      'link "Next" [ref_5] href="/next"',
      'button "Go" [ref_6]',
      'button "Tail" [ref_7]',
    ])
    expect(lines[7]).toBe('button [ref_8]')
    expect(lines[8]).toBe(`button "${'a '.repeat(50).trim()}" [ref_9]`)
    expect(lines[9]).toBe('button "Say \\"hi\\" \\\\ now ok" [ref_10]')
  })

  it('lists only visible controls inside the viewport for the interactive filter, and what makes an element a control', () => {
    document.body.innerHTML = '<h2>Title</h2><button id="below">Below</button><button>Here</button>'
      + '<div onclick="go()">Clickable</div><div tabindex="0">Focusable</div><div contenteditable="">Blank edit</div>'
      + '<div contenteditable="true">True edit</div><div contenteditable="plaintext-only">Plain edit</div>'
      + '<div contenteditable="false">No edit</div><div role="tab">Tab one</div><p>Words alone</p>'
    boxes.set(the('#below'), new DOMRect(0, 2000, 120, 24))
    expect(walk({ filter: 'interactive' }).text).toBe([
      'button "Here" [ref_1]',
      'generic "Clickable" [ref_2]',
      'generic "Focusable" [ref_3]',
      'generic "Blank edit" [ref_4]',
      'generic "True edit" [ref_5]',
      'generic "Plain edit" [ref_6]',
      'tab "Tab one" [ref_7]',
    ].join('\n'))
  })

  it('lists a control inside a text-named control but not its plain words', () => {
    document.body.innerHTML = '<div role="button">Open <a href="/x">details</a> <span>more words</span></div>'
    expect(walk().text).toBe('button "Open details more words" [ref_1]\n link "details" [ref_2] href="/x"')
  })

  it('lists a page whose visible content sits under aria-hidden with nothing over it, as Meta Careers draws its job pages', () => {
    document.body.innerHTML = '<div id="scrollview" aria-hidden="true"><h1>Research Intern</h1><a href="/apply">Apply now</a></div>'
      + '<div id="layer"></div>'
    boxes.set(the('#layer'), new DOMRect(0, 0, 0, 0))
    const tree = walk()
    expect(tree.text).toBe('heading "Research Intern" [ref_1]\nlink "Apply now" [ref_2] href="/apply"')
    expect(tree.ariaHiddenShown).toBe(true)
    // A dialog over the hidden page is what it shows: the page behind stays out.
    document.body.innerHTML = '<div aria-hidden="true"><a href="/apply">Apply now</a></div><div role="dialog"><button>Accept cookies</button></div>'
    const dialog = walk()
    expect(dialog.text).not.toContain('Apply now')
    expect(dialog.ariaHiddenShown).toBeUndefined()
    // A hidden region with no box, or one the page does not display, is not a page a person reads.
    document.body.innerHTML = '<div id="gone" aria-hidden="true"><a href="/apply">Apply now</a></div><p style="display:none" aria-hidden="true">x</p>'
    boxes.set(the('#gone'), new DOMRect(0, 0, 0, 0))
    expect(walk()).toMatchObject({ text: '', elements: 0 })
    expect(walk().ariaHiddenShown).toBeUndefined()
    // A find walk already includes hidden elements, so it never walks twice.
    document.body.innerHTML = '<div aria-hidden="true"><a href="/apply">Apply now</a></div>'
    expect(walk({ find: true }).ariaHiddenShown).toBeUndefined()
  })

  it('walks into shadow roots and the elements a slot shows', () => {
    const host = document.createElement('div')
    host.attachShadow({ mode: 'open' }).innerHTML = '<button aria-describedby="tip">Shadow go</button><span id="tip">Opens the cart</span><slot></slot>'
    host.innerHTML = '<a href="/light">Light link</a>'
    document.body.append(host)
    expect(walk().text).toBe('button "Shadow go" [ref_1]\ngeneric "Opens the cart" [ref_2]\nlink "Light link" [ref_3] href="/light"')
    expect(recordNamed(records(), 'Shadow go')).toMatchObject({ describedby: 'Opens the cart' })
  })

  it('rewrites page text that passes for a ref, whatever letters, digits, or marks draw it', () => {
    document.body.innerHTML = '<p id="spoof"></p>'
    the('#spoof').textContent = 'See ref_1, ʀеf_2, REF-٣, r̲ef 4, re‍f_5, ｒｅｆ＿７, İ ref 6, refuse 7, ref words, 😀 ref:8'
    expect(walk().text).toBe(
      'generic "See ref no 1, ref no 2, ref no ٣, ref no 4, ref no 5, ref no 7, İ ref no 6, refuse 7, ref words, 😀 ref no 8" [ref_1]')
  })

  it('lists a file input the page hides, once, after the tree', () => {
    document.body.innerHTML = '<input type="file" id="shown"><div style="display:none"><input type="file" aria-label="Resume">'
      + '<input type="file"></div>'
    expect(walk().text).toBe('file-input [ref_1] type="file"\nfile-input "Resume" [ref_2] (hidden)\nfile-input [ref_3] (hidden)')
    expect(walk({ maxElements: 2 }).text).toBe('file-input [ref_1] type="file"\nfile-input "Resume" [ref_2] (hidden)')
  })

  it('stops at the depth, the element cap, and the document depth it is given', () => {
    document.body.innerHTML = '<ul><li>First item <a href="/a">A</a></li><li>Second item</li></ul>'
    expect(walk({ depth: 0 }).text).toBe('list [ref_1]')
    expect(walk({ depth: 1 }).text).toBe('list [ref_1]\n listitem "First item" [ref_2]\n listitem "Second item" [ref_3]')
    const capped = walk({ maxElements: 2 })
    expect(capped).toMatchObject({ text: 'list [ref_1]\n listitem "First item" [ref_2]', elements: 2, capped: true })
    document.body.innerHTML = `${'<div>'.repeat(405)}<button>Deep</button>${'</div>'.repeat(405)}`
    expect(walk().text).toBe('')
  })

  it('cuts the text at a line end, or inside a first line longer than the limit', () => {
    document.body.innerHTML = '<button>One</button><button>Two</button><button>Three</button>'
    const cut = walk({ maxChars: 40 })
    expect(cut).toMatchObject({ text: 'button "One" [ref_1]', cut: true, total: 64 })
    expect(walk({ maxChars: 10 })).toMatchObject({ text: 'button "On', cut: true })
  })
})

describe('refs across walks', () => {
  it('keeps the ref an element has, numbers new elements after the last, and renumbers one whose ref now names another', () => {
    document.body.innerHTML = '<button id="a">A1</button><button id="b">B1</button>'
    const state = createAxState()
    const first = walk({ state })
    expect(first.text).toBe('button "A1" [ref_1]\nbutton "B1" [ref_2]')
    document.body.insertAdjacentHTML('afterbegin', '<button id="c">C1</button>')
    expect(walk({ state, next: first.next }).text).toBe('button "C1" [ref_3]\nbutton "A1" [ref_1]\nbutton "B1" [ref_2]')
    state.refs.set('ref_1', new WeakRef(the('#c')))
    expect(walk({ state, next: 3 }).text).toBe('button "C1" [ref_3]\nbutton "A1" [ref_4]\nbutton "B1" [ref_2]')
  })

  it('walks from the element a ref names, says when a ref names nothing, and prunes refs whose element was collected', () => {
    document.body.innerHTML = '<h1>Page</h1><section id="panel" style="display:none"><button id="inside">Inside</button></section>'
      + '<button id="x">Gone soon</button>'
    boxes.set(the('#inside'), new DOMRect(0, 0, 0, 0))
    const state = createAxState()
    walk({ state, find: true })
    const panel = String(state.ids.get(the('#panel')))
    expect(walk({ state, focus: panel }).text).toBe(`region [${panel}]`)
    expect(walk({ state, focus: 'ref_99' })).toMatchObject({ text: '', focus: 'unknown', elements: 0 })
    const gone = String(state.ids.get(the('#x')))
    the('#x').remove()
    expect(walk({ state, focus: gone })).toMatchObject({ text: '', focus: 'gone' })
    state.refs.set('ref_dead', { deref: () => undefined, [Symbol.toStringTag]: 'WeakRef' })
    expect(walk({ state, focus: 'ref_dead' }).focus).toBe('gone')
    expect(state.refs.has('ref_dead')).toBe(false)
  })

  it('looks a ref up only while its element is in the document', () => {
    document.body.innerHTML = '<button id="go">Go</button>'
    const state = createAxState()
    walk({ state })
    expect(lookupRef({ state, ref: 'ref_1' })).toBe(the('#go'))
    expect(lookupRef({ state, ref: 'ref_2' })).toBeNull()
    the('#go').remove()
    expect(lookupRef({ state, ref: 'ref_1' })).toBeNull()
  })
})

describe('the records a find ranks', () => {
  it('records hidden elements too, with every field a query may match', () => {
    document.body.innerHTML = '<ul><li><span>Backend role</span> <button id="apply-1" name="apply" data-testid="apply-btn" title="Apply now"'
      + ' aria-describedby="hint">Apply</button></li></ul><span id="hint">Opens the form</span>'
      + '<div style="display:none"><a id="secret" href="/hidden" aria-label="Secret link">x</a></div>'
      + '<input type="submit" value="Send ref_3"><select aria-label="Size"><option>Small</option><option></option><option>Large</option></select>'
      + '<input placeholder="City"><label for="mail">Work email</label><input id="mail" aria-label="Email">'
      + '<img alt="Company logo"><button id="off" disabled>Later</button>'
    boxes.set(the('#off'), new DOMRect(0, 2000, 120, 24))
    boxes.set(the('#secret'), new DOMRect(0, 0, 0, 0))
    const nodes = records()
    expect(recordNamed(nodes, 'Title')).toBeUndefined()
    expect(recordNamed(nodes, 'Apply now')).toEqual({
      ref: 'ref_4', role: 'button', name: 'Apply now', title: 'Apply now', text: 'Apply', container: 'Backend role Apply',
      ids: 'apply-1 apply apply-btn', describedby: 'Opens the form', visible: true, inViewport: true, disabled: false,
    })
    expect(recordNamed(nodes, 'Secret link')).toMatchObject({ href: '/hidden', aria: 'Secret link', visible: false })
    expect(recordNamed(nodes, 'Send ref no 3')).toMatchObject({ value: 'Send ref no 3' })
    expect(recordNamed(nodes, 'Size')).toMatchObject({ role: 'combobox', options: ['Small', 'Large'] })
    expect(recordNamed(nodes, 'City')).toMatchObject({ role: 'textbox', placeholder: 'City' })
    expect(recordNamed(nodes, 'Email')).toMatchObject({ aria: 'Email', label: 'Work email', ids: 'mail' })
    expect(recordNamed(nodes, 'Company logo')).toMatchObject({ role: 'image', alt: 'Company logo' })
    expect(recordNamed(nodes, 'Later')).toMatchObject({ inViewport: false, disabled: true })
    expect(walk({ find: true }).text).toBe('')
  })

  it('takes the text of the repeated record a control sits in', () => {
    document.body.innerHTML = '<div class="card"><span>Backend role</span><div><button>Apply</button></div></div>'
      + '<div class="card"><span>Frontend role</span><div><button>Apply</button></div></div>'
      + '<div class="row"><span>12</span><button>Go</button></div><div class="row"><span>13</span><button>Go</button></div>'
      + '<div role="row"><span>Row one</span><button>Edit</button></div>'
      + '<div id="crowd"><p><button>Alpha</button></p><button>Beta</button><button>Gamma</button><button>Delta</button></div>'
      + '<svg class="icon"><a href="#"><text>Draw</text></a></svg>'
      + `${'<div>'.repeat(8)}<span>Far up</span><button>Deep</button>${'</div>'.repeat(8)}`
      + '<button>Loose</button>'
    const nodes = records().filter(node => node.role === 'button' || node.role === 'link')
    expect(nodes.map(node => [node.name, node.container])).toEqual([
      ['Apply', 'Backend role Apply'],
      ['Apply', 'Frontend role Apply'],
      ['Go', '12 Go'],
      ['Go', '13 Go'],
      ['Edit', 'Row one Edit'],
      ['Alpha', 'Alpha'],
      ['Beta', undefined],
      ['Gamma', undefined],
      ['Delta', undefined],
      ['Draw', 'Draw'],
      ['Deep', 'Far up Deep'],
      ['Loose', undefined],
    ])
  })

  it('records later elements by their names alone once the detail budget is spent', () => {
    document.body.innerHTML = '<a href="/a" title="First">First</a><input placeholder="Second">'
    const found = walk({ find: true, budgetMs: -1 })
    expect(found.partial).toBe(true)
    expect(found.nodes).toEqual([
      { ref: 'ref_1', role: 'link', name: 'First', href: '/a' },
      { ref: 'ref_2', role: 'textbox', name: 'Second', placeholder: 'Second' },
    ])
    expect(walk({ find: true }).partial).toBe(false)
  })
})
