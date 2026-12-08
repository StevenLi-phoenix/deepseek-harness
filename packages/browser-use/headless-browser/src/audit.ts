/**
 * Recording what agents do in the browser so a person can watch it back, as
 * Claude in Chrome's audit mode does. While a tab's `audit_mode` setting is
 * `audit`, the first action on it starts an rrweb recording of its page's DOM,
 * and every later document the tab loads records too, each as a stream of its
 * own; each action is noted with its time, tool, and label under the DSH
 * Session that called it. A Session that took no action for half an hour ends,
 * and its next action starts another.
 *
 * The recorder runs in an isolated world the page's own scripts cannot reach,
 * so the page can neither observe nor change it. It records the DOM, not
 * pixels: canvas and video content are absent from a replay. rrweb masks
 * password fields unless the log records typed text as it is.
 *
 * On disk under the audit directory: `streams/<id>.json` holds a stream's
 * facts, `streams/<id>.jsonl` its events one batch per line, and
 * `sessions/<id>.json` a Session's actions. A stream stops growing at
 * {@link MAX_STREAM_BYTES}. With an {@link AuditRetention}, the log deletes
 * audits older than its age and, oldest first, audits past its size whenever a
 * new audit starts and when {@link AuditLog.prune} asks; an audit with an
 * action in the last {@link SESSION_IDLE_MS} stays.
 *
 * @module @deepseek-ai/dsh-headless-browser/audit
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rm, appendFile, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { CDPSession } from 'playwright-core'
import { firstLine } from './error.ts'

/** The isolated world the recorder runs in. */
export const AUDIT_WORLD = 'dsh-audit'

/** The binding the recorder sends its event batches through, exposed in that world alone. */
export const AUDIT_BINDING = '__dshAudit'

/** How often the recorder sends what it holds, in milliseconds, and how many events make it send at once. */
export const AUDIT_FLUSH = { ms: 1_000, events: 40 } as const

/** Most bytes of events one stream keeps; a stream that reaches it stops and is marked truncated. */
export const MAX_STREAM_BYTES = 40 * 1024 * 1024

/** How long a Session may take no action before its next action starts another audit, in milliseconds. */
export const SESSION_IDLE_MS = 30 * 60_000

/**
 * Least time between two passes of the retention that recording starts, in milliseconds: a pass reads every audit file,
 * and job workers start audits and finish GIFs many times a minute.
 */
export const PRUNE_SPACING_MS = 60_000

/** Who an action is noted under when no DSH Session called it. */
export const BROWSER_OWNER = 'browser'

/** What the recorder needs of a tab: a way to install it and to hear its batches; a tab's CDP session gives both. */
export interface AuditChannel {
  /**
   * Install the recorder in the isolated world of the tab's current document and of every later one.
   * @param source - the recorder script.
   */
  install(source: string): Promise<void>
  /**
   * Hear every batch the recorder sends.
   * @param listener - called with the batch as the recorder serialised it.
   */
  onBatch(listener: (payload: string) => void): void
}

/**
 * A channel into one isolated world of a tab: a script installed there for the current document and every later one,
 * and a binding only that world sees. The Page domain is enabled, because Chromium applies a document-start script to
 * a new document only for a session that has it on.
 *
 * With `quiet`, the session never enables the Runtime domain: a page can tell that some CDP client did (the
 * `Runtime.enable` leak the `cdpStealth` setting closes). Chromium then installs a binding only into the contexts that
 * exist when `Runtime.addBinding` runs, so the binding is added after the script created the world, and again each
 * time the tab's main frame commits a document; the script has to tolerate a binding that appears a moment late.
 * @param cdp - the tab's CDP session.
 * @param world - the isolated world's name.
 * @param binding - the binding's name.
 * @param quiet - whether to leave the Runtime domain off. @default false
 * @returns the channel.
 */
