/**
 * The page side of a teach recording, as Claude in Chrome's recorder captures
 * an expert's rollout: while the owner drives the browser from the take-over
 * page, this script sees what their input did in the page and sends each act
 * with a durable pointer to its element. Clicks (one, two, or three presses,
 * and right clicks), drags, a pause over an element (hover), committed text,
 * Enter, Tab, Escape and shortcut keys, and wheel bursts are acts; the cursor
 * is sampled on its own. An Alt-click records the intent and stops the click.
 * A password field's text is never sent. Each act a page reacts to carries
 * what changed in the 700 milliseconds after it.
 *
 * Runs inside the page in an isolated world, so it references nothing outside
 * itself; it sends through the binding the recorder exposes there.
 *
 * @module @deepseek-ai/dsh-headless-browser/teach-capture
 */

/** When the capture sends and how it tells acts apart. */
export interface TeachCaptureOptions {
  readonly binding: string
  /**
   * Start before the binding exists and look it up at each send, dropping what is sent before it does: a browser that
   * never enables the Runtime domain gets its binding a moment after the document starts. Off when omitted.
   */
  readonly lateBinding?: boolean
  /** A pause this long over one element counts as a hover, in milliseconds. */
  readonly hoverDwellMs: number
  /** Movement beyond this many pixels restarts the pause. */
  readonly hoverMoveEps: number
  /** Movement with the button down beyond this many pixels is a drag. */
  readonly dragMinPx: number
  /** The cursor is sampled at most this often, in milliseconds. */
  readonly cursorSampleMs: number
  /** Cursor samples are sent this often, in milliseconds, or when this many are held. */
  readonly cursorFlushMs: number
  readonly cursorBatch: number
  /** A wheel burst ends after this quiet time, in milliseconds. */
  readonly wheelSettleMs: number
  /** How long after an act its effect is collected, in milliseconds. */
  readonly effectMs: number
}

/** A durable pointer to an element, resolved when the act happened. */
export interface TeachAnchor {
  readonly selector: string
  readonly role?: string
  readonly name?: string
  readonly text?: string
  readonly tag: string
  readonly attrs: Readonly<Record<string, string>>
  readonly path: readonly string[]
}

/** What changed after an act. */
export interface TeachEffect {
  readonly added?: readonly string[]
  readonly removed?: readonly string[]
  readonly urlChanged?: string
}

/** One act as the page sends it. */
export interface CapturedAct {
  readonly kind: 'act'
  /** When it happened, in milliseconds since the epoch. */
  readonly t: number
  readonly action: 'left_click' | 'right_click' | 'double_click' | 'triple_click' | 'hover' | 'left_click_drag' | 'type' | 'key' | 'scroll'
  readonly url: string
  readonly vw: number
  readonly vh: number
  readonly anchor?: TeachAnchor
  readonly x?: number
  readonly y?: number
  readonly fromX?: number
  readonly fromY?: number
  readonly modifiers?: string
  readonly text?: string
  /** A password field's text, left out. */
  readonly masked?: boolean
  readonly deltaX?: number
  readonly deltaY?: number
  readonly tDown?: number
  readonly tUp?: number
  readonly suppressed?: boolean
  readonly inferred?: boolean
  readonly effect?: TeachEffect
}

/** A batch of cursor samples as the page sends it. */
export interface CapturedCursor {
  readonly kind: 'cursor'
  readonly points: readonly { readonly t: number; readonly x: number; readonly y: number }[]
  readonly vw: number
  readonly vh: number
}

/**
 * Capture the owner's acts in the top document of this world. Runs inside the page.
 * @param options - the binding and the timing that tells acts apart.
 */
