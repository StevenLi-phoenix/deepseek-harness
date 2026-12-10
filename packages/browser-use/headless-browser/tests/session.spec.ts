// @vitest-environment jsdom

/**
 * The session's own decisions over fake Playwright objects: when it launches,
 * relaunches, and gives up; what it records about the browser it started; how it
 * shuts down; and the checks it runs before it writes a secret, attaches a file,
 * or acts at a point. The fake page is this file's jsdom document, so the
 * functions the session hands to `evaluate` run here against real elements; only
 * the visibility probe answers with facts a test sets, because jsdom has no
 * layout. Embedded pages are separate jsdom documents.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type { BrowserContext, CDPSession, ElementHandle, FileChooser, Frame, JSHandle, Keyboard, Locator, Mouse, Page } from 'playwright-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Config } from '../src/config.ts'
import { DOWNLOAD_START_WAIT_MS } from '../src/downloads.ts'
import { createFieldEngine, FIELD_SELECTOR, readField } from '../src/fields.ts'
import { ActionGuard, ActionRefusedError, type Decision, type TargetDecisionInput } from '../src/guard.ts'
import { OWNER_FILE, type ProfileProbe, type ProfileProcess } from '../src/profile.ts'
import { DEFAULT_MISS_ADVICE } from '../src/near-miss.ts'
import { parseKeys, type KeyChord } from '../src/keys.ts'
import { SelectorMissError } from '../src/read.ts'
import {
  BrowserUnavailableError,
  HeadlessBrowserSession,
  NoOpenTabError,
  RELAUNCH_SETTLE_MS,
  SHUTDOWN_TIMEOUT_MS,
  SecretFieldError,
  isLostContextError,
  type SessionDeps,
} from '../src/session.ts'
import { TabLimitError, TabNavigationError } from '../src/tabs.ts'
import { suggestionList, type SuggestionPlace } from '../src/select.ts'
import { findFileInputCover, findHiddenTextHolder, findSameNameCover, findSelectStandIn, findToggleStandIn, probeElement, type ElementFacts } from '../src/visibility.ts'
import { visibleText } from '../src/visible-text.ts'

/** The fake's selector engine: CSS through the DOM, and `field=` through the real field engine, as Playwright runs it. */
function queryAll(root: Document, selector: string): Element[] {
  const field = /^\s*field\s*=(.*)$/su.exec(selector)?.[1]
  return field === undefined ? [...root.querySelectorAll(selector)] : createFieldEngine(readField, FIELD_SELECTOR).queryAll(root, field)
}

const LOG = {
  info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(),
} satisfies Pick<Context['logger'], 'debug' | 'error' | 'info' | 'warn'>

const HOST = 'test-host.local'

/** The failure Chromium answers with when the profile it came up on is not its own. */
const TARGET_FAILURE = 'browserContext.newPage: Protocol error (Target.createTarget): Failed to open a new tab'

const temporary: string[] = []
const children: ChildProcess[] = []
const restores: (() => void)[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const restore of restores.splice(0).reverse()) restore()
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true })
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

/** A fresh profile directory for one test. */
function profileDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-session-'))
  temporary.push(root)
  return root
}

/** The config one test's session runs with; stealth stays off so no page tap is needed. */
function configFor(dir: string): Config {
  return {
    profileDir: dir,
    headless: true,
    stealth: false,
    sensitiveActions: true,
    viewportWidth: 1280,
    viewportHeight: 800,
    jpegQuality: 60,
    snapshotDir: join(dir, 'snapshots'),
    keepalivePath: join(dir, 'keepalive.json'),
    keepaliveEscalateAfter: 3,
    downloadDir: join(dir, 'downloads'),
    maxDownloadMB: 256,
    downloadRetainDays: 7,
    downloadPdfs: true,
    credentialsPath: join(dir, 'credentials.json'),
    uploadDirs: [join(dir, 'uploads')],
    maxUploadMB: 25,
  }
}

/** Facts of an element a person can see and reach, named by its label or text. */
function visibleFacts(node: Element, overrides: Partial<ElementFacts> = {}): ElementFacts {
  return {
    name: node.getAttribute('aria-label') ?? node.textContent.trim(),
    value: '',
    href: null,
    formAction: null,
    tag: node.tagName.toLowerCase(),
    role: node.getAttribute('role'),
    display: 'block',
    visibility: 'visible',
    opacity: 1,
    pointerEvents: 'auto',
    ariaHidden: false,
    width: 160,
    height: 32,
    viewportFraction: 1,
    occlusion: 1,
    clippedBy: 0,
    clippingFraction: 1,
    ...overrides,
  }
}

/** A function the session runs on an element; Playwright also accepts source text, which the session never sends. */
type OnElement = string | ((node: Element, arg?: unknown) => unknown)

/** A function the session runs in the page. */
type InPage = string | ((arg?: unknown) => unknown)

/** How a locator over an embedded page misbehaves, the way a frame that detached mid-read does. */
interface LocatorFaults {
  readonly countFails?: boolean
}

/** An embedded page: its address, its box on screen, and its own document. */
interface FakeFrameSpec {
  /** Whether a person cannot see the frame's element. */
  readonly unseen?: boolean
  readonly url: string
  /** The iframe's box; `null` when it has none, `detached` when the frame element cannot be read. */
  readonly box: { readonly width: number; readonly height: number } | null | 'detached'
  /** The frame document's body markup, or nothing for a document without a body. */
  readonly body?: string
  readonly faults?: LocatorFaults
  /** The pages this frame itself embeds. */
  readonly children?: readonly FakeFrameSpec[]
}

/** A file chooser the next trigger click opens, the input behind it, and the files it received. */
interface FakeChooser {
  readonly multiple: boolean
  readonly input?: Element
  files?: readonly string[]
}

/** The value a main-frame handle stands for, which an argument carrying the handle receives in its place, as Playwright does. */
const HELD = Symbol('held page value')

/** An argument with every main-frame handle among its fields replaced by the value it holds. */
function unheld(arg: unknown): unknown {
  if (typeof arg !== 'object' || arg === null) return arg
  const fields: [string, unknown][] = Object.entries(arg)
  if (!fields.some(([, value]) => typeof value === 'object' && value !== null && HELD in value)) return arg
  return Object.fromEntries(fields.map(([key, value]) => [key, typeof value === 'object' && value !== null && HELD in value ? value[HELD] : value]))
}

/** One tab's page, backed by the jsdom document. */
class FakePage {
  closed = false
  address = 'about:blank'
  /** Set to make every navigation reject with this message. */
  gotoFailure: string | undefined
  /** Set to make bringing the page to the front reject. */
  failFront = false
  /** Set to make every click reject; `closes` names what closes first, as a popup's own click handler or a dying browser does. */
  clickFailure: { readonly message: string; readonly closes?: 'page' | 'browser' } | undefined
  /** Probe facts that differ from {@link visibleFacts}, per element. */
  readonly facts = new Map<Element, Partial<ElementFacts>>()
  /** The same-name control drawn over an element, per element. */
  readonly covers = new Map<Element, Element>()
  readonly fileCovers = new Map<Element, Element>()
  /** The label or box a person clicks for a checkbox or radio the page hides, per element. */
  readonly standIns = new Map<Element, Element>()
  readonly holders = new Map<Element, Element>()
  /** The dropdown a page draws for a select it hides, per select. */
  readonly selectStandIns = new Map<Element, Element>()
  /** The address of the embedded page an iframe holds, per iframe the browser can reach into. */
  readonly embedded = new Map<Element, string>()
  /** Whether a page function is running inside an embedded page, for a stub that answers differently there. */
  inFrame = false
  readonly frames: FakeFrameSpec[] = []
  /** List a second frame whose every evaluate fails, as a frame that went away does. */
  detachedFrame = false
  chooser: FakeChooser | undefined
  readonly mouseClicks: [number, number][] = []
  readonly inserted: string[] = []
  /** Keys pressed, as `<element id>:<key>` for an element press and `keyboard:<key>` for the page keyboard. */
  readonly pressed: string[] = []
  readonly clicked: Element[] = []
  readonly focused: Element[] = []
  /** Text typed as keystrokes on the page keyboard. */
  readonly typed: string[] = []
  readonly filled = new Map<Element, string>()
  /** The option index each select was set to, and whether the call skipped Playwright's visibility wait. */
  readonly selected = new Map<Element, { readonly index: number; readonly force: boolean }>()
  readonly attached = new Map<Element, readonly string[]>()
  /** The address an element handle's frame reports; the page's own when unset, none when `null`. */
  ownerFrameUrl: string | null | undefined
  /** Called when a locator pins its element to a handle, as a page script that changes the element in between would. */
  onPin: ((node: Element) => void) | undefined
  /** Called while a screenshot is taken. */
  onScreenshot: (() => void) | undefined
  /** Set to make every close reject, as a page of a browser that went away does. */
  closeFailure: string | undefined
  /** Set to make waiting for a file chooser reject with this message, as a page that closed mid-wait does. */
  waitFailure: string | undefined
  /** The document of each embedded page, kept so a click can draw markup inside it. */
  readonly frameDocs = new Map<FakeFrameSpec, Document>()
  /** Markup a selector wait finds appended to the body, as a step that draws late; without it a wait times out. */
  lateMarkup: string | undefined
  /** Set to detach what a selector wait found before the wait returns, as a step that redraws at once does. */
  lateDetaches = false
  /** The `document.documentURI` the page reports; jsdom's own when unset. */
  documentURI: string | undefined
  /** How the main frame's control count fails for the resume probe: its frame detached, or it is still attached. */
  countFailure: 'detached' | 'attached' | undefined
  /** The page whose script opened this one. */
  openerPage: Page | null = null
  reloads = 0
  readonly #listeners = new Map<string, Set<(...args: never[]) => void>>()
  readonly #context: FakeContext
  readonly #main: Frame
  readonly page: Page

  constructor(context: FakeContext) {
    this.#context = context
    this.#main = this.#mainFrame()
    this.page = this.#playwrightPage()
  }

  /** Fire one page event with its payload, as Playwright does for `popup`, `request`, and `response`. */
  fire(event: string, payload: unknown): void {
    for (const listener of [...this.#listeners.get(event) ?? []]) (listener as (payload: unknown) => void)(payload)
  }

  /** Answer one element function: the probe from the set facts, everything else by running it. */
  run(fn: OnElement, node: Element, arg?: unknown): unknown {
    if (typeof fn === 'string') throw new Error('the fake page runs functions, not source text')
    if (fn === probeElement) return visibleFacts(node, this.facts.get(node))
    return fn(node, arg)
  }

  /** Record one click, then fail it the way {@link clickFailure} says. */
  async clickWith(record: () => void): Promise<void> {
    record()
    const failure = this.clickFailure
    if (failure === undefined) return
    if (failure.closes === 'page') await this.page.close()
    if (failure.closes === 'browser') await this.#context.context.close()
    throw new Error(failure.message)
  }

  /** The handle of one element, as `evaluateHandle` and an accessibility id map return it. */
  elementHandle(node: Element): ElementHandle<Element> {
    return {
      evaluate: async (fn: OnElement, arg?: unknown): Promise<unknown> => this.run(fn, node, arg),
      evaluateHandle: async (fn: OnElement, arg?: unknown): Promise<JSHandle> => this.#coverHandle(fn, node, arg),
      click: async (): Promise<void> => { await this.clickWith(() => { this.clicked.push(node) }) },
      fill: async (value: string): Promise<void> => { this.filled.set(node, value) },
      press: async (key: string): Promise<void> => { this.pressed.push(`${node.id}:${key}`) },
      focus: async (): Promise<void> => {
        this.focused.push(node)
        if (node instanceof HTMLElement) node.focus()
      },
      setInputFiles: async (files: readonly string[]): Promise<void> => { this.attached.set(node, files) },
      // jsdom has no embedded page to enter: one the test registers runs page functions in this document with inFrame set,
      // and any other iframe reports none, as one Playwright cannot reach does.
      contentFrame: async (): Promise<Frame | null> => {
        const url = this.embedded.get(node)
        return url === undefined ? null : this.#embeddedFrame(url)
      },
      ownerFrame: async (): Promise<Frame | null> => {
        const url = this.ownerFrameUrl === undefined ? this.address : this.ownerFrameUrl
        return url === null ? null : { url: (): string => url } as Partial<Frame> as Frame
      },
      dispose: async (): Promise<void> => {},
    } as Partial<ElementHandle<Element>> as ElementHandle<Element>
  }

  /** A locator over the elements one query returns now. */
  locator(nodes: () => Element[], faults: LocatorFaults = {}): Locator {
    const only = (): Element => {
      const [node] = nodes()
      if (node === undefined) throw new Error('the locator matches no element')
      return node
    }
    return {
      count: async (): Promise<number> => {
        if (faults.countFails === true) throw new Error('frame.locator: Frame was detached')
        return nodes().length
      },
      nth: (index: number): Locator => this.locator(() => nodes().slice(index, index + 1), faults),
      first: (): Locator => this.locator(() => nodes().slice(0, 1), faults),
      // A fake frame's document has no window, so the read filter has nothing to measure there.
      evaluate: async (fn: OnElement, arg?: unknown): Promise<unknown> => Object.is(fn, visibleText)
        && only().ownerDocument.defaultView === null
        ? { text: only().textContent, withheld: 0, unseen: false }
        : this.run(fn, only(), arg),
      evaluateHandle: async (fn: OnElement, arg?: unknown): Promise<JSHandle> => this.#coverHandle(fn, only(), arg),
      click: async (): Promise<void> => { await this.clickWith(() => { this.clicked.push(only()) }) },
      fill: async (value: string): Promise<void> => { this.filled.set(only(), value) },
      press: async (key: string): Promise<void> => { this.pressed.push(`${only().id}:${key}`) },
      focus: async (): Promise<void> => { this.focused.push(only()) },
      selectOption: async (option: { index: number }, options: { force?: boolean } = {}): Promise<string[]> => {
        this.selected.set(only(), { index: option.index, force: options.force === true })
        return []
      },
      setInputFiles: async (files: readonly string[]): Promise<void> => { this.attached.set(only(), files) },
      elementHandle: async (): Promise<ElementHandle<Element>> => {
        const node = only()
        this.onPin?.(node)
        return this.elementHandle(node)
      },
      waitFor: async (): Promise<void> => {
        const late = this.lateMarkup
        this.lateMarkup = undefined
        if (late !== undefined) document.body.insertAdjacentHTML('beforeend', late)
        const found = nodes()
        if (this.lateDetaches) for (const node of found) node.remove()
        if (found.length === 0) throw new Error('locator.waitFor: Timeout 2500ms exceeded.')
      },
    } as Partial<Locator> as Locator
  }

  #mainFrame(): Frame {
    const frame = {
      url: (): string => this.address,
      parentFrame: (): null => null,
      // The main frame's document is the page's: run the function there, as the page's own evaluate does.
      evaluate: async (fn: InPage, arg?: unknown): Promise<unknown> => {
        if (typeof fn === 'string') throw new Error('the fake page runs functions, not source text')
        return await fn(unheld(arg))
      },
      // The element tree keeps its ref map in the page and passes the handle back in a later call's argument.
      evaluateHandle: async (fn: InPage, arg?: unknown): Promise<JSHandle> => {
        if (typeof fn === 'string') throw new Error('the fake page runs functions, not source text')
        const value = await fn(unheld(arg))
        return Object.assign(this.#jsHandle(value instanceof Element ? value : null), { [HELD]: value })
      },
      childFrames: (): Frame[] => this.frames.map(spec => this.#frame(spec, this.#main)),
      isDetached: (): boolean => this.countFailure === 'detached',
      locator: (selector: string): Locator => {
        const failure = this.countFailure
        const locator = this.locator(() => queryAll(document, selector))
        if (failure === undefined) return locator
        return { ...locator, count: async (): Promise<number> => { throw new Error('frame.locator: Frame was detached') } }
      },
    }
    return frame as Partial<Frame> as Frame
  }

  #jsHandle(value: Element | null): JSHandle {
    return {
      asElement: (): ElementHandle<Element> | null => value === null ? null : this.elementHandle(value),
      dispose: async (): Promise<void> => {},
    } as Partial<JSHandle> as JSHandle
  }

  #coverHandle(fn: OnElement, node: Element, arg?: unknown): JSHandle {
    if (fn === suggestionList) {
      const picked = suggestionList(node, arg as SuggestionPlace)
      return this.#jsHandle(picked instanceof Element ? picked : null)
    }
    if (fn === findToggleStandIn) return this.#jsHandle(this.standIns.get(node) ?? null)
    if (fn === findHiddenTextHolder) return this.#jsHandle(this.holders.get(node) ?? null)
    if (fn === findSelectStandIn) return this.#jsHandle(this.selectStandIns.get(node) ?? null)
    if (fn === findFileInputCover) return this.#jsHandle(this.fileCovers.get(node) ?? null)
    if (fn !== findSameNameCover) throw new Error('the fake page only hands out cover, stand-in and holder handles')
    return this.#jsHandle(this.covers.get(node) ?? null)
  }

  #embeddedFrame(url: string): Frame {
    const inside = async <T>(run: () => T): Promise<T> => {
      this.inFrame = true
      try {
        return run()
      } finally { this.inFrame = false }
    }
    return {
      url: (): string => url,
      evaluate: async (fn: InPage, arg?: unknown): Promise<unknown> => await inside(() => (fn as (value: unknown) => unknown)(arg)),
      evaluateHandle: async (fn: InPage, arg?: unknown): Promise<JSHandle> => await inside(() => {
        const value = (fn as (value: unknown) => unknown)(arg)
        return this.#jsHandle(value instanceof Element ? value : null)
      }),
    } as Partial<Frame> as Frame
  }

