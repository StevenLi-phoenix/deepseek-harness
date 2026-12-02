// @vitest-environment jsdom

/**
 * The teach capture inside a page: which acts it tells apart (clicks of one,
 * two, and three presses, right clicks, Alt-clicks, drags, hovers, keys,
 * committed text, wheel bursts), the pointer it resolves for each element,
 * what changed after an act, cursor samples, and a password never sent. jsdom
 * has no layout, so the test supplies the element under a point.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { startTeachCapture, type CapturedAct, type CapturedCursor, type TeachCaptureOptions } from '../src/teach-capture.ts'

const OPTIONS: TeachCaptureOptions = {
  binding: '__teachTest',
  hoverDwellMs: 350,
  hoverMoveEps: 8,
  dragMinPx: 8,
  cursorSampleMs: 50,
  cursorFlushMs: 700,
  cursorBatch: 3,
  wheelSettleMs: 300,
  effectMs: 700,
}

let sent: (CapturedAct | CapturedCursor)[] = []
let under: Element | null = null

const acts = (): CapturedAct[] => sent.filter((message): message is CapturedAct => message.kind === 'act')
const cursors = (): CapturedCursor[] => sent.filter((message): message is CapturedCursor => message.kind === 'cursor')

function byId(id: string): HTMLElement {
  const element = document.getElementById(id)
  if (element === null) throw new Error(`no #${id}`)
  return element
}

function mouse(type: string, target: Element, init: MouseEventInit & { detail?: number } = {}): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY: 20, ...init })
  target.dispatchEvent(event)
  return event
}

beforeAll(() => {
  vi.useFakeTimers()
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => under })
  // An embedded page, and a page without the binding, start nothing.
  const top = Object.getOwnPropertyDescriptor(window, 'top')
  Object.defineProperty(window, 'top', { configurable: true, get: () => ({}) })
  Object.assign(globalThis, { __teachTest: () => { throw new Error('an embedded page sent') } })
  startTeachCapture(OPTIONS)
  if (top !== undefined) Object.defineProperty(window, 'top', top)
  Reflect.deleteProperty(globalThis, '__teachTest')
  startTeachCapture(OPTIONS)
  Object.assign(globalThis, { __teachTest: (payload: string) => { sent.push(JSON.parse(payload) as CapturedAct | CapturedCursor) } })
  startTeachCapture(OPTIONS)
  startTeachCapture(OPTIONS)
})

afterAll(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(document, 'elementFromPoint')
})

beforeEach(() => {
  vi.advanceTimersByTime(5_000)
  sent = []
  under = null
  document.body.innerHTML = ''
})

describe('clicks', () => {
  it('records one click with its element and what the page changed after it', () => {
    document.body.innerHTML = '<main id="app"><button id="go" type="button">Check out</button></main>'
    byId('go').addEventListener('click', () => { byId('app').insertAdjacentHTML('beforeend', '<div role="dialog" aria-label="Payment">Pay</div>text') })
    mouse('click', byId('go'), { detail: 1 })
    expect(acts()).toEqual([])
    vi.advanceTimersByTime(700)
    expect(acts()).toEqual([expect.objectContaining({
      kind: 'act', action: 'left_click', x: 10, y: 20, vw: innerWidth, vh: innerHeight, url: location.href,
      anchor: { selector: '#go', role: 'button', name: 'Check out', text: 'Check out', tag: 'button', attrs: { id: 'go', type: 'button' }, path: ['<html>', '<body>', '<main id="app">'] },
      effect: { added: ['div[role=dialog] Payment'] },
    })])
  })

  it('tells one, two, and three presses, right clicks, and held keys apart, and an Alt-click stops at its intent', () => {
    document.body.innerHTML = '<p id="word">Hello</p>'
    const word = byId('word')
    mouse('click', word, { detail: 2 })
    mouse('dblclick', word, { detail: 2, ctrlKey: true })
    mouse('click', word, { detail: 3, shiftKey: true, metaKey: true })
    mouse('contextmenu', word)
    mouse('dblclick', word, { detail: 2 })
    mouse('contextmenu', word, { ctrlKey: true })
    let reached = false
    word.addEventListener('click', () => { reached = true })
    const masked = mouse('click', word, { detail: 1, altKey: true })
    vi.advanceTimersByTime(700)
    expect(acts().map(act => [act.action, act.modifiers, act.suppressed])).toEqual([
      ['double_click', 'ctrl', undefined],
      ['right_click', undefined, undefined],
      ['double_click', undefined, undefined],
      ['right_click', 'ctrl', undefined],
      ['left_click', undefined, true],
      ['triple_click', 'shift+cmd', undefined],
    ])
    expect(masked.defaultPrevented).toBe(true)
    expect(reached).toBe(false)
  })

  it('records the address a click moved to', () => {
    document.body.innerHTML = '<button id="next" type="button">Next</button>'
    byId('next').addEventListener('click', () => { history.pushState({}, '', '/next') })
    mouse('click', byId('next'), { detail: 1 })
    vi.advanceTimersByTime(700)
    expect(acts()[0]?.effect).toEqual({ urlChanged: `${location.origin}/next` })
    history.pushState({}, '', '/')
  })
})

describe('the pointer', () => {
  it('records a drag from where the button went down, and drops the click that ends it', () => {
    document.body.innerHTML = '<div id="card">Card</div>'
    const card = byId('card')
    mouse('pointerdown', card, { button: 2 })
    mouse('pointerdown', card, { button: 0, clientX: 10, clientY: 20 })
    mouse('pointermove', card, { clientX: 40, clientY: 20 })
    mouse('pointerup', card, { clientX: 40, clientY: 20 })
    mouse('click', card, { detail: 1, clientX: 40, clientY: 20 })
    vi.advanceTimersByTime(700)
    expect(acts()).toEqual([expect.objectContaining({ action: 'left_click_drag', fromX: 10, fromY: 20, x: 40, y: 20, inferred: true })])
    const drag = acts()[0]
    expect((drag?.tUp ?? 0) - (drag?.tDown ?? 0)).toBeGreaterThanOrEqual(0)
    sent = []
    mouse('pointerup', card)
    mouse('pointerdown', card, { button: 0 })
    mouse('pointerup', card)
    vi.advanceTimersByTime(700)
    expect(acts()).toEqual([])
  })

  it('records a pause over an element as a hover, once per pause, and not over the page itself', () => {
    document.body.innerHTML = '<nav id="menu">Account</nav>'
    under = byId('menu')
    mouse('pointermove', document.body, { clientX: 100, clientY: 100 })
    vi.advanceTimersByTime(100)
    mouse('pointermove', document.body, { clientX: 103, clientY: 102 })
    vi.advanceTimersByTime(350)
    // Moving on and pausing again over the same element is another hover.
    mouse('pointermove', document.body, { clientX: 200, clientY: 100 })
    vi.advanceTimersByTime(350)
    expect(acts().map(act => [act.action, act.x, act.anchor?.selector])).toEqual([['hover', 100, '#menu'], ['hover', 200, '#menu']])
    sent = []
    under = document.body
    mouse('pointermove', document.body, { clientX: 300, clientY: 100 })
    vi.advanceTimersByTime(350)
    under = null
    mouse('pointermove', document.body, { clientX: 400, clientY: 100 })
    vi.advanceTimersByTime(350)
    expect(acts()).toEqual([])
  })

  it('samples the cursor at most every 50 milliseconds and sends the samples in batches', () => {
    for (const x of [1, 2, 3]) {
      mouse('pointermove', document.body, { clientX: x * 100, clientY: 5 })
      vi.advanceTimersByTime(60)
    }
    const sampled = expect.arrayContaining([expect.objectContaining({ x: 100, y: 5 })]) as CapturedCursor['points']
    expect(cursors()).toEqual([{ kind: 'cursor', points: sampled, vw: innerWidth, vh: innerHeight }])
    mouse('pointermove', document.body, { clientX: 500, clientY: 5 })
    mouse('pointermove', document.body, { clientX: 510, clientY: 5 })
    vi.advanceTimersByTime(700)
    expect(cursors()[1]?.points.map(point => point.x)).toEqual([500])
  })
})

describe('keys, text, and the wheel', () => {
  it('records Enter, Tab, Escape, and shortcuts, and leaves plain typing to the committed text', () => {
    document.body.innerHTML = '<input id="q" aria-label="Search">'
    const field = byId('q')
    for (const init of [{ key: 'Enter' }, { key: 'a' }, { key: 'A', ctrlKey: true }, { key: 'k', ctrlKey: true, altKey: true }, { key: 'Escape', metaKey: true }]) {
      field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
    }
    // A key the page itself takes has no element.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    vi.advanceTimersByTime(700)
    expect(acts().map(act => act.text)).toEqual(['Enter', 'ctrl+a', 'ctrl+alt+k', 'cmd+Escape', 'Tab'])
    expect(acts().at(-1)?.anchor).toBeUndefined()
  })

  it('records committed text, cut at 200 characters, and never a password', () => {
    document.body.innerHTML = '<label for="name">Full name</label><input id="name"><input id="secret" type="password">'
      + '<textarea id="note"></textarea><select id="size"><option>M</option><option selected>L</option></select><div id="plain"></div>'
    ;(byId('name') as HTMLInputElement).value = 'x'.repeat(250)
    ;(byId('secret') as HTMLInputElement).value = 'hunter2'
    ;(byId('note') as HTMLTextAreaElement).value = 'Leave at the door'
    for (const id of ['name', 'secret', 'note', 'size', 'plain']) byId(id).dispatchEvent(new Event('change', { bubbles: true }))
    vi.advanceTimersByTime(700)
    expect(acts().map(act => [act.anchor?.selector, act.text?.length ?? act.text, act.masked])).toEqual([
      ['#name', 200, undefined], ['#secret', undefined, true], ['#note', 17, undefined], ['#size', 1, undefined],
    ])
    expect(acts()[0]?.anchor?.name).toBe('Full name')
    expect(JSON.stringify(sent)).not.toContain('hunter2')
  })

  it('records a wheel burst as one scroll once the wheel rests, and none for a burst that went nowhere', () => {
    document.body.innerHTML = '<div id="feed">Feed</div>'
    const feed = byId('feed')
    feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 120, clientX: 5, clientY: 6 }))
    vi.advanceTimersByTime(100)
    feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 180.4, deltaX: 3 }))
    vi.advanceTimersByTime(300)
    feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
    vi.advanceTimersByTime(300)
    expect(acts().map(act => [act.action, act.x, act.y, act.deltaX, act.deltaY])).toEqual([['scroll', 5, 6, 3, 300]])
  })
})

describe('the pointer to an element', () => {
  it('names an element by its label, its labelling element, its title, its alt text, or its text', () => {
    document.body.innerHTML = '<span id="caption">Cart total</span>'
      + '<b id="a1" aria-label="Close">x</b><b id="a2" aria-labelledby="caption">y</b><b id="a3" aria-labelledby="missing" title="Help">z</b>'
      + '<img id="a4" alt="Logo"><input id="a5" type="hidden"><b id="a6"></b>'
    for (const id of ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']) mouse('contextmenu', byId(id))
    expect(acts().map(act => [act.anchor?.name, act.anchor?.role, act.anchor?.text])).toEqual([
      ['Close', undefined, 'x'], ['Cart total', undefined, 'y'], ['Help', undefined, 'z'], ['Logo', 'img', undefined],
      [undefined, 'textbox', undefined], [undefined, undefined, undefined],
    ])
  })

  it('builds a selector from a test id, from the nearest ancestor with an id, or from the element path', () => {
    document.body.innerHTML = '<button id="t1" data-testid="buy">Buy</button>'
      + '<section id="list"><ul role="listbox" class="items"><li>One</li><li role="option" class="row">Two</li></ul></section>'
      + '<p id="a.b">Dotted</p>'
      + '<div><div><div><div><div><div><span data-test="deep">Deep</span></div></div></div></div></div></div>'
      + '<div><div><div><div><div><div><i>Far</i></div></div></div></div></div></div>'
    byId('t1').removeAttribute('id')
    const items = document.querySelectorAll('li')
    const deep = document.querySelector('[data-test]')
    const far = document.querySelector('i')
    for (const element of [document.querySelector('button'), items[1], deep, far, document.getElementById('a.b')]) {
      if (element !== null && element !== undefined) mouse('contextmenu', element)
    }
    mouse('contextmenu', document.documentElement)
    expect(acts().map(act => act.anchor?.selector)).toEqual([
      'button[data-testid="buy"]',
      '#list > ul[role="listbox"] > li[role="option"]:nth-of-type(2)',
      'span[data-testid="deep"]',
      'div > div > div > div > i',
      '#a\\.b',
      'html',
    ])
    expect(acts()[1]?.anchor?.path).toEqual(['<html>', '<body>', '<section id="list">', '<ul role="listbox" class="items">'])
    expect(acts()[1]?.anchor?.attrs).toEqual({ role: 'option', class: 'row' })
  })

  it('describes at most eight added and removed elements, with a role or a label when they have one', () => {
    document.body.innerHTML = '<ul id="list">' + Array.from({ length: 10 }, (_, index) => `<li>${String(index)}</li>`).join('') + '</ul><button id="clear">Clear</button>'
    byId('clear').addEventListener('click', () => {
      const list = byId('list')
      list.innerHTML = ''
      for (let index = 0; index < 9; index += 1) list.append(document.createElement('li'))
      list.append(Object.assign(document.createElement('div'), { role: 'status' }))
    })
    mouse('click', byId('clear'), { detail: 1 })
    vi.advanceTimersByTime(700)
    const effect = acts()[0]?.effect
    expect(effect?.removed).toEqual(['li 0', 'li 1', 'li 2', 'li 3', 'li 4', 'li 5', 'li 6', 'li 7'])
    expect(effect?.added).toEqual(Array.from({ length: 8 }, () => 'li'))
  })
})
