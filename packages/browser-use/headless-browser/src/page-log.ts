/**
 * What each tab's page logged and requested, kept for the console and network
 * tools as Claude in Chrome's read_console_messages and read_network_requests
 * report them. Capture starts when the session adopts the page, so a page's
 * load is in the log without a reload. Each tab keeps the messages and requests
 * of its current site only: a main-frame navigation to another host starts
 * both lists again, so one site's log never shows up beside the next site's
 * page. Every URL and message is redacted ({@link redactUrl}, {@link redactText})
 * before it is kept.
 *
 * @module @deepseek-ai/dsh-headless-browser/page-log
 */

import { redactText, redactUrl } from './redact.ts'

/** Most messages, and most requests, one tab keeps; the oldest go first. */
export const MAX_LOG_ENTRIES = 1_000

/** Entries one read lists when the call names no limit, as Claude in Chrome lists them. */
export const DEFAULT_LOG_LIMIT = 100

/** Most characters one kept message carries. */
const MAX_ENTRY_CHARS = 4_000

/** Most characters one read returns; entries past it are left for a narrower read. */
export const MAX_LOG_CHARS = 20_000

/** A console message as a page reports it; a Playwright `ConsoleMessage` satisfies it. */
export interface LogMessage {
  type(): string
  text(): string
  location(): { readonly url: string; readonly lineNumber: number; readonly columnNumber: number }
}

/** A request as a page reports it; a Playwright `Request` satisfies it. */
export interface LogRequest {
  url(): string
  method(): string
  resourceType(): string
  isNavigationRequest(): boolean
  frame(): object
  failure(): { readonly errorText: string } | null
}

/** A response as a page reports it; a Playwright `Response` satisfies it. */
export interface LogResponse {
  status(): number
  request(): LogRequest
}

/** The page events a log reads; a Playwright `Page` satisfies it. */
export interface LogPage {
  url(): string
  mainFrame(): object
  on(event: 'console', listener: (message: LogMessage) => void): unknown
  on(event: 'pageerror', listener: (error: Error) => void): unknown
  on(event: 'request' | 'requestfailed', listener: (request: LogRequest) => void): unknown
  on(event: 'response', listener: (response: LogResponse) => void): unknown
  off(event: 'console', listener: (message: LogMessage) => void): unknown
  off(event: 'pageerror', listener: (error: Error) => void): unknown
  off(event: 'request' | 'requestfailed', listener: (request: LogRequest) => void): unknown
  off(event: 'response', listener: (response: LogResponse) => void): unknown
}

/** One kept console message. */
interface ConsoleEntry {
  readonly type: string
  readonly text: string
  readonly at: number
  /** `url:line:column` of the code that logged it, redacted. */
  readonly source?: string
}

/** One kept request. */
interface NetworkEntry {
  readonly request: LogRequest
  readonly url: string
  readonly method: string
  readonly type: string
  status?: number
  failure?: string
}

/** One tab's log: its site and what the page logged and requested there. */
interface TabLog {
  host: string
  console: ConsoleEntry[]
  network: NetworkEntry[]
}

/** Which console messages one read lists. */
export interface ConsoleQuery {
  /** Regular expression a message must match, case ignored; read as plain text when it is no valid expression. */
  readonly pattern?: string
  /** Only errors and uncaught exceptions. */
  readonly onlyErrors?: boolean
  /** Most messages to list. */
  readonly limit: number
  /** Forget every message of the tab after this read. */
  readonly clear?: boolean
}

/** Which requests one read lists. */
export interface NetworkQuery {
  /** Text the redacted URL must contain. */
  readonly urlPattern?: string
  /** Most requests to list. */
  readonly limit: number
  /** Forget every request of the tab after this read. */
  readonly clear?: boolean
}

/** One read of a tab's log. */
export interface LogView {
  /** The page the tab shows. */
  readonly url: string
  /** Entries that match the read. */
  readonly found: number
  /** Entries listed, oldest first: at most the limit, and fewer when {@link MAX_LOG_CHARS} would be passed. */
  readonly shown: number
  /** The listed entries, one numbered block each. */
  readonly text: string
}

/**
 * Whether a request loads a new document into the page's main frame.
 * @param page - the page.
 * @param request - one of its requests.
 * @returns true for a main-frame navigation.
 */
function isMainNavigation(page: LogPage, request: LogRequest): boolean {
  if (!request.isNavigationRequest()) return false
  try {
    return request.frame() === page.mainFrame()
  } catch {
    // A popup's first request can precede its frame; it belongs to no site yet.
    return false
  }
}

/**
 * Cut one message to {@link MAX_ENTRY_CHARS} characters.
 * @param text - the redacted message.
 * @returns the message, marked where it was cut.
 */
function capped(text: string): string {
  return text.length > MAX_ENTRY_CHARS ? `${text.slice(0, MAX_ENTRY_CHARS)}…` : text
}

/**
 * Keep the newest {@link MAX_LOG_ENTRIES} entries of a list.
 * @param entries - the list, oldest first, after one entry was added.
 */
function trim(entries: unknown[]): void {
  if (entries.length > MAX_LOG_ENTRIES) entries.splice(0, entries.length - MAX_LOG_ENTRIES)
}

/**
 * List entries as numbered blocks, oldest first, within the limit and {@link MAX_LOG_CHARS}.
 * @param blocks - one block per matching entry.
 * @param limit - most blocks to list.
 * @returns how many were listed and their text.
 */