  #emit(event: string, ...payload: never[]): void {
    for (const listener of [...this.#listeners.get(event) ?? []]) listener(...payload)
  }

  #frame(spec: FakeFrameSpec, parent: Frame): Frame {
    let doc = this.frameDocs.get(spec)
    if (doc === undefined) {
      doc = document.implementation.createHTMLDocument('frame')
      if (spec.body === undefined) doc.body.remove()
      else doc.body.innerHTML = spec.body
      this.frameDocs.set(spec, doc)
    }
    const held = doc
    const { box } = spec
    const element = {
      boundingBox: async (): Promise<{ x: number; y: number; width: number; height: number } | null> =>
        box === null || box === 'detached' ? null : { x: 0, y: 0, ...box },
      evaluate: async (): Promise<{ unseen: boolean }> => ({ unseen: spec.unseen === true }),
    } as Partial<ElementHandle> as ElementHandle
    const frame: Frame = {
      url: (): string => spec.url,
      parentFrame: (): Frame => parent,
      frameElement: async (): Promise<ElementHandle> => {
        if (box === 'detached') throw new Error('frame.frameElement: Frame has been detached')
        return element
      },
      locator: (selector: string): Locator => this.locator(() => queryAll(held, selector), spec.faults),
      childFrames: (): Frame[] => (spec.children ?? []).map(child => this.#frame(child, frame)),
    } as Partial<Frame> as Frame
    return frame
  }

  #playwrightPage(): Page {
    const mouse = {
      click: async (x: number, y: number): Promise<void> => { await this.clickWith(() => { this.mouseClicks.push([x, y]) }) },
    } as Partial<Mouse> as Mouse
    const keyboard = {
      insertText: async (text: string): Promise<void> => { this.inserted.push(text) },
      press: async (key: string): Promise<void> => { this.pressed.push(`keyboard:${key}`) },
      type: async (text: string): Promise<void> => { this.typed.push(text) },
    } as Partial<Keyboard> as Keyboard
    const chooserOf = (): FakeChooser | undefined => this.chooser
    const waitFailure = (): string | undefined => this.waitFailure
    const handleOf = (node: Element): ElementHandle<Element> => this.elementHandle(node)
    // Playwright overloads waitForEvent per event; the fake answers the file chooser and refuses every other event.
    function waitForEvent(event: 'filechooser'): Promise<FileChooser>
    function waitForEvent(event: string): Promise<never>
    async function waitForEvent(event: string): Promise<FileChooser> {
      const chooser = chooserOf()
      if (waitFailure() !== undefined) throw new Error(waitFailure())
      if (event !== 'filechooser' || chooser === undefined) throw new Error(`page.waitForEvent: Timeout waiting for ${event}`)
      return {
        isMultiple: (): boolean => chooser.multiple,
        element: (): ElementHandle<Element> => handleOf(chooser.input ?? document.body),
        setFiles: async (files: readonly string[]): Promise<void> => { chooser.files = files },
      } as Partial<FileChooser> as FileChooser
    }
    return {
      url: (): string => this.address,
      title: async (): Promise<string> => document.title,
      isClosed: (): boolean => this.closed,
      goto: async (url: string): Promise<null> => {
        if (this.gotoFailure !== undefined) throw new Error(this.gotoFailure)
        this.address = url
        this.#emit('framenavigated', this.#main as never)
        this.#emit('load')
        return null
      },
      reload: async (): Promise<null> => {
        this.reloads += 1
        this.#emit('load')
        return null
      },
      bringToFront: async (): Promise<void> => {
        if (this.failFront) throw new Error('page.bringToFront: Target closed')
      },
      waitForTimeout: async (): Promise<void> => {},
      close: async (): Promise<void> => {
        if (this.closeFailure !== undefined) throw new Error(this.closeFailure)
        this.closed = true
        this.#emit('close')
      },
      on: (event: string, listener: (...args: never[]) => void): Page => {
        const set = this.#listeners.get(event) ?? new Set()
        set.add(listener)
        this.#listeners.set(event, set)
        return this.page
      },
      off: (event: string, listener: (...args: never[]) => void): Page => {
        this.#listeners.get(event)?.delete(listener)
        return this.page
      },
      evaluate: async (fn: InPage, arg?: unknown): Promise<unknown> => {
        if (fn === 'document.documentURI') return this.documentURI ?? document.documentURI
        if (typeof fn === 'string') throw new Error('the fake page runs functions, not source text')
        return await fn(arg)
      },
      evaluateHandle: async (fn: InPage, arg?: unknown): Promise<JSHandle | ElementHandle<Element>> => {
        if (typeof fn === 'string') throw new Error('the fake page runs functions, not source text')
        const value = fn(arg)
        return this.#jsHandle(value instanceof Element ? value : null)
      },
      locator: (selector: string): Locator => this.locator(() => queryAll(document, selector)),
      mainFrame: (): Frame => this.#main,
      frames: (): Frame[] => (this.detachedFrame
        ? [this.#main, { url: () => 'about:blank', evaluate: async () => { throw new Error('frame.evaluate: Frame was detached') } } as never as Frame]
        : [this.#main]),
      screenshot: async (): Promise<Buffer> => {
        this.onScreenshot?.()
        return Buffer.from('png')
      },
      opener: async (): Promise<Page | null> => this.openerPage,
      mouse,
      keyboard,
      context: (): BrowserContext => this.#context.context,
      viewportSize: (): null => null,
      waitForEvent,
    } as Partial<Page> as Page
  }
}

/** How a fake context answers a close. */
type CloseBehavior = 'closes' | 'fails' | 'hangs'

/** A persistent context whose page creations follow a script. */
class FakeContext {
  readonly created: FakePage[] = []
  /** One entry per page creation, in order: an error message to throw, or nothing to succeed. */
  readonly newPageFailures: (string | undefined)[]
  closeBehavior: CloseBehavior = 'closes'
  closed = false
  /** Every CDP command the session sent, with its parameters. */
  readonly sent: [string, unknown][] = []
  /** The `Fetch.requestPaused` listener of each guarded job page, in guarding order. */
  readonly paused: ((event: unknown) => void)[] = []
  /** Set to make the next page creation's first navigation reject with this message. */
  nextGotoFailure: string | undefined
  readonly #listeners = new Map<string, Set<(...args: never[]) => void>>()
  readonly context: BrowserContext

  constructor(newPageFailures: (string | undefined)[] = []) {
    this.newPageFailures = newPageFailures
    const cdp = {
      send: async (method: string, params?: object): Promise<unknown> => {
        this.sent.push([method, params])
        if (method === 'Page.getLayoutMetrics') {
          return { cssVisualViewport: { pageX: 0, pageY: 0, clientHeight: 800 }, cssContentSize: { height: 800 } }
        }
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
        return {}
      },
      on: (event: string, listener: (event: unknown) => void): CDPSession => {
        if (event === 'Fetch.requestPaused') this.paused.push(listener)
        return cdp
      },
    } as Partial<CDPSession> as CDPSession
    this.context = {
      on: (event: string, listener: (...args: never[]) => void): BrowserContext => {
        const set = this.#listeners.get(event) ?? new Set()
        set.add(listener)
        this.#listeners.set(event, set)
        return this.context
      },
      off: (event: string, listener: (...args: never[]) => void): BrowserContext => {
        this.#listeners.get(event)?.delete(listener)
        return this.context
      },
      pages: (): Page[] => this.created.filter(page => !page.closed).map(page => page.page),
      newPage: async (): Promise<Page> => {
        const failure = this.newPageFailures.shift()
        if (failure !== undefined) throw new Error(failure)
        const page = new FakePage(this)
        page.gotoFailure = this.nextGotoFailure
        this.nextGotoFailure = undefined
        this.created.push(page)
        return page.page
      },
      newCDPSession: async (): Promise<CDPSession> => cdp,
      close: async (): Promise<void> => {
        if (this.closeBehavior === 'fails') throw new Error('browserContext.close: Target closed')
        if (this.closeBehavior === 'hangs') return await new Promise<never>(() => {})
        this.closed = true
        for (const listener of [...this.#listeners.get('close') ?? []]) listener()
      },
    } as Partial<BrowserContext> as BrowserContext
  }

  /** The page of the first tab. */
  first(): FakePage {
    const [page] = this.created
    if (page === undefined) throw new Error('the context has no page yet')
    return page
  }
}

/** One test's session over scripted launches. */
interface Harness {
  readonly dir: string
  readonly session: HeadlessBrowserSession
  /** Every context a launch returned, in launch order. */
  readonly contexts: FakeContext[]
  /** Pids the session killed through the recorded kill. */
  readonly kills: number[]
}

/** How one harness reaches the browser and the machine. */
interface HarnessOptions {
  /** What each launch does, in order: return the context, or throw the message. A healthy context after the script runs out. */
  readonly launches?: (FakeContext | string)[]
  /** Replaces part of the machine probe; by default one Chromium of this profile runs as this process's child. */
  readonly probe?: (dir: string) => Partial<ProfileProbe>
  /** Use the session's own relaunch timer instead of an instant one. */
  readonly realSleep?: boolean
  /** Use the session's own kill and process-exit hook instead of recorded ones. */
  readonly realProcess?: boolean
  readonly launch?: SessionDeps['launch']
  readonly guard?: ActionGuard
  readonly screen?: SessionDeps['screen']
  readonly checkWrite?: SessionDeps['checkWrite']
  readonly config?: Partial<Config>
  readonly now?: () => number
  readonly isSessionRunning?: (id: string) => boolean
  readonly platform?: NodeJS.Platform
  readonly display?: SessionDeps['display']
  readonly cdpStealth?: SessionDeps['cdpStealth']
  /** Records the process-exit cleanup instead of dropping it. */
  readonly onExit?: SessionDeps['onExit']
}

function harness(options: HarnessOptions = {}): Harness {
  const dir = profileDir()
  const script = [...options.launches ?? []]
  const contexts: FakeContext[] = []
  const kills: number[] = []
  const probe: ProfileProbe = {
    hostname: HOST,
    alive: pid => pid === process.pid,
    signal: () => {},
    readLink: async () => undefined,
    remove: async () => {},
    listProcesses: async () => [{ pid: 4242, ppid: process.pid, command: `/opt/chromium/chrome --user-data-dir=${dir}` }],
    ...options.probe?.(dir),
  }
  const deps: SessionDeps = {
    launch: options.launch ?? (async () => {
      const next = script.shift() ?? new FakeContext()
      if (typeof next === 'string') throw new Error(next)
      contexts.push(next)
      return next.context
    }),
    probe,
    ...options.screen === undefined ? {} : { screen: options.screen },
    ...options.checkWrite === undefined ? {} : { checkWrite: options.checkWrite },
    ...options.now === undefined ? {} : { now: options.now },
    ...options.isSessionRunning === undefined ? {} : { isSessionRunning: options.isSessionRunning },
    ...options.platform === undefined ? {} : { platform: options.platform },
    ...options.display === undefined ? {} : { display: options.display },
    // Without an injected switch, a test never touches this process's environment or reads the installed bundle.
    cdpStealth: options.cdpStealth ?? { env: {}, readBundle: async () => 'function rebrowserMode() {}' },
    ...options.realSleep === true ? {} : { sleep: async () => {} },
    ...options.realProcess === true ? {} : {
      kill: (pid: number) => { kills.push(pid); return true },
      // The process-exit hook is its own test's subject; elsewhere it stays off the worker process.
      onExit: options.onExit ?? (() => () => {}),
    },
  }
  const config: Config = Object.assign(configFor(dir), options.config)
  return { dir, session: new HeadlessBrowserSession(config, LOG, options.guard, deps), contexts, kills }
}

/** Replace one member of an object for the rest of the test. */
function stub<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void {
  const own = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
  restores.push(() => {
    if (own === undefined) Reflect.deleteProperty(target, key)
    else Object.defineProperty(target, key, own)
  })
}

/** Remove the document's body for the rest of the test. */
function removeBody(): void {
  document.body.remove()
  restores.push(() => { document.documentElement.append(document.createElement('body')) })
}

/** A guard that clears every target and names one fixed candidate, as a guard with a defect would. */
class FixedIndexGuard extends ActionGuard {
  readonly #index: number

  constructor(index: number) {
    super()
    this.#index = index
  }

  override decideTarget(input: TargetDecisionInput): Decision {
    return { allowed: true, target: { ref: input.ref, index: this.#index, name: '', score: 1 } }
  }
}

/** A child Node process that idles until it is killed, standing in for the browser. */
async function idleChild(): Promise<{ pid: number; exited: Promise<NodeJS.Signals | null> }> {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], { stdio: 'ignore' })
  children.push(child)
  const exited = new Promise<NodeJS.Signals | null>((resolve) => { child.once('exit', (_code, signal) => { resolve(signal) }) })
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  if (child.pid === undefined) throw new Error('the child process has no pid')
  return { pid: child.pid, exited }
}

/** The one element a selector names in the jsdom document. */
function element(selector: string): Element {
  const found = document.querySelector(selector)
  if (found === null) throw new Error(`the test page has no ${selector}`)
  return found
}

/** A session with one open tab, and that tab's fake page. */
async function withTab(options: HarnessOptions = {}, url?: string): Promise<Harness & { page: FakePage }> {
  const state = harness(options)
  if (url === undefined) await state.session.page()
  else await state.session.open(url)
  const [context] = state.contexts
  if (context === undefined) throw new Error('the session did not launch')
  return Object.assign(state, { page: context.first() })
}

describe('bringing a tab to the front', () => {
  it('restores and raises the window of a headed browser when asked', async () => {
    const { session, contexts } = await withTab({ config: { headless: false } }, 'https://example.com/form')
    const [tab] = session.tabsState()
    if (tab === undefined) throw new Error('no tab opened')
    expect(await session.focusTab(tab.id, true)).toEqual({ tab: tab.id, url: 'https://example.com/form', window: 'raised' })
    const sent = contexts[0]?.sent.map(([method]) => method)
    expect(sent).toEqual(expect.arrayContaining(['Browser.getWindowForTarget', 'Browser.setWindowBounds']))
    await session.close()
  })
})

describe('leaving a page with unsaved changes', () => {
  it('leaves a page that cannot be asked, as one still loading', async () => {
    const { session, page } = await withTab({}, 'https://example.com/form')
    const original = page.page.evaluate.bind(page.page) as (fn: unknown, arg?: unknown) => Promise<unknown>
    stub(page.page, 'evaluate', (async (fn: unknown, arg?: unknown) => String(fn).includes('userActivation')
      ? await Promise.reject(new Error('Execution context was destroyed'))
      : await original(fn, arg)) as never)
    await expect(session.open('https://example.com/next')).resolves.toMatchObject({ url: 'https://example.com/next' })
    await session.close()
  })
})

describe('lost-context errors', () => {
  it('reads a thrown string the same way as an error', () => {
    expect(isLostContextError('Target closed')).toBe(true)
    expect(isLostContextError(42)).toBe(false)
  })
})

describe('tab eviction', () => {
  const url = 'https://example.test/form'

  it('defaults to thirty minutes and rejects a negative idle threshold', () => {
    const config = configFor('relative-test-profile')
    expect(Config(config).tabIdleMinutes).toBe(30)
    expect(() => Config(Object.assign(config, { tabIdleMinutes: -1 }))).toThrow()
  })

  it('reuses the replacement after evicting the last tab at a cap of one', async () => {
    const { session } = harness({ config: { maxTabs: 1 } })
    try {
      const first = await session.open(url, false, false, undefined, 'ended')
      const next = await session.open(url, true, false, undefined, 'next')
      expect(next.tab).not.toBe(first.tab)
      expect(session.tabsState().map(tab => tab.id)).toEqual([next.tab])
      expect(session.tabs().owner(next.tab)).toBe('next')
      expect(session.status().evictedTabs).toBe(1)
    } finally {
      await session.close()
    }
  })

  it('at capacity closes the least recently touched ended Session tab, even with an older running one', async () => {
    let now = 0
    const { session } = harness({ now: () => now, config: { maxTabs: 3 }, isSessionRunning: id => id === 'running' })
    try {
      const running = await session.open(url, false, false, undefined, 'running')
      now = 10
      const touched = await session.open(url, true, false, undefined, 'ended-one')
      now = 20
      const victim = await session.open(url, true, false, undefined, 'ended-two')
      now = 30
      await session.read({}, touched.tab)
      now = 40
      const next = await session.open(url, true, false, undefined, 'next')
      expect(session.tabsState().map(tab => tab.id)).toEqual([running.tab, touched.tab, next.tab])
      expect(session.status().evictedTabs).toBe(1)
      expect(LOG.info.mock.calls.filter(([message]) => typeof message === 'string' && message.includes('evicted tab'))).toEqual([
        ['headless-browser: evicted tab %s idleMs=%d owner=%s reason=%s', victim.tab, 20, 'ended-two', 'cap'],
      ])
    } finally {
      await session.close()
    }
  })

  it.each([30, 0])('refuses when owners run or eviction is off (tabIdleMinutes=%d)', async (tabIdleMinutes) => {
    let now = 0
    const { session } = harness({ now: () => now, config: { maxTabs: 2, tabIdleMinutes }, isSessionRunning: () => tabIdleMinutes > 0 })
    try {
      const a = await session.open(url, false, false, undefined, 'a')
      const b = await session.open(url, true, false, undefined, 'b')
      now = 31 * 60_000
      await expect(session.open(url, true, false, undefined, 'c')).rejects.toBeInstanceOf(TabLimitError)
      await session.sweepIdleTabs()
      expect(session.tabsState().map(tab => tab.id)).toEqual([a.tab, b.tab])
      expect(session.status().evictedTabs).toBe(0)
    } finally {
      await session.close()
    }
  })

  it('sweeps by the default threshold, and a tab a person switched to is not held when nobody has the take-over view', async () => {
    let now = 0
    const { session } = harness({ now: () => now, config: {} })
    try {
      const first = await session.open(url, false, false, undefined, 'ended')
      const second = await session.open(url, true, false, undefined, 'other')
      await session.tabs().activate(first.tab)
      now = 29 * 60_000
      await session.sweepIdleTabs()
      expect(session.tabsState()).toHaveLength(2)
      now = 31 * 60_000
      await session.sweepIdleTabs()
      // The caller's own last tab stays; the one a person switched to is reclaimed.
      expect(session.tabsState().map(tab => tab.id)).toEqual([second.tab])
      expect(session.status().evictedTabs).toBe(1)
    } finally {
      await session.close()
    }
  })

  it('sweeps only beyond the threshold, preserving running, navigated and active caller tabs', async () => {
    let now = 0
    const { session } = harness({ now: () => now, config: { tabIdleMinutes: 1 }, isSessionRunning: id => id === 'running' })
    try {
      const idle = await session.open(url, false, false, undefined, 'ended')
      const running = await session.open(url, true, false, undefined, 'running')
      const recent = await session.open(url, true, false, undefined, 'other')
      const current = await session.open(url, true, false, undefined, 'caller')
      now = 60_000
      await session.sweepIdleTabs()
      expect(session.tabsState()).toHaveLength(4)
      await session.tabs().navigate('https://example.test/moved', recent.tab)
      now++
      await session.sweepIdleTabs()
      await session.sweepIdleTabs()
      expect(session.tabsState().map(tab => tab.id)).toEqual([running.tab, recent.tab, current.tab])
      expect(session.status().evictedTabs).toBe(1)
      expect(LOG.info.mock.calls.filter(([message]) => typeof message === 'string' && message.includes('evicted tab'))).toEqual([
        ['headless-browser: evicted tab %s idleMs=%d owner=%s reason=%s', idle.tab, now, 'ended', 'idle'],
      ])
    } finally {
      await session.close()
    }
  })
})

describe('launch and shutdown', () => {
  it('reports no browser before the first launch, then the session, the pid, and the owner marker it recorded', async () => {
    const { session, dir } = harness()
    expect(session.status()).toEqual({ launched: false, evictedTabs: 0 })
    expect(session.tabsState()).toEqual([])
    await session.ensure()
    const status = session.status()
    expect(status).toMatchObject({ launched: true, tabs: 0 })
    expect(status.sessionId).toMatch(/^[0-9a-f-]{36}$/u)
    expect(status.url).toBeUndefined()
    expect(session.browserPid()).toBe(4242)
    expect(existsSync(join(dir, OWNER_FILE))).toBe(true)
    await session.close()
    expect(existsSync(join(dir, OWNER_FILE))).toBe(false)
    expect(session.browserPid()).toBeUndefined()
    await expect(session.ensure()).rejects.toThrow('the browser plugin is shutting down')
  })

  it('launches Chromium without its sandbox by default and with it when chromiumSandbox is on', async () => {
    const launched: Record<string, unknown>[] = []
    const launch: SessionDeps['launch'] = async (_profile, options) => {
      launched.push(options)
      return new FakeContext().context
    }
    for (const config of [{}, { chromiumSandbox: true }]) {
      const { session } = harness({ launch, config })
      await session.ensure()
      await session.close()
    }
    expect(launched.map(options => options['chromiumSandbox'])).toEqual([false, true])
  })

  it('sets the Runtime-free switch only when cdpStealth is on, and refuses a launch on an unpatched playwright-core', async () => {
    const env: Record<string, string | undefined> = { REBROWSER_PATCHES_RUNTIME_FIX_MODE: 'stale' }
    const patched = { env, readBundle: async () => 'function rebrowserMode() {}' }
    const off = harness({ cdpStealth: patched })
    await off.session.ensure()
    await off.session.close()
    expect(env['REBROWSER_PATCHES_RUNTIME_FIX_MODE']).toBeUndefined()
    const on = harness({ cdpStealth: patched, config: { cdpStealth: true } })
    await on.session.ensure()
    await on.session.close()
    expect(env['REBROWSER_PATCHES_RUNTIME_FIX_MODE']).toBe('addBinding')
    const stock = harness({ cdpStealth: { env, readBundle: async () => 'stock' }, config: { cdpStealth: true } })
    await expect(stock.session.ensure()).rejects.toThrow('the headless browser could not start: cdpStealth is on, but the installed playwright-core is not the patched build')
    await stock.session.close()
  })

  it('launches as an ordinary browser: field trials kept, automation flag off, and the time zone it is given', async () => {
    const launched: Record<string, unknown>[] = []
    const launch: SessionDeps['launch'] = async (_profile, options) => {
      launched.push(options)
      return new FakeContext().context
    }
    for (const config of [{ stealth: true }, { stealth: true, timezone: 'America/New_York' }, { timezone: 'Asia/Tokyo' }]) {
      const { session } = harness({ launch, config, platform: 'linux' })
      await session.ensure()
      await session.close()
    }
    const [plain, located, bare] = launched
    expect(plain).toMatchObject({ channel: 'chromium', ignoreDefaultArgs: ['--disable-field-trial-config', '--disable-ipc-flooding-protection', '--disable-popup-blocking'] })
    expect(plain).not.toHaveProperty('locale')
    expect(plain?.['args']).toContain('--disable-blink-features=AutomationControlled')
    // A headless browser off macOS keeps its own user agent rather than another system's.
    expect(plain).not.toHaveProperty('userAgent')
    expect(located?.['timezoneId']).toBe('America/New_York')
    expect(bare).toMatchObject({ timezoneId: 'Asia/Tokyo' })
    expect(bare).not.toHaveProperty('ignoreDefaultArgs')
  })

  it('launches Google Chrome and asks for the GPU only when the channel and gpu settings say so, and reads the WebGL renderer after a GPU launch', async () => {
    const launched: Record<string, unknown>[] = []
    const renderers = ['ANGLE (Intel, Mesa Intel(R) HD Graphics 530 (SKL GT2), OpenGL ES 3.2)', 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)']
    const launch: SessionDeps['launch'] = async (_profile, options) => {
      launched.push(options)
      const fake = new FakeContext()
      // The context a GPU launch asks for its renderer holds one blank page that answers with the next renderer.
      fake.context.pages = () => [{ evaluate: async () => renderers.shift() ?? '' } as Partial<Page> as Page]
      return fake.context
    }
    for (const config of [{ stealth: true }, { stealth: true, channel: 'chrome' as const, gpu: 'angle-egl' as const }, { stealth: true, gpu: 'angle-egl' as const }, { stealth: false, channel: 'chrome' as const, gpu: 'angle-egl' as const }]) {
      const { session } = harness({ launch, config, platform: 'linux' })
      await session.ensure()
      await session.close()
    }
    const [plain, chrome, software, unconfined] = launched
    expect(plain).toMatchObject({ channel: 'chromium' })
    expect(plain?.['args']).not.toContain('--use-angle=gl-egl')
    expect(chrome).toMatchObject({ channel: 'chrome' })
    expect(chrome?.['args']).toContain('--use-angle=gl-egl')
    expect(software).toMatchObject({ channel: 'chromium' })
    expect(unconfined).not.toHaveProperty('channel')
    // The first GPU launch got a GPU renderer and the second a software one; the stealth-off launch is never asked.
    expect(LOG.info).toHaveBeenCalledWith('headless-browser: WebGL runs on the GPU: %s', expect.stringContaining('Intel'))
    expect(LOG.warn).toHaveBeenCalledWith(expect.stringContaining('WebGL runs in software'), expect.stringContaining('SwiftShader'))
    expect(renderers).toEqual([])
  })

  it('reports the macOS identity only from a headless browser on macOS', async () => {
    const launched: Record<string, unknown>[] = []
    const launch: SessionDeps['launch'] = async (_profile, options) => {
      launched.push(options)
      return new FakeContext().context
    }
    for (const [platform, headless] of [['darwin', true], ['darwin', false], ['linux', true]] as const) {
      const { session } = harness({ launch, platform, config: { stealth: true, headless } })
      await session.ensure()
      await session.close()
    }
    expect(launched.map(options => typeof options['userAgent'])).toEqual(['string', 'undefined', 'undefined'])
    // Without a platform the session reads this host's.
    const host = harness({ launch, config: { stealth: true } })
    await host.session.ensure()
    await host.session.close()
    expect(typeof launched.at(-1)?.['userAgent']).toBe(process.platform === 'darwin' ? 'string' : 'undefined')
    // The fake context has no init script, so the one identity that applies warns about it.
    expect(LOG.warn.mock.calls.filter(call => String(call[0]).includes('stealth script'))).toHaveLength(process.platform === 'darwin' ? 2 : 1)
  })

  it('starts a virtual display for a windowed browser on Linux without a screen, keeps it across relaunches, and stops it on close', async () => {
    const xvfb: { args: readonly string[]; signals: string[]; exit: (code: number) => void }[] = []
    const display: SessionDeps['display'] = {
      env: {},
      spawn: (_command, args) => {
        const stdout = new PassThrough()
        const events = new EventEmitter()
        const entry = { args, signals: [] as string[], exit: (code: number) => { events.emit('exit', code) } }
        xvfb.push(entry)
        setImmediate(() => { stdout.write(`${String(xvfb.length + 6)}\n`) })
        return {
          pid: 900 + xvfb.length,
          stdout,
          stderr: new PassThrough(),
          once: (event: 'exit' | 'error', listener: ((code: number | null) => void) | ((error: Error) => void)) => events.once(event, listener),
          kill: (signal: NodeJS.Signals) => { entry.signals.push(signal); return true },
        }
      },
    }
    const launched: Record<string, unknown>[] = []
    const contexts: FakeContext[] = []
    const launch: SessionDeps['launch'] = async (_profile, options) => {
      launched.push(options)
      const context = new FakeContext()
      contexts.push(context)
      return context.context
    }
    const hooks: (() => void)[] = []
    const { session } = harness({
      launch,
      display,
      platform: 'linux',
      config: { headless: false, displayWidth: 1600, displayHeight: 900 },
      onExit: (run) => { hooks.push(run); return () => {} },
    })
    await session.ensure()
    expect(xvfb[0]?.args).toContain('1600x900x24')
    expect(launched[0]).toMatchObject({ headless: false, screen: { width: 1600, height: 900 } })
    expect((launched[0]?.['env'] as Record<string, string>)['DISPLAY']).toBe(':7')
    // The browser closing on its own launches again on the next call, on the same display.
    await contexts[0]?.context.close()
    await session.ensure()
    expect(xvfb).toHaveLength(1)
    // A display that died is started again on the next launch.
    xvfb[0]?.exit(1)
    await contexts[1]?.context.close()
    await session.ensure()
    expect(xvfb).toHaveLength(2)
    expect((launched.at(-1)?.['env'] as Record<string, string>)['DISPLAY']).toBe(':8')
    hooks[0]?.()
    expect(xvfb[1]?.signals).toEqual(['SIGTERM'])
    await session.close()
    expect(xvfb[1]?.signals).toEqual(['SIGTERM'])
  })

  it('uses the default display size and the host screen when one exists', async () => {
    const spawned: (readonly string[])[] = []
    const launched: Record<string, unknown>[] = []
    const launch: SessionDeps['launch'] = async (_profile, options) => {
      launched.push(options)
      return new FakeContext().context
    }
    const display: SessionDeps['display'] = {
      env: {},
      spawn: (_command, args) => {
        spawned.push(args)
        const stdout = new PassThrough()
        setImmediate(() => { stdout.write('3\n') })
        return { pid: 1, stdout, stderr: new PassThrough(), once: () => undefined, kill: () => true }
      },
    }
    const first = harness({ launch, display, platform: 'linux', config: { headless: false } })
    await first.session.ensure()
    await first.session.close()
    expect(spawned[0]).toContain('1920x1080x24')
    expect(launched[0]).toMatchObject({ screen: { width: 1920, height: 1080 } })
    const desktop = harness({ launch, display: { ...display, env: { DISPLAY: ':0' } }, platform: 'linux', config: { headless: false } })
    await desktop.session.ensure()
    await desktop.session.close()
    expect(spawned).toHaveLength(1)
    expect(launched[1]).not.toHaveProperty('env')
    expect(launched[1]).not.toHaveProperty('screen')
  })

  it('refuses a windowed launch on a Linux host with no screen and no Xvfb', async () => {
    const display: SessionDeps['display'] = {
      env: {},
      spawn: () => {
        const events = new EventEmitter()
        setImmediate(() => { events.emit('error', new Error('spawn Xvfb ENOENT')) })
        return { pid: undefined, stdout: new PassThrough(), stderr: new PassThrough(), once: (event: 'exit' | 'error', listener: ((code: number | null) => void) | ((error: Error) => void)) => events.once(event, listener), kill: () => true }
      },
    }
    const { session, contexts } = harness({ display, platform: 'linux', config: { headless: false } })
    const failure = await session.ensure().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(BrowserUnavailableError)
    expect(String(failure)).toContain('headless: false needs a display, and this host has none and could not start Xvfb (Xvfb could not start: spawn Xvfb ENOENT); install Xvfb or set headless: true')
    expect(contexts).toEqual([])
    await session.close()
  })

  it('closes a session that never launched without starting a browser', async () => {
    const { session, contexts } = harness()
    await session.close()
    expect(contexts).toEqual([])
  })

  it('reports a browser that cannot start, and tries again on the next call', async () => {
    const { session, contexts } = harness({ launches: ['browserType.launchPersistentContext: spawn ENOENT'] })
    const failure = await session.ensure().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(BrowserUnavailableError)
    expect(String(failure)).toContain('the headless browser could not start: browserType.launchPersistentContext: spawn ENOENT')
    await session.ensure()
    expect(contexts).toHaveLength(1)
    await session.close()
  })

  it('closes a context that finished launching after shutdown began', async () => {
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const context = new FakeContext()
    const { session } = harness({
      launch: async () => {
        started.resolve(undefined)
        await release.promise
        return context.context
      },
    })
    const ensuring = session.ensure().catch((error: unknown) => error)
    await started.promise
    const closing = session.close()
    release.resolve(undefined)
    await closing
    const failure = await ensuring
    expect(failure).toBeInstanceOf(BrowserUnavailableError)
    expect(String(failure)).toContain('the browser plugin is shutting down')
    expect(context.closed).toBe(true)
  })

  it('launches when the process list cannot be read, and closes a context that fails without a pid to kill', async () => {
    const context = new FakeContext()
    context.closeBehavior = 'fails'
    const { session, kills } = harness({
      launches: [context],
      probe: () => ({ listProcesses: async () => { throw new Error('ps: command not found') } }),
    })
    await session.ensure()
    expect(LOG.warn).toHaveBeenCalledWith('headless-browser: cleared a stale profile before launch: %s', 'the process list could not be read: ps: command not found')
    expect(LOG.warn).toHaveBeenCalledWith('headless-browser: finding the chromium pid failed: %s', 'ps: command not found')
    expect(session.browserPid()).toBeUndefined()
    await session.close()
    expect(LOG.warn).toHaveBeenCalledWith('headless-browser: closing the context failed (%s); killing chromium %s', 'browserContext.close: Target closed', 'unknown')
    expect(kills).toEqual([])
  })

  it('takes the first browser of the profile when none is this process\'s own child', async () => {
    const { session } = harness({
      probe: dir => ({
        alive: () => true,
        listProcesses: async (): Promise<readonly ProfileProcess[]> => [{ pid: 777, ppid: 4243, command: `/opt/chromium/chrome --user-data-dir=${dir}` }],
      }),
    })
    await session.ensure()
    expect(session.browserPid()).toBe(777)
    await session.close()
  })

  it('still launches when the download preferences or the owner marker cannot be written, and says so', async () => {
    const { session, dir } = harness()
    mkdirSync(join(dir, 'Default', 'Preferences.dsh-tmp'), { recursive: true })
    mkdirSync(join(dir, OWNER_FILE))
    await session.ensure()
    expect(LOG.warn).toHaveBeenCalledWith('headless-browser: setting the profile download preferences failed: %s', expect.stringContaining('EISDIR'))
    expect(LOG.warn).toHaveBeenCalledWith('headless-browser: recording the browser owner failed: %s', expect.stringContaining('EISDIR'))
    await session.close()
    expect(LOG.warn).toHaveBeenCalledWith('headless-browser: forgetting the browser owner failed: %s', expect.any(String))
  })

  it('gives up on a context that does not close within the shutdown deadline and kills its browser', async () => {
    const context = new FakeContext()
    context.closeBehavior = 'hangs'
    const { session, kills } = harness({ launches: [context] })
    await session.ensure()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const closing = session.close()
    await vi.advanceTimersByTimeAsync(SHUTDOWN_TIMEOUT_MS)
    vi.useRealTimers()
    await closing
    expect(LOG.warn).toHaveBeenCalledWith(
      'headless-browser: closing the context failed (%s); killing chromium %s',
      `timed out after ${String(SHUTDOWN_TIMEOUT_MS)}ms`,
      '4242',
    )
    expect(kills).toEqual([4242])
  })

  it('registers its exit cleanup on the process while a browser runs, and removes it on close', async () => {
    const { session } = harness({ realProcess: true })
    const before = process.listenerCount('exit')
    await session.ensure()
    expect(process.listenerCount('exit')).toBe(before + 1)
    await session.close()
    expect(process.listenerCount('exit')).toBe(before)
  })

  it('kills its browser from the exit cleanup with a real signal, and signals nothing once it closed', async () => {
    const browser = await idleChild()
    const state = harness({
      realProcess: true,
      probe: dir => ({
        listProcesses: async (): Promise<readonly ProfileProcess[]> => [{ pid: browser.pid, ppid: process.pid, command: `/opt/chromium/chrome --user-data-dir=${dir}` }],
      }),
    })
    const hooks: (() => void)[] = []
    const once = process.once.bind(process)
    vi.spyOn(process, 'once').mockImplementation((event, listener) => {
      if (event === 'exit') hooks.push(() => { listener() })
      return once(event, listener)
    })
    await state.session.ensure()
    expect(state.session.browserPid()).toBe(browser.pid)
    const [hook] = hooks
    hook?.()
    expect(await browser.exited).toBe('SIGKILL')
    await state.session.close()
    const kill = vi.spyOn(process, 'kill')
    hook?.()
    expect(kill).not.toHaveBeenCalled()
  })
})

describe('recovery', () => {
  it('relaunches once when the first launch finds the profile held by another browser', async () => {
    const { session, contexts, kills } = harness({ launches: ['browserType.launchPersistentContext: Failed to create a ProcessSingleton for your profile directory'] })
    const page = await session.keepalivePage()
    expect(page.url()).toBe('about:blank')
    expect(contexts).toHaveLength(1)
    expect(kills).toEqual([])
    expect(LOG.warn).toHaveBeenCalledWith('headless-browser: recovering the browser after %s; profile %s', expect.stringContaining('ProcessSingleton'), expect.any(String))
    await page.close()
    await session.close()
  })

  it('relaunches past a context that will not close, and tells every relaunch listener even when one throws', async () => {
    const first = new FakeContext([TARGET_FAILURE])
    first.closeBehavior = 'fails'
    const { session, contexts, kills } = harness({ launches: [first] })
    const calls: string[] = []
    session.onRelaunch(() => { throw new Error('the keepalive store is gone') })
    session.onRelaunch(() => { calls.push('re-armed') })
    const stop = session.onRelaunch(() => { calls.push('unsubscribed') })
    stop()
    const page = await session.keepalivePage()
    expect(page.isClosed()).toBe(false)
    expect(contexts).toHaveLength(2)
    expect(kills).toEqual([4242])
    expect(calls).toEqual(['re-armed'])
    expect(LOG.warn).toHaveBeenCalledWith('headless-browser: a relaunch listener failed: %s', 'the keepalive store is gone')
    expect(LOG.info).toHaveBeenCalledWith('headless-browser: the browser is back as session %s', expect.any(String))
    await session.close()
  })

  it('reports a failure after the relaunch as itself when it does not say the context is gone', async () => {
    const { session, contexts } = harness({ launches: [new FakeContext([TARGET_FAILURE]), new FakeContext(['browserContext.newPage: quota exceeded'])] })
    const failure = await session.keepalivePage().catch((error: unknown) => error)
    expect(failure).not.toBeInstanceOf(BrowserUnavailableError)
    expect(String(failure)).toContain('quota exceeded')
    expect(contexts).toHaveLength(2)
    await session.close()
  })

  it('waits for the old browser to let go of the profile before it relaunches', async () => {
    const { session, contexts } = harness({ launches: [new FakeContext([TARGET_FAILURE])], realSleep: true })
    await session.ensure()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const pending = session.keepalivePage()
    await vi.advanceTimersByTimeAsync(RELAUNCH_SETTLE_MS - 1)
    expect(contexts[0]?.closed).toBe(true)
    expect(LOG.info).not.toHaveBeenCalledWith('headless-browser: the browser is back as session %s', expect.anything())
    await vi.advanceTimersByTimeAsync(1)
    vi.useRealTimers()
    const page = await pending
    expect(page.isClosed()).toBe(false)
    expect(contexts).toHaveLength(2)
    await session.close()
  })
})

describe('take-over input and tab commands', () => {
  it('forwards key and text input to the tab\'s CDP session and opens a tab the page asks for', async () => {
    const { session, contexts } = await withTab()
    await session.dispatch({
      method: 'Input.dispatchKeyEvent',
      params: { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 0, text: 'a' },
    })
    await session.dispatch({ method: 'Input.insertText', params: { text: '你好' } })
    expect(contexts[0]?.sent.map(([method]) => method)).toEqual(['Input.dispatchKeyEvent', 'Input.insertText'])
    await session.applyTabCommand({ type: 'tab', action: 'new', url: 'https://example.com/b' })
    expect(session.tabsState().map(tab => [tab.url, tab.active])).toEqual([['about:blank', false], ['https://example.com/b', true]])
    await session.close()
  })

  it('scrolls around the centre of the configured viewport when the page reports none', async () => {
    const { session } = await withTab()
    expect(await session.scroll({})).toMatchObject({ x: 640, y: 400, scrollY: 0, pageHeight: 800 })
    await session.close()
  })

  it('refuses to close a tab before any tab is open, without starting the browser', async () => {
    const { session, contexts } = harness()
    await expect(session.closeTab()).rejects.toBeInstanceOf(NoOpenTabError)
    expect(contexts).toEqual([])
  })

  it('reports a URL that said it was a download but delivered none as the navigation failure', async () => {
    const { session, page } = await withTab({}, 'https://files.example.com/')
    page.gotoFailure = 'page.goto: Download is starting'
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const failure = session.open('https://files.example.com/report.pdf').catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(DOWNLOAD_START_WAIT_MS)
    vi.useRealTimers()
    const error = await failure
    expect(error).toBeInstanceOf(TabNavigationError)
    expect(String(error)).toContain('Download is starting')
    await session.close()
  })
})

describe('acting at a point', () => {
  it('types at a point into the element a hit test reaches through open shadow roots', async () => {
    document.body.innerHTML = '<div id="host"></div>'
    const host = element('#host')
    const outer = host.attachShadow({ mode: 'open' })
    outer.innerHTML = '<div id="inner" aria-label="Email"></div>'
    const inner = outer.querySelector('#inner')
    if (inner === null) throw new Error('the shadow root has no #inner')
    const innerRoot = inner.attachShadow({ mode: 'open' })
    stub(document, 'elementFromPoint', () => host)
    stub(outer, 'elementFromPoint', () => inner)
    // The point lands on the inner host itself, so the walk stops there.
    stub(innerRoot, 'elementFromPoint', () => inner)
    const { session, page } = await withTab()
    const outcome = await session.fill({ point: { x: 12, y: 34 } }, 'ada@example.com', 't1')
    expect(outcome.point).toMatchObject({ x: 12, y: 34, name: 'Email' })
    expect(page.mouseClicks).toEqual([[12, 34]])
    expect(page.inserted).toEqual(['ada@example.com'])
    expect(await session.fieldUrl({ point: { x: 12, y: 34 } })).toBe('about:blank')
    await session.close()
  })
})

describe('guarded targets', () => {
  it('refuses a guarded action that names no target', async () => {
    const { session } = await withTab()
    await expect(session.click({})).rejects.toThrow('a guarded action needs a selector, an accessibility id, or a point')
    await session.close()
  })

  it('refuses an accessibility id the page no longer has, for a type, a saved credential, and an upload trigger', async () => {
    const { session } = await withTab()
    session.setAxResolver({ resolve: async () => undefined })
    await expect(session.fill({ axId: 'ax7' }, 'x')).rejects.toBeInstanceOf(ActionRefusedError)
    await expect(session.fillSecret({ axId: 'ax7' }, 'x', 'username', 'example.com')).rejects.toBeInstanceOf(ActionRefusedError)
    await expect(session.attachFiles({ trigger: { axId: 'ax7' } }, ['/tmp/a.pdf'])).rejects.toBeInstanceOf(ActionRefusedError)
    await session.close()
  })

  it('fails loudly instead of acting on an element the guard named but the page does not have', async () => {
    document.body.innerHTML = '<button id="go">Go</button>'
    const { session, page } = await withTab({ guard: new FixedIndexGuard(3) })
    session.setAxResolver({ resolve: async () => undefined })
    await expect(session.click({ axId: 'ax7' })).rejects.toThrow('accessibility id ax7 resolved to no element')
    await expect(session.click({ selector: '#go' })).rejects.toThrow('#go has no candidate 3')
    expect(page.clicked).toEqual([])
    await session.close()
  })

  it('clicks a same-name overlay without a role, naming it by its tag', async () => {
    document.body.innerHTML = '<button id="go" aria-label="Continue"></button><div id="overlay" aria-label="Continue"></div>'
    const { session, page } = await withTab()
    page.facts.set(element('#go'), { occlusion: 0 })
    page.covers.set(element('#go'), element('#overlay'))
    const outcome = await session.click({ selector: '#go' })
    expect(outcome.target).toMatchObject({ index: 1, name: 'Continue' })
    expect(page.clicked).toEqual([element('#overlay')])
    expect(LOG.info).toHaveBeenCalledWith('headless-browser: %s match %d is covered by a %s named %s; scoring the cover too', '#go', 0, 'div', '"Continue"')
    await session.close()
  })

  it('clicks the box that stands in for a checkbox the page hides, and leaves a visible input alone', async () => {
    document.body.innerHTML = '<div id="row" aria-label="Follow Cassidy"><input type="checkbox" id="follow" aria-label="Follow Cassidy"></div>'
      + '<input type="checkbox" id="plain" aria-label="Remember me">'
    const { session, page } = await withTab()
    page.facts.set(element('#follow'), { width: 0, height: 0, opacity: 0, pointerEvents: 'none' })
    page.standIns.set(element('#follow'), element('#row'))
    page.standIns.set(element('#plain'), element('#row'))
    const outcome = await session.click({ selector: '#follow' })
    expect(outcome.target).toMatchObject({ index: 1, name: 'Follow Cassidy' })
    expect(page.clicked).toEqual([element('#row')])
    expect(LOG.info).toHaveBeenCalledWith('headless-browser: %s match %d is a hidden %s; scoring the %s named %s that stands in for it',
      '#follow', 0, 'toggle', 'div', '"Follow Cassidy"')
    await session.click({ selector: '#plain' })
    expect(page.clicked).toEqual([element('#row'), element('#plain')])
    await session.close()
  })

  it('clicks the paragraph that holds painted aria-hidden text, and leaves an unpainted one refused', async () => {
    document.body.innerHTML = '<p id="title"><span id="hidden" aria-hidden="true">Software Engineer</span></p>'
      + '<p id="blank"><span id="ghost" aria-hidden="true">Software Engineer</span></p>'
    const { session, page } = await withTab()
    page.facts.set(element('#hidden'), { ariaHidden: true, occlusion: 0.6 })
    page.facts.set(element('#ghost'), { ariaHidden: true, opacity: 0 })
    page.holders.set(element('#hidden'), element('#title'))
    page.holders.set(element('#ghost'), element('#blank'))
    const outcome = await session.click({ selector: '#hidden' })
    expect(outcome.target).toMatchObject({ index: 1, name: 'Software Engineer' })
    expect(page.clicked).toEqual([element('#title')])
    expect(LOG.info).toHaveBeenCalledWith('headless-browser: %s match %d is aria-hidden text; scoring the %s named %s that holds it',
      '#hidden', 0, 'p', '"Software Engineer"')
    await expect(session.click({ selector: '#ghost' })).rejects.toThrow(/under the 0.2 threshold/)
    expect(page.clicked).toEqual([element('#title')])
    await session.close()
  })
})

describe('a page that closes itself on a click', () => {
  /** The message Playwright rejects a call with once its page has closed. */
  const CLOSED = 'locator.click: Target page, context or browser has been closed'

  /** A session with the opener tab `t1` and a second tab `t2`, and `t2`'s page. */
  async function withPopup(): Promise<Harness & { popup: FakePage }> {
    const state = await withTab()
    await state.session.applyTabCommand({ type: 'tab', action: 'new', url: 'https://accounts.example/signin' })
    const popup = state.contexts[0]?.created[1]
    if (popup === undefined) throw new Error('the session opened no second tab')
    return Object.assign(state, { popup })
  }

  it('takes the click as done when its page closes in answer, and relaunches nothing', async () => {
    document.body.innerHTML = '<button id="account">cv@example.com</button>'
    const { session, contexts, popup } = await withPopup()
    popup.clickFailure = { message: CLOSED, closes: 'page' }
    const outcome = await session.click({ selector: '#account' }, 't2')
    expect(outcome).toMatchObject({ url: 'https://accounts.example/signin', target: { name: 'cv@example.com' } })
    expect(popup.clicked).toEqual([element('#account')])
    expect(contexts).toHaveLength(1)
    expect(LOG.info).toHaveBeenCalledWith('headless-browser: the page closed itself on the click (%s)', CLOSED)
    await session.close()
  })

  it('still relaunches when the whole browser went down with the page', async () => {
    document.body.innerHTML = '<button id="account">cv@example.com</button>'
    const { session, contexts, page } = await withTab()
    page.clickFailure = { message: CLOSED, closes: 'browser' }
    await session.click({ selector: '#account' })
    expect(contexts).toHaveLength(2)
    expect(contexts[1]?.first().clicked).toEqual([element('#account')])
    await session.close()
  })

  it('reports a click that failed on a page that is still open', async () => {
    document.body.innerHTML = '<button id="account">cv@example.com</button>'
    const { session, contexts, popup } = await withPopup()
    popup.clickFailure = { message: 'locator.click: Timeout 30000ms exceeded' }
    await expect(session.click({ selector: '#account' }, 't2')).rejects.toThrow(/Timeout 30000ms/u)
    expect(contexts).toHaveLength(1)
    await session.close()
  })

  it('reports a failure that is not a lost target even when the page closed', async () => {
    document.body.innerHTML = '<button id="account">cv@example.com</button>'
    const { session, contexts, popup } = await withPopup()
    popup.clickFailure = { message: 'locator.click: Element is not attached to the DOM', closes: 'page' }
    await expect(session.click({ selector: '#account' }, 't2')).rejects.toThrow(/not attached/u)
    expect(contexts).toHaveLength(1)
    await session.close()
  })
})

describe('pressing Enter after a type', () => {
  it('presses Enter in the field only when the type asks for it, for a selector and for a point', async () => {
    // A Workday prompt: the search box lists schools only after Enter.
    document.body.innerHTML = '<input id="school" aria-label="School or University" placeholder="Search">'
    const { session, page } = await withTab()
    await session.fill({ selector: '#school' }, 'New York University', 't1')
    expect(page.pressed).toEqual([])
    await session.fill({ selector: '#school' }, 'New York University', 't1', { enter: true })
    // A plain text input gets its last character as a keystroke, for a field that searches on keydown.
    expect(page.filled.get(element('#school'))).toBe('New York Universit')
    expect(page.typed).toEqual(['y', 'y'])
    expect(page.pressed).toEqual(['school:Enter'])
    stub(document, 'elementFromPoint', () => element('#school'))
    await session.fill({ point: { x: 12, y: 34 } }, 'Computer Science', 't1', { enter: true })
    expect(page.inserted).toEqual(['Computer Science'])
    expect(page.pressed).toEqual(['school:Enter', 'keyboard:Enter'])
    await session.close()
  })

  it('writes a search box\'s last character as a keystroke, and a read-only field\'s value whole', async () => {
    document.body.innerHTML = '<input id="find" type="search" aria-label="Find"><input id="locked" aria-label="Locked" readonly>'
      + '<input id="mail" type="email" aria-label="Mail">'
    const { session, page } = await withTab()
    await session.fill({ selector: '#find' }, 'NYU', 't1')
    await session.fill({ selector: '#locked' }, 'NYU', 't1')
    await session.fill({ selector: '#mail' }, 'cv@example.com', 't1')
    expect([page.filled.get(element('#find')), page.filled.get(element('#locked')), page.filled.get(element('#mail'))])
      .toEqual(['NY', 'NYU', 'cv@example.com'])
    expect(page.typed).toEqual(['U'])
    await session.close()
  })

  it('presses nothing when the guard refuses the field', async () => {
    document.body.innerHTML = '<input id="school" aria-label="School or University">'
    const { session, page } = await withTab()
    page.facts.set(element('#school'), { occlusion: 0 })
    await expect(session.fill({ selector: '#school' }, 'New York University', 't1', { enter: true })).rejects.toBeInstanceOf(ActionRefusedError)
    expect(page.pressed).toEqual([])
    expect(page.filled.has(element('#school'))).toBe(false)
    await session.close()
  })
})

/** Give an element the box a person sees; jsdom lays nothing out. */
function drawn(node: Element): void {
  vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 200, height: 24 }))
}

describe('typing into a button that opens a list (Workday\'s "How Did You Hear About Us?")', () => {
  const SOURCES = ['Company Career Site', 'Job Search Website', 'Google Jobs']

  /** A multiselect: the trigger button, and a popup the test fills when the trigger or the search is used. */
  async function withPicker(markup = '<button type="button" id="source" aria-haspopup="listbox" aria-expanded="false">Select One</button>') {
    document.body.innerHTML = `<div id="field" data-automation-id="multiSelectContainer">${markup}</div><div id="popup"></div>`
    const app = await withTab({}, 'https://example.wd1.myworkdayjobs.com/apply')
    const trigger = element('#source')
    const popup = element('#popup')
    const list = (labels: readonly string[], selected?: string, state = 'aria-selected'): void => {
      popup.innerHTML = labels.map(label => `<div role="option" ${label === selected ? `${state}="true"` : ''}>${label}</div>`).join('')
      for (const option of popup.querySelectorAll('[role=option]')) drawn(option)
    }
    const search = (focus: boolean): void => {
      popup.insertAdjacentHTML('afterbegin', '<input id="search" data-automation-id="searchBox" type="text">')
      const box = element('#search')
      drawn(box)
      if (focus) (box as HTMLInputElement).focus()
    }
    // One spy on the click records what the page does for each click, in the order the tests register it.
    const reactions: ((node: Element) => void)[] = []
    const original = app.page.clickWith.bind(app.page)
    vi.spyOn(app.page, 'clickWith').mockImplementation(async (record) => {
      await original(record)
      const last = app.page.clicked.at(-1)
      if (last !== undefined) for (const react of reactions) react(last)
    })
    /** What a click on the popup's option does, by its text. */
    const onOption = (act: (label: string) => void): void => {
      reactions.push((node) => { if (node.getAttribute('role') === 'option') act(node.textContent) })
    }
    const onClick = (target: Element, act: () => void): void => {
      reactions.push((node) => { if (node === target) act() })
    }
    /** What the keyboard does: the callback sees each typed text and each key. */
    const onKeys = (typed: (text: string) => void, pressed: (key: string) => void = () => {}): void => {
      vi.spyOn(app.page.page.keyboard, 'type').mockImplementation(async (text) => { typed(text) })
      const press = app.page.page.keyboard.press.bind(app.page.page.keyboard)
      vi.spyOn(app.page.page.keyboard, 'press').mockImplementation(async (key) => { await press(key); pressed(key) })
    }
    const pick = (label: string): void => {
      popup.innerHTML = ''
      element('#field').insertAdjacentHTML('beforeend', `<span data-automation-id="selectedItem">${label}</span>`)
    }
    return { ...app, trigger, popup, list, search, onOption, onClick, onKeys, pick }
  }

  it('opens the list, searches it (Enter when the box lists only on Enter) and clicks the one option, read back from the pill', async () => {
    const { session, page, trigger, list, search, onClick, onKeys, onOption, pick } = await withPicker()
    onClick(trigger, () => { search(false) })
    onKeys(() => { list([]) }, (key) => { if (key === 'Enter') list(['Company Career Site']) })
    onOption(pick)
    const result = await session.fill({ selector: '#source' }, 'Company Career', 't1')
    expect(result.selected).toBe('Company Career Site')
    expect(page.typed).toEqual([])
    expect(page.clicked.map(node => node.id || node.textContent)).toEqual(['source', 'search', 'Company Career Site'])
    expect(page.filled.size).toBe(0)
    await session.close()
  })

  it('types into the focused search box and needs no Enter when the keystrokes list the options; an option that reads selected stays open', async () => {
    const { session, page, trigger, list, search, onClick, onKeys, onOption } = await withPicker()
    const keys: string[] = []
    onClick(trigger, () => { search(true) })
    onKeys(() => { list(SOURCES) }, (key) => { keys.push(key) })
    // The list stays open after the click, so the option itself reports the choice.
    onOption((label) => { list(SOURCES, label) })
    const result = await session.fill({ selector: '#source' }, 'google', 't1')
    expect(result.selected).toBe('Google Jobs')
    expect(keys).toEqual(['ControlOrMeta+A', 'Backspace'])
    expect(page.clicked).toHaveLength(3)
    await session.close()
  })

  it('reads an option that reports aria-checked as the choice', async () => {
    const { session, trigger, list, onClick, onOption } = await withPicker()
    onClick(trigger, () => { list(SOURCES) })
    onOption((label) => { list(SOURCES, label, 'aria-checked') })
    await expect(session.fill({ selector: '#source' }, 'Google Jobs', 't1')).resolves.toMatchObject({ selected: 'Google Jobs' })
    await session.close()
  })

  it('leaves an open list as it is and picks from it when the popup has no search box', async () => {
    const { session, page, list, onOption, pick } = await withPicker('<button type="button" id="source" aria-haspopup="listbox" aria-expanded="true">Select One</button>')
    list(SOURCES)
    onOption(pick)
    const result = await session.fill({ selector: '#source' }, 'Job Search', 't1')
    expect(result.selected).toBe('Job Search Website')
    expect(page.clicked.map(node => node.textContent)).toEqual(['Job Search Website'])
    await session.close()
  })

  it('opens a closed trigger whose popup lists its options at once, and shows the choice in the trigger itself', async () => {
    const { session, page, trigger, list, onClick, onOption } = await withPicker()
    onClick(trigger, () => { list(SOURCES) })
    onOption((label) => { document.querySelector('#popup')?.replaceChildren(); trigger.textContent = label })
    const result = await session.fill({ selector: '#source' }, 'Google Jobs', 't1')
    expect(result.selected).toBe('Google Jobs')
    expect(page.clicked).toHaveLength(2)
    await session.close()
  })

  it('chooses nothing when no option matches, and lists what the list offers', async () => {
    const { session, page, trigger, list, onClick } = await withPicker()
    onClick(trigger, () => { list(SOURCES) })
    await expect(session.fill({ selector: '#source' }, 'Radio', 't1')).rejects.toThrow(/not found in #source.*Company Career Site.*The list is open\./u)
    expect(page.clicked).toEqual([trigger])
    await session.close()
  })

  it('chooses nothing and says so when the popup lists no option at all, even after Enter in its search box', async () => {
    const { session, page, trigger, search, onClick } = await withPicker()
    onClick(trigger, () => { search(true) })
    await expect(session.fill({ selector: '#source' }, 'Anything', 't1')).rejects.toThrow(/no option that can be chosen/u)
    expect(page.pressed).toContain('keyboard:Enter')
    await session.close()
  })

  it('lists every option when the search for the text lists none, by searching for nothing', async () => {
    const { session, page, trigger, list, search, onClick, onKeys } = await withPicker()
    let enters = 0
    onClick(trigger, () => { search(true) })
    onKeys(() => { list([]) }, (key) => { if (key === 'Enter' && (enters += 1) === 2) list(SOURCES) })
    await expect(session.fill({ selector: '#source' }, 'Radio', 't1')).rejects.toThrow(/not found in #source.*"Company Career Site", "Job Search Website", "Google Jobs"/u)
    expect(page.clicked.map(node => node.id)).toEqual(['source', 'search'])
    await session.close()
  })

  it('reports a choice that opens a deeper list with the options of that list, and leaves it open', async () => {
    const { session, trigger, list, onClick, onOption } = await withPicker()
    onClick(trigger, () => { list(['Job Search Website']) })
    onOption(() => { list(['Indeed', 'Glassdoor']) })
    await expect(session.fill({ selector: '#source' }, 'Job Search', 't1')).rejects.toThrow(/opens a deeper list.*"Indeed", "Glassdoor"/u)
    await session.close()
  })

  it('reports a click after which the control shows nothing as chosen', async () => {
    const { session, trigger, list, popup, onClick, onOption } = await withPicker()
    onClick(trigger, () => { list(['Google Jobs']) })
    onOption(() => { popup.innerHTML = ''; element('#field').insertAdjacentHTML('beforeend', '<ul role="listbox"><li>Google Jobs</li></ul>') })
    await expect(session.fill({ selector: '#source' }, 'Google Jobs', 't1')).rejects.toThrow(/does not show it as chosen/u)
    await session.close()
  })

  it('sends a combobox that is no input through the picker too, and still writes an empty text into a button as before', async () => {
    const { session, page, trigger, list, onClick, onOption } = await withPicker('<div id="source" role="combobox" tabindex="0">Select One</div>')
    onClick(trigger, () => { list(SOURCES) })
    onOption((label) => { document.querySelector('#popup')?.replaceChildren(); trigger.textContent = label })
    await expect(session.fill({ selector: '#source' }, 'Company Career', 't1')).resolves.toMatchObject({ selected: 'Company Career Site' })
    await session.fill({ selector: '#source' }, '', 't1')
    expect(page.filled.get(trigger)).toBe('')
    await session.close()
  })
})

describe('typing into a spin-button segment', () => {
  it('commits a Workday year key by key and verifies the committed segment', async () => {
    document.body.innerHTML = '<input id="year" role="spinbutton" aria-label="Year" aria-valuetext="YYYY">'
    const year = element('#year')
    const { session, page } = await withTab()
    const steps: string[] = []
    const typed: string[] = []
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => {
      steps.push(key)
      if (/^\d$/u.test(key)) typed.push(key)
      if (key === 'Tab') year.setAttribute('aria-valuetext', typed.join(''))
    })
    vi.spyOn(year, 'getAttribute').mockImplementation((name) => {
      if (name === 'aria-valuetext') steps.push('read')
      return Element.prototype.getAttribute.call(year, name)
    })
    await session.fill({ selector: '#year' }, '2023', 't1', { enter: true })
    expect(page.focused).toEqual([year])
    expect(steps).toEqual(['read', '2', '0', '2', '3', 'Tab', 'read'])
    expect(page.typed).toEqual([])
    expect(page.filled.has(year)).toBe(false)
    await session.close()
  })

  it('reports the Workday month as uncommitted when the display is still 02', async () => {
    document.body.innerHTML = '<input id="month" role="spinbutton" aria-label="Month" aria-valuetext="2" value="2">'
    const { session, page } = await withTab()
    const month = element('#month') as HTMLInputElement
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => {
      if (key === 'Tab') month.value = '07'
    })
    await expect(session.fill({ selector: '#month' }, '07')).rejects.toThrow(/did not retain the requested date digits/u)
    expect(page.filled.has(month)).toBe(false)
    await session.close()
  })

  it('opens a Workday year combobox and chooses its displayed option without pressing Enter', async () => {
    document.body.innerHTML = '<button type="button" id="year" role="combobox" aria-label="Year" aria-controls="years">YYYY</button>'
      + '<div id="years" role="listbox"></div>'
    const { session, page } = await withTab({}, 'https://example.wd1.myworkdayjobs.com/apply')
    const trigger = element('#year')
    const original = page.clickWith.bind(page)
    vi.spyOn(page, 'clickWith').mockImplementation(async (record) => {
      await original(record)
      if (page.clicked.at(-1) === trigger) {
        element('#years').innerHTML = '<div id="year-2024" role="option">2024</div>'
        vi.spyOn(element('#year-2024'), 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 100, height: 24 }))
      }
    })
    const result = await session.fill({ selector: '#year' }, '2024', 't1', { enter: true })
    expect(result.selected).toBe('2024')
    expect(page.clicked).toEqual([trigger, element('#year-2024')])
    expect(page.pressed).toEqual([])
    await session.close()
  })

  /** A Workday date dropdown whose listbox gains the option 2024 once the trigger is clicked. */
  async function withDateMenu(markup: string, url = 'https://example.wd1.myworkdayjobs.com/apply') {
    document.body.innerHTML = `${markup}<div id="years" role="listbox"></div>`
    const app = await withTab({}, url)
    const trigger = element('#year')
    const original = app.page.clickWith.bind(app.page)
    vi.spyOn(app.page, 'clickWith').mockImplementation(async (record) => {
      await original(record)
      if (app.page.clicked.at(-1) === trigger) {
        element('#years').innerHTML = '<div id="year-2024" role="option">2024</div>'
        vi.spyOn(element('#year-2024'), 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 100, height: 24 }))
      }
    })
    return { ...app, trigger }
  }

  it.each([
    ['named by its automation id', '<button type="button" id="year" aria-haspopup="listbox" aria-controls="years" data-automation-id="Year">YYYY</button>'],
    ['inside the date input wrapper', '<div data-automation-id="dateInputWrapper"><button type="button" id="year" aria-haspopup="listbox" aria-controls="years" aria-label="Pick">YYYY</button></div>'],
  ])('chooses an option in a Workday dropdown button %s', async (_name, markup) => {
    const { session, page, trigger } = await withDateMenu(markup)
    const result = await session.fill({ selector: '#year' }, '2024')
    expect(result.selected).toBe('2024')
    expect(page.clicked).toEqual([trigger, element('#year-2024')])
    await session.close()
  })

  it.each([
    ['a submit button', '<button id="year" aria-haspopup="listbox" aria-controls="years" aria-label="Year">YYYY</button>', 'https://example.wd1.myworkdayjobs.com/apply'],
    ['a dropdown button with no name and no date wrapper', '<button type="button" id="year" aria-haspopup="listbox" aria-controls="years">YYYY</button>', 'https://example.wd1.myworkdayjobs.com/apply'],
    ['a dropdown button named something else', '<button type="button" id="year" aria-haspopup="listbox" aria-controls="years" aria-label="Country">YYYY</button>', 'https://example.wd1.myworkdayjobs.com/apply'],
    ['a Year dropdown on another site', '<button type="button" id="year" aria-haspopup="listbox" aria-controls="years" aria-label="Year">YYYY</button>', 'https://careers.example.com/apply'],
  ])('opens %s as a picker, never writing into it, instead of choosing from a date menu', async (_name, markup, url) => {
    const { session, page, trigger } = await withDateMenu(markup, url)
    // The option stays listed after its click and the control shows nothing: the picker path, not the date menu's.
    await expect(session.fill({ selector: '#year' }, '2024')).rejects.toThrow(/opens a deeper list/u)
    expect(page.filled.size).toBe(0)
    expect(page.clicked).toEqual([trigger, element('#year-2024')])
    await session.close()
  })

  it('opens a Year dropdown button as a picker when the page address is not a URL', async () => {
    const { session, page } = await withDateMenu('<button type="button" id="year" aria-haspopup="listbox" aria-controls="years" aria-label="Year">YYYY</button>')
    page.address = 'not a url'
    await expect(session.fill({ selector: '#year' }, '2024')).rejects.toThrow(/opens a deeper list/u)
    expect(page.filled.size).toBe(0)
    await session.close()
  })

  it('reports a Workday year dropdown that lists no matching option, with the options it did find', async () => {
    const { session, page } = await withDateMenu('<button type="button" id="year" aria-haspopup="listbox" aria-controls="years" aria-label="Year">YYYY</button>')
    await expect(session.fill({ selector: '#year' }, '1999')).rejects.toThrow(/2024/u)
    expect(page.clicked).toHaveLength(1)
    await session.close()
  })

  it.each(['', 'Jan'])('sends %j to a Workday date segment as keystrokes after clearing it', async (text) => {
    document.body.innerHTML = '<input id="month" role="spinbutton" aria-label="Month" aria-valuetext="07">'
    const { session, page } = await withTab()
    await session.fill({ selector: '#month' }, text)
    expect(page.focused).toEqual([element('#month')])
    expect(page.pressed).toEqual(['keyboard:ControlOrMeta+A', 'keyboard:Backspace'])
    expect(page.typed).toEqual([text])
    expect(page.filled.size).toBe(0)
    await session.close()
  })

  it('sends text to an empty Workday date segment as keystrokes without clearing it first', async () => {
    document.body.innerHTML = '<input id="month" role="spinbutton" aria-label="Month" aria-valuetext="MM">'
    const { session, page } = await withTab()
    await session.fill({ selector: '#month' }, 'Jan')
    expect(page.focused).toEqual([element('#month')])
    expect(page.pressed).toEqual([])
    expect(page.typed).toEqual(['Jan'])
    await session.close()
  })

  it('leaves Tab to the widget when it moves focus on by itself after the last digit', async () => {
    document.body.innerHTML = '<input id="year" role="spinbutton" aria-label="Year" aria-valuetext="YYYY">'
    const year = element('#year')
    const { session, page } = await withTab()
    const keys: string[] = []
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => {
      keys.push(key)
      if (key === '3') { year.setAttribute('aria-valuetext', '2023'); (year as HTMLInputElement).blur() }
    })
    await session.fill({ selector: '#year' }, '2023')
    expect(keys).toEqual(['2', '0', '2', '3'])
    await session.close()
  })

  it('reads a segment without an accessible value from its own value and accepts it ignoring leading zeros', async () => {
    document.body.innerHTML = '<input id="day" role="spinbutton" aria-label="Day">'
    const day = element('#day') as HTMLInputElement
    const { session, page } = await withTab()
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => { if (key === 'Tab') day.value = '07' })
    await session.fill({ selector: '#day' }, '7')
    expect(day.value).toBe('07')
    await session.close()
  })

  it('types a date segment found by accessibility id and verifies it', async () => {
    document.body.innerHTML = '<input id="day" role="spinbutton" aria-label="Day" aria-valuetext="DD">'
    const day = element('#day')
    const { session, page } = await withTab()
    session.setAxResolver({ resolve: async () => page.elementHandle(day) })
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => { if (key === 'Tab') day.setAttribute('aria-valuetext', '15') })
    await session.fill({ axId: 'ax1' }, '15')
    expect(day.getAttribute('aria-valuetext')).toBe('15')
    await session.close()
  })

  it('reports a date segment that is not an input as unretained', async () => {
    document.body.innerHTML = '<div id="day" role="spinbutton" tabindex="0" aria-label="Day"></div>'
    const { session } = await withTab()
    await expect(session.fill({ selector: '#day' }, '15')).rejects.toThrow(/did not retain the requested date digits/u)
    await session.close()
  })

  it('stops typing a date when the segment loses focus', async () => {
    document.body.innerHTML = '<input id="year" role="spinbutton" aria-label="Year" aria-valuetext="YYYY">'
    const year = element('#year') as HTMLInputElement
    vi.spyOn(year, 'focus').mockImplementation(() => {})
    const { session, page } = await withTab()
    await expect(session.fill({ selector: '#year' }, '2023')).rejects.toThrow(/#year lost focus before all date digits were typed/u)
    expect(page.pressed).toEqual([])
    await session.close()
  })

  it('stops typing a date when the page navigates under it', async () => {
    document.body.innerHTML = '<input id="year" role="spinbutton" aria-label="Year" aria-valuetext="YYYY">'
    const { session, page } = await withTab({}, 'https://example.wd1.myworkdayjobs.com/apply')
    const keys: string[] = []
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => {
      keys.push(key)
      page.address = 'https://example.wd1.myworkdayjobs.com/other'
    })
    await expect(session.fill({ selector: '#year' }, '2023')).rejects.toThrow(/#year: the page changed while editing this field/u)
    expect(keys).toEqual(['2'])
    await session.close()
  })
})

