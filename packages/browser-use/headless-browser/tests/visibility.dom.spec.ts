// @vitest-environment jsdom

/**
 * The visibility probe inside a document: the name a person reads, the
 * ancestors that hide, fade, or clip an element, what a click at its sampled
 * points reaches, and the overlay that takes a covered button's click. jsdom
 * computes styles but no layout, so each case places the boxes and paints the
 * hit-test order a page would have. The score arithmetic is fixed in
 * `visibility.spec.ts`, and a real Chromium runs the probe in
 * `guard.browser.spec.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  findFileInputCover, findHiddenTextHolder, findSameNameCover, findSelectStandIn, findToggleAim, findToggleStandIn,
  probeElement, readElementFacts,
  scoreVisibility,
} from '../src/visibility.ts'

/** A box in viewport CSS pixels. */
interface Box {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

const NO_BOX: Box = { left: 0, top: 0, width: 0, height: 0 }

/** The element a hit test reports for a node, as seen from one tree scope. */
function retarget(element: Element, scope: Document | ShadowRoot): Element {
  let current = element
  for (let root = current.getRootNode(); root !== scope && root instanceof ShadowRoot; root = current.getRootNode()) current = root.host
  return current
}

/**
 * The layout jsdom leaves out, for one test: each element's border box and
 * client box, the paint order a hit test walks topmost first, and the
 * `scrollIntoView` calls the probe makes.
 */
class Layout {
  readonly scrolls: Array<boolean | ScrollIntoViewOptions | undefined> = []
  readonly #boxes = new Map<Element, Box>()
  readonly #clients = new Map<Element, Box>()
  readonly #blind = new Set<ShadowRoot>()
  readonly #unreported = new Set<Element>()
  #painted: readonly Element[] = []

  /** Give an element its border box. */
  place(element: Element, box: Box): this {
    this.#boxes.set(element, box)
    return this
  }

  /** Give an element a client box, as offsets inside its border box. */
  client(element: Element, box: Box): this {
    this.#clients.set(element, box)
    return this
  }

  /** Set the paint order a hit test walks, topmost first. */
  paint(...elements: Element[]): this {
    this.#painted = elements
    return this
  }

  /** Make a shadow root's own hit test report nothing. */
  blind(root: ShadowRoot): this {
    this.#blind.add(root)
    return this
  }

  /** Report an empty computed opacity for an element, as a browser does for an unstyled one. */
  unreported(element: Element): this {
    this.#unreported.add(element)
    return this
  }

  install(): void {
    const boxOf = (element: Element): Box => this.#boxes.get(element) ?? NO_BOX
    const clientOf = (element: Element): Box => {
      const box = boxOf(element)
      return this.#clients.get(element) ?? { left: 0, top: 0, width: box.width, height: box.height }
    }
    const stack = (scope: Document | ShadowRoot, x: number, y: number): Element[] => {
      const hits = this.#painted
        .filter((element) => {
          const box = boxOf(element)
          return x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height
        })
        .map(element => retarget(element, scope))
      return [...new Set(hits)]
    }
    const blind = this.#blind
    const unreported = this.#unreported
    const scrolls = this.scrolls
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element): DOMRect {
      const box = boxOf(this)
      return new DOMRect(box.left, box.top, box.width, box.height)
    })
    vi.spyOn(Element.prototype, 'clientLeft', 'get').mockImplementation(function (this: Element): number { return clientOf(this).left })
    vi.spyOn(Element.prototype, 'clientTop', 'get').mockImplementation(function (this: Element): number { return clientOf(this).top })
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element): number { return clientOf(this).width })
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element): number { return clientOf(this).height })
    const computed = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element, pseudo?: string | null): CSSStyleDeclaration => {
      const style = computed(element, pseudo)
      if (unreported.has(element)) Object.defineProperty(style, 'opacity', { value: '' })
      return style
    })
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: (x: number, y: number): Element[] => stack(document, x, y),
    })
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: (x: number, y: number): Element | null => stack(document, x, y)[0] ?? null,
    })
    Object.defineProperty(ShadowRoot.prototype, 'elementFromPoint', {
      configurable: true,
      value: function (this: ShadowRoot, x: number, y: number): Element | null {
        return blind.has(this) ? null : stack(this, x, y)[0] ?? null
      },
    })
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: (options?: boolean | ScrollIntoViewOptions): void => { scrolls.push(options) },
    })
  }

  uninstall(): void {
    vi.restoreAllMocks()
    Reflect.deleteProperty(document, 'elementsFromPoint')
    Reflect.deleteProperty(document, 'elementFromPoint')
    Reflect.deleteProperty(ShadowRoot.prototype, 'elementFromPoint')
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  }
}

let layout = new Layout()

beforeEach(() => {
  layout = new Layout()
  layout.install()
})

afterEach(() => {
  layout.uninstall()
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('style')
  document.body.removeAttribute('style')
})

/** Replace the document body. */
function mount(html: string): void {
  document.body.innerHTML = html
}

/** The element a selector names; a missing one fails the test. */
function find(selector: string, root: ParentNode = document): Element {
  const found = root.querySelector(selector)
  if (found === null) throw new Error(`the fixture has no ${selector}`)
  return found
}

describe('naming the control a person reads', () => {
  it('joins the text of every element aria-labelledby names', () => {
    mount('<span id="ship">Ship</span><span id="where">  to\n home </span><button aria-labelledby="ship where gone">→</button>')
    expect(probeElement(find('button')).name).toBe('Ship to home')
  })

  it('falls back to aria-label, then the text, when aria-labelledby names nothing', () => {
    mount('<button id="close" aria-labelledby="gone" aria-label="Close dialog">×</button>'
      + '<button id="save" aria-labelledby=" " aria-label=" ">Save  draft</button>')
    expect(probeElement(find('#close')).name).toBe('Close dialog')
    expect(probeElement(find('#save')).name).toBe('Save draft')
  })

  it('names a submit, button, or reset input by its value', () => {
    mount('<input type="submit" id="send" value="Send"><input type="button" id="preview" value="Preview">'
      + '<input type="reset" id="clear" value="Clear">')
    expect(['#send', '#preview', '#clear'].map(selector => probeElement(find(selector)).name)).toEqual(['Send', 'Preview', 'Clear'])
  })

  it('names a field by its label, then its placeholder, then its title, then its text', () => {
    mount([
      '<label for="email">Work <b>email</b></label><input id="email">',
      '<label for="query"></label><input id="query" placeholder="Search jobs">',
      '<input id="zip" placeholder=" " title="Postcode">',
      '<textarea id="letter" title=" ">Dear team</textarea>',
      '<label>Country <select id="country"><option>Canada</option></select></label>',
      '<input type="hidden" id="token" value="abc">',
    ].join(''))
    expect(['#email', '#query', '#zip', '#letter', '#country', '#token'].map(selector => probeElement(find(selector)).name))
      .toEqual(['Work email', 'Search jobs', 'Postcode', 'Dear team', 'Country Canada', ''])
  })

  it('names an image by its alt text, and an element without text by its title', () => {
    mount('<img id="logo" alt="Acme logo"><img id="blank" alt=" " title=" Acme "><img id="bare" src="x.png">'
      + '<a id="map" href="/map" title=" Map "></a><button id="empty"></button>')
    expect(['#logo', '#blank', '#bare', '#map', '#empty'].map(selector => probeElement(find(selector)).name))
      .toEqual(['Acme logo', 'Acme', '', 'Map', ''])
  })
})