export function cdpWorldChannel(cdp: CDPSession, world: string, binding: string, quiet = false): AuditChannel {
  const bind = async (): Promise<void> => { await cdp.send('Runtime.addBinding', { name: binding, executionContextName: world }) }
  return {
    async install(source) {
      if (quiet) {
        await cdp.send('Page.enable')
        cdp.on('Page.frameNavigated', (event) => {
          if (event.frame.parentId === undefined) void bind().catch(() => { /* the tab is closing */ })
        })
        await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source, worldName: world, runImmediately: true })
        await bind()
        return
      }
      await cdp.send('Runtime.enable')
      await cdp.send('Page.enable')
      await bind()
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source, worldName: world, runImmediately: true })
    },
    onBatch(listener) {
      cdp.on('Runtime.bindingCalled', (event) => { if (event.name === binding) listener(event.payload) })
    },
  }
}

/**
 * The audit channel of one tab's CDP session.
 * @param cdp - the tab's CDP session.
 * @param quiet - whether to leave the Runtime domain off ({@link cdpWorldChannel}).
 * @returns the channel into {@link AUDIT_WORLD}.
 */
export function cdpAuditChannel(cdp: CDPSession, quiet = false): AuditChannel {
  return cdpWorldChannel(cdp, AUDIT_WORLD, AUDIT_BINDING, quiet)
}

/** One batch as the recorder sends it. */
interface Batch {
  readonly stream: string
  readonly startedAt: number
  readonly events: readonly unknown[]
}

/** What {@link startAudit} takes. */
export interface AuditStartOptions {
  readonly binding: string
  readonly flushMs: number
  readonly flushEvents: number
  /**
   * Record what is typed as it is: password fields unmasked, and every input event instead of a field's value only when
   * it is committed (focus leaving it), so the last field filled before a tab closes is kept too. Off when omitted.
   */
  readonly recordTypedText?: boolean
  /**
   * Start before the binding exists and look it up each time a batch goes out, holding the events until it does: a
   * browser that never enables the Runtime domain gets its binding a moment after the document starts. Off when omitted.
   */
  readonly lateBinding?: boolean
}

/** The rrweb recorder as its bundle exposes it in the isolated world. */
interface RrwebRecord {
  record(options: {
    emit(event: unknown): void
    recordCanvas: boolean
    collectFonts: boolean
    inlineStylesheet: boolean
    maskInputOptions: Readonly<Record<string, boolean>>
    sampling: Readonly<Record<string, unknown>>
  }): unknown
}

/**
 * Start recording the document in the isolated world, after the rrweb bundle defined `rrwebRecord` there: the top
 * document only, since rrweb records same-origin frames from it. Each document is one stream with an id of its own;
 * events go out in batches through the binding, on a timer, when a batch fills, and when the page hides. Runs inside
 * the page, so it references nothing outside itself.
 * @param options - the binding and when to send.
 */
export function startAudit(options: AuditStartOptions): void {
  if (window !== window.top) return
  const scope = globalThis as typeof globalThis & { rrwebRecord?: RrwebRecord; __dshAuditStarted?: boolean }
  const record = scope.rrwebRecord
  if (scope.__dshAuditStarted === true || record === undefined || (options.lateBinding !== true && typeof Reflect.get(scope, options.binding) !== 'function')) return
  scope.__dshAuditStarted = true
  const stream = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  const startedAt = Date.now()
  let held: unknown[] = []
  const flush = (): void => {
    const send: unknown = Reflect.get(scope, options.binding)
    if (held.length === 0 || typeof send !== 'function') return
    const events = held
    held = []
    Reflect.apply(send, undefined, [JSON.stringify({ stream, startedAt, events })])
  }
  record.record({
    emit: (event) => {
      held.push(event)
      if (held.length >= options.flushEvents) flush()
    },
    recordCanvas: false,
    collectFonts: false,
    inlineStylesheet: true,
    maskInputOptions: { password: options.recordTypedText !== true },
    sampling: { mousemove: 50, mouseInteraction: true, scroll: 100, media: 800, input: options.recordTypedText === true ? 'all' : 'last' },
  })
  setInterval(flush, options.flushMs)
  addEventListener('pagehide', flush, { capture: true })
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush() })
}