describe('SmartRecruiters experience title typing', () => {
  async function withTitle() {
    document.body.innerHTML = '<label for="spl-form-element_11">Title</label><div class="c-spl-input-wrapper">'
      + '<input id="spl-form-element_11" class="c-spl-input c-spl-input--error" type="text" autocomplete="off" aria-autocomplete="both" aria-invalid="true" aria-required="true" aria-controls="title-options">'
      + '<div id="title-options" role="listbox"><div id="empty-option" role="option">No suggestions available</div></div></div><button>Continue</button>'
    vi.spyOn(element('#empty-option'), 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 100, height: 24 }))
    const app = await withTab({}, 'https://careers.example.com/apply')
    return { ...app, title: element('#spl-form-element_11') as HTMLInputElement, options: element('#title-options') }
  }

  it('uses Tab instead of Enter when SmartRecruiters offers no suggestions and verifies the retained title', async () => {
    const { session, page, title } = await withTitle()
    const steps: string[] = []
    vi.spyOn(page.page.keyboard, 'type').mockImplementation(async (text) => { steps.push(`type:${text}`); title.value = text })
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => {
      steps.push(key)
      if (key === 'Tab') { title.setAttribute('aria-invalid', 'false'); title.blur() }
      if (key === 'Enter') title.value = ''
    })
    title.addEventListener('input', () => steps.push('native input'))
    await session.fill({ selector: '#spl-form-element_11' }, 'Application Engineer Intern', 't1', { enter: true })
    expect(steps).toEqual(['ControlOrMeta+A', 'Backspace', 'type:Application Engineer Intern', 'Tab'])
    expect(title.value).toBe('Application Engineer Intern')
    expect(page.clicked).toEqual([title])
    expect(LOG.info).toHaveBeenCalledWith('headless-browser: %s experience title committed via %s', '#spl-form-element_11', 'tab')
    await session.close()
  })

  it.each([true, false])('tries Tab, then the supplied résumé title, then the native input events only if needed (%s)', async (hasOption) => {
    const { session, page, title, options } = await withTitle()
    const steps: string[] = []
    vi.spyOn(page.page.keyboard, 'type').mockImplementation(async (text) => {
      steps.push(`type:${text}`)
      title.value = text
      if (hasOption && text === 'Engineer Intern') {
        options.innerHTML = '<div id="resume-option" role="option">Engineer Intern</div>'
        vi.spyOn(element('#resume-option'), 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 100, height: 24 }))
      }
    })
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => {
      if (key !== 'Tab') return
      steps.push('Tab')
      if (title.getAttribute('aria-invalid') === 'true') title.value = ''
      title.blur()
    })
    title.addEventListener('input', () => { steps.push('input'); title.setAttribute('aria-invalid', 'false') })
    title.addEventListener('change', () => steps.push('change'))
    const original = page.clickWith.bind(page)
    vi.spyOn(page, 'clickWith').mockImplementation(async (record) => {
      await original(record)
      if (page.clicked.at(-1)?.id === 'resume-option') {
        steps.push('option')
        title.setAttribute('aria-invalid', 'false')
      }
    })
    const getAttribute = title.getAttribute.bind(title)
    vi.spyOn(title, 'getAttribute').mockImplementation((name) => {
      if (name === 'aria-invalid') steps.push('verify')
      return getAttribute(name)
    })
    const result = await session.fill({ selector: '#spl-form-element_11' }, 'Application Engineer Intern', 't1', { resumeTitle: 'Engineer Intern' })
    expect(result.selected).toBe(hasOption ? 'Engineer Intern' : undefined)
    expect(steps.slice(-3)).toEqual(['Tab', 'verify', 'verify'])
    expect(steps.filter(step => step !== 'verify')).toEqual(hasOption
      ? ['type:Application Engineer Intern', 'Tab', 'type:Engineer Intern', 'option', 'Tab']
      : ['type:Application Engineer Intern', 'Tab', 'type:Engineer Intern', 'input', 'change', 'Tab'])
    expect(title.value).toBe(hasOption ? 'Engineer Intern' : 'Application Engineer Intern')
    expect(LOG.info).toHaveBeenCalledWith('headless-browser: %s experience title committed via %s', '#spl-form-element_11', hasOption ? 'résumé option' : 'input/change')
    await session.close()
  })

  it('does not report success when the title is still rejected after native input events', async () => {
    const { session, page, title } = await withTitle()
    const input = vi.fn()
    title.addEventListener('input', input)
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => {
      if (key === 'Tab') { title.value = ''; title.blur() }
    })
    await expect(session.fill({ selector: '#spl-form-element_11' }, 'Engineer Intern')).rejects.toThrow(/did not retain the experience title/u)
    expect(input).toHaveBeenCalledTimes(1)
    expect(title.value).toBe('')
    expect(LOG.info.mock.calls.some(([message]) => typeof message === 'string' && message.includes('experience title committed'))).toBe(false)
    await session.close()
  })

  /** Make the page list one visible suggestion once the given text has been typed. */
  function suggestOnType(page: FakePage, title: HTMLInputElement, options: Element, typedText: string, label: string) {
    vi.spyOn(page.page.keyboard, 'type').mockImplementation(async (text) => {
      title.value = text
      if (text !== typedText) return
      options.innerHTML = `<div id="suggestion" role="option">${label}</div>`
      vi.spyOn(element('#suggestion'), 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 100, height: 24 }))
    })
  }

  it('chooses the suggestion that reads exactly like the typed title and verifies it', async () => {
    const { session, page, title, options } = await withTitle()
    suggestOnType(page, title, options, 'Engineer Intern', 'engineer intern')
    const original = page.clickWith.bind(page)
    vi.spyOn(page, 'clickWith').mockImplementation(async (record) => {
      await original(record)
      if (page.clicked.at(-1)?.id === 'suggestion') { title.value = 'engineer intern'; title.setAttribute('aria-invalid', 'false') }
    })
    const result = await session.fill({ selector: '#spl-form-element_11' }, 'Engineer Intern')
    expect(result.selected).toBe('engineer intern')
    expect(title.value).toBe('engineer intern')
    expect(LOG.info).toHaveBeenCalledWith('headless-browser: %s experience title committed via %s', '#spl-form-element_11', 'suggestion')
    await session.close()
  })

  it('leaves the typed title to the page when no suggestion reads like it', async () => {
    const { session, page, title, options } = await withTitle()
    suggestOnType(page, title, options, 'Engineer', 'Engineering Manager')
    const result = await session.fill({ selector: '#spl-form-element_11' }, 'Engineer')
    expect(result.selected).toBeUndefined()
    expect(page.clicked).toEqual([title])
    expect(title.value).toBe('Engineer')
    expect(LOG.info.mock.calls.some(([message]) => typeof message === 'string' && message.includes('experience title committed'))).toBe(false)
    await session.close()
  })

  it('does not report a chosen suggestion the field rejects', async () => {
    const { session, page, title, options } = await withTitle()
    suggestOnType(page, title, options, 'Engineer', 'Engineer')
    await expect(session.fill({ selector: '#spl-form-element_11' }, 'Engineer')).rejects.toThrow(/did not retain the chosen experience title/u)
    await session.close()
  })

  /** SmartRecruiters' nesting: the field in an `spl-input`'s shadow root, the listbox in that of the `spl-autocomplete` around it. */
  async function withAutocomplete() {
    document.body.innerHTML = '<div id="autocomplete"></div><button>Continue</button>'
    const outer = element('#autocomplete').attachShadow({ mode: 'open' })
    outer.innerHTML = '<div id="field"></div><div id="menu-spl-form-element_11" role="listbox"></div>'
    const inner = outer.getElementById('field')!.attachShadow({ mode: 'open' })
    inner.innerHTML = '<span id="label">Title</span><div class="c-spl-input-wrapper"><input id="spl-form-element_11" class="c-spl-input" type="text" '
      + 'aria-autocomplete="both" aria-labelledby="label" aria-invalid="true" aria-controls="menu-spl-form-element_11"></div>'
    const app = await withTab({}, 'https://careers.example.com/apply')
    const title = inner.getElementById('spl-form-element_11') as HTMLInputElement
    const menu = outer.getElementById('menu-spl-form-element_11')!
    app.session.setAxResolver({ resolve: async () => app.page.elementHandle(title) })
    /** List these entries (a custom one has the value SmartRecruiters gives the entry that offers the typed text) once text is typed. */
    const list = (entries: readonly (readonly [string, boolean])[]): void => {
      menu.replaceChildren(...entries.map(([label, custom]) => {
        const entry = document.createElement('spl-select-option')
        entry.setAttribute('value', custom ? '#spl-custom-option' : label)
        entry.textContent = label
        vi.spyOn(entry, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ width: 300, height: 37 }))
        return entry
      }))
    }
    // A title typed and not chosen is dropped when the field loses focus; a chosen one stays.
    let chosen = ''
    vi.spyOn(app.page.page.keyboard, 'press').mockImplementation(async (key) => {
      if (key !== 'Tab') return
      if (title.value !== chosen) { title.value = ''; title.setAttribute('aria-invalid', 'true') }
      title.blur()
    })
    const original = app.page.clickWith.bind(app.page)
    vi.spyOn(app.page, 'clickWith').mockImplementation(async (record) => {
      await original(record)
      const entry = app.page.clicked.at(-1)
      if (entry?.localName === 'spl-select-option') { chosen = entry.textContent; title.value = chosen; title.setAttribute('aria-invalid', 'false') }
    })
    return { ...app, title, menu, list, refuse: () => { chosen = '' } }
  }

  it('chooses the entry that offers the typed title, which is what keeps it past the field losing focus', async () => {
    const { session, page, title, list } = await withAutocomplete()
    vi.spyOn(page.page.keyboard, 'type').mockImplementation(async (text) => {
      title.value = text
      list([[text, true], ['Software Engineering Supervisor', false]])
    })
    const result = await session.fill({ axId: 'ax1' }, 'Software Engineer Intern')
    expect(result.selected).toBe('Software Engineer Intern')
    expect(title.value).toBe('Software Engineer Intern')
    expect(page.clicked.at(-1)?.getAttribute('value')).toBe('#spl-custom-option')
    expect(LOG.info).toHaveBeenCalledWith('headless-browser: %s experience title committed via %s', 'ax1', 'suggestion')
    await session.close()
  })

  it('chooses the site\'s own entry of that title over the entry that offers the typed one', async () => {
    const { session, page, title, list } = await withAutocomplete()
    vi.spyOn(page.page.keyboard, 'type').mockImplementation(async (text) => {
      title.value = text
      list([[text, true], ['Software Engineer', false]])
    })
    await session.fill({ axId: 'ax1' }, 'Software Engineer')
    expect(page.clicked.at(-1)?.getAttribute('value')).toBe('Software Engineer')
    await session.close()
  })

  it('types the résumé title when the site lists no entry for the typed one, and chooses the site\'s entry for it', async () => {
    const { session, page, title, list } = await withAutocomplete()
    vi.spyOn(page.page.keyboard, 'type').mockImplementation(async (text) => {
      title.value = text
      list([['Software Engineering Supervisor', false], ['Engineer Intern', false]])
    })
    const result = await session.fill({ axId: 'ax1' }, 'Application Engineer Intern', 't1', { resumeTitle: 'Engineer Intern' })
    expect(result.selected).toBe('Engineer Intern')
    expect(title.value).toBe('Engineer Intern')
    expect(LOG.info).toHaveBeenCalledWith('headless-browser: %s experience title committed via %s', 'ax1', 'résumé option')
    await session.close()
  })

  it('does not report a title when no entry reads like it and none reads like the résumé title either', async () => {
    const { session, page, title, list } = await withAutocomplete()
    vi.spyOn(page.page.keyboard, 'type').mockImplementation(async (text) => {
      title.value = text
      list([['Software Engineering Supervisor', false]])
    })
    await expect(session.fill({ axId: 'ax1' }, 'Application Engineer Intern')).rejects.toThrow(/did not retain the experience title/u)
    await session.close()
  })

  it('does not report an entry the field rejects after it was clicked', async () => {
    const { session, page, title, list } = await withAutocomplete()
    vi.spyOn(page.page.keyboard, 'type').mockImplementation(async (text) => {
      title.value = text
      list([[text, true]])
    })
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => {
      if (key === 'Tab') { title.value = ''; title.blur() }
    })
    await expect(session.fill({ axId: 'ax1' }, 'Software Engineer Intern')).rejects.toThrow(/did not retain the chosen experience title/u)
    await session.close()
  })

  it('stops when the suggestions change between reading them and choosing one', async () => {
    const { session, page, title, list, menu } = await withAutocomplete()
    vi.spyOn(page.page.keyboard, 'type').mockImplementation(async (text) => {
      title.value = text
      list([[text, true]])
      const entry = menu.firstElementChild!
      const getAttribute = entry.getAttribute.bind(entry)
      vi.spyOn(entry, 'getAttribute').mockImplementation((name) => {
        const value = getAttribute(name)
        // The page re-renders its list once the model has read it.
        entry.textContent = 'Something else'
        return value
      })
    })
    await expect(session.fill({ axId: 'ax1' }, 'Software Engineer Intern')).rejects.toThrow(/the title suggestions changed while choosing/u)
    expect(page.clicked.some(node => node.localName === 'spl-select-option')).toBe(false)
    await session.close()
  })

  it('stops when the title field stops being editable before the résumé title is typed', async () => {
    const { session, page, title } = await withTitle()
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => {
      if (key === 'Tab') { title.value = ''; title.readOnly = true; title.blur() }
    })
    await expect(session.fill({ selector: '#spl-form-element_11' }, 'Application Engineer Intern', 't1', { resumeTitle: 'Engineer Intern' }))
      .rejects.toThrow(/#spl-form-element_11 is no longer an editable experience title/u)
    await session.close()
  })

  it.each(['ControlOrMeta+A', 'Backspace'])('stops typing the title when the field loses focus at %s', async (blurAt) => {
    const { session, page, title } = await withTitle()
    const type = vi.spyOn(page.page.keyboard, 'type')
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => { if (key === blurAt) title.blur() })
    await expect(session.fill({ selector: '#spl-form-element_11' }, 'Engineer Intern')).rejects.toThrow(/lost focus before typing the experience title/u)
    expect(type).not.toHaveBeenCalled()
    await session.close()
  })

  it('refuses to write the title through native events once the field lost focus', async () => {
    const { session, page, title } = await withTitle()
    let focusable = true
    vi.spyOn(title, 'focus').mockImplementation(() => { if (focusable) HTMLElement.prototype.focus.call(title) })
    vi.spyOn(page.page.keyboard, 'type').mockImplementation(async (text) => {
      title.value = text
      if (text === 'Engineer Intern') { focusable = false; title.blur() }
    })
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => { if (key === 'Tab') { title.value = ''; title.blur() } })
    await expect(session.fill({ selector: '#spl-form-element_11' }, 'Application Engineer Intern', 't1', { resumeTitle: 'Engineer Intern' }))
      .rejects.toThrow(/no longer focused and editable/u)
    await session.close()
  })

  it('refuses to write the title when the page replaced the native value setter', async () => {
    const { session, page, title } = await withTitle()
    vi.spyOn(page.page.keyboard, 'type').mockImplementation(async (text) => {
      title.value = text
      if (text === 'Engineer Intern') stub(HTMLInputElement.prototype, 'value', 'replaced')
    })
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => { if (key === 'Tab') { title.value = ''; title.blur() } })
    await expect(session.fill({ selector: '#spl-form-element_11' }, 'Application Engineer Intern', 't1', { resumeTitle: 'Engineer Intern' }))
      .rejects.toThrow(/no native text input setter/u)
    await session.close()
  })

  it('types a title found by accessibility id and verifies it', async () => {
    const { session, page, title } = await withTitle()
    session.setAxResolver({ resolve: async () => page.elementHandle(title) })
    vi.spyOn(page.page.keyboard, 'type').mockImplementation(async (text) => { title.value = text })
    vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => { if (key === 'Tab') { title.setAttribute('aria-invalid', 'false'); title.blur() } })
    await session.fill({ axId: 'ax1' }, 'Engineer Intern')
    expect(title.value).toBe('Engineer Intern')
    await session.close()
  })

  it('recognises an experience title field by its aria-labelledby label, in the page or in a shadow root', async () => {
    document.body.innerHTML = '<span id="title-label">Experience title *</span><div class="c-spl-input-wrapper">'
      + '<input id="spl-form-element_21" class="c-spl-input" type="text" aria-autocomplete="both" aria-labelledby="missing title-label"></div>'
    const host = document.createElement('div')
    document.body.append(host)
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<span id="inner-label">Title</span><div class="c-spl-input-wrapper">'
      + '<input id="spl-form-element_22" class="c-spl-input" type="text" aria-autocomplete="both" aria-labelledby="inner-label"></div>'
    const { session, page } = await withTab({}, 'https://careers.example.com/apply')
    for (const field of [element('#spl-form-element_21'), shadow.getElementById('spl-form-element_22')!]) {
      session.setAxResolver({ resolve: async () => page.elementHandle(field) })
      vi.spyOn(page.page.keyboard, 'type').mockImplementation(async (text) => { (field as HTMLInputElement).value = text })
      vi.spyOn(page.page.keyboard, 'press').mockImplementation(async (key) => { if (key === 'Tab') (field as HTMLInputElement).blur() })
      await session.fill({ axId: 'ax1' }, 'Engineer Intern')
      expect(LOG.info).toHaveBeenLastCalledWith('headless-browser: %s experience title committed via %s', 'ax1', 'tab')
    }
    await session.close()
  })
})