describe('measuring what a person sees', () => {
  it('scrolls the element to the centre of the view and reports a clear target in full', () => {
    mount('<form action="/apply"><button id="go">Apply now</button></form>')
    const button = find('#go')
    layout.place(button, { left: 100, top: 100, width: 120, height: 32 }).paint(button)
    const facts = probeElement(button)
    expect(layout.scrolls).toEqual([{ block: 'center', inline: 'center', behavior: 'instant' }])
    expect(facts).toEqual({
      name: 'Apply now',
      value: '',
      href: null,
      formAction: 'http://localhost:3000/apply',
      tag: 'button',
      role: null,
      display: 'inline-block',
      visibility: 'visible',
      opacity: 1,
      pointerEvents: 'auto',
      ariaHidden: false,
      ariaHiddenOwn: false,
      width: 120,
      height: 32,
      viewportFraction: 1,
      occlusion: 1,
      markup: '<button id="go"> in <form action="/apply">',
      clippedBy: 0,
      clippingFraction: 1,
    })
    expect(readElementFacts(facts)).toEqual(facts)
    expect(scoreVisibility(facts).score).toBe(1)
  })

  it('refuses an element whose document has no window', () => {
    const detached = document.implementation.createHTMLDocument('detached')
    detached.body.innerHTML = '<button>Go</button>'
    expect(() => probeElement(find('button', detached))).toThrow('the element has no window to measure')
  })

  it('tells an element\'s own aria-hidden from one it inherits', () => {
    mount('<div aria-hidden="true"><button id="next">Next</button></div><button id="decoy" aria-hidden="true">Verify</button>')
    expect(probeElement(find('#next'))).toMatchObject({ ariaHidden: true, ariaHiddenOwn: false })
    expect(probeElement(find('#decoy'))).toMatchObject({ ariaHidden: true, ariaHiddenOwn: true })
  })

  it('tells a label whose control screen readers still reach from one whose control is hidden too', () => {
    mount([
      '<input type="radio" id="no" aria-label="No"><label id="shown" for="no" aria-hidden="true">No</label>',
      '<div aria-hidden="true"><input type="checkbox" id="bot"></div><label id="decoy" for="bot" aria-hidden="true">I am human</label>',
      '<label id="nested" aria-hidden="true"><input type="checkbox"> Agree</label><label id="loose" aria-hidden="true">Loose</label>',
    ].join(''))
    expect(probeElement(find('#shown'))).toMatchObject({ ariaHiddenOwn: true, labelsExposedControl: true })
    for (const id of ['#decoy', '#nested', '#loose']) expect(probeElement(find(id)).labelsExposedControl).toBeUndefined()
  })

  it('tells an icon inside a control screen readers still reach from a control that is hidden or is the element', () => {
    mount([
      '<div role="option" tabindex="-1" aria-label="Columbia University, press delete to clear value.">Columbia',
      '<div id="charm" data-automation-id="DELETE_charm" role="presentation" aria-hidden="true" tabindex="-1">x</div></div>',
      '<button id="decoy" aria-hidden="true">Verify</button>',
      '<div aria-hidden="true"><button><span id="buried" aria-hidden="true">x</span></button></div>',
      '<span id="loose" aria-hidden="true">x</span>',
      '<div role="option"><span id="focusable" tabindex="0" aria-hidden="true">x</span></div>',
    ].join(''))
    expect(probeElement(find('#charm'))).toMatchObject({ ariaHiddenOwn: true, partOfExposedControl: true })
    for (const id of ['#decoy', '#buried', '#loose', '#focusable']) expect(probeElement(find(id)).partOfExposedControl).toBeUndefined()
  })

  it('reports an ancestor that is not displayed, aria-hidden, invisible, or not hittable', () => {
    mount('<div style="display:none" aria-hidden="true"><div style="visibility:hidden; pointer-events:none"><button id="go">Go</button></div></div>')
    expect(probeElement(find('#go'))).toMatchObject({ display: 'none', ariaHidden: true, visibility: 'hidden', pointerEvents: 'none' })
  })

  it('multiplies the opacity of the element and every ancestor, skipping one the browser does not report', () => {
    mount('<div style="opacity:0.5"><div id="row"><button id="go" style="opacity:0.5">Go</button></div></div>')
    layout.unreported(find('#row'))
    expect(probeElement(find('#go')).opacity).toBe(0.25)
  })

  it('keeps the part of the box its clipping ancestors leave, inside their client boxes', () => {
    mount('<div id="list" style="overflow-x:hidden"><div id="pane" style="overflow-y:auto"><div>'
      + '<input id="name" style="overflow-x:clip; overflow-y:clip"></div></div></div>')
    document.documentElement.style.overflowX = 'hidden'
    document.body.style.overflowX = 'hidden'
    const list = find('#list')
    const input = find('#name')
    layout
      .place(list, { left: 0, top: 0, width: 100, height: 500 })
      .client(list, { left: 2, top: 0, width: 96, height: 500 })
      .place(find('#pane'), { left: 0, top: 0, width: 400, height: 40 })
      .place(input, { left: 50, top: 20, width: 100, height: 40 })
      .paint(input)
    // Visible x runs 50..98 inside the list's client box, visible y 20..40 inside the pane. That part is all in the
    // viewport, so the viewport test does not charge for the clipped rest again (Kairos Power's Country*, 2026-11-29).
    expect(probeElement(input)).toMatchObject({ clippedBy: 2, clippingFraction: 0.24, viewportFraction: 1, occlusion: 1 })
  })

  it('lets an absolutely positioned list escape an overflow ancestor that is not its containing block', () => {
    // iCIMS draws AddressCountry's open list at position:absolute inside a field row with overflow:hidden.
    mount('<div id="form" style="position:relative; overflow-y:auto"><div id="row" style="overflow-x:hidden; overflow-y:hidden">'
      + '<div id="list" style="position:absolute"><div role="option" id="us">United States</div></div></div></div>')
    const option = find('#us')
    layout
      .place(find('#form'), { left: 0, top: 0, width: 600, height: 400 })
      .place(find('#row'), { left: 0, top: 0, width: 300, height: 30 })
      .place(option, { left: 0, top: 40, width: 250, height: 20 })
      .paint(option)
    expect(probeElement(option)).toMatchObject({ clippedBy: 1, clippingFraction: 1, viewportFraction: 1, occlusion: 1 })
  })

  it('lets a fixed box escape every overflow ancestor below a transformed, contained, or filtered one', () => {
    mount('<div id="outer" style="overflow-y:hidden; will-change:transform">'
      + '<div id="filtered" style="overflow-y:hidden; contain:paint">'
      + '<div id="scaled" style="overflow-y:hidden; transform:scale(1)">'
      + '<div id="row" style="overflow-y:hidden; position:relative">'
      + '<div id="menu" style="position:fixed"><button id="pick">Pick</button></div></div></div></div></div>')
    const button = find('#pick')
    layout
      .place(find('#outer'), { left: 0, top: 0, width: 600, height: 400 })
      .place(find('#filtered'), { left: 0, top: 0, width: 600, height: 400 })
      .place(find('#scaled'), { left: 0, top: 0, width: 600, height: 400 })
      .place(find('#row'), { left: 0, top: 0, width: 300, height: 10 })
      .place(button, { left: 0, top: 100, width: 80, height: 20 })
      .paint(button)
    // #row is positioned but does not contain a fixed box; #scaled does, and from there every ancestor clips.
    expect(probeElement(button)).toMatchObject({ clippedBy: 3, clippingFraction: 1, viewportFraction: 1, occlusion: 1 })
  })

  it('clips an absolutely positioned box at its containing block', () => {
    mount('<div id="panel" style="position:relative; overflow-y:hidden"><div id="tip" style="position:absolute">Hint</div></div>')
    const tip = find('#tip')
    layout
      .place(find('#panel'), { left: 0, top: 0, width: 300, height: 30 })
      .place(tip, { left: 0, top: 40, width: 100, height: 20 })
      .paint(tip)
    expect(probeElement(tip)).toMatchObject({ clippedBy: 1, clippingFraction: 0 })
  })

  it('skips an inline or display:contents ancestor, whose overflow clips nothing and whose client box reads as zero', () => {
    // SuccessFactors draws its sign-in dialog inside `<div class="modal">` at display:inline with overflow:auto.
    mount('<div id="modal" style="display:inline; overflow-x:auto; overflow-y:auto">'
      + '<div id="slot" style="display:contents; overflow-x:hidden; overflow-y:hidden">'
      + '<a id="create" href="/register">Create an account</a></div></div>')
    const modal = find('#modal')
    const link = find('#create')
    layout
      .place(modal, { left: 20, top: 189, width: 1240, height: 397 })
      .client(modal, NO_BOX)
      .client(find('#slot'), NO_BOX)
      .place(link, { left: 310, top: 519, width: 113, height: 18 })
      .paint(link)
    expect(probeElement(link)).toMatchObject({ clippedBy: 0, clippingFraction: 1, viewportFraction: 1, occlusion: 1 })
  })

  it('counts only the part of the box inside the viewport', () => {
    mount('<button id="fold">Below the fold</button><button id="right">Off to the right</button>'
      + '<button id="below">Off the bottom</button><button id="none">No box</button>')
    const fold = find('#fold')
    const right = find('#right')
    const below = find('#below')
    layout
      .place(fold, { left: 10, top: 700, width: 100, height: 136 })
      .place(right, { left: 2000, top: 10, width: 100, height: 20 })
      .place(below, { left: 10, top: 900, width: 100, height: 20 })
      .paint(fold, right, below)
    expect(probeElement(fold)).toMatchObject({ viewportFraction: 0.5, occlusion: 1 })
    for (const element of [right, below, find('#none')]) {
      const facts = probeElement(element)
      expect(facts).toMatchObject({ viewportFraction: 0, occlusion: 0 })
      expect(facts.coveredBy).toBeUndefined()
    }
  })
})