/**
 * The recorder script: the rrweb record bundle, then {@link startAudit}.
 * @param bundle - the rrweb record bundle's source.
 * @param recordTypedText - whether what is typed is recorded as it is ({@link AuditStartOptions.recordTypedText}).
 * @param lateBinding - whether the recorder starts before its binding exists ({@link AuditStartOptions.lateBinding}).
 * @returns the script for the isolated world.
 */
export function auditSource(bundle: string, recordTypedText = false, lateBinding = false): string {
  const options: AuditStartOptions = {
    binding: AUDIT_BINDING,
    flushMs: AUDIT_FLUSH.ms,
    flushEvents: AUDIT_FLUSH.events,
    recordTypedText,
    ...lateBinding ? { lateBinding } : {},
  }
  return `${bundle}\n;(${startAudit.toString()})(${JSON.stringify(options)});`
}

/**
 * Read the rrweb record bundle that ships with the package.
 * @returns its source.
 */
export async function readRecordBundle(): Promise<string> {
  const require = createRequire(import.meta.url)
  return await readFile(join(dirname(require.resolve('@rrweb/record')), 'record.umd.min.cjs'), 'utf8')
}

/** One stream's facts. */
export interface StreamFacts {
  readonly id: string
  /** The plugin run that recorded it; tab ids restart with a run. */
  readonly run: string
  readonly tab: string
  readonly startedAt: number
  /** The document's address, from the recording's first event. */
  readonly url: string
  readonly truncated: boolean
}

/** One noted action. */
export interface AuditAction {
  /** When it was noted, in milliseconds since the epoch. */
  readonly t: number
  readonly tool: string
  readonly label: string
  readonly tab: string
}

/** One audit: the actions one DSH Session took in one stretch. */
export interface AuditSession {
  readonly id: string
  readonly owner: string
  readonly run: string
  readonly startedAt: number
  lastActivityAt: number
  readonly actions: AuditAction[]
}

/** A run of actions on one stream, the part of an audit one replay shows. */
export interface AuditSegment {
  readonly stream: string
  readonly tab: string
  /** The address of the stream's document. */
  readonly url: string
  readonly tStart: number
  tEnd: number
  readonly actions: AuditAction[]
}

/** An audit as the list shows it. */
export interface AuditSummary {
  readonly id: string
  readonly owner: string
  readonly startedAt: number
  readonly lastActivityAt: number
  readonly actions: number
  readonly segments: number
  /** The sites the audit went through, in order, each once per visit. */
  readonly journey: readonly string[]
}

/** An audit with everything its replay needs. */
export interface AuditPayload {
  readonly session: AuditSession
  readonly segments: readonly AuditSegment[]
  readonly streams: Readonly<Record<string, StreamFacts & { readonly events: readonly unknown[] }>>
}

/** What one action notes. */
export interface AuditNote {
  /** The DSH Session that called it, or {@link BROWSER_OWNER}. */
  readonly owner: string
  readonly tool: string
  /** What it did and to what; the text it typed only when the plugin records typed text. */
  readonly label: string
  readonly tab: string
}

/** A stream being recorded. */
interface LiveStream {
  facts: StreamFacts
  bytes: number
}

/** How long audits are kept and how much disk they take. */
export interface AuditRetention {
  /** Most time since an audit's last action, in milliseconds; an older audit is deleted. 0 keeps audits of any age. */
  readonly maxAgeMs: number
  /**
   * Most bytes the audit files take together; past it the oldest audits are deleted until the rest fit. 0 sets no size.
   * Audits still being recorded are never deleted, so they can take more until they go idle.
   */
  readonly maxBytes: number
}

/** One finished recording of another kind that the retention bounds with the audits. */
export interface RetainedRecording {
  readonly id: string
  /** When it ended, in milliseconds since the epoch; its age counts from then. */
  readonly endedAt: number
  /** The bytes its files take. */
  readonly bytes: number
}

/** Recordings of another kind kept beside the audits, such as the automatic GIFs, under the same retention. */
export interface RetainedRecordings {
  /**
   * The finished recordings.
   * @returns each with its end and size.
   */
  entries(): Promise<readonly RetainedRecording[]>
  /**
   * Delete one recording.
   * @param id - its id.
   */
  remove(id: string): Promise<void>
}