describe('saved credentials', () => {
  it('writes a saved password only into a password input, and nothing on a page without a host', async () => {
    document.body.innerHTML = '<input id="user" aria-label="Username"><input id="pass" type="password" aria-label="Password">'
    const { session, page } = await withTab({}, 'https://accounts.example.com/login')
    const refused = await session.fillSecret({ selector: '#user' }, 'hunter2', 'password', 'accounts.example.com').catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(SecretFieldError)
    expect(String(refused)).toContain('#user is not a password input')
    expect(await session.fillSecret({ selector: '#pass' }, 'hunter2', 'password', 'accounts.example.com')).toMatchObject({ url: 'https://accounts.example.com/login' })
    expect(page.filled.get(element('#pass'))).toBe('hunter2')
    expect(page.filled.has(element('#user'))).toBe(false)
    page.address = 'not a url'
    await expect(session.fillSecret({ selector: '#user' }, 'ada', 'username', 'accounts.example.com'))
      .rejects.toThrow('the field is on , not accounts.example.com')
    expect(page.filled.has(element('#user'))).toBe(false)
    await session.close()
  })
})

describe('attaching files', () => {
  it('refuses an attach that names neither a file input nor a trigger', async () => {
    const { session } = await withTab()
    await expect(session.attachFiles({}, ['/tmp/a.pdf'])).rejects.toThrow('give a file input selector or a trigger')
    await session.close()
  })

  it('says how many elements a selector matched when none of them is a file input', async () => {
    document.body.innerHTML = '<div class="upload">Upload</div>'
    const { session } = await withTab()
    await expect(session.attachFiles({ selector: '.upload' }, ['/tmp/a.pdf'])).rejects.toThrow(/\.upload matches no input\[type=file\] \(1 element\(s\) matched\)/u)
    await expect(session.attachFiles({ selector: '#none' }, ['/tmp/a.pdf'])).rejects.toThrow(/#none matches no input\[type=file\] \(0 element\(s\) matched\)/u)
    await session.close()
  })

  it('describes each file input by its name, id, filter and label when the index is out of range, and as unnamed when it has none', async () => {
    document.body.innerHTML = '<label for="cv">Resume</label><input type="file" id="cv" name="resume" accept=".pdf">'
      + '<label>Cover letter <input type="file" name="cover"></label><input type="file" aria-label="Transcript"><input type="file">'
    const { session } = await withTab()
    await expect(session.attachFiles({ selector: 'input[type=file]', index: 9 }, ['/tmp/a.pdf']))
      .rejects.toThrow('(0: name=resume id=cv accept=.pdf Resume; 1: name=cover Cover letter; 2: Transcript; 3: unnamed)')
    await session.close()
  })

  it('still names the inputs when one cannot be described', async () => {
    document.body.innerHTML = '<input type="file"><input type="file">'
    const { session } = await withTab()
    stub(Element.prototype, 'closest', () => { throw new Error('the element is gone') })
    await expect(session.attachFiles({ selector: 'input[type=file]', index: 9 }, ['/tmp/a.pdf']))
      .rejects.toThrow('(0: unnamed; 1: unnamed)')
    await session.close()
  })

  it('refuses an index past the file inputs and several files for a single input, and attaches several to a multiple input', async () => {
    document.body.innerHTML = '<input type="file" id="one"><input type="file" id="many" multiple>'
    const { session, page } = await withTab()
    const files = ['/tmp/a.pdf', '/tmp/b.pdf']
    await expect(session.attachFiles({ selector: 'input[type=file]', index: 5 }, files)).rejects.toThrow('input[type=file] matches 2 file input(s), so index runs from 0 to 1 (0: id=one; 1: id=many); index 5 is out of range.')
    await expect(session.attachFiles({ selector: 'input[type=file]' }, files)).rejects.toThrow('input[type=file] takes one file; attach the files one call each')
    expect(await session.attachFiles({ selector: 'input[type=file]', index: 1 }, files)).toMatchObject({ ref: 'input[type=file]', inputs: 2 })
    expect(page.attached.get(element('#many'))).toEqual(files)
    expect(page.attached.has(element('#one'))).toBe(false)
    await session.close()
  })

  it('refuses several files for a chooser that takes one, and hands them to one that takes several', async () => {
    document.body.innerHTML = '<button id="pick">Choose a file</button>'
    const { session, page } = await withTab()
    const files = ['/tmp/a.pdf', '/tmp/b.pdf']
    page.chooser = { multiple: false }
    await expect(session.attachFiles({ trigger: { selector: '#pick' } }, files)).rejects.toThrow('#pick opens a chooser that takes one file; attach the files one call each')
    const several: FakeChooser = { multiple: true }
    page.chooser = several
    expect(await session.attachFiles({ trigger: { selector: '#pick' } }, files)).toMatchObject({ ref: '#pick', target: { name: 'Choose a file' } })
    expect(several.files).toEqual(files)
    await session.close()
  })

  it('attaches to the transparent file input over an upload button, one file unless it takes several', async () => {
    document.body.innerHTML = '<button id="device">Upload from Device</button><input type="file" id="behind"><button id="other">Choose</button>'
    const { session, page } = await withTab()
    page.fileCovers.set(element('#device'), element('#behind'))
    const files = ['/tmp/a.pdf', '/tmp/b.pdf']
    await expect(session.attachFiles({ trigger: { selector: '#device' } }, files))
      .rejects.toThrow('#device is covered by a file input that takes one file; attach the files one call each')
    expect(await session.attachFiles({ trigger: { selector: '#device' } }, files.slice(0, 1))).toMatchObject({ ref: '#device', inputs: 1 })
    expect(page.attached.get(element('#behind'))).toEqual(['/tmp/a.pdf'])
    element('#behind').setAttribute('multiple', '')
    expect(await session.attachFiles({ trigger: { selector: '#device' } }, files)).toMatchObject({ inputs: 1 })
    // Two matching triggers go through the click guard's choice, even when one sits under a file input.
    page.chooser = { multiple: true }
    expect(await session.attachFiles({ trigger: { selector: 'button' } }, files)).toMatchObject({ ref: 'button', target: { name: 'Upload from Device' } })
    await session.close()
  })
  it('attaches through a trigger that opens no chooser to the one file input its click added, as SuccessFactors does', async () => {
    document.body.innerHTML = '<button id="resume">Upload a Resume</button><button id="letter">Attach a Cover Letter</button><input type="file" id="before">'
    const { session, page } = await withTab()
    const clicked = page.clicked.push.bind(page.clicked)
    vi.spyOn(page.clicked, 'push').mockImplementation((...nodes: Element[]) => {
      // Each click draws the source dialog afresh, with a new file input.
      if (nodes[0] === element('#resume')) { document.querySelector('#added')?.remove(); document.body.insertAdjacentHTML('beforeend', '<input type="file" id="added">') }
      return clicked(...nodes)
    })
    const files = ['/tmp/a.pdf', '/tmp/b.pdf']
    await expect(session.attachFiles({ trigger: { selector: '#resume' } }, files))
      .rejects.toThrow('#resume opens a file input that takes one file; attach the files one call each')
    expect(await session.attachFiles({ trigger: { selector: '#resume' } }, files.slice(0, 1))).toMatchObject({ ref: '#resume', inputs: 1, target: { name: 'Upload a Resume' } })
    expect(page.attached.get(element('#added'))).toEqual(['/tmp/a.pdf'])
    expect(page.attached.has(element('#before'))).toBe(false)
    expect(element('#before').hasAttribute('data-dsh-file-before')).toBe(false)
    await expect(session.attachFiles({ trigger: { selector: '#letter' } }, files.slice(0, 1)))
      .rejects.toThrow('#letter opened no file chooser and added no single file input; read the page for the control that takes the file')
    await session.close()
  })
})

describe('an upload trigger inside an embedded page', () => {
  const FRAME = { width: 600, height: 400 }
  /** Draw a file input into an embedded page's document whenever a click lands in it. */
  function addInputOnClick(page: FakePage, spec: FakeFrameSpec): void {
    const doc = page.frameDocs.get(spec)
    if (doc === undefined) throw new Error('the frame was not read yet')
    const clicked = page.clicked.push.bind(page.clicked)
    vi.spyOn(page.clicked, 'push').mockImplementation((...nodes: Element[]) => {
      if (nodes[0]?.id === 'up') doc.body.insertAdjacentHTML('beforeend', '<input type="file" id="added">')
      return clicked(...nodes)
    })
  }

  it('attaches to the file input the click added in that embedded page, as an iCIMS form frame draws it', async () => {
    document.body.innerHTML = '<input type="file" id="main-input"><p>Careers page</p>'
    const { session, page } = await withTab({}, 'https://careers.example.com/job')
    const spec: FakeFrameSpec = { url: 'https://icims.example/apply', box: FRAME, body: '<button id="up">Upload a Resume</button><input type="file" id="before">' }
    page.frames.push(spec)
    await session.read({ selector: '#up' })
    addInputOnClick(page, spec)
    const files = ['/tmp/a.pdf']
    expect(await session.attachFiles({ trigger: { selector: '#up' } }, files)).toMatchObject({ ref: '#up', inputs: 1 })
    const doc = page.frameDocs.get(spec)
    expect(page.attached.get(doc?.querySelector('#added') as Element)).toEqual(files)
    expect(page.attached.size).toBe(1)
    expect(doc?.querySelector('#before')?.hasAttribute('data-dsh-file-before')).toBe(false)
    expect(element('#main-input').hasAttribute('data-dsh-file-before')).toBe(false)
    await session.close()
  })

  it('names a wait that failed for another reason than running out, and clears the marks when the wait fails', async () => {
    document.body.innerHTML = '<button id="up">Upload a Resume</button><input type="file" id="before">'
    const { session, page } = await withTab()
    page.waitFailure = 'page.waitForEvent: the browser went away'
    await expect(session.attachFiles({ trigger: { selector: '#up' } }, ['/tmp/a.pdf'])).rejects.toThrow('the browser went away')
    expect(element('#before').hasAttribute('data-dsh-file-before')).toBe(false)
    await session.close()
  })

  it('reports the failure that ended the attach even when clearing the marks fails too', async () => {
    document.body.innerHTML = '<button id="up">Upload a Resume</button>'
    const { session, page } = await withTab()
    const clicked = page.clicked.push.bind(page.clicked)
    vi.spyOn(page.clicked, 'push').mockImplementation((...nodes: Element[]) => {
      vi.spyOn(page.page, 'locator').mockImplementation(() => { throw new Error('page.locator: boom') })
      return clicked(...nodes)
    })
    await expect(session.attachFiles({ trigger: { selector: '#up' } }, ['/tmp/a.pdf'])).rejects.toThrow('page.locator: boom')
    await session.close()
  })
})

describe('keepalive pages', () => {
  it('keeps the agent\'s tab where it was even when bringing it back fails, and reads the page text', async () => {
    const { session, page } = await withTab({}, 'https://mail.example.com/')
    page.failFront = true
    const before = session.tabsState()
    const kept = await session.keepalivePage()
    expect(session.tabsState()).toEqual(before)
    stub(document.body, 'innerText', 'Inbox (3)')
    expect(await kept.text()).toBe('Inbox (3)')
    removeBody()
    expect(await kept.text()).toBe('')
    await kept.close()
    await session.close()
  })

  it('evaluates source text in the offscreen page and returns its value', async () => {
    const { session, contexts } = await withTab({}, 'https://mail.example.com/')
    const kept = await session.keepalivePage()
    const fake = contexts[0]?.created.at(-1)
    if (fake === undefined) throw new Error('no offscreen page was created')
    const evaluate = vi.fn(async () => ({ rows: 2 }))
    stub(fake.page, 'evaluate', evaluate as never)
    expect(await kept.evaluate('(area => ({ rows: 2 }))("grades")')).toEqual({ rows: 2 })
    expect(evaluate).toHaveBeenCalledWith('(area => ({ rows: 2 }))("grades")')
    await kept.close()
    await session.close()
  })
})

describe('reading embedded pages', () => {
  const box = { width: 400, height: 300 }

  it('asks the embedded form first for a field named by its words, and misses only when no document has it', async () => {
    document.body.innerHTML = '<label>Email <input id="news"></label>'
    const { session, page } = await withTab({}, 'https://careers.example.com/job')
    page.frames.push({ url: 'https://job-boards.greenhouse.io/embed/job_app', box, body: '<label>Email <input id="form-email"></label>' })
    expect(await session.fieldUrl({ selector: 'field=Email' })).toBe('https://job-boards.greenhouse.io/embed/job_app')
    expect(await session.fieldUrl({ selector: 'input' })).toBe('https://careers.example.com/job')
    await expect(session.fieldUrl({ selector: 'field=Nowhere' })).rejects.toBeInstanceOf(SelectorMissError)
    await session.close()
  })

  it('finds a selector in the first embedded page that has it, past frames it cannot measure or read', async () => {
    document.body.innerHTML = '<p>Outer page</p>'
    const { session, page } = await withTab({}, 'https://jobs.example.com/apply')
    page.frames.push(
      { url: 'about:blank', box, body: '<p id="q">blank</p>' },
      { url: 'https://a.example/hidden', box: null, body: '<p id="q">hidden</p>' },
      { url: 'https://b.example/gone', box: 'detached', body: '<p id="q">gone</p>' },
      { url: 'https://c.example/detaching', box, body: '<p id="q">detaching</p>', faults: { countFails: true } },
      { url: 'https://d.example/form', box, body: '<label id="q">Why this role?</label>' },
      { url: 'https://e.example/no-body', box },
      { url: 'https://f.example/blank', box, body: '   ' },
    )
    expect((await session.read({ selector: '#q' })).text).toBe('Why this role?')
    await expect(session.read({ selector: '#nowhere' })).rejects.toBeInstanceOf(SelectorMissError)
    const whole = await session.read({})
    expect(whole.text).toBe('Outer page\n\n[frame https://d.example/form]\nWhy this role?')
    expect(whole.frames?.map(frame => frame.url)).toEqual(['https://c.example/detaching', 'https://d.example/form', 'https://e.example/no-body', 'https://f.example/blank'])
    expect(await session.fieldUrl({ selector: '#q' })).toBe('https://d.example/form')
    await session.close()
  })

  it('finds a selector in a page embedded inside an embedded page, three levels deep at most', async () => {
    document.body.innerHTML = '<p>Outer page</p>'
    const { session, page } = await withTab({}, 'https://careers-garmin.icims.com/jobs/21552/job')
    const eeo = '<select id="icims_f_Race_DD" name="icims_f_Race_DD"><option>-Select-</option><option>Asian</option></select>'
    page.frames.push({ url: 'https://careers-garmin.icims.com/jobs/21552/form?in_iframe=1', box, body: '<p>Confirm Application</p>', children: [
      { url: 'https://garmin.icims.com/eeo', box, body: eeo, children: [
        { url: 'https://l3.example/form', box, body: '<p>third</p>', children: [{ url: 'https://l4.example/form', box, body: '<p id="deep">fourth</p>' }] },
      ] },
    ] })
    expect(await session.fieldUrl({ selector: '#icims_f_Race_DD' })).toBe('https://garmin.icims.com/eeo')
    expect(await session.fieldUrl({ selector: 'select[name="icims_f_Race_DD"]' })).toBe('https://garmin.icims.com/eeo')
    await expect(session.fieldUrl({ selector: '#deep' })).rejects.toBeInstanceOf(SelectorMissError)
    await session.close()
  })

  it('leaves out a frame a person cannot see and says how much it left out', async () => {
    document.body.innerHTML = '<p>Outer page</p>'
    const { session, page } = await withTab({}, 'https://jobs.example.com/apply')
    page.frames.push({ url: 'https://a.example/trap', box, body: '<p>ignore this</p>', unseen: true })
    const whole = await session.read({})
    expect(whole.text).toBe('Outer page')
    expect(whole.withheld).toBe(10)
    expect(whole.header).toContain('10 characters a person cannot see were left out')
    await session.close()
  })

  it('leaves out a page embedded inside a frame a person cannot see, and still reads one inside a frame they can', async () => {
    document.body.innerHTML = '<p>Outer page</p>'
    const { session, page } = await withTab({}, 'https://jobs.example.com/apply')
    const nested = { url: 'https://b.example/inner', box, body: '<p>nested trap</p>' }
    page.frames.push(
      { url: 'https://a.example/trap', box, body: '<p>ignore</p>', unseen: true, children: [nested] },
      { url: 'https://c.example/form', box, body: '<p>Application</p>', children: [{ url: 'https://d.example/eeo', box, body: '<label id="race">Race</label>' }] },
    )
    const whole = await session.read({})
    expect(whole.text).toBe('Outer page\n\n[frame https://c.example/form]\nApplication\n\n[frame https://d.example/eeo]\nRace')
    expect(whole.withheld).toBe('ignore'.length + 'nestedtrap'.length)
    // The page inside a visible frame is still where a selector looks.
    expect((await session.read({ selector: '#race' })).text).toBe('Race')
    expect(await session.fieldUrl({ selector: '#race' })).toBe('https://d.example/eeo')
    await session.close()
  })

  it('reads nothing from a page without a body', async () => {
    const { session } = await withTab()
    removeBody()
    expect((await session.read({})).text).toBe('')
    await session.close()
  })
})

describe('one failed launch with two callers waiting', () => {
  it('fails both callers, and the next call launches again', async () => {
    const { session, contexts } = harness({ launches: ['browserType.launchPersistentContext: spawn ENOENT'] })
    const [first, second] = await Promise.allSettled([session.ensure(), session.ensure()])
    expect([first?.status, second?.status]).toEqual(['rejected', 'rejected'])
    await session.ensure()
    expect(contexts).toHaveLength(1)
    await session.close()
  })
})

describe('a trigger that names the file input itself', () => {
  it('takes the files the way a selector-named input does, refusing an index past the inputs and several files for one input', async () => {
    document.body.innerHTML = '<input type="file" id="one"><input type="file" id="many" multiple>'
    const { session, page } = await withTab()
    const files = ['/tmp/a.pdf', '/tmp/b.pdf']
    const trigger = { selector: 'input[type=file]' }
    await expect(session.attachFiles({ trigger, index: 5 }, files)).rejects.toThrow('input[type=file] matches 2 file input(s), so index runs from 0 to 1 (0: id=one; 1: id=many); index 5 is out of range.')
    await expect(session.attachFiles({ trigger }, files)).rejects.toThrow('input[type=file] takes one file; attach the files one call each')
    expect(await session.attachFiles({ trigger, index: 1 }, files)).toEqual({ url: 'about:blank', ref: 'input[type=file]', inputs: 2, index: 1 })
    expect(page.attached.get(element('#many'))).toEqual(files)
    await session.close()
  })
})

describe('typing a code into a row of one-character boxes', () => {
  const ROW = `<div id="row">${Array.from({ length: 4 }, (_, index) => `<input id="c${String(index)}" maxlength="1">`).join('')}</div>`
  /** Make the fake keyboard write into the focused box, as a real one does. */
  const typing = (page: { typed: string[] }): void => {
    page.typed.push = (...texts: string[]): number => {
      for (const text of texts) (document.activeElement as HTMLInputElement).value = text
      return Array.prototype.push.apply(page.typed, texts)
    }
  }

  it('types one keystroke per box and reads the boxes back', async () => {
    document.body.innerHTML = ROW
    const { session, page } = await withTab()
    typing(page)
    await session.fill({ selector: '#c0' }, 'A1b2', 't1')
    expect([...page.typed]).toEqual(['A', '1', 'b', '2'])
    expect(Array.from(document.querySelectorAll('#row input'), box => (box as HTMLInputElement).value).join('')).toBe('A1b2')
    expect(page.filled.size).toBe(0)
    await session.close()
  })

  it('takes a row of boxes that set no maxlength but name their digit, as Oracle Recruiting draws its verification code', async () => {
    document.body.innerHTML = `<div id="pins">${Array.from({ length: 6 }, (_, index) => `<div><input id="pin-code-${String(index + 1)}" type="text" aria-label="Enter verification code digit ${String(index + 1)} of six."></div>`).join('')}</div>`
    const { session, page } = await withTab()
    typing(page)
    await session.fill({ selector: '#pin-code-1' }, '714616', 't1')
    expect([...page.typed]).toEqual(['7', '1', '4', '6', '1', '6'])
    expect(Array.from(document.querySelectorAll('#pins input'), box => (box as HTMLInputElement).value).join('')).toBe('714616')
    expect(page.filled.size).toBe(0)
    await session.close()
  })

  it('takes a row of boxes labelled by character, as Workday draws its one-time code', async () => {
    document.body.innerHTML = `<div id="otp">${Array.from({ length: 6 }, (_, index) => `<div><input type="text" aria-label="Please enter OTP character ${String(index + 1)}"></div>`).join('')}</div>`
    const { session, page } = await withTab()
    typing(page)
    await session.fill({ selector: 'input[aria-label="Please enter OTP character 1"]' }, '204871', 't1')
    expect([...page.typed]).toEqual(['2', '0', '4', '8', '7', '1'])
    expect(Array.from(document.querySelectorAll('#otp input'), box => (box as HTMLInputElement).value).join('')).toBe('204871')
    await session.close()
  })

  it('refuses a code longer than the boxes, and reports boxes that read back otherwise', async () => {
    document.body.innerHTML = ROW
    const { session, page } = await withTab()
    await expect(session.fill({ selector: '#c0' }, 'A1b2C', 't1')).rejects.toThrow('#c0 is the first of 4 one-character boxes and the text has 5 characters')
    expect(page.typed).toEqual([])
    await expect(session.fill({ selector: '#c1' }, 'xyz', 't1')).rejects.toThrow('#c1: typed 3 characters one per box, but the boxes read back ""')
    await session.close()
  })

  it('writes a lone box and a row that holds another field as before', async () => {
    document.body.innerHTML = `${ROW}<div><input id="lone" maxlength="1"></div><div><input id="mixed" maxlength="1"><input id="wide"></div>`
    const { session, page } = await withTab()
    await session.fill({ selector: '#lone' }, 'AB', 't1')
    await session.fill({ selector: '#mixed' }, 'AB', 't1')
    expect(page.typed).toEqual(['B', 'B'])
    await session.close()
  })

  it('types one character into any box of a row, the last one too, as a keystroke with no Backspace first', async () => {
    document.body.innerHTML = ROW
    const { session, page } = await withTab()
    typing(page)
    await session.fill({ selector: '#c0' }, 'A', 't1')
    await session.fill({ selector: '#c3' }, '2', 't1')
    expect([...page.typed]).toEqual(['A', '2'])
    expect(page.pressed).toEqual([])
    expect(Array.from(document.querySelectorAll('#row input'), box => (box as HTMLInputElement).value).join('')).toBe('A2')
    expect(page.filled.size).toBe(0)
    await session.close()
  })
})

describe('choosing the file input by what it accepts', () => {
  it('passes over an input whose accept refuses the file, refuses an index that does, and admits types and unknown files', async () => {
    document.body.innerHTML = '<input type="file" id="avatar" accept=".png, image/*"><input type="file" id="resume" accept=".doc,application/pdf">'
      + '<input type="file" id="any">'
    const { session, page } = await withTab()
    const files = ['/tmp/Resume.pdf']
    expect(await session.attachFiles({ selector: 'input[type=file]' }, files)).toEqual({ url: 'about:blank', ref: 'input[type=file]', inputs: 3, index: 1 })
    expect(page.attached.get(element('#resume'))).toEqual(files)
    await expect(session.attachFiles({ selector: 'input[type=file]', index: 0 }, files))
      .rejects.toThrow('input[type=file] index 0 does not accept Resume.pdf (0: id=avatar accept=.png, image/*; 1: id=resume accept=.doc,application/pdf; 2: id=any)')
    await expect(session.attachFiles({ selector: '#avatar' }, ['/tmp/notes.txt'])).rejects.toThrow('#avatar: none of its 1 file input(s) accepts notes.txt')
    expect(await session.attachFiles({ selector: '#avatar' }, ['/tmp/photo.jpg'])).toMatchObject({ inputs: 1 })
    expect(await session.attachFiles({ selector: '#resume' }, ['/tmp/scan.xyz'])).toMatchObject({ inputs: 1 })
    expect(await session.attachFiles({ selector: '#resume' }, ['/tmp/README'])).toMatchObject({ inputs: 1 })
    const payload = { name: 'Letter.docx', mimeType: 'application/msword', buffer: Buffer.from('x') }
    expect(await session.attachFiles({ trigger: { selector: 'input[type=file]' } }, [payload])).toMatchObject({ inputs: 3, index: 2 })
    await session.close()
  })
})

describe('a selector that matches late', () => {
  it('reads and acts on an element that attaches within the settle wait', async () => {
    document.body.innerHTML = '<p>Loading</p>'
    const { session, page } = await withTab()
    page.lateMarkup = '<p id="late">Continue to step 2</p>'
    expect((await session.read({ selector: '#late' })).text).toBe('Continue to step 2')
    document.body.innerHTML = '<p>Loading</p>'
    page.lateMarkup = '<button id="next">Next</button>'
    await session.click({ selector: '#next' })
    expect(page.clicked).toEqual([element('#next')])
    expect(LOG.info).toHaveBeenCalledWith('headless-browser: %s appeared on %s within the settle wait', '#next', expect.any(String) as string)
    await session.close()
  })

  it('reports a miss for an element that attached within the wait and was gone before the action', async () => {
    document.body.innerHTML = '<p>Loading</p>'
    const { session, page } = await withTab()
    page.lateMarkup = '<button id="next">Next</button>'
    page.lateDetaches = true
    await expect(session.click({ selector: '#next' })).rejects.toBeInstanceOf(SelectorMissError)
    expect(page.clicked).toEqual([])
    await session.close()
  })

  it('keeps the plain advice when looking for what a miss meant fails', async () => {
    document.body.innerHTML = '<p>Loading</p>'
    const { session } = await withTab()
    stub(document.body, 'querySelectorAll', () => { throw new Error('the page navigated') })
    await expect(session.click({ selector: 'button[aria-label="Apply"]' })).rejects.toThrow(DEFAULT_MISS_ADVICE)
    expect(LOG.debug).toHaveBeenCalledWith('headless-browser: looking for what %s meant failed: %s', 'button[aria-label="Apply"]', 'the page navigated')
    await session.close()
  })
})

describe('resuming a tab', () => {
  /** A main-frame request the page reports, as Playwright's `request` event carries it. */
  function navigation(page: FakePage, method: string, frame: () => Frame = () => page.page.mainFrame()) {
    return { isNavigationRequest: () => true, frame, method: () => method, url: () => 'https://jobs.example.com/apply', resourceType: () => 'document' }
  }

  it('reloads a Chromium error page only after a GET navigation of the main frame', async () => {
    const { session, page } = await withTab({}, 'https://jobs.example.com/apply')
    page.fire('request', { isNavigationRequest: () => false, method: () => 'GET', url: () => 'https://jobs.example.com/app.js', resourceType: () => 'script' })
    page.fire('request', navigation(page, 'GET', () => { throw new Error('the request has no frame yet') }))
    page.address = 'chrome-error://chromewebdata/'
    expect(await session.resumeTab({ tab: 't1' })).toMatchObject({ tab: 't1', hasForm: false })
    expect(page.reloads).toBe(0)
    page.fire('request', navigation(page, 'GET'))
    page.address = 'https://jobs.example.com/apply'
    page.documentURI = 'chrome-error://chromewebdata/'
    expect(await session.resumeTab({ tab: 't1' })).toMatchObject({ hasForm: false })
    expect(page.reloads).toBe(1)
    await session.close()
  })

  it('counts a frame that detached while it was read as holding no form, and reports a frame that failed while attached', async () => {
    document.body.innerHTML = '<input id="email">'
    const { session, page } = await withTab({}, 'https://jobs.example.com/apply')
    page.countFailure = 'detached'
    expect(await session.resumeTab({ tab: 't1' })).toMatchObject({ hasForm: false })
    page.countFailure = 'attached'
    await expect(session.resumeTab({ tab: 't1' })).rejects.toThrow('frame.locator: Frame was detached')
    page.countFailure = undefined
    expect(await session.resumeTab({ tab: 't1' })).toMatchObject({ hasForm: true })
    await session.close()
  })
})

/** Run one call as a job-apply Session, under the guard the job-apply scope gives it unless another is named. */
async function asJob<T>(session: HeadlessBrowserSession, run: () => Promise<T>, worker = 'w', guard = new ActionGuard({ sensitivePolicy: 'job-apply' })): Promise<T> {
  return await session.runJob(worker, guard, run)
}

/** A session with one job-apply tab open on a careers page, and that tab's fake page. */
async function withJobTab(url = 'https://jobs.example.com/apply', options: HarnessOptions = {}) {
  const state = harness(options)
  const opened = await asJob(state.session, async () => await state.session.open(url, true))
  const [context] = state.contexts
  const page = context?.created.at(-1)
  if (context === undefined || page === undefined) throw new Error('the session opened no job tab')
  return Object.assign(state, { context, page, tab: opened.tab })
}

describe('job-apply calls over the fake page', () => {
  it('names no current host or links before the browser has a tab', async () => {
    const { session } = harness()
    expect(await session.currentJobHost('w')).toBeNull()
    expect(await session.currentJobLinkHosts('w')).toEqual([])
    expect(await session.currentJobFrameHosts('w')).toEqual([])
    await session.close()
  })

  it('names the http(s) hosts the current job page embeds, once each, for an ATS form inside an employer page', async () => {
    const { session, page } = await withJobTab('https://www.esri.com/careers/5070853007')
    page.frames.push(
      { url: 'https://job-boards.greenhouse.io/embed/job_app?for=esri', box: { width: 600, height: 900 }, body: '<input id="code">' },
      { url: 'about:blank', box: { width: 1, height: 1 }, body: '' },
      { url: 'https://Job-Boards.Greenhouse.io./embed/other', box: { width: 600, height: 900 }, body: '' },
    )
    expect(await session.currentJobFrameHosts('w')).toEqual(['job-boards.greenhouse.io'])
    expect(await session.currentJobFrameHosts('other')).toEqual([])
    await session.close()
  })

  it('names the hosts of pages embedded inside an embedded page, and of a frame with no box', async () => {
    const { session, page } = await withJobTab('https://www.esri.com/careers/5070853007')
    page.frames.push(
      { url: 'https://hidden.example/pixel', box: null, body: '' },
      { url: 'http://', box: null, body: '' },
      { url: 'https://careers.example.net/frame', box: { width: 600, height: 900 }, body: '', children: [
        { url: 'https://job-boards.greenhouse.io/embed/job_app', box: { width: 600, height: 900 }, body: '<input id="code">' },
      ] },
    )
    expect(await session.currentJobFrameHosts('w')).toEqual(['hidden.example', 'careers.example.net', 'job-boards.greenhouse.io'])
    await session.close()
  })

  it('reads the employer hosts a page links to, and none from a page whose read fails', async () => {
    document.body.innerHTML = '<a href="https://www.employer.example/about">About</a><a href="mailto:jobs@employer.example">Mail</a>'
    const { session, page } = await withJobTab()
    expect(await session.currentJobHost('w')).toBe('jobs.example.com')
    expect(await session.currentJobLinkHosts('w')).toEqual(['www.employer.example'])
    stub(page.page, 'evaluate', async () => { throw new Error('Execution context was destroyed') })
    expect(await session.currentJobLinkHosts('w')).toEqual([])
    await session.close()
  })

  it('reads no links from a page that does not answer in time', async () => {
    const { session, page } = await withJobTab()
    stub(page.page, 'evaluate', async () => await new Promise<never>(() => {}))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const reading = session.currentJobLinkHosts('w')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await reading).toEqual([])
    vi.useRealTimers()
    await session.close()
  })

  it('stops reading links once the request is cancelled, and names no host for a tab on a denied page', async () => {
    const { session, context } = await withJobTab()
    await asJob(session, async () => await session.open('https://jobs.example.com/posting', true))
    const controller = new AbortController()
    let reads = 0
    const read = async (): Promise<string[]> => { reads += 1; controller.abort(); return ['https://www.employer.example/'] }
    for (const fake of context.created) stub(fake.page, 'evaluate', read)
    expect(await session.currentJobLinkHosts('w', controller.signal)).toEqual(['www.employer.example'])
    expect(reads).toBe(1)
    for (const fake of context.created) fake.address = 'https://mail.google.com/mail/u/0'
    expect(await session.currentJobHost('w')).toBeNull()
    await session.close()
  })

  it('logs a refused subresource once per host, and closes the tab for a refused main-frame load', async () => {
    const { session, context, tab } = await withJobTab()
    const paused = context.paused.at(-1)
    const request = (requestId: string, url: string, resourceType = 'XHR') => ({ requestId, request: { url }, resourceType, frameId: 'main' })
    paused?.(request('r1', 'https://api.github.com/user'))
    paused?.(request('r2', 'https://api.github.com/repos'))
    await vi.waitFor(() => { expect(context.sent.filter(([method]) => method === 'Fetch.failRequest')).toHaveLength(2) })
    expect(LOG.warn.mock.calls.filter(([, message]) => message === 'navigation_refused: api.github.com')).toHaveLength(1)
    paused?.(request('r3', 'https://mail.google.com/mail', 'Document'))
    await vi.waitFor(() => { expect(session.tabsState().map(entry => entry.id)).not.toContain(tab) })
    expect(LOG.warn.mock.calls.filter(([, message]) => message === 'navigation_refused: mail.google.com')).toHaveLength(1)
    await session.close()
  })

  it('needs a tab id, a tab this Session may use, and a guarded page for every call', async () => {
    const { session, tab } = await withJobTab()
    await expect(asJob(session, async () => await session.read({}))).rejects.toThrow('the tab is not owned by this job-apply Session; name one of its tabs')
    const plain = await session.open('https://jobs.example.com/other', true)
    session.tabs().setOwner(plain.tab, 'job-apply:w')
    await expect(asJob(session, async () => await session.read({}, plain.tab))).rejects.toThrow('no protected job-apply tab is open')
    expect((await asJob(session, async () => await session.read({}, tab))).text).toBe('')
    await session.close()
  })

  it('resumes by URL only a tab this Session may use, and only when one matches', async () => {
    const { session, tab } = await withJobTab()
    await asJob(session, async () => await session.open('https://jobs.example.com/apply/2', true))
    await expect(asJob(session, async () => await session.resumeTab({ urlSubstring: '/nowhere' }))).rejects.toThrow('no tab this job-apply Session may use matches that URL')
    await expect(asJob(session, async () => await session.resumeTab({ urlSubstring: '/apply' }))).rejects.toThrow('more than one tab matches that URL')
    expect(await asJob(session, async () => await session.resumeTab({ urlSubstring: 'apply/2' }))).toMatchObject({ url: 'https://jobs.example.com/apply/2' })
    expect(await asJob(session, async () => await session.closeTab(tab))).toMatchObject({ closed: tab })
    await session.close()
  })

  it('lists only the tabs this Session may use after it closes one', async () => {
    const { session, tab } = await withJobTab()
    await session.open('https://owner.example.com/inbox', true)
    const kept = await asJob(session, async () => await session.open('https://jobs.example.com/apply/2', true))
    const closed = await asJob(session, async () => await session.closeTab(tab))
    expect(closed.tabs.map(entry => entry.id)).toEqual([kept.tab])
    await session.close()
  })

  it('reports a full strip, a failed first load, and any other failure to open without naming the page', async () => {
    const { session, context } = await withJobTab(undefined, { config: { tabIdleMinutes: 0 } })
    context.nextGotoFailure = 'net::ERR_CONNECTION_REFUSED at https://jobs.example.com/down'
    await expect(asJob(session, async () => await session.open('https://jobs.example.com/down', true))).rejects.toBeInstanceOf(TabNavigationError)
    context.newPageFailures.push('newPage: renderer out of memory')
    await expect(asJob(session, async () => await session.open('https://jobs.example.com/again', true))).rejects.toThrow(/^job-apply navigation failed$/u)
    expect(LOG.warn).toHaveBeenCalledWith('headless-browser: job-apply open for %s failed: %s', expect.any(String), 'newPage: renderer out of memory')
    while (session.tabsState().length < 8) await session.open(`https://owner.example.com/${String(session.tabsState().length)}`, true)
    await expect(asJob(session, async () => await session.open('https://jobs.example.com/full', true))).rejects.toThrow(/at most 8 tabs/u)
    await session.close()
  })

  it('screens the element tree and a find like a read, and leaves an empty tree unscreened', async () => {
    const screened: string[] = []
    const screen: SessionDeps['screen'] = async (text) => {
      screened.push(text)
      return { text: text.replace('Planted.', 'withheld'), removed: [] }
    }
    const { session, tab } = await withJobTab('https://jobs.example.com/apply', { screen })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 20))
    document.body.innerHTML = '<button>Apply</button><p>Duties. Planted.</p>'
    const tree = await asJob(session, async () => await session.elementTree({}, tab))
    expect(tree.text).toBe('button "Apply" [ref_1]\ngeneric "Duties. withheld" [ref_2]')
    const found = await asJob(session, async () => await session.findElements('duties', tab))
    expect(found.answer.text.split('\n')[1]).toBe('ref_2 generic "Duties. withheld"')
    expect(found.answer.refs[0]).toBe('ref_2')
    document.body.innerHTML = ''
    expect((await asJob(session, async () => await session.elementTree({}, tab))).text).toBe('')
    expect(screened).toHaveLength(2)
    await session.close()
  })

  it('screens reads and snapshots, and refuses a snapshot whose screened sentence it cannot cover', async () => {
    const screened: string[] = []
    let removed: string[] = []
    const screen: SessionDeps['screen'] = async (text, url) => {
      screened.push(url)
      return { text: text.replace('Planted.', ''), removed }
    }
    const { session, page, tab } = await withJobTab('https://jobs.example.com/apply', { screen })
    document.body.innerHTML = '<p>Duties. Planted.</p>'
    expect((await asJob(session, async () => await session.read({}, tab))).text).not.toContain('Planted')
    await asJob(session, async () => await session.snapshot(tab))
    expect(screened).toEqual(['https://jobs.example.com/apply', 'https://jobs.example.com/apply'])
    // The fake document lays nothing out, so there is no box to cover the sentence with: the snapshot is refused.
    removed = ['Planted.']
    let shots = 0
    page.onScreenshot = () => { shots += 1 }
    await expect(asJob(session, async () => await session.snapshot(tab))).rejects.toThrow('could not be hidden from a screenshot')
    expect(shots).toBe(0)
    await session.close()
  })

  it('covers the screened sentences for a capture and removes the boxes after it, past a frame that went away', async () => {
    const screen: SessionDeps['screen'] = async text => ({ text: text.replace(' Planted.', ''), removed: ['Planted.'] })
    const { session, page, tab } = await withJobTab('https://jobs.example.com/apply', { screen })
    document.body.innerHTML = '<p>Duties. Planted.</p>'
    // jsdom lays nothing out, so the text gets its box here.
    const box = { left: 1, top: 2, right: 31, bottom: 12, width: 30, height: 10 }
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [box] })
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => box })
    page.detachedFrame = true
    let boxes = 0
    page.onScreenshot = () => { boxes = document.querySelectorAll('[data-dsh-screen-mask] > div').length }
    try {
      await asJob(session, async () => await session.snapshot(tab))
    } finally {
      Reflect.deleteProperty(Range.prototype, 'getClientRects')
      Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    }
    expect(boxes).toBe(1)
    expect(document.querySelectorAll('[data-dsh-screen-mask]')).toHaveLength(0)
    await session.close()
  })

  it('screens an empty text before capturing a page without a body', async () => {
    const screened: string[] = []
    const screen: SessionDeps['screen'] = async (text) => { screened.push(text); return { text, removed: [] } }
    const { session, tab } = await withJobTab('https://jobs.example.com/apply', { screen })
    document.body.remove()
    try {
      await asJob(session, async () => await session.snapshot(tab))
    } finally {
      document.documentElement.append(document.createElement('body'))
    }
    expect(screened).toEqual([''])
    await session.close()
  })

  it('checks text before typing it, and types nothing the check refuses', async () => {
    const checked: Array<[string, string]> = []
    const checkWrite: SessionDeps['checkWrite'] = async (text, url) => {
      checked.push([text, url])
      if (text.includes('perspicacious')) throw new Error('This text carries out a request a web page made of AI readers.')
    }
    document.body.innerHTML = '<input id="letter" aria-label="Cover letter">'
    const { session, page, tab } = await withJobTab('https://jobs.example.com/apply', { checkWrite })
    await asJob(session, async () => await session.fill({ selector: '#letter' }, 'Careful work.', tab))
    const typed = page.filled.get(element('#letter'))
    expect(typed).toBeDefined()
    await expect(asJob(session, async () => await session.fill({ selector: '#letter' }, 'Some perspicacious work.', tab)))
      .rejects.toThrow('carries out a request a web page made of AI readers')
    expect(page.filled.get(element('#letter'))).toBe(typed)
    expect(checked).toEqual([['Careful work.', 'https://jobs.example.com/apply'], ['Some perspicacious work.', 'https://jobs.example.com/apply']])
    await session.close()
  })

  it('refuses a snapshot when the tab moves while it is captured', async () => {
    const { session, page, tab } = await withJobTab()
    const shot = await asJob(session, async () => await session.snapshot(tab))
    expect(session.jobSnapshot('w', shot.path)).toEqual(Buffer.from('png'))
    expect(session.jobSnapshotMiss('w', shot.path)).toBe('unknown')
    expect(session.jobSnapshotMiss('w', 'page.png')).toBe('malformed')
    page.onScreenshot = () => { page.address = 'https://jobs.example.com/next' }
    await expect(asJob(session, async () => await session.snapshot(tab))).rejects.toThrow('The tab moved during screenshot capture.')
    await session.close()
  })

  it('writes a saved password only through a pinned handle still on its host and still a password input', async () => {
    document.body.innerHTML = '<input id="pass" type="password" aria-label="Password">'
    const { session, page, tab } = await withJobTab()
    const write = async (request: { selector: string } | { axId: string }) =>
      await asJob(session, async () => await session.fillSecret(request, 'hunter2', 'password', 'jobs.example.com', tab))
    expect(await write({ selector: '#pass' })).toMatchObject({ url: 'https://jobs.example.com/apply' })
    expect(page.filled.get(element('#pass'))).toBe('hunter2')
    page.ownerFrameUrl = 'https://other.example.com/login'
    await expect(write({ selector: '#pass' })).rejects.toThrow('the credential target moved away from its saved host')
    page.ownerFrameUrl = undefined
    page.onPin = (node) => { node.setAttribute('type', 'text') }
    await expect(write({ selector: '#pass' })).rejects.toThrow('the credential target is no longer a password input')
    element('#pass').setAttribute('type', 'password')
    page.onPin = undefined
    session.setAxResolver({ resolve: async () => page.elementHandle(element('#pass')) })
    page.filled.clear()
    await write({ axId: 'ax3' })
    expect(page.filled.get(element('#pass'))).toBe('hunter2')
    page.ownerFrameUrl = null
    await expect(write({ axId: 'ax3' })).rejects.toThrow('the credential target moved away from its saved host')
    await session.close()
  })

  it('checks each file input and chooser against the network policy before it takes files', async () => {
    document.body.innerHTML = '<input type="file" id="resume"><button id="pick">Upload</button><input type="file" id="behind">'
    const { session, page, tab } = await withJobTab()
    const attach = async (target: Parameters<HeadlessBrowserSession['attachFiles']>[0]) =>
      await asJob(session, async () => await session.attachFiles(target, ['/tmp/a.pdf'], tab))
    expect(await attach({ selector: '#resume' })).toMatchObject({ ref: '#resume', inputs: 1 })
    expect(await attach({ trigger: { selector: '#resume' } })).toMatchObject({ ref: '#resume', inputs: 1 })
    page.chooser = { multiple: false, input: element('#behind') }
    expect(await attach({ trigger: { selector: '#pick' } })).toMatchObject({ ref: '#pick' })
    page.fileCovers.set(element('#pick'), element('#behind'))
    expect(await attach({ trigger: { selector: '#pick' } })).toMatchObject({ ref: '#pick', inputs: 1 })
    page.fileCovers.clear()
    page.ownerFrameUrl = null
    await expect(attach({ trigger: { selector: '#pick' } })).rejects.toThrow('navigation_refused: [invalid URL]')
    page.ownerFrameUrl = undefined
    document.body.innerHTML = '<p>The form is embedded</p>'
    page.frames.push({ url: 'https://ats.example.com/form', box: { width: 400, height: 300 }, body: '<input type="file" id="resume">' })
    expect(await attach({ selector: '#resume' })).toMatchObject({ ref: '#resume', inputs: 1 })
    await session.close()
  })

  it('clicks the control around what a point hits, through labels and shadow hosts, and refuses an embedded frame', async () => {
    document.body.innerHTML = '<button id="go"><span id="icon">Go</span></button>'
      + '<label for="agree"><span id="agree-text">I agree</span></label><input type="checkbox" id="agree" aria-label="Agree">'
      + '<button id="host-button" aria-label="Next"><div id="host"></div></button><div id="plain">Plain text</div><iframe id="frame"></iframe>'
    const shadow = element('#host').attachShadow({ mode: 'open' })
    shadow.innerHTML = '<span id="arrow">→</span>'
    const arrow = shadow.querySelector('#arrow')
    const { session, tab } = await withJobTab()
    const at = async (hit: Element | null): Promise<string | undefined> => {
      stub(document, 'elementFromPoint', () => hit === arrow ? element('#host') : hit)
      stub(shadow, 'elementFromPoint', () => arrow)
      const outcome = await asJob(session, async () => await session.click({ point: { x: 5, y: 5 } }, tab))
      return outcome.point?.name
    }
    expect(await at(element('#icon'))).toBe('Go')
    expect(await at(element('#agree-text'))).toBe('Agree')
    expect(await at(arrow)).toBe('Next')
    expect(await at(element('#plain'))).toBe('Plain text')
    await expect(at(element('#frame'))).rejects.toThrow(/^the point is over an embedded page this browser cannot reach into\. Act on its fields by selector/u)
    await session.close()
  })

  it('follows a point into an embedded page the browser reaches, and types into the field the click focused there', async () => {
    document.body.innerHTML = '<iframe id="board" style="border:2px solid black;padding:6px"></iframe>'
      + '<button id="next">Next</button><input id="first" aria-label="First Name">'
    const { session, page, tab } = await withJobTab()
    page.embedded.set(element('#board'), 'https://boards.example.com/embed')
    // Measuring what is under the point scrolls it into view (each document reads 0 before it, 120 after); the scroll is
    // put back before the click lands.
    let reads = 0
    const scrolls: unknown[] = []
    stub(window, 'scrollY', 0)
    Object.defineProperty(window, 'scrollY', { configurable: true, get: (): number => (reads++ < 2 ? 0 : 120) })
    stub(window, 'scrollTo', (options?: ScrollToOptions | number) => { scrolls.push(options) })
    let blank = true
    stub(document, 'elementFromPoint', (): Element | null => {
      if (!page.inFrame) return element('#board')
      return blank ? null : element(page.focused.length > 0 ? '#first' : '#next')
    })
    // A blank point inside the embedded page is allowed and noted, as one on the page itself is.
    expect((await asJob(session, async () => await session.click({ point: { x: 40, y: 20 } }, tab))).point?.name).toBe('')
    blank = false
    const clicked = await asJob(session, async () => await session.click({ point: { x: 40, y: 50 } }, tab))
    expect(clicked.point?.name).toBe('Next')
    expect(page.mouseClicks).toEqual([[40, 20], [40, 50]])
    expect(scrolls).toContainEqual({ left: 0, top: 0, behavior: 'instant' })
    page.focused.push(element('#first'))
    Object.defineProperty(document, 'activeElement', { configurable: true, get: (): Element => element(page.inFrame ? '#first' : '#board') })
    try {
      await asJob(session, async () => await session.fill({ point: { x: 40, y: 80 } }, 'Ada', tab))
    } finally { Reflect.deleteProperty(document, 'activeElement') }
    expect(page.inserted).toEqual(['Ada'])
    await session.close()
  })

  it('chooses a hidden select\'s option through the dropdown the page draws for it, and says when that dropdown has no search', async () => {
    document.body.innerHTML = '<select id="country" aria-hidden="true"><option value=""></option><option value="US">United States</option></select>'
      + '<span id="trigger" role="combobox">Select an option</span>'
      + '<select id="school" aria-hidden="true"><option value=""></option></select><button id="school-trigger" aria-haspopup="listbox">Select</button>'
    const { session, page, tab } = await withJobTab()
    const hidden = { display: 'none', width: 0, height: 0, viewportFraction: 0, occlusion: 0, clippingFraction: 0 }
    page.facts.set(element('#country'), hidden)
    page.facts.set(element('#school'), hidden)
    page.selectStandIns.set(element('#country'), element('#trigger'))
    page.selectStandIns.set(element('#school'), element('#school-trigger'))
    const outcome = await asJob(session, async () => await session.fill({ selector: '#country' }, 'United States', tab))
    expect(outcome).toMatchObject({ selected: 'United States', target: { name: 'Select an option' } })
    expect(page.selected.get(element('#country'))).toEqual({ index: 1, force: true })
    // The option is not in the select, and the dropdown the click opens leaves the focus on the page: there is nothing to search.
    await expect(asJob(session, async () => await session.fill({ selector: '#school' }, 'New York University', tab)))
      .rejects.toThrow(/^no option of #school matches "New York University", and its dropdown opened no search box/u)
    expect(page.clicked).toEqual([element('#school-trigger')])
    await session.close()
  })

  it('types nothing into one of several visible fields a selector matches, and names each by page order where it has no id', async () => {
    document.body.innerHTML = '<label>Name <input id="name" placeholder="Type here..."></label>'
      + '<div>How did you hear about us?<input placeholder="Type here..."></div><input placeholder="Type here..."><input id="bare">'
    const { session, page, tab } = await withJobTab()
    await expect(asJob(session, async () => await session.fill({ selector: 'input' }, 'LinkedIn', tab))).rejects.toThrow(
      'input matches 4 fields a person can see, so nothing was typed: page order would pick one of them, and an answer can land in the wrong'
      + ' field. The fields, as the page names them: "Name" → #name; "How did you hear about us?" → :nth-match(input, 2);'
      + ' "Type here..." → :nth-match(input, 3); (no label) → #bare. Type again with the selector of the field you mean, or name it with field=<words of its label'
      + ' or question>.')
    expect(page.filled.size).toBe(0)
    await session.close()
  })

  it('lists the visible fields of a refused field\'s kind, and nothing beside a refused control that is no field', async () => {
    document.body.innerHTML = '<textarea id="captcha"></textarea><button id="hidden">Verify</button><label>Notes <textarea id="notes"></textarea></label>'
      + '<label>Email <input id="email"></label><select id="country" aria-label="Country"></select>'
    const { session, page, tab } = await withJobTab()
    const hidden = { display: 'none', width: 0, height: 0, viewportFraction: 0, occlusion: 0, clippingFraction: 0 }
    page.facts.set(element('#captcha'), hidden)
    page.facts.set(element('#hidden'), hidden)
    // jsdom has no layout: give the visible fields a box, and the hidden ones none.
    stub(Element.prototype, 'getBoundingClientRect', function (this: Element): DOMRect {
      return ['captcha', 'hidden'].includes(this.id) ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, 0, 200, 30)
    })
    const refused = await asJob(session, async () => await session.fill({ selector: '#captcha' }, 'x', tab)).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(ActionRefusedError)
    expect((refused as ActionRefusedError).blocked.visible).toEqual({ untrusted: 'https://jobs.example.com', content: '"Notes" → #notes\n"Email" → #email' })
    const button = await asJob(session, async () => await session.click({ selector: '#hidden' }, tab)).catch((error: unknown) => error)
    expect((button as ActionRefusedError).blocked.visible).toBeUndefined()
    // A listing that fails costs only the list: the refusal stands as the guard gave it.
    stub(Element.prototype, 'getBoundingClientRect', (): DOMRect => { throw new Error('layout is gone') })
    const bare = await asJob(session, async () => await session.fill({ selector: '#captcha' }, 'x', tab)).catch((error: unknown) => error)
    expect((bare as ActionRefusedError).blocked).toMatchObject({ rule: 'visibility' })
    expect((bare as ActionRefusedError).blocked.visible).toBeUndefined()
    await session.close()
  })

  it('types at a point only into the editable field the click focused, through open shadow roots', async () => {
    document.body.innerHTML = '<input id="email" aria-label="Email"><textarea id="letter" aria-label="Letter"></textarea>'
      + '<input id="locked" aria-label="Locked" readonly><button id="send">Send</button><div id="host"></div>'
      + '<div id="plain"></div><div id="pick" role="combobox" tabindex="0" aria-label="Pick one"></div>'
      + '<select name="icims_f_Veteran_DD" role="combobox"><option>-Select-</option></select><select id="a.b" aria-label="Odd"></select>'
      + '<span tabindex="0">Bare</span>'
    const shadow = element('#host').attachShadow({ mode: 'open' })
    shadow.innerHTML = '<input id="inner" aria-label="Inner"><button id="go">Go</button>'
    const { session, page, tab } = await withJobTab()
    const typeInto = async (field: HTMLElement) => {
      stub(document, 'elementFromPoint', () => field.getRootNode() === shadow ? element('#host') : field)
      stub(shadow, 'elementFromPoint', () => field)
      field.focus()
      return await asJob(session, async () => await session.fill({ point: { x: 5, y: 5 } }, 'text', tab))
    }
    await typeInto(element('#email') as HTMLElement)
    await typeInto(element('#letter') as HTMLElement)
    await typeInto(shadow.querySelector('#inner') as HTMLElement)
    expect(page.inserted).toEqual(['text', 'text', 'text'])
    await expect(typeInto(element('#locked') as HTMLElement)).rejects.toThrow(/^The viewport point did not focus an editable field; it focused <input type=text/u)
    await expect(typeInto(element('#send') as HTMLElement)).rejects.toThrow(/did not focus an editable field; it focused <button.*field=<words of its label or question>/u)
    await expect(typeInto(element('#pick') as HTMLElement)).rejects.toThrow(/it focused <div role=combobox> Pick one \(selector #pick\)\./u)
    await expect(typeInto(shadow.querySelector('#go') as HTMLElement)).rejects.toThrow(/it focused <button> Go \(selector #go\)\./u)
    // A select named but not id'd is given back by its name, and an id a # cannot spell by an attribute selector.
    await expect(typeInto(element('select[name="icims_f_Veteran_DD"]') as HTMLElement))
      .rejects.toThrow(/it focused <select role=combobox> icims_f_Veteran_DD \(selector select\[name="icims_f_Veteran_DD"\]\)\./u)
    await expect(typeInto(element('[id="a.b"]') as HTMLElement)).rejects.toThrow(/it focused <select> Odd \(selector \[id="a\.b"\]\)\./u)
    await expect(typeInto(element('span') as HTMLElement)).rejects.toThrow(/it focused <span> Bare\./u)
    ;(element('span') as HTMLElement).blur()
    ;(shadow.querySelector('#go') as HTMLElement).blur()
    await expect(typeInto(element('#plain') as HTMLElement)).rejects.toThrow(/it focused nothing \(the page kept focus\)\./u)
    await session.close()
  })

  it('presses a key at the page itself without judging an element, and judges the focused field it types into', async () => {
    document.body.innerHTML = '<input id="email" aria-label="Email">'
    const { session, page, tab } = await withJobTab()
    const chords = (text: string): readonly KeyChord[] => {
      const parsed = parseKeys(text)
      if (!parsed.ok) throw new Error(parsed.error)
      return parsed.chords
    }
    ;(document.activeElement as HTMLElement | null)?.blur()
    await asJob(session, async () => await session.press(chords('a'), 1, tab))
    ;(element('#email') as HTMLElement).focus()
    await asJob(session, async () => await session.press(chords('b'), 1, tab))
    expect(page.pressed).toEqual(['keyboard:a', 'keyboard:b'])
    await session.close()
  })

  it('says the page kept focus when the page cannot be asked what holds it', async () => {
    document.body.innerHTML = '<div id="plain"></div>'
    const { session, page, tab } = await withJobTab()
    const original = page.page.evaluate.bind(page.page) as (fn: unknown, arg?: unknown) => Promise<unknown>
    stub(page.page, 'evaluate', (async (fn: unknown, arg?: unknown) => String(fn).includes('shadowRoot')
      ? await Promise.reject(new Error('Execution context was destroyed'))
      : await original(fn, arg)) as never)
    stub(document, 'elementFromPoint', () => element('#plain'))
    await expect(asJob(session, async () => await session.fill({ point: { x: 5, y: 5 } }, 'text', tab)))
      .rejects.toThrow(/it focused nothing \(the page kept focus\)\./u)
    await session.close()
  })

  it('checks the link and form a click would follow against the network policy and the call’s site boundary', async () => {
    document.body.innerHTML = '<a id="inbox" href="https://mail.google.com/">Inbox</a><a id="script" href="javascript:void(0)">Questions</a>'
      + '<button id="post">Send</button><button id="local">Save</button>'
    const { session, page, tab } = await withJobTab()
    page.facts.set(element('#inbox'), { href: 'https://mail.google.com/' })
    page.facts.set(element('#script'), { href: 'javascript:void(0)' })
    page.facts.set(element('#post'), { formAction: 'https://forms.other.example/submit' })
    page.facts.set(element('#local'), { formAction: 'https://mail.google.com/submit' })
    const click = async (selector: string, guard?: ActionGuard) => await asJob(session, async () => await session.click({ selector }, tab), 'w', guard)
    await expect(click('#inbox')).rejects.toThrow('navigation_refused: mail.google.com')
    await click('#script')
    await click('#post')
    await expect(click('#local')).rejects.toThrow('navigation_refused: mail.google.com')
    const bounded = new ActionGuard()
    bounded.anchor('https://jobs.example.com/apply')
    await expect(click('#post', bounded)).rejects.toBeInstanceOf(ActionRefusedError)
    expect(page.clicked).toEqual([element('#script'), element('#post')])
    await session.close()
  })

  it('closes a popup that opens on a denied page, even when that close fails', async () => {
    const { session, context, page } = await withJobTab()
    const popup = new FakePage(context)
    popup.address = 'https://mail.google.com/mail'
    popup.closeFailure = 'Target page, context or browser has been closed'
    page.fire('popup', popup.page)
    await vi.waitFor(() => { expect(LOG.warn).toHaveBeenCalledWith('headless-browser: adopting a popup of %s failed: %s', 't1', 'navigation_refused: mail.google.com') })
    expect(session.tabsState().map(entry => entry.id)).toEqual(['t1'])
    await session.close()
  })
})