describe('what a click at the element reaches', () => {
  it('counts the sampled points a banner covers and names the banner', () => {
    mount('<button id="go">Continue</button><div id="consent" class="backdrop dim wide" role="dialog" aria-label="Cookie consent"></div>')
    const button = find('#go')
    const consent = find('#consent')
    layout
      .place(button, { left: 100, top: 100, width: 200, height: 40 })
      .place(consent, { left: 0, top: 0, width: 220, height: 768 })
      .paint(consent, button)
    // The banner ends at x 220: the centre and the two left points land on it.
    expect(probeElement(button)).toMatchObject({
      occlusion: 0.4,
      coveredBy: 'div#consent .backdrop .dim role=dialog "Cookie consent"',
    })
  })

  it('records the opening tags of the element, its cover and their parents, never a value attribute', () => {
    // Workday's year field: the input sits under an aria-hidden "YYYY" display in the same wrapper.
    mount('<div id="wrap" data-automation-id="dateInputWrapper"><input id="year" role="spinbutton" value="2023" aria-label="Year">'
      + '<div id="year-display" aria-hidden="true" class="css-yezobt">YYYY</div></div>')
    const year = find('#year')
    const display = find('#year-display')
    const box: Box = { left: 0, top: 0, width: 40, height: 20 }
    layout.place(year, box).place(display, box).paint(display, year)
    const markup = probeElement(year).markup ?? ''
    expect(markup).toBe('<input id="year" role="spinbutton" aria-label="Year"> in <div id="wrap" data-automation-id="dateInputWrapper">'
      + '; under <div id="year-display" aria-hidden="true" class="css-yezobt"> in <div id="wrap" data-automation-id="dateInputWrapper">')
    expect(markup).not.toContain('2023')
    const long = 'x'.repeat(300)
    mount(`<button id="go" data-long="${long}">Go</button>`)
    layout.place(find('#go'), box).paint(find('#go'))
    expect(probeElement(find('#go')).markup).toBe(`<button id="go" data-long="${'x'.repeat(80)}"> in <body>`)
  })

  it('names a cover by its text when it has no label, and by its tag alone when it has neither', () => {
    const notice = 'We use cookies to run this site and to measure how visitors use it'
    mount('<button id="go">Accept</button><section id="notice">We use   cookies to run this site and to measure how visitors use it</section>')
    const button = find('#go')
    const box: Box = { left: 0, top: 0, width: 200, height: 40 }
    layout.place(button, box).place(find('#notice'), box).paint(find('#notice'), button)
    expect(probeElement(button).coveredBy).toBe(`section#notice ${JSON.stringify(notice.slice(0, 60))}`)
    const scrim = document.createElement('div')
    document.body.append(scrim)
    layout.place(scrim, box).paint(scrim, button)
    expect(probeElement(button)).toMatchObject({ occlusion: 0, coveredBy: 'div' })
  })

  it('names the root element itself as the cover, with no parent to name', () => {
    mount('<button id="go">Go</button>')
    const box: Box = { left: 0, top: 0, width: 200, height: 40 }
    layout.place(find('#go'), box).place(document.documentElement, box).paint(document.documentElement, find('#go'))
    expect(probeElement(find('#go'))).toMatchObject({ occlusion: 0, coveredBy: 'html "Go"', markup: '<button id="go"> in <body>; under <html>' })
  })

  it('counts a point on the element\'s own child as a hit and a point on nothing as a miss', () => {
    mount('<a id="job" href="/jobs/7"><span id="title">Engineer</span></a>')
    const title = find('#title')
    layout
      .place(find('#job'), { left: 0, top: 0, width: 200, height: 40 })
      .place(title, { left: 0, top: 0, width: 100, height: 40 })
      .paint(title)
    // The points at x 50 and 100 reach the title inside the link; the two at x 150 reach nothing.
    const facts = probeElement(find('#job'))
    expect(facts).toMatchObject({ occlusion: 0.6, href: 'http://localhost:3000/jobs/7', name: 'Engineer' })
    expect(facts.coveredBy).toBeUndefined()
  })

  it('follows open shadow roots down to the field a click reaches', () => {
    mount('<div id="outer"></div>')
    const outer = find('#outer')
    const outerRoot = outer.attachShadow({ mode: 'open' })
    outerRoot.innerHTML = '<div id="inner"></div>'
    const inner = find('#inner', outerRoot)
    const innerRoot = inner.attachShadow({ mode: 'open' })
    innerRoot.innerHTML = '<label>First name <input id="first"></label>'
    const input = find('#first', innerRoot)
    const box: Box = { left: 100, top: 100, width: 200, height: 30 }
    layout.place(input, box).place(inner, box).place(outer, box).paint(input, inner, outer)
    expect(probeElement(input)).toMatchObject({ name: 'First name', occlusion: 1 })
  })

  it('counts the shadow host as the hit when its root reports the host itself or nothing', () => {
    mount('<div id="host"></div>')
    const host = find('#host')
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = '<span id="price">€ 40</span>'
    const price = find('#price', root)
    const box: Box = { left: 0, top: 0, width: 100, height: 20 }
    layout.place(price, box).place(host, box).paint(host)
    expect(probeElement(price).occlusion).toBe(1)
    layout.blind(root)
    expect(probeElement(price).occlusion).toBe(1)
  })

  it('counts a closed shadow host as the hit for a field inside it, and names a cover over it', () => {
    mount('<div id="host"></div><div id="cover"></div>')
    const host = find('#host')
    const root = host.attachShadow({ mode: 'closed' })
    root.innerHTML = '<label><input type="checkbox" id="agree"> I agree</label>'
    const agree = find('#agree', root)
    const box: Box = { left: 0, top: 0, width: 20, height: 20 }
    layout.place(agree, box).place(host, box).paint(agree, host)
    expect(probeElement(agree)).toMatchObject({ name: 'I agree', occlusion: 1 })
    layout.place(find('#cover'), box).paint(find('#cover'), agree, host)
    expect(probeElement(agree)).toMatchObject({ occlusion: 0, coveredBy: 'div#cover' })
  })
})