/** What an audit log is built from. */
export interface AuditLogOptions {
  readonly dir: string
  readonly log: Pick<Context['logger'], 'info' | 'warn'>
  /** When audits are deleted without the owner; without it every audit stays until it is deleted by hand. */
  readonly retention?: AuditRetention
  /** Other recordings the retention bounds together with the audits, in one age and one size. */
  readonly others?: RetainedRecordings
  /**
   * Record what is typed as it is ({@link AuditStartOptions.recordTypedText}). The shipped recorder masks password fields
   * and records a field's value when it is committed otherwise; a {@link source} given here decides for itself.
   */
  readonly recordTypedText?: boolean
  /**
   * Start the shipped recorder before its binding exists ({@link AuditStartOptions.lateBinding}); a {@link source} given
   * here decides for itself.
   */
  readonly lateBinding?: boolean
  /** The recorder script, read once on the first install; the shipped rrweb bundle and {@link startAudit} by default. */
  readonly source?: () => Promise<string>
  /** Most bytes of events one stream keeps; {@link MAX_STREAM_BYTES} by default. */
  readonly maxStreamBytes?: number
  readonly now?: () => number
}

/**
 * Parse one batch from the recorder; the isolated world is the only sender, but a batch still crosses a process
 * boundary as text.
 * @param payload - the batch as sent.
 * @returns the batch, or nothing when it is not one.
 */
function parseBatch(payload: string): Batch | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch (error: unknown) {
    void error
    return undefined
  }
  const stream = field(parsed, 'stream')
  const startedAt = field(parsed, 'startedAt')
  const events = field(parsed, 'events')
  if (typeof stream !== 'string' || !/^[a-z0-9]{1,32}$/u.test(stream) || typeof startedAt !== 'number' || !Array.isArray(events)) return undefined
  return { stream, startedAt, events }
}

/**
 * The address a recording's meta event names.
 * @param events - the first events of a stream.
 * @returns the address, or an empty string when no meta event leads them.
 */
function metaHref(events: readonly unknown[]): string {
  const href = field(field(events.find(event => field(event, 'type') === 4), 'data'), 'href')
  return typeof href === 'string' ? href : ''
}

/**
 * One field of a parsed JSON value.
 * @param value - the value.
 * @param key - the field.
 * @returns the field, or nothing when the value is no object.
 */
function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
}

/** An audit's segments and the streams they replay. */
export interface PlacedActions {
  readonly segments: AuditSegment[]
  readonly streams: Map<string, StreamFacts>
}

/**
 * Split an audit's actions into runs on one stream: each action belongs to the latest stream of its tab that started
 * before it, or, for the first action on a tab, the stream its recorder started for it. An action on a tab that
 * recorded nothing is in no segment.
 * @param session - the audit.
 * @param streams - every stream on disk.
 * @returns the segments, in order, and the streams they use.
 */
export function segmentsOf(session: AuditSession, streams: readonly StreamFacts[]): PlacedActions {
  const segments: AuditSegment[] = []
  const used = new Map<string, StreamFacts>()
  const byTab = new Map<string, StreamFacts[]>()
  for (const stream of streams) {
    if (stream.run !== session.run) continue
    const list = byTab.get(stream.tab) ?? []
    list.push(stream)
    byTab.set(stream.tab, list)
  }
  for (const list of byTab.values()) list.sort((a, b) => a.startedAt - b.startedAt)
  for (const action of session.actions) {
    const own = byTab.get(action.tab) ?? []
    const stream = own.filter(candidate => candidate.startedAt <= action.t).at(-1) ?? own[0]
    if (stream === undefined) continue
    used.set(stream.id, stream)
    const last = segments.at(-1)
    if (last?.stream === stream.id) {
      last.tEnd = action.t
      last.actions.push(action)
    } else {
      segments.push({ stream: stream.id, tab: action.tab, url: stream.url, tStart: action.t, tEnd: action.t, actions: [action] })
    }
  }
  return { segments, streams: used }
}