function listed(blocks: readonly string[], limit: number): { readonly shown: number; readonly text: string } {
  let text = ''
  let shown = 0
  for (const block of blocks.slice(0, limit)) {
    const line = `${text === '' ? '' : '\n'}[${String(shown + 1)}] ${block}`
    if (shown > 0 && text.length + line.length > MAX_LOG_CHARS) break
    text += line
    shown += 1
  }
  return { shown, text }
}

/**
 * Read a pattern as a case-insensitive regular expression, or as plain text when it is none.
 * @param pattern - the pattern the call gave.
 * @returns a test for one message.
 */
function matcher(pattern: string): (text: string) => boolean {
  try {
    const expression = new RegExp(pattern, 'iu')
    return text => expression.test(text)
  } catch {
    // An invalid expression is the text the caller is looking for.
    const needle = pattern.toLowerCase()
    return text => text.toLowerCase().includes(needle)
  }
}

/** The console messages and requests of every tab the session adopted. */
export class PageLog {
  readonly #tabs = new WeakMap<LogPage, TabLog>()

  /**
   * Start keeping one page's messages and requests.
   * @param page - the page the session adopted.
   * @returns a function that stops listening; what was kept stays readable until the page is gone.
   */
  attach(page: LogPage): () => void {
    const log: TabLog = { host: '', console: [], network: [] }
    this.#tabs.set(page, log)
    const consoled = (message: LogMessage): void => {
      const { url, lineNumber, columnNumber } = message.location()
      const source = url === '' ? {} : { source: `${redactUrl(url)}:${String(lineNumber)}:${String(columnNumber)}` }
      log.console.push({ type: message.type(), text: capped(redactText(message.text())), at: Date.now(), ...source })
      trim(log.console)
    }
    const thrown = (error: Error): void => {
      const stack = error.stack === undefined || error.stack === '' ? `${error.name}: ${error.message}` : error.stack
      log.console.push({ type: 'exception', text: capped(redactText(stack)), at: Date.now() })
      trim(log.console)
    }
    const requested = (request: LogRequest): void => {
      if (isMainNavigation(page, request)) {
        const host = new URL(request.url()).hostname
        // Another site's page starts both lists again; a reload or a move within the site keeps them.
        if (host !== log.host) {
          log.host = host
          log.console = []
          log.network = []
        }
      }
      log.network.push({ request, url: redactUrl(request.url()), method: request.method(), type: request.resourceType() })
      trim(log.network)
    }
    const answered = (response: LogResponse): void => {
      const entry = log.network.findLast(kept => kept.request === response.request())
      if (entry !== undefined) entry.status = response.status()
    }
    const failed = (request: LogRequest): void => {
      const entry = log.network.findLast(kept => kept.request === request)
      if (entry !== undefined) entry.failure = request.failure()?.errorText ?? 'unknown reason'
    }
    page.on('console', consoled)
    page.on('pageerror', thrown)
    page.on('request', requested)
    page.on('response', answered)
    page.on('requestfailed', failed)
    return () => {
      page.off('console', consoled)
      page.off('pageerror', thrown)
      page.off('request', requested)
      page.off('response', answered)
      page.off('requestfailed', failed)
    }
  }

  /**
   * List one tab's console messages, oldest first.
   * @param page - the tab's page.
   * @param query - which messages, how many, and whether to forget them after.
   * @returns the messages, each with its time, type, and source, redacted.
   */
  console(page: LogPage, query: ConsoleQuery): LogView {
    const log = this.#logOf(page)
    const test = query.pattern === undefined ? undefined : matcher(query.pattern)
    const matches = log.console.filter(entry => (query.onlyErrors !== true || entry.type === 'error' || entry.type === 'exception')
      && (test === undefined || test(entry.text)))
    const blocks = matches.map(entry => `[${new Date(entry.at).toISOString().slice(11, 23)}] [${entry.type.toUpperCase()}]`
      + `${entry.source === undefined ? '' : ` (${entry.source})`}\n${entry.text}`)
    if (query.clear === true) log.console = []
    return { url: page.url(), found: matches.length, ...listed(blocks, query.limit) }
  }

  /**
   * List one tab's requests, oldest first.
   * @param page - the tab's page.
   * @param query - which requests, how many, and whether to forget them after.
   * @returns the requests, each with its method, redacted URL, status or failure, and kind.
   */
  network(page: LogPage, query: NetworkQuery): LogView {
    const log = this.#logOf(page)
    const pattern = query.urlPattern
    const matches = pattern === undefined ? log.network : log.network.filter(entry => entry.url.includes(pattern))
    const blocks = matches.map((entry) => {
      const outcome = entry.status === undefined ? entry.failure === undefined ? 'pending' : `failed: ${entry.failure}` : String(entry.status)
      return `${entry.method} ${entry.url} → ${outcome} (${entry.type})`
    })
    if (query.clear === true) log.network = []
    return { url: page.url(), found: matches.length, ...listed(blocks, query.limit) }
  }

  /**
   * The log of one page, or an empty one for a page the session never adopted.
   * @param page - the tab's page.
   * @returns its log.
   */
  #logOf(page: LogPage): TabLog {
    const log = this.#tabs.get(page)
    if (log !== undefined) return log
    const empty: TabLog = { host: '', console: [], network: [] }
    this.#tabs.set(page, empty)
    return empty
  }
}