describe('a label under the transparent input it labels', () => {
  /** Eightfold's radios: the label's text lies under its own input, which a click there reaches. */
  function underInput(input: Box): { label: Element; radio: Element } {
    mount('<label id="yes" for="radio">Yes, I am authorized</label><input type="radio" id="radio" name="authorized" style="opacity:0">')
    const label = find('#yes')
    const radio = find('#radio')
    layout.place(label, { left: 0, top: 0, width: 200, height: 20 }).place(radio, input).paint(radio, label)
    return { label, radio }
  }

  it('counts a click on its own input as reaching the label, and aims at the nearest point where its text is on top', () => {
    const { label } = underInput({ left: 80, top: 0, width: 40, height: 20 })
    // The centre (100, 10) lands on the input; 0.65 across (x 130) is the first sample past its right edge.
    expect(probeElement(label)).toMatchObject({ occlusion: 1, labelAim: { x: 130, y: 10 } })
  })

  it('names no aim when the input covers the whole label', () => {
    const { label } = underInput({ left: 0, top: 0, width: 200, height: 20 })
    const facts = probeElement(label)
    expect(facts.occlusion).toBe(1)
    expect(facts.labelAim).toBeUndefined()
  })

  it('aims at the input’s own point when the input sits inside the label', () => {
    mount('<label id="no"><input type="radio" id="radio" style="opacity:0"><span>No</span></label>')
    const label = find('#no')
    const radio = find('#radio')
    layout
      .place(label, { left: 0, top: 0, width: 200, height: 20 })
      .place(radio, { left: 80, top: 0, width: 40, height: 20 })
      .paint(radio, label)
    const aim = probeElement(label).labelAim
    expect(aim?.x).toBeCloseTo(110)
    expect(aim?.y).toBe(10)
  })
})

describe('a field drawn by a display that shows its value', () => {
  // Workday's date segments: a caret-sized input[role=spinbutton] under an aria-hidden
  // sibling that paints the segment's text ("YYYY"); a click on the text focuses the input.
  const SEGMENT = '<div id="segment"><input id="year" role="spinbutton" aria-label="Year" aria-valuetext="YYYY">'
    + '<div id="display" aria-hidden="true">YYYY</div></div>'

  function placeSegment(): { year: Element; display: Element } {
    const year = find('#year')
    const display = find('#display')
    layout
      .place(find('#segment'), { left: 100, top: 200, width: 40, height: 24 })
      .place(year, { left: 110, top: 205, width: 2, height: 2 })
      .place(display, { left: 100, top: 200, width: 40, height: 24 })
      .paint(display, year)
    return { year, display }
  }

  it('takes an aria-hidden sibling that shows the field\'s own text as the field, and aims at that display', () => {
    mount(SEGMENT)
    const facts = probeElement(placeSegment().year)
    expect(facts).toMatchObject({ occlusion: 1, width: 40, height: 24 })
    expect(facts.coveredBy).toBeUndefined()
    expect(scoreVisibility(facts).score).toBe(1)
  })

  it('matches the display against the value or the placeholder too', () => {
    mount('<div id="segment"><input id="year" role="spinbutton" value="2023"><div id="display" aria-hidden="true">2023</div></div>')
    expect(probeElement(placeSegment().year)).toMatchObject({ occlusion: 1 })
    mount('<div id="segment"><input id="year" placeholder="YYYY"><div id="display" aria-hidden="true"> YYYY </div></div>')
    expect(probeElement(placeSegment().year)).toMatchObject({ occlusion: 1 })
  })

  it('reads a zero-padded number on the display as the same value (Workday month "02" for aria-valuetext "2")', () => {
    mount('<div id="segment"><input id="year" role="spinbutton" aria-label="Month" aria-valuetext="2"><div id="display" aria-hidden="true">02</div></div>')
    expect(probeElement(placeSegment().year)).toMatchObject({ occlusion: 1 })
    mount('<div id="segment"><input id="year" role="spinbutton" aria-label="Month" aria-valuetext="2"><div id="display" aria-hidden="true">12</div></div>')
    expect(probeElement(placeSegment().year)).toMatchObject({ occlusion: 0 })
  })

  it('stays covered under a display with other text, one a reader sees, one in another box, or one holding a control', () => {
    const covers = [
      '<div id="segment"><input id="year" aria-valuetext="YYYY"><div id="display" aria-hidden="true">Verify you are human</div></div>',
      '<div id="segment"><input id="year" aria-valuetext="YYYY"><div id="display">YYYY</div></div>',
      '<div id="segment"><input id="year" aria-valuetext="YYYY"></div><div id="display" aria-hidden="true">YYYY</div>',
      '<div id="segment"><input id="year" aria-valuetext="YYYY"><div id="display" aria-hidden="true"><button>YYYY</button></div></div>',
      '<div id="segment"><input id="year"><div id="display" aria-hidden="true"></div></div>',
    ]
    for (const html of covers) {
      mount(html)
      const facts = probeElement(placeSegment().year)
      expect(facts.occlusion, html).toBe(0)
      expect(facts.width, html).toBe(2)
    }
  })
})