/**
 * The events of one stream file's lines; a line a crash cut short is left out.
 * @param text - the file's text.
 * @returns the events, oldest first.
 */
export function eventsOf(text: string): unknown[] {
  return text.split('\n').filter(line => line !== '').flatMap((line): unknown[] => {
    try {
      const batch: unknown = JSON.parse(line)
      return Array.isArray(batch) ? batch : []
    } catch (error: unknown) {
      void error
      return []
    }
  })
}

/**
 * The host of an address, for an audit's journey.
 * @param url - the address.
 * @returns its host, or the address itself when it has none.
 */
function hostOf(url: string): string {
  try {
    return new URL(url).host || url
  } catch (error: unknown) {
    void error
    return url
  }
}

/** The audits on disk and the streams being recorded. */
export class AuditLog {
  readonly #dir: string
  readonly #log: Pick<Context['logger'], 'info' | 'warn'>
  readonly #source: () => Promise<string>
  readonly #maxStreamBytes: number
  readonly #retention: AuditRetention | undefined
  readonly #others: RetainedRecordings | undefined
  readonly #now: () => number
  readonly #run = randomBytes(4).toString('hex')
  readonly #streams = new Map<string, LiveStream>()
  readonly #live = new Map<string, AuditSession>()
  #script: Promise<string> | undefined
  #writes: Promise<void> = Promise.resolve()
  #pruneQueued = false
  #lastPrune = Number.NEGATIVE_INFINITY