export function startTeachCapture(options: TeachCaptureOptions): void {
  const scope = globalThis as typeof globalThis & { __dshTeachStarted?: boolean }
  if (window !== window.top || scope.__dshTeachStarted === true || (options.lateBinding !== true && typeof Reflect.get(scope, options.binding) !== 'function')) return
  scope.__dshTeachStarted = true
  const send = (message: object): void => {
    const sendFn: unknown = Reflect.get(scope, options.binding)
    if (typeof sendFn === 'function') Reflect.apply(sendFn, undefined, [JSON.stringify(message)])
  }
  const ROLES: Readonly<Record<string, string>> = { a: 'link', button: 'button', input: 'textbox', textarea: 'textbox', select: 'combobox', img: 'img' }
  const ATTRS = ['id', 'class', 'role', 'type', 'name', 'href', 'placeholder', 'data-testid', 'data-test', 'aria-label', 'aria-labelledby']
  const cut = (text: string, max: number): string => text.length > max ? text.slice(0, max) : text
  const escape = (id: string): string => id.replace(/[^\w-]/gu, character => `\\${character}`)
  const textOf = (node: Node | null | undefined): string => node === null || node === undefined ? '' : String(node.textContent).trim()
  const nameOf = (element: Element): string => {
    const labelledBy = element.getAttribute('aria-labelledby')
    const label = element instanceof HTMLInputElement ? element.labels?.[0] : undefined
    const names = [
      element.getAttribute('aria-label'),
      textOf(labelledBy === null ? null : document.getElementById(labelledBy)),
      element.getAttribute('title'),
      element.getAttribute('alt'),
      textOf(label),
      cut(textOf(element), 80),
    ]
    return names.find(name => name !== null && name !== '') ?? ''
  }
  const selectorOf = (element: Element): string => {
    if (element.id !== '') return `#${escape(element.id)}`
    const testId = element.getAttribute('data-testid') ?? element.getAttribute('data-test')
    if (testId !== null) return `${element.tagName.toLowerCase()}[data-testid="${testId}"]`
    const parts: string[] = []
    for (let node: Element | null = element; node !== null && parts.length < 5; node = node.parentElement) {
      if (node.id !== '') {
        parts.unshift(`#${escape(node.id)}`)
        break
      }
      const role = node.getAttribute('role')
      const tag = node.tagName
      const siblings = node.parentElement === null ? [] : Array.from(node.parentElement.children).filter(child => child.tagName === tag)
      const nth = siblings.length > 1 ? `:nth-of-type(${String(siblings.indexOf(node) + 1)})` : ''
      parts.unshift(`${tag.toLowerCase()}${role === null ? '' : `[role="${role}"]`}${nth}`)
    }
    return parts.join(' > ')
  }
  const anchorOf = (target: EventTarget | null): TeachAnchor | undefined => {
    if (!(target instanceof Element)) return undefined
    const attrs: Record<string, string> = {}
    for (const name of ATTRS) {
      const value = target.getAttribute(name)
      if (value !== null && value !== '') attrs[name] = cut(value, 80)
    }
    const path: string[] = []
    for (let node = target.parentElement; node !== null && path.length < 6; node = node.parentElement) {
      const id = node.id === '' ? '' : ` id="${node.id}"`
      const role = node.getAttribute('role')
      const className = node.getAttribute('class')
      path.unshift(`<${node.tagName.toLowerCase()}${id}${role === null ? '' : ` role="${role}"`}${className === null ? '' : ` class="${cut(className, 40)}"`}>`)
    }
    const tag = target.tagName.toLowerCase()
    const role = target.getAttribute('role') ?? ROLES[tag]
    const name = nameOf(target)
    const text = cut(textOf(target), 120)
    return {
      selector: selectorOf(target),
      ...role === undefined ? {} : { role },
      ...name === '' ? {} : { name },
      ...text === '' ? {} : { text },
      tag,
      attrs,
      path,
    }
  }
  const describe = (node: Element): string => {
    const role = node.getAttribute('role')
    const label = node.getAttribute('aria-label') ?? cut(textOf(node), 40)
    return `${node.tagName.toLowerCase()}${role === null ? '' : `[role=${role}]`}${label === '' ? '' : ` ${label}`}`
  }
  const withEffect = (act: Omit<CapturedAct, 'effect'>): void => {
    const added: string[] = []
    const removed: string[] = []
    const collect = (records: readonly MutationRecord[]): void => {
      for (const record of records) {
        for (const node of record.addedNodes) if (node instanceof Element && added.length < 8) added.push(describe(node))
        for (const node of record.removedNodes) if (node instanceof Element && removed.length < 8) removed.push(describe(node))
      }
    }
    const observer = new MutationObserver(collect)
    observer.observe(document.documentElement, { childList: true, subtree: true })
    const before = location.href
    setTimeout(() => {
      // Records not yet delivered to the callback would be lost with the observer.
      collect(observer.takeRecords())
      observer.disconnect()
      const effect: TeachEffect = {
        ...added.length === 0 ? {} : { added },
        ...removed.length === 0 ? {} : { removed },
        ...location.href === before ? {} : { urlChanged: location.href },
      }
      send(Object.keys(effect).length === 0 ? act : { ...act, effect })
    }, options.effectMs)
  }
  const act = (action: CapturedAct['action'], target: EventTarget | null, extra: Partial<CapturedAct>, effect: boolean): void => {
    const anchor = anchorOf(target)
    const base = {
      kind: 'act' as const, t: Date.now(), url: location.href, vw: innerWidth, vh: innerHeight, action,
      ...anchor === undefined ? {} : { anchor }, ...extra,
    }
    if (effect) withEffect(base)
    else send(base)
  }
  const modifiersOf = (event: KeyboardEvent | MouseEvent, alt: boolean): string | undefined => {
    const keys = [event.ctrlKey ? 'ctrl' : '', alt && event.altKey ? 'alt' : '', event.shiftKey ? 'shift' : '', event.metaKey ? 'cmd' : ''].filter(key => key !== '')
    return keys.length === 0 ? undefined : keys.join('+')
  }
  const at = (event: MouseEvent): { x: number; y: number } => ({ x: Math.round(event.clientX), y: Math.round(event.clientY) })

  let points: { t: number; x: number; y: number }[] = []
  let lastSample = 0
  const flushCursor = (): void => {
    if (points.length === 0) return
    send({ kind: 'cursor', points, vw: innerWidth, vh: innerHeight })
    points = []
  }
  setInterval(flushCursor, options.cursorFlushMs)

  let down: { x: number; y: number; t: number } | undefined
  let dragging = false
  let draggedAt = 0
  let dwell: { x: number; y: number } | undefined
  let dwellTimer: ReturnType<typeof setTimeout> | undefined
  let hovered: Element | null = null
  const distance = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y)

  document.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return
    down = { ...at(event), t: Date.now() }
    dragging = false
    clearTimeout(dwellTimer)
    dwell = undefined
    hovered = null
  }, true)
  document.addEventListener('pointermove', (event) => {
    const now = Date.now()
    const point = at(event)
    if (now - lastSample >= options.cursorSampleMs) {
      lastSample = now
      points.push({ t: now, ...point })
      if (points.length >= options.cursorBatch) flushCursor()
    }
    if (down !== undefined) {
      dragging ||= distance(down, point) > options.dragMinPx
      return
    }
    if (dwell !== undefined && distance(dwell, point) <= options.hoverMoveEps) return
    dwell = point
    hovered = null
    clearTimeout(dwellTimer)
    dwellTimer = setTimeout(() => {
      const element = document.elementFromPoint(point.x, point.y)
      if (element === null || element === hovered || element === document.body || element === document.documentElement) return
      hovered = element
      act('hover', element, { ...point, inferred: true }, false)
    }, options.hoverDwellMs)
  }, true)
  document.addEventListener('pointerup', (event) => {
    if (down === undefined) return
    if (dragging) {
      draggedAt = Date.now()
      act('left_click_drag', event.target, { fromX: down.x, fromY: down.y, ...at(event), tDown: down.t, tUp: draggedAt, inferred: true }, true)
    }
    down = undefined
    dragging = false
  }, true)
  document.addEventListener('click', (event) => {
    if (Date.now() - draggedAt < 200) return
    if (event.altKey) {
      // Alt is the mask key: the intent is recorded and the page never gets the click.
      event.preventDefault()
      event.stopPropagation()
      act('left_click', event.target, { ...at(event), suppressed: true }, false)
      return
    }
    if (event.detail === 2) return
    const modifiers = modifiersOf(event, false)
    act(event.detail >= 3 ? 'triple_click' : 'left_click', event.target, { ...at(event), ...modifiers === undefined ? {} : { modifiers } }, true)
  }, true)
  document.addEventListener('dblclick', (event) => {
    const modifiers = modifiersOf(event, false)
    act('double_click', event.target, { ...at(event), ...modifiers === undefined ? {} : { modifiers } }, false)
  }, true)
  document.addEventListener('contextmenu', (event) => {
    const modifiers = modifiersOf(event, false)
    act('right_click', event.target, { ...at(event), ...modifiers === undefined ? {} : { modifiers } }, false)
  }, true)
  document.addEventListener('keydown', (event) => {
    if (!['Enter', 'Tab', 'Escape'].includes(event.key) && !event.metaKey && !event.ctrlKey) return
    const modifiers = modifiersOf(event, true)
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
    act('key', event.target, { text: modifiers === undefined ? key : `${modifiers}+${key}` }, true)
  }, true)
  document.addEventListener('change', (event) => {
    const field = event.target
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement)) return
    if (field instanceof HTMLInputElement && field.type === 'password') {
      act('type', field, { masked: true }, true)
      return
    }
    act('type', field, { text: cut(field.value, 200) }, true)
  }, true)
  let wheel: { x: number; y: number; dx: number; dy: number; target: EventTarget | null; t: number } | undefined
  let wheelTimer: ReturnType<typeof setTimeout> | undefined
  document.addEventListener('wheel', (event) => {
    const burst = wheel ?? { ...at(event), dx: 0, dy: 0, target: event.target, t: Date.now() }
    wheel = burst
    burst.dx += event.deltaX
    burst.dy += event.deltaY
    clearTimeout(wheelTimer)
    wheelTimer = setTimeout(() => {
      wheel = undefined
      if (burst.dx === 0 && burst.dy === 0) return
      act('scroll', burst.target, { t: burst.t, x: burst.x, y: burst.y, deltaX: Math.round(burst.dx), deltaY: Math.round(burst.dy) }, false)
    }, options.wheelSettleMs)
  }, { capture: true, passive: true })
}