describe('a styled checkbox or radio', () => {
  it('measures a transparent checkbox by the box painted right under it', () => {
    mount('<div><input type="checkbox" id="terms" style="opacity:0"><span id="box"></span><label for="terms">I accept the terms</label></div>')
    const terms = find('#terms')
    const box = find('#box')
    layout
      .place(terms, { left: 10, top: 10, width: 20, height: 20 })
      .place(box, { left: 10, top: 10, width: 20, height: 20 })
      .paint(terms, box)
      .unreported(document.body)
    expect(probeElement(terms).opacity).toBe(1)
  })

  it('measures a transparent radio by its label when the box under it is the page', () => {
    mount('<label for="remote">Remote</label><input type="radio" id="remote" name="where" style="opacity:0.02">')
    const radio = find('#remote')
    layout
      .place(radio, { left: 10, top: 10, width: 20, height: 20 })
      .place(find('label'), { left: 40, top: 10, width: 80, height: 20 })
      .place(document.body, { left: 0, top: 0, width: 1024, height: 2000 })
      .paint(radio, document.body)
    expect(probeElement(radio).opacity).toBe(1)
  })

  it('keeps a transparent checkbox transparent when nothing painted stands in for it', () => {
    mount('<input type="checkbox" id="opt" style="opacity:0"><span id="rule"></span>'
      + '<label for="opt">No box</label><label for="opt" id="hidden" style="visibility:hidden">Hidden</label>'
      + '<label for="opt" id="faded" style="opacity:0">Faded</label>')
    const opt = find('#opt')
    const rule = find('#rule')
    layout
      .place(opt, { left: 10, top: 10, width: 20, height: 20 })
      // A thin rule across the box's middle overlaps a tenth of it.
      .place(rule, { left: 0, top: 19, width: 80, height: 2 })
      .place(find('#hidden'), { left: 40, top: 10, width: 80, height: 20 })
      .place(find('#faded'), { left: 40, top: 40, width: 80, height: 20 })
      .paint(opt, rule)
    expect(probeElement(opt).opacity).toBe(0)
  })

  it('keeps the own opacity of a transparent control that has no box, no labels list, or is not a box at all', () => {
    mount('<input type="checkbox" id="unlisted" style="opacity:0"><input type="checkbox" id="flat" style="opacity:0">'
      + '<input id="text" style="opacity:0"><button id="button" style="opacity:0">Go</button>')
    const unlisted = find('#unlisted')
    // A page script can replace the labels list; the probe then has no label to fall back on.
    Object.defineProperty(unlisted, 'labels', { value: null })
    const box: Box = { left: 10, top: 10, width: 20, height: 20 }
    layout.place(unlisted, box).place(find('#text'), box).place(find('#button'), box)
    expect(['#unlisted', '#flat', '#text', '#button'].map(selector => probeElement(find(selector)).opacity)).toEqual([0, 0, 0, 0])
  })
})

describe('a transparent select over the box it is drawn as', () => {
  const box: Box = { left: 10, top: 10, width: 300, height: 40 }

  it('measures the select by the box painted under it: its own text, a border, a background or an image', () => {
    // rowspace.ai, 2026-11-28: "Select..." and a caret under a select with class "absolute inset-0 opacity-0".
    mount('<div id="text"><span>Select...</span><select id="a" style="opacity:0"><option>Yes</option></select></div>'
      + '<div id="border" style="border:1px solid rgb(153, 153, 153)"><select id="b" style="opacity:0"></select></div>'
      + '<div id="fill" style="background-color:rgb(255, 255, 255)"><select id="c" style="opacity:0"></select></div>'
      + '<div id="image" style="background-image:url(x.png)"><select id="d" style="opacity:0"></select></div>'
      + '<img id="picture" alt=""><select id="e" style="opacity:0"></select>')
    for (const [select, under] of [['#a', '#text'], ['#b', '#border'], ['#c', '#fill'], ['#d', '#image'], ['#e', '#picture']] as const) {
      layout.place(find(select), box).place(find(under), box).paint(find(select), find(under))
      expect(probeElement(find(select)).opacity).toBe(1)
    }
  })

  it('keeps a select transparent over blank space, the page, a faded box, or under something else', () => {
    mount('<div id="blank" style="border:0 solid red"><select id="a" style="opacity:0"><option>Only its own options</option></select></div>'
      + '<select id="b" style="opacity:0"></select>'
      + '<div id="faded" style="opacity:0.02"><span>Select...</span></div><select id="c" style="opacity:0"></select>'
      + '<span id="veil">On top</span><select id="d" style="opacity:0"></select><select id="e" style="opacity:0"></select>'
      + '<div id="clear" style="background-color:rgba(0, 0, 0, 0)"><select id="f" style="opacity:0"></select></div>')
    layout.place(find('#a'), box).place(find('#blank'), box).paint(find('#a'), find('#blank'))
    expect(probeElement(find('#a')).opacity).toBe(0)
    layout.place(find('#b'), box).place(document.body, { left: 0, top: 0, width: 1024, height: 2000 }).paint(find('#b'), document.body)
    expect(probeElement(find('#b')).opacity).toBe(0)
    layout.place(find('#c'), box).place(find('#faded'), box).paint(find('#c'), find('#faded'))
    expect(probeElement(find('#c')).opacity).toBe(0)
    layout.place(find('#d'), box).place(find('#veil'), box).paint(find('#veil'), find('#d'))
    expect(probeElement(find('#d')).opacity).toBe(0)
    // No box at all, and a box beside the select rather than under it.
    expect(probeElement(find('#e')).opacity).toBe(0)
    layout.place(find('#f'), box).place(find('#clear'), box).paint(find('#f'), find('#clear'))
    expect(probeElement(find('#f')).opacity).toBe(0)
  })
})

describe('the dropdown a page draws for a select it hides', () => {
  /** Avature's select2: the native select hidden, the widget right after it. */
  function select2(options: string, widget = ''): Element {
    mount(`<select id="country" aria-hidden="true">${options}</select><span class="select2-container"><span class="selection">`
      + `<span id="trigger" role="combobox" aria-haspopup="true"><span id="shown">Select an option</span></span></span>${widget}</span>`)
    layout.place(find('#trigger'), { left: 10, top: 10, width: 300, height: 30 })
    return find('#country')
  }

  it('takes the trigger of a select2 that shows the placeholder or the chosen option, beside its search box', () => {
    expect(findSelectStandIn(select2('<option value=""></option><option>United States</option>'))).toBe(find('#trigger'))
    expect(findSelectStandIn(select2('<option selected>Select an option</option>'))).toBe(find('#trigger'))
    expect(findSelectStandIn(select2('<option></option>', '<input class="select2-search__field">'))).toBe(find('#trigger'))
    expect(findSelectStandIn(select2('<option></option>', '<input type="search">'))).toBe(find('#trigger'))
    // A select whose options load later has none yet.
    expect(findSelectStandIn(select2(''))).toBe(find('#trigger'))
  })

  it('takes a widget that is its own trigger, as bootstrap-select draws a button', () => {
    mount('<select id="pick" style="display:none"><option>Yes</option></select><button id="toggle" aria-haspopup="listbox">Yes</button>')
    layout.place(find('#toggle'), { left: 10, top: 10, width: 120, height: 30 })
    expect(findSelectStandIn(find('#pick'))).toBe(find('#toggle'))
  })

  it('finds nothing beside an unrelated control, a showing another option, without a box, or for a select it cannot be', () => {
    expect(findSelectStandIn(select2('<option selected>Canada</option>'))).toBeNull()
    expect(findSelectStandIn(select2('<option></option>', '<button>Clear</button>'))).toBeNull()
    expect(findSelectStandIn(select2('<option></option>', '<input id="other">'))).toBeNull()
    const hidden = select2('<option></option>')
    find('#trigger').setAttribute('style', 'visibility:hidden')
    expect(findSelectStandIn(hidden)).toBeNull()
    const flat = select2('<option></option>')
    layout.place(find('#trigger'), NO_BOX)
    expect(findSelectStandIn(flat)).toBeNull()
    mount('<select id="last"></select>')
    expect(findSelectStandIn(find('#last'))).toBeNull()
    mount('<select id="plain"></select><span>No trigger</span><select id="many" multiple></select><span role="combobox">x</span>'
      + '<input id="field"><span role="combobox">x</span>')
    expect(['#plain', '#many', '#field'].map(selector => findSelectStandIn(find(selector)))).toEqual([null, null, null])
    const detached = document.implementation.createHTMLDocument('detached').createElement('select')
    expect(findSelectStandIn(detached)).toBeNull()
  })
})