  /** @param options - the directory, the logger, the recorder script, and the clock. */
  constructor(options: AuditLogOptions) {
    this.#dir = options.dir
    this.#log = options.log
    this.#source = options.source ?? (async () => {
      return auditSource(await readRecordBundle(), options.recordTypedText === true, options.lateBinding === true)
    })
    this.#maxStreamBytes = options.maxStreamBytes ?? MAX_STREAM_BYTES
    this.#retention = options.retention
    this.#others = options.others
    this.#now = options.now ?? Date.now
  }

  /**
   * Start recording one tab: its current document now and every later one as it loads.
   * @param tab - the tab id.
   * @param channel - the tab's channel; call once per tab page.
   */
  async attach(tab: string, channel: AuditChannel): Promise<void> {
    const source = await (this.#script ??= this.#source())
    channel.onBatch((payload) => { this.#ingest(tab, payload) })
    await channel.install(source)
    this.#log.info('headless-browser: recording tab %s for the audit', tab)
  }

  /**
   * Note one action under its Session's audit, starting a new audit after an idle stretch.
   * @param note - the Session, tool, label, and tab.
   */
  note(note: AuditNote): void {
    const now = this.#now()
    const current = this.#live.get(note.owner)
    const session = current !== undefined && now - current.lastActivityAt < SESSION_IDLE_MS ? current : {
      id: `${now.toString(36)}${randomBytes(3).toString('hex')}`,
      owner: note.owner,
      run: this.#run,
      startedAt: now,
      lastActivityAt: now,
      actions: [],
    }
    if (session !== current) {
      // An idle Session's audit is finished; only the open ones stay in memory.
      for (const [owner, live] of this.#live) if (now - live.lastActivityAt >= SESSION_IDLE_MS) this.#live.delete(owner)
    }
    this.#live.set(note.owner, session)
    session.actions.push({ t: now, tool: note.tool, label: note.label, tab: note.tab })
    session.lastActivityAt = now
    const snapshot = JSON.stringify(session)
    this.#write(async () => {
      await mkdir(join(this.#dir, 'sessions'), { recursive: true })
      await writeFile(join(this.#dir, 'sessions', `${session.id}.json`), snapshot)
    })
    // After the new audit's file, so the pass sees the streams it shows.
    if (session !== current) this.requestPrune()
  }

  /**
   * Apply the retention after every write queued so far. Without a retention this only waits for the queued writes.
   */
  async prune(): Promise<void> {
    this.#queuePrune()
    await this.flush()
  }

  /**
   * Ask for a pass of the retention, as a new audit does when it starts and a finished recording of another kind does;
   * none is queued within {@link PRUNE_SPACING_MS} of the last pass's start.
   */
  requestPrune(): void {
    if (this.#now() - this.#lastPrune >= PRUNE_SPACING_MS) this.#queuePrune()
  }

  /**
   * Wait for every write queued so far.
   */
  async flush(): Promise<void> {
    await this.#writes
  }

  /**
   * The audits on disk, newest first.
   * @returns their summaries.
   */
  async list(): Promise<AuditSummary[]> {
    await this.flush()
    const streams = await this.#readStreams()
    const sessions = await this.#readSessions()
    return sessions.sort((a, b) => b.startedAt - a.startedAt).map((session) => {
      const { segments } = segmentsOf(session, streams)
      const journey: string[] = []
      for (const segment of segments) {
        const site = hostOf(segment.url) || `tab ${segment.tab}`
        if (journey.at(-1) !== site) journey.push(site)
      }
      return {
        id: session.id,
        owner: session.owner,
        startedAt: session.startedAt,
        lastActivityAt: session.lastActivityAt,
        actions: session.actions.length,
        segments: segments.length,
        journey,
      }
    })
  }

  /**
   * One audit with the events of its streams.
   * @param id - the audit id.
   * @returns the audit, or nothing when no audit has that id.
   */
  async read(id: string): Promise<AuditPayload | undefined> {
    await this.flush()
    const session = (await this.#readSessions()).find(candidate => candidate.id === id)
    if (session === undefined) return undefined
    const placed = segmentsOf(session, await this.#readStreams())
    const streams: Record<string, StreamFacts & { readonly events: readonly unknown[] }> = {}
    for (const [id, facts] of placed.streams) {
      // A stream whose recorder sent no event before the browser closed has facts and no events.
      const text = await readFile(join(this.#dir, 'streams', `${id}.jsonl`), 'utf8').catch(() => '')
      streams[id] = { ...facts, events: eventsOf(text) }
    }
    return { session, segments: placed.segments, streams }
  }

  /**
   * Delete one audit, and the streams no other audit shows.
   * @param id - the audit id.
   * @returns whether an audit had that id.
   */
  async remove(id: string): Promise<boolean> {
    await this.flush()
    const sessions = await this.#readSessions()
    const session = sessions.find(candidate => candidate.id === id)
    if (session === undefined) return false
    const streams = await this.#readStreams()
    const kept = new Set(sessions.filter(other => other.id !== id).flatMap(other => [...segmentsOf(other, streams).streams.keys()]))
    for (const stream of segmentsOf(session, streams).streams.keys()) {
      if (!kept.has(stream)) await this.#removeStream(stream)
    }
    await this.#removeSession(id)
    this.#log.info('headless-browser: deleted audit %s', id)
    return true
  }

  /**
   * Delete one stream's files.
   * @param id - the stream id.
   */
  async #removeStream(id: string): Promise<void> {
    await rm(join(this.#dir, 'streams', `${id}.json`), { force: true })
    await rm(join(this.#dir, 'streams', `${id}.jsonl`), { force: true })
  }

  /**
   * Delete one audit's file, and forget it as its Session's current audit.
   * @param id - the audit id.
   */
  async #removeSession(id: string): Promise<void> {
    await rm(join(this.#dir, 'sessions', `${id}.json`), { force: true })
    for (const [owner] of [...this.#live].filter(([, live]) => live.id === id)) this.#live.delete(owner)
  }

  /**
   * Queue one pass of the retention after the writes queued so far, unless a pass is queued and has not started.
   */
  #queuePrune(): void {
    const retention = this.#retention
    if (retention === undefined || this.#pruneQueued) return
    this.#pruneQueued = true
    this.#write(async () => {
      this.#pruneQueued = false
      this.#lastPrune = this.#now()
      try {
        await this.#prune(retention)
      } catch (error: unknown) {
        // The audits stay as they are; the next new audit applies the retention again.
        this.#log.warn('headless-browser: applying the audit retention failed: %s', firstLine(error))
      }
    })
  }

  /**
   * One pass of the retention. It deletes the audits and other recordings past its age; then the streams no audit
   * shows that none ever can (an earlier run's) or that are past its age; then the oldest audits and other recordings
   * until the files fit its size. An audit with an action in the last {@link SESSION_IDLE_MS} stays, and a stream stays
   * while a kept audit shows it.
   * @param retention - the age and size.
   */
  async #prune(retention: AuditRetention): Promise<void> {
    const now = this.#now()
    const sessions = (await this.#readSessions()).sort((a, b) => a.lastActivityAt - b.lastActivityAt)
    const streams = await this.#readStreams()
    const facts = new Map(streams.map(stream => [stream.id, stream]))
    const bytes = await this.#fileBytes()
    const expired = (time: number): boolean => retention.maxAgeMs > 0 && now - time > retention.maxAgeMs
    const recording = (session: AuditSession): boolean => now - session.lastActivityAt < SESSION_IDLE_MS
    const shows = (session: AuditSession): string[] => [...segmentsOf(session, streams).streams.keys()]
    const viewers = new Map<string, number>()
    for (const session of sessions) for (const id of shows(session)) viewers.set(id, (viewers.get(id) ?? 0) + 1)
    const freed = { audits: 0, streams: 0, others: 0, bytes: 0 }
    let total = [...bytes.values()].reduce((sum, size) => sum + size, 0)
    const take = (key: string): void => {
      const size = bytes.get(key) ?? 0
      bytes.delete(key)
      total -= size
      freed.bytes += size
    }
    const dropStream = async (id: string): Promise<void> => {
      await this.#removeStream(id)
      take(`streams/${id}`)
      freed.streams += 1
    }
    const dropSession = async (session: AuditSession): Promise<void> => {
      await this.#removeSession(session.id)
      take(`sessions/${session.id}`)
      freed.audits += 1
      for (const id of shows(session)) {
        const left = Number(viewers.get(id)) - 1
        viewers.set(id, left)
        if (left === 0) await dropStream(id)
      }
    }
    const others = [...await this.#others?.entries() ?? []]
    total += others.reduce((sum, other) => sum + other.bytes, 0)
    const dropOther = async (other: RetainedRecording): Promise<void> => {
      await this.#others?.remove(other.id)
      total -= other.bytes
      freed.bytes += other.bytes
      freed.others += 1
    }
    /** What the size pass may delete, oldest first: idle audits and other recordings. */
    const kept: { readonly at: number; readonly drop: () => Promise<void> }[] = []
    for (const session of sessions) {
      if (recording(session)) continue
      if (expired(session.lastActivityAt)) await dropSession(session)
      else kept.push({ at: session.lastActivityAt, drop: async () => { await dropSession(session) } })
    }
    for (const other of others) {
      if (expired(other.endedAt)) await dropOther(other)
      else kept.push({ at: other.endedAt, drop: async () => { await dropOther(other) } })
    }
    kept.sort((a, b) => a.at - b.at)
    for (const key of [...bytes.keys()].filter(name => name.startsWith('streams/'))) {
      const id = key.slice('streams/'.length)
      if ((viewers.get(id) ?? 0) > 0) continue
      const stream = facts.get(id)
      // A stream with no facts on disk is this run's while this run is recording it.
      const thisRun = stream === undefined ? this.#streams.has(id) : stream.run === this.#run
      if (!thisRun || stream !== undefined && expired(stream.startedAt)) await dropStream(id)
    }
    for (const item of kept) {
      if (retention.maxBytes === 0 || total <= retention.maxBytes) break
      await item.drop()
    }
    if (freed.audits > 0 || freed.streams > 0 || freed.others > 0) {
      this.#log.info('headless-browser: the recording retention deleted %d audits, %d streams and %d other recordings (%d bytes); the'
        + ' recordings take %d bytes', freed.audits, freed.streams, freed.others, freed.bytes, total)
    }
    if (retention.maxBytes > 0 && total > retention.maxBytes) {
      this.#log.warn('headless-browser: the recordings still being made take %d bytes, over the %d bytes the retention keeps', total, retention.maxBytes)
    }
  }

  /**
   * The bytes of every audit file, by `sessions/<audit id>` and `streams/<stream id>`, a stream's facts and events
   * together.
   * @returns the sizes.
   */
  async #fileBytes(): Promise<Map<string, number>> {
    const sizes = new Map<string, number>()
    for (const name of ['sessions', 'streams']) {
      const dir = join(this.#dir, name)
      for (const file of await readdir(dir).catch(() => [])) {
        const id = file.replace(/\.jsonl?$/u, '')
        if (id === file) continue
        // A file deleted since the listing takes no space.
        const size = await stat(join(dir, file)).then(info => info.size, () => 0)
        sizes.set(`${name}/${id}`, (sizes.get(`${name}/${id}`) ?? 0) + size)
      }
    }
    return sizes
  }

  /**
   * Keep one batch from a tab's recorder.
   * @param tab - the tab it came from.
   * @param payload - the batch as sent.
   */
  #ingest(tab: string, payload: string): void {
    const batch = parseBatch(payload)
    if (batch === undefined) {
      this.#log.warn('headless-browser: tab %s sent an audit batch that is not one; it was dropped', tab)
      return
    }
    let live = this.#streams.get(batch.stream)
    const created = live === undefined
    live ??= {
      facts: { id: batch.stream, run: this.#run, tab, startedAt: batch.startedAt, url: metaHref(batch.events), truncated: false },
      bytes: 0,
    }
    this.#streams.set(batch.stream, live)
    if (live.facts.truncated) return
    const line = `${JSON.stringify(batch.events)}\n`
    const stream = live
    if (stream.bytes + line.length > this.#maxStreamBytes) {
      stream.facts = { ...stream.facts, truncated: true }
      this.#log.warn('headless-browser: the audit stream %s of tab %s reached %d bytes and stopped', batch.stream, tab, this.#maxStreamBytes)
      this.#writeFacts(stream.facts)
      return
    }
    stream.bytes += line.length
    if (created) this.#writeFacts(stream.facts)
    this.#write(async () => { await appendFile(join(this.#dir, 'streams', `${batch.stream}.jsonl`), line) })
  }

  /**
   * Queue writing a stream's facts.
   * @param facts - the facts.
   */
  #writeFacts(facts: StreamFacts): void {
    const text = JSON.stringify(facts)
    this.#write(async () => {
      await mkdir(join(this.#dir, 'streams'), { recursive: true })
      await writeFile(join(this.#dir, 'streams', `${facts.id}.json`), text)
    })
  }

  /**
   * Queue one write after every earlier one, so a stream's lines stay in order; a failed write is logged and the
   * recording goes on.
   * @param write - the write.
   */
  #write(write: () => Promise<void>): void {
    this.#writes = this.#writes.then(write).catch((error: unknown) => {
      this.#log.warn('headless-browser: writing the audit failed: %s', firstLine(error))
    })
  }

  /**
   * Every stream's facts on disk.
   * @returns the facts.
   */
  async #readStreams(): Promise<StreamFacts[]> {
    return await this.#readJson<StreamFacts>('streams')
  }

  /**
   * Every audit on disk.
   * @returns the audits.
   */
  async #readSessions(): Promise<AuditSession[]> {
    return await this.#readJson<AuditSession>('sessions')
  }

  /**
   * The `.json` files of one directory under the audit directory, parsed.
   * @param name - the directory.
   * @returns the parsed files; a directory that does not exist yet has none.
   */
  async #readJson<T>(name: string): Promise<T[]> {
    const dir = join(this.#dir, name)
    const files = await readdir(dir).catch(() => [])
    const parsed: T[] = []
    for (const file of files.filter(entry => entry.endsWith('.json'))) {
      try {
        // Written by this log alone, as JSON of the type it is read back as.
        parsed.push(JSON.parse(await readFile(join(dir, file), 'utf8')) as T)
      } catch (error: unknown) {
        this.#log.warn('headless-browser: the audit file %s cannot be read, so it is left out: %s', file, firstLine(error))
      }
    }
    return parsed
  }
}
