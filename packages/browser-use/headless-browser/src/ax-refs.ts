/**
 * The host side of the element tree: the ref map each document of a tab
 * holds, the counter that numbers refs, the tree and find walks, and the
 * lookup that click, type, and upload resolve a ref through.
 *
 * A tab's counter only grows, so a ref read before a navigation names nothing
 * on the next document instead of whatever element took its number there. One
 * tab's walks run one at a time, since each one advances that counter.
 *
 * @module @deepseek-ai/dsh-headless-browser/ax-refs
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ElementHandle, Frame, JSHandle, Page } from 'playwright-core'
import { createAxState, lookupRef, walkElements, type AxFilter, type AxNode, type AxPageState, type AxWalkOutput } from './ax-tree.ts'
import type { CaptchaView } from './captcha.ts'
import { firstLine } from './error.ts'
import { rankElements, type FindAnswer } from './find.ts'
import { formFrames } from './frames.ts'
import { pageOrigin } from './guard.ts'
import type { FrameRef } from './read.ts'

/** Characters of tree one read returns when the call names no `maxChars`. */
export const DEFAULT_TREE_CHARS = 20_000

/** Most characters of tree one read returns. */
export const MAX_TREE_CHARS = 50_000

/** Fewest characters of tree a call may ask for. */
export const MIN_TREE_CHARS = 1_000

/** Levels of listed elements one read descends when the call names no `depth`. */
export const DEFAULT_TREE_DEPTH = 15

/** Most levels a call may ask for. */
export const MAX_TREE_DEPTH = 50

/** Most elements one walk lists, per document. */
const MAX_TREE_ELEMENTS = 10_000

/** Most options a tree lists under one select; the rest are counted. */
const MAX_TREE_OPTIONS = 40

/** Milliseconds a find spends on element details before later elements carry only their names. */
const FIND_DETAIL_MS = 1_500

/** Levels a find descends: the whole document, bounded by the walk's own DOM-depth limit. */
const FIND_DEPTH = 400

/** What a call asked a tree for; absent fields take the defaults {@link resolveTreeRequest} names. */
export interface ElementTreeRequest {
  readonly filter?: AxFilter
  readonly depth?: number
  /** Ref whose element alone is listed, with what it contains. */
  readonly ref?: string
  readonly maxChars?: number
}

/** A tree request with every default applied. */
export interface ElementTreeSpec {
  readonly filter: AxFilter
  readonly depth: number
  readonly ref?: string
  readonly maxChars: number
}

/** A request whose numbers fall outside what a tree read accepts. */
export class TreeRequestError extends Error {
  /** @param message - the bound the request broke. */
  constructor(message: string) {
    super(message)
    this.name = 'TreeRequestError'
  }
}

/** A ref that names no element on the page now. */
export class StaleRefError extends Error {
  /** @param ref - the ref the call named. */
  constructor(ref: string) {
    super(`${ref} names no element on this page now; call headless_browser_read_page without ref for the current elements`)
    this.name = 'StaleRefError'
  }
}

/** A find whose query matched nothing on the page. */
export class FindMissError extends Error {
  /** @param query - the query as the call wrote it. */
  constructor(query: string) {
    super(`no element matches ${JSON.stringify(query)}; try words the page shows, or call headless_browser_read_page to list its elements`)
    this.name = 'FindMissError'
  }
}

/**
 * Apply the defaults and bounds of a tree read.
 * @param request - what the call asked for.
 * @returns the request with every field set.
 * @throws TreeRequestError - when `depth` or `maxChars` is out of bounds.
 */
export function resolveTreeRequest(request: ElementTreeRequest): ElementTreeSpec {
  const depth = request.depth ?? DEFAULT_TREE_DEPTH
  const maxChars = request.maxChars ?? DEFAULT_TREE_CHARS
  if (!Number.isInteger(depth) || depth < 1 || depth > MAX_TREE_DEPTH) {
    throw new TreeRequestError(`depth must be a whole number from 1 to ${String(MAX_TREE_DEPTH)}`)
  }
  if (!Number.isInteger(maxChars) || maxChars < MIN_TREE_CHARS || maxChars > MAX_TREE_CHARS) {
    throw new TreeRequestError(`maxChars must be a whole number from ${String(MIN_TREE_CHARS)} to ${String(MAX_TREE_CHARS)}`)
  }
  return { filter: request.filter ?? 'all', depth, maxChars, ...request.ref === undefined ? {} : { ref: request.ref } }
}

/** A page's elements as one read lists them. */
export interface ElementTree {
  /** The page the tree was read from. */
  readonly url: string
  /** One line per element, embedded pages after a `[frame <url>]` line. */
  readonly text: string
  readonly viewport: { readonly width: number; readonly height: number }
  /** Elements listed. */
  readonly elements: number
  /** What the tree left out, one sentence each. */
  readonly notes: readonly string[]
  /** The embedded pages the tree reached into. */
  readonly frames?: readonly FrameRef[]
  /** The CAPTCHAs on the page that show, passed, or closed with no pass; a closed shadow root keeps Turnstile out of the tree. */
  readonly captcha?: readonly CaptchaView[]
}