describe('a searchable dropdown', () => {
  /** ADP's MDFSelectBox, a react-select: the text input is transparent inside the control a person sees. */
  function selectBox(extra = ''): Element {
    // Live ADP WorkforceNow "Country" field, 2026-11-27 20:58: the input scored opacity 0, the arrow ariaHidden 0.
    mount('<div id="control" class="MDFSelectBox__control"><div id="value" class="MDFSelectBox__value-container">'
      + '<div id="sizer" class="MDFSelectBox__input-container"><input id="country" class="MDFSelectBox__input" type="text"'
      + ' role="combobox" aria-autocomplete="list" aria-expanded="false" aria-haspopup="true" style="opacity:0"></div></div>'
      + `<div class="MDFSelectBox__indicators"><div aria-hidden="true">v</div></div>${extra}</div>`)
    const input = find('#country')
    layout
      .place(input, { left: 100, top: 100, width: 2, height: 20 })
      .place(find('#sizer'), { left: 100, top: 100, width: 2, height: 20 })
      .place(find('#value'), { left: 90, top: 95, width: 170, height: 30 })
      .place(find('#control'), { left: 90, top: 95, width: 200, height: 30 })
      .paint(input)
    return input
  }

  it('measures a transparent combobox input by the control a person sees, ignoring the hidden value input', () => {
    const input = selectBox('<input type="hidden" name="country" value="">')
    const facts = probeElement(input)
    expect(facts.opacity).toBe(1)
    expect(scoreVisibility(readElementFacts(facts)).factors.opacity).toBe(1)
  })

  it('looks past a hidden value input in the same box, and skips an ancestor whose opacity the browser does not report', () => {
    mount('<div id="control"><div id="sizer"><input id="country" role="combobox" style="opacity:0"><input type="hidden" name="country"></div></div>')
    layout
      .place(find('#country'), { left: 100, top: 100, width: 2, height: 20 })
      .place(find('#sizer'), { left: 90, top: 95, width: 200, height: 30 })
      .unreported(find('#control'))
    expect(probeElement(find('#country')).opacity).toBe(1)
  })

  it('keeps a transparent combobox input transparent in a faded control or in a box with another control', () => {
    const faded = selectBox()
    find('#control').setAttribute('style', 'opacity:0')
    expect(probeElement(faded).opacity).toBe(0)
    mount('<div id="box"><input id="decoy" role="combobox" style="opacity:0"><button>Go</button></div>')
    layout.place(find('#decoy'), { left: 100, top: 100, width: 2, height: 20 }).place(find('#box'), { left: 90, top: 95, width: 200, height: 30 })
    expect(probeElement(find('#decoy')).opacity).toBe(0)
  })

  it('aims a caret-wide combobox input at the control that holds it', () => {
    mount('<div id="control"><div id="sizer"><input id="city" aria-autocomplete="list"></div></div>')
    const input = find('#city')
    layout
      .place(input, { left: 100, top: 100, width: 2, height: 20 })
      .place(find('#sizer'), { left: 100, top: 100, width: 2, height: 20 })
      .place(find('#control'), { left: 90, top: 95, width: 200, height: 30 })
    expect(probeElement(input)).toMatchObject({ width: 200, height: 30 })
  })

  it('keeps the box of a combobox that is roomy, empty, or held by nothing roomy around its centre', () => {
    mount([
      '<input id="wide" role="combobox">',
      '<input id="empty" aria-autocomplete="both">',
      '<input id="top" aria-autocomplete="inline">',
      '<div id="room"><div id="d4"><div id="d3"><div id="d2"><div id="d1"><input id="deep" aria-autocomplete="list"></div></div></div></div></div>',
      '<input id="plain" aria-autocomplete="none">',
    ].join(''))
    const caret: Box = { left: 100, top: 100, width: 2, height: 20 }
    layout
      .place(find('#wide'), { left: 0, top: 0, width: 300, height: 30 })
      .place(find('#top'), caret)
      .place(find('#deep'), caret)
      .place(find('#plain'), caret)
      // Each of the four nearest boxes misses the input's centre (101, 110) on one side.
      .place(find('#d1'), { left: 200, top: 90, width: 100, height: 40 })
      .place(find('#d2'), { left: 0, top: 90, width: 50, height: 40 })
      .place(find('#d3'), { left: 0, top: 200, width: 300, height: 40 })
      .place(find('#d4'), { left: 0, top: 0, width: 300, height: 50 })
      .place(find('#room'), { left: 0, top: 0, width: 1000, height: 1000 })
    expect(['#wide', '#empty', '#top', '#deep', '#plain'].map(selector => probeElement(find(selector)).width)).toEqual([300, 0, 2, 2, 2])
  })
})

describe('the link and form a click would use', () => {
  it('resolves the enclosing link and the form action against the document base', () => {
    document.head.innerHTML = '<base href="https://jobs.example.com/careers/">'
    mount('<a href="apply?id=7"><span id="apply">Apply</span></a>'
      + '<form action="/submit"><button id="send">Send</button><button id="draft" formaction="draft">Save draft</button></form>'
      + '<form><input type="submit" id="go" value="Go"></form>')
    expect(probeElement(find('#apply'))).toMatchObject({ tag: 'span', href: 'https://jobs.example.com/careers/apply?id=7', formAction: null })
    expect(probeElement(find('#send'))).toMatchObject({ href: null, formAction: 'https://jobs.example.com/submit' })
    expect(probeElement(find('#draft')).formAction).toBe('https://jobs.example.com/careers/draft')
    expect(probeElement(find('#go')).formAction).toBe('https://jobs.example.com/careers/')
  })

  it('reports the current value of a field and the element\'s explicit role', () => {
    mount('<input id="name" value="Ada"><textarea id="bio">Engineer</textarea>'
      + '<select id="team"><option value="infra">Infra</option><option value="web" selected>Web</option></select>'
      + '<div id="tab" role="tab">Overview</div>')
    expect(['#name', '#bio', '#team', '#tab'].map(selector => probeElement(find(selector)).value)).toEqual(['Ada', 'Engineer', 'web', ''])
    expect(probeElement(find('#tab')).role).toBe('tab')
  })
})

describe('the element that holds text the page marks aria-hidden', () => {
  it('climbs to the paragraph whose only text is the hidden span, as LinkedIn draws a card title', () => {
    mount('<div role="button" id="card"><p id="title"><span id="hidden" aria-hidden="true">Software  Engineer</span></p>'
      + '<p>Signant Health</p></div>')
    expect(findHiddenTextHolder(find('#hidden'))).toBe(find('#title'))
  })

  it('compares the label an element and its holder carry when they have one', () => {
    mount('<div role="button"><p id="holder" aria-label="Follow  Acme"><span id="star" aria-hidden="true" aria-label="Follow Acme">★</span></p></div>')
    expect(findHiddenTextHolder(find('#star'))).toBe(find('#holder'))
  })

  it('refuses hidden text inside other text, beside another control, inside a hidden subtree, or without a name', () => {
    mount('<p><span id="phrase" aria-hidden="true">Apply now</span> to this role</p>'
      + '<div><span id="beside" aria-hidden="true">Delete</span><button>Delete</button></div>'
      + '<div aria-hidden="true"><p><span id="deep" aria-hidden="true">Next</span></p></div>'
      + '<p><span id="empty" aria-hidden="true"> </span></p>')
    expect(findHiddenTextHolder(find('#phrase'))).toBeNull()
    expect(findHiddenTextHolder(find('#beside'))).toBeNull()
    expect(findHiddenTextHolder(find('#deep'))).toBeNull()
    expect(findHiddenTextHolder(find('#empty'))).toBeNull()
  })
})

describe('the box that stands in for a checkbox or radio the page hides', () => {
  it('takes the painted label of a radio, as LinkedIn lists the résumé to send', () => {
    mount('<input type="radio" id="resume" name="resume"><label id="name" for="resume">Ada_Lovelace_Resume.pdf</label>')
    layout.place(find('#name'), { left: 0, top: 0, width: 200, height: 20 })
    expect(findToggleStandIn(find('#resume'))).toBe(find('#name'))
  })

  it('takes the row whose text is the checkbox\'s name, as LinkedIn draws "Follow <company>"', () => {
    // Live LinkedIn Easy Apply review step, 2026-11-26: the native input is 0×0 at opacity 0 inside the box it draws.
    mount('<div id="row"><div id="box"><input type="checkbox" id="follow" checked aria-label="Follow Cassidy to stay up to date with their page"></div>'
      + '<span>Follow Cassidy to stay up to date  with their page</span></div>')
    layout.place(find('#box'), { left: 0, top: 0, width: 16, height: 16 }).place(find('#row'), { left: 0, top: 0, width: 400, height: 24 })
    expect(findToggleStandIn(find('#follow'))).toBe(find('#row'))
  })

  it('finds nothing for a hidden box beside another control, an unpainted label, or a field that is not a toggle', () => {
    mount('<div id="wrap">Verify you are human<input type="checkbox" id="decoy" aria-label="Verify you are human"><button>Go</button></div>'
      + '<input type="checkbox" id="unlabelled"><label for="unlabelled">Remember me</label>'
      + '<div id="field" aria-label="Email"><input type="email" id="email" aria-label="Email"></div>')
    layout.place(find('#wrap'), { left: 0, top: 0, width: 400, height: 24 }).place(find('#field'), { left: 0, top: 40, width: 400, height: 24 })
    expect(findToggleStandIn(find('#decoy'))).toBeNull()
    expect(findToggleStandIn(find('#unlabelled'))).toBeNull()
    expect(findToggleStandIn(find('#email'))).toBeNull()
  })

  /** D. E. Shaw's privacy acknowledgment: a click-through label whose paragraph lies over the native box. */
  function clickThroughLabel(): void {
    // Live apply.deshaw.com step 1, 2026-11-27: input and label scored pointerEvents 0; the <p> covered the input.
    mount('<div class="confirmation-HTML checkbox-list"><label id="label" class="checkbox-root-label" style="pointer-events:none">'
      + '<span id="box"><input type="checkbox" id="confirm" name="Confirm" aria-required="true"></span>'
      + '<p id="text" style="pointer-events:auto">Click the checkbox to indicate your acknowledgment and acceptance of the '
      + '<a id="notice" href="https://www.example.com/privacy">Privacy Notice</a></p></label></div>')
    layout.place(find('#confirm'), { left: 0, top: 0, width: 16, height: 16 })
      .place(find('#text'), { left: 0, top: 0, width: 400, height: 40 })
      .place(find('#label'), { left: 0, top: 0, width: 400, height: 40 })
  }

  it('takes the part of a click-through label over the box, for the box or its label, and aims at the box', () => {
    clickThroughLabel()
    layout.place(find('#notice'), { left: 300, top: 20, width: 90, height: 16 }).paint(find('#notice'), find('#text'), find('#confirm'))
    expect(findToggleStandIn(find('#confirm'))).toBe(find('#text'))
    expect(findToggleStandIn(find('#label'))).toBe(find('#text'))
    expect(findToggleAim(find('#confirm'))).toEqual({ x: 8, y: 8 })
    expect(findToggleAim(find('#label'))).toEqual({ x: 8, y: 8 })
  })

  it('finds no part when a link inside the label lies over the box, and no aim for a painted label', () => {
    clickThroughLabel()
    layout.place(find('#notice'), { left: 0, top: 0, width: 16, height: 16 }).paint(find('#notice'), find('#text'), find('#confirm'))
    expect(findToggleStandIn(find('#confirm'))).toBeNull()
    expect(findToggleAim(find('#confirm'))).toBeNull()
    mount('<input type="radio" id="resume" name="resume"><label id="name" for="resume">Ada_Lovelace_Resume.pdf</label>')
    layout.place(find('#resume'), { left: 0, top: 0, width: 16, height: 16 }).place(find('#name'), { left: 20, top: 0, width: 200, height: 20 })
    expect(findToggleStandIn(find('#name'))).toBeNull()
    expect(findToggleAim(find('#resume'))).toBeNull()
  })

  it('finds nothing in a document without a window, for a label without a control, or for a box with no name', () => {
    const detached = document.implementation.createHTMLDocument('detached')
    detached.body.innerHTML = '<input type="checkbox" id="away" aria-label="Away">'
    const away = detached.querySelector('#away')
    if (away === null) throw new Error('the detached document has no #away')
    mount('<label id="orphan">Orphan</label><input type="checkbox" id="nameless"><input id="text" aria-label="Text">')
    for (const target of [away, find('#orphan'), find('#nameless'), find('#text')]) {
      expect(findToggleStandIn(target)).toBeNull()
      expect(findToggleAim(target)).toBeNull()
    }
  })

  it('takes a painted label under an ancestor whose opacity the browser does not report', () => {
    mount('<input type="radio" id="resume" name="resume"><label id="name" for="resume">Ada_Lovelace_Resume.pdf</label>')
    layout.place(find('#name'), { left: 0, top: 0, width: 200, height: 20 }).unreported(document.body)
    expect(findToggleStandIn(find('#resume'))).toBe(find('#name'))
  })

  it('finds the row by the box’s own name when the page replaced its labels list', () => {
    mount('<div id="row"><input type="checkbox" id="follow" aria-label="Follow Acme"><span>Follow Acme</span></div>')
    Object.defineProperty(find('#follow'), 'labels', { value: null })
    layout.place(find('#row'), { left: 0, top: 0, width: 400, height: 24 })
    expect(findToggleStandIn(find('#follow'))).toBe(find('#row'))
    expect(findToggleAim(find('#follow'))).toBeNull()
  })

  it('aims at the box through a click-through label under an ancestor whose opacity the browser does not report', () => {
    clickThroughLabel()
    layout.paint(find('#text'), find('#confirm')).unreported(find('#label'))
    expect(findToggleAim(find('#confirm'))).toEqual({ x: 8, y: 8 })
  })

  it('names no aim when nothing, the box itself, or something outside its label is drawn over the box', () => {
    clickThroughLabel()
    const unplaced = document.createElement('label')
    unplaced.htmlFor = 'confirm'
    document.body.append(unplaced)
    layout.paint()
    expect(findToggleAim(find('#confirm'))).toBeNull()
    layout.paint(find('#confirm'), find('#text'))
    expect(findToggleAim(find('#confirm'))).toBeNull()
    const banner = document.createElement('div')
    document.body.append(banner)
    layout.place(banner, { left: 0, top: 0, width: 400, height: 40 }).paint(banner, find('#text'), find('#confirm'))
    expect(findToggleAim(find('#confirm'))).toBeNull()
  })
})