/** A find's answer and the page it searched. */
export interface FoundElements {
  readonly url: string
  readonly answer: FindAnswer
}

/** One tab's ref maps, one per document it walked, and its counter. */
interface TabRefs {
  next: number
  readonly states: Map<Frame, JSHandle<AxPageState>>
  queue: Promise<void>
}

/** The documents one walk covers: the page, then the embedded pages a read lists. */
interface Scope {
  readonly frame: Frame
  readonly ref?: FrameRef
}

/** The ref maps of every tab, and the walks and lookups over them. */
export class AxRefs {
  readonly #tabs = new WeakMap<Page, TabRefs>()
  readonly #log: Pick<Context['logger'], 'debug' | 'info'>

  /** @param log - plugin logger for the size and cost of each walk. */
  constructor(log: Pick<Context['logger'], 'debug' | 'info'>) {
    this.#log = log
  }

  /**
   * List a page's elements with refs.
   * @param page - the tab's page.
   * @param request - filter, depth, focus ref, and character budget.
   * @returns the tree text and what it left out.
   * @throws TreeRequestError - when the request's numbers are out of bounds.
   * @throws StaleRefError - when `ref` names no element on the page now.
   */
  async tree(page: Page, request: ElementTreeRequest): Promise<ElementTree> {
    const spec = resolveTreeRequest(request)
    return await this.#serial(page, async (refs) => {
      const started = Date.now()
      const walk = async (scope: Scope, focus?: string): Promise<AxWalkOutput> => await this.#walk(refs, scope.frame, {
        filter: spec.filter, depth: spec.depth, maxChars: spec.maxChars, maxElements: MAX_TREE_ELEMENTS, maxOptions: MAX_TREE_OPTIONS,
        find: false, budgetMs: 0, ...focus === undefined ? {} : { focus },
      })
      const scopes = await this.#scopes(page)
      if (spec.ref !== undefined) {
        for (const scope of scopes) {
          const out = await walk(scope, spec.ref)
          if (out.focus === 'gone') break
          if (out.focus === undefined) return this.#treeOf(page, spec, out, [], started)
        }
        throw new StaleRefError(spec.ref)
      }
      const [main, ...embedded] = scopes
      const own = await walk(main as Scope)
      const parts: AxWalkOutput[] = []
      const frames: FrameRef[] = []
      for (const scope of embedded) {
        try {
          const out = await walk(scope)
          if (out.text === '') continue
          parts.push({ ...out, text: `[frame ${(scope.ref as FrameRef).url}]\n${out.text}` })
          frames.push(scope.ref as FrameRef)
        } catch (error: unknown) {
          // A frame that navigated or detached during the walk adds nothing; the page's own tree stands.
          this.#log.debug('headless-browser: walking an embedded page of %s failed: %s', pageOrigin(page.url()), firstLine(error))
        }
      }
      return this.#treeOf(page, spec, own, parts, started, frames)
    })
  }

  /**
   * Rank a page's elements, embedded pages included, against a query.
   * @param page - the tab's page.
   * @param query - what the model called the element.
   * @returns the best matches with their refs.
   * @throws FindMissError - when nothing matches and nothing of the asked-for kind is there.
   */
  async find(page: Page, query: string): Promise<FoundElements> {
    return await this.#serial(page, async (refs) => {
      const started = Date.now()
      const nodes: AxNode[] = []
      let capped = false
      let partial = false
      for (const scope of await this.#scopes(page)) {
        try {
          const out = await this.#walk(refs, scope.frame, {
            filter: 'all', depth: FIND_DEPTH, maxChars: MAX_TREE_CHARS, maxElements: MAX_TREE_ELEMENTS, maxOptions: 0,
            find: true, budgetMs: Math.max(0, FIND_DETAIL_MS - (Date.now() - started)),
          })
          nodes.push(...out.nodes)
          capped ||= out.capped
          partial ||= out.partial
        } catch (error: unknown) {
          if (scope.ref === undefined) throw error
          this.#log.debug('headless-browser: searching an embedded page of %s failed: %s', pageOrigin(page.url()), firstLine(error))
        }
      }
      const answer = rankElements(nodes, query, { capped, partial })
      this.#log.info('headless-browser: find on %s ranked %d elements, %d matched, in %dms',
        pageOrigin(page.url()), nodes.length, answer?.total ?? 0, Date.now() - started)
      if (answer === undefined) throw new FindMissError(query)
      return { url: page.url(), answer }
    })
  }

  /**
   * The element a ref names on the page now.
   * @param page - the page the ref was read from.
   * @param ref - the ref the model named.
   * @returns the element, or nothing when no document of the page has it any more.
   */
  async resolve(page: Page, ref: string): Promise<ElementHandle<Element> | undefined> {
    const refs = this.#tabs.get(page)
    if (refs === undefined) return undefined
    for (const [frame, state] of refs.states) {
      try {
        const found = await frame.evaluateHandle(lookupRef, { state, ref })
        const element = found.asElement()
        if (element !== null) return element
        await found.dispose()
      } catch (error: unknown) {
        // A document that navigated away took its refs with it.
        this.#log.debug('headless-browser: %s is not in a document of %s that moved on: %s', ref, pageOrigin(page.url()), firstLine(error))
      }
    }
    return undefined
  }

  /** Run one walk of a tab after the walks already queued for it. */
  async #serial<T>(page: Page, run: (refs: TabRefs) => Promise<T>): Promise<T> {
    let refs = this.#tabs.get(page)
    if (refs === undefined) {
      refs = { next: 0, states: new Map(), queue: Promise.resolve() }
      this.#tabs.set(page, refs)
    }
    const held = refs
    const turn = held.queue.then(async () => await run(held))
    // The caller of `turn` reports its failure; the queue only waits for it to settle.
    held.queue = turn.then(() => undefined, () => undefined)
    return await turn
  }

  /** The page and the embedded pages a read lists, in document order. */
  async #scopes(page: Page): Promise<Scope[]> {
    return [{ frame: page.mainFrame() }, ...await formFrames(page)]
  }

  /**
   * Walk one document with its ref map. A document that replaced the one the
   * map belonged to gets a fresh map; the tab's counter keeps counting.
   */
  async #walk(refs: TabRefs, frame: Frame, settings: Omit<Parameters<typeof walkElements>[0], 'state' | 'next'>): Promise<AxWalkOutput> {
    for (const known of [...refs.states.keys()]) if (known.isDetached()) refs.states.delete(known)
    const run = async (state: JSHandle<AxPageState>): Promise<AxWalkOutput> => {
      const out = await frame.evaluate(walkElements, { ...settings, state, next: refs.next })
      refs.next = out.next
      return out
    }
    const known = refs.states.get(frame)
    if (known !== undefined) {
      try {
        return await run(known)
      } catch (error: unknown) {
        // The handle belonged to the document before a navigation; the walk below starts the new one's map.
        this.#log.debug('headless-browser: the ref map of %s is gone (%s); starting a new one', pageOrigin(frame.url()), firstLine(error))
        refs.states.delete(frame)
      }
    }
    const state = await frame.evaluateHandle(createAxState)
    refs.states.set(frame, state)
    return await run(state)
  }

  /** Join the page's tree and its embedded pages' trees within the character budget, and say what was left out. */
  #treeOf(page: Page, spec: ElementTreeSpec, own: AxWalkOutput, embedded: readonly AxWalkOutput[], started: number,
    frames: readonly FrameRef[] = []): ElementTree {
    const parts = [own, ...embedded]
    let text = parts.map(part => part.text).filter(part => part !== '').join('\n\n')
    const total = parts.reduce((sum, part) => sum + part.total, 0)
    let cut = parts.some(part => part.cut)
    if (text.length > spec.maxChars) {
      const end = text.lastIndexOf('\n', spec.maxChars)
      text = text.slice(0, end <= 0 ? spec.maxChars : end)
      cut = true
    }
    const elements = parts.reduce((sum, part) => sum + part.elements, 0)
    const focus = spec.ref === undefined ? 'pass ref to list one part, a smaller depth' : 'pass a smaller depth or a ref inside this one'
    const notes = [
      cut ? `The tree was cut at ${String(spec.maxChars)} of ${String(total)} characters; ${focus}, or a larger maxChars (at most ${String(MAX_TREE_CHARS)}).` : '',
      parts.some(part => part.capped) ? `Only the first ${String(MAX_TREE_ELEMENTS)} elements were listed; ${focus}.` : '',
      parts.some(part => part.ariaHiddenShown === true)
        ? 'The page marks the content listed here aria-hidden though nothing covers it; it is listed as a person sees it.' : '',
      text === '' ? (spec.filter === 'interactive'
        ? 'No visible control is inside the viewport; scroll, or pass filter "all" for the whole page.'
        : 'The page lists no visible element yet; it may still be loading.') : '',
    ].filter(note => note !== '')
    this.#log.debug('headless-browser: element tree of %s: %d elements, %d of %d characters, %d embedded pages, in %dms',
      pageOrigin(page.url()), elements, text.length, total, frames.length, Date.now() - started)
    return {
      url: page.url(),
      text,
      viewport: own.viewport,
      elements,
      notes,
      ...frames.length === 0 ? {} : { frames },
    }
  }
}