describe('the file input over an upload button', () => {
  it('finds the transparent file input a SuccessFactors upload button sits under, and nothing else', () => {
    mount('<button id="upload">Upload from Device</button><input id="file" type="file"><button id="plain">Next</button><input id="text">'
      + '<button id="empty"></button>')
    const box: Box = { left: 0, top: 0, width: 160, height: 32 }
    layout.place(find('#upload'), box).place(find('#file'), box).paint(find('#file'), find('#upload'))
    expect(findFileInputCover(find('#upload'))).toBe(find('#file'))
    expect(findFileInputCover(find('#file'))).toBeNull()
    const other: Box = { left: 0, top: 100, width: 160, height: 32 }
    layout.place(find('#plain'), other).place(find('#text'), other).paint(find('#text'), find('#plain'))
    expect(findFileInputCover(find('#plain'))).toBeNull()
    expect(findFileInputCover(find('#empty'))).toBeNull()
  })
})

describe('the overlay that takes a covered control\'s click', () => {
  it('finds the transparent overlay with the same name over a hidden button', () => {
    mount('<div><button id="real" aria-hidden="true">Submit  Application</button>'
      + '<div id="overlay" role="button" aria-label="submit application"><span id="glyph"></span></div></div>')
    const real = find('#real')
    const overlay = find('#overlay')
    const glyph = find('#glyph')
    const box: Box = { left: 100, top: 100, width: 200, height: 40 }
    layout.place(real, box).place(overlay, box).place(glyph, { left: 150, top: 105, width: 100, height: 30 }).paint(glyph, overlay, real)
    expect(findSameNameCover(real)).toBe(overlay)
  })

  it('takes a "Submit" overlay over a hidden submit button with another label, as Workday\'s sign-in draws it', () => {
    // Live roche.wd3.myworkdayjobs.com sign-in, 2026-11-25: the hidden button reads "Sign In", its click_filter overlay "Submit".
    mount('<button type="submit" id="signin" aria-hidden="true" tabindex="-2">Sign In</button>'
      + '<div id="filter" role="button" tabindex="0" aria-label="Submit" data-automation-id="click_filter"></div>'
      + '<button type="button" id="details" aria-hidden="true">Show details</button><div id="decoy" role="button" aria-label="Submit"></div>'
      + '<button id="untyped" aria-hidden="true">Sign In</button><div id="plain" role="button" aria-label="Submit"></div>')
    const box: Box = { left: 0, top: 0, width: 376, height: 40 }
    layout.place(find('#signin'), box).place(find('#filter'), box).paint(find('#filter'), find('#signin'))
    expect(findSameNameCover(find('#signin'))).toBe(find('#filter'))
    layout.place(find('#details'), box).place(find('#decoy'), box).paint(find('#decoy'), find('#details'))
    expect(findSameNameCover(find('#details'))).toBeNull()
    layout.place(find('#untyped'), box).place(find('#plain'), box).paint(find('#plain'), find('#untyped'))
    expect(findSameNameCover(find('#untyped'))).toBeNull()
  })

  it('compares the label or text with case and spaces folded, and refuses a target without a name', () => {
    mount('<button id="next" aria-label=" ">Next step</button><input type="button" id="cover" aria-label="NEXT  step">'
      + '<button id="icon"></button><a id="link" href="#top"></a>')
    const box: Box = { left: 0, top: 0, width: 100, height: 30 }
    layout.place(find('#next'), box).place(find('#cover'), box).paint(find('#cover'), find('#next'))
    expect(findSameNameCover(find('#next'))).toBe(find('#cover'))
    layout.place(find('#icon'), box).place(find('#link'), box).paint(find('#link'), find('#icon'))
    expect(findSameNameCover(find('#icon'))).toBeNull()
  })

  it('refuses a cover with another name, one that holds the target, and one that is not a control', () => {
    mount('<button id="pay">Pay now</button><div id="other" role="menuitem">Cancel</div>'
      + '<a id="link" href="/open"><span id="target">Open</span><i id="icon"></i></a>'
      + '<p id="text">Read more</p><div id="scrim"><span id="dot"></span></div>')
    const box: Box = { left: 0, top: 0, width: 100, height: 20 }
    layout.place(find('#pay'), box).place(find('#other'), box).paint(find('#other'), find('#pay'))
    expect(findSameNameCover(find('#pay'))).toBeNull()
    layout.place(find('#target'), box).place(find('#icon'), box).paint(find('#icon'), find('#target'))
    expect(findSameNameCover(find('#target'))).toBeNull()
    layout.place(find('#text'), box).place(find('#dot'), box).paint(find('#dot'), find('#text'))
    expect(findSameNameCover(find('#text'))).toBeNull()
  })

  it('returns nothing for a target the hit test reaches, misses, or cannot place', () => {
    mount('<button id="go"><span id="label">Go</span></button><button id="flat">Flat</button><button id="thin">Thin</button>')
    const go = find('#go')
    const box: Box = { left: 0, top: 0, width: 100, height: 20 }
    layout.place(go, box).place(find('#label'), box).place(find('#thin'), { left: 0, top: 0, width: 100, height: 0 })
    layout.paint(go)
    expect(findSameNameCover(go)).toBeNull()
    layout.paint(find('#label'), go)
    expect(findSameNameCover(go)).toBeNull()
    layout.paint()
    expect(findSameNameCover(go)).toBeNull()
    expect(findSameNameCover(find('#flat'))).toBeNull()
    expect(findSameNameCover(find('#thin'))).toBeNull()
  })

  it('looks through an open shadow root for the overlay, and stops at a host that reports itself or nothing', () => {
    mount('<button id="real" aria-hidden="true">Next</button><div id="host"></div>')
    const real = find('#real')
    const host = find('#host')
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = '<div id="overlay" role="button" aria-label="Next"></div>'
    const overlay = find('#overlay', root)
    const box: Box = { left: 0, top: 0, width: 100, height: 20 }
    layout.place(real, box).place(host, box).place(overlay, box).paint(overlay, host, real)
    expect(findSameNameCover(real)).toBe(overlay)
    layout.paint(host, real)
    expect(findSameNameCover(real)).toBeNull()
    layout.blind(root)
    expect(findSameNameCover(real)).toBeNull()
  })
})
