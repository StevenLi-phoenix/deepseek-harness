/**
 * Mail watches: each one polls a connected account with a Gmail search query on an interval and publishes one event
 * per new matching thread, with no model involved. A thread counts as new to a watch when its id and message count
 * have not been seen by that watch, so a new message in a known thread counts again.
 */

import type { BusEventInput, PublishOutcome } from '@deepseek-ai/dsh-event-bus'
import { errorText } from '@deepseek-ai/dsh-service-kit'
import { parseMailbox } from './address.ts'
import type { SearchOptions, SearchResult, ThreadSummary } from './types.ts'

/** Thread identities one watch remembers; the oldest are dropped beyond it. */
export const MAX_SEEN_PER_WATCH = 5000

/** One configured watch. */
export interface MailWatch {
  /** Lower-case letters, digits, and dashes; unique among the watches; it names the event kind and subject. */
  id: string
  /** Account id as connected in Settings. */
  account: string
  /** Gmail search syntax. */
  query: string
  /** Minutes between polls. */
  everyMinutes: number
  /** Regular-expression sources matched case-insensitively against the thread subject; a match skips the thread. */
  ignoreSubjects: string[]
  /** Lower-case domains or full addresses; a thread from an entry's address, domain, or a subdomain of it is skipped. */
  ignoreSenders: string[]
  /** Pages of `pageSize` threads one poll reads at most. */
  maxPages: number
}

/** Timers a watcher starts; the caller owns their disposal and returns a disposer for each. */
export interface WatchSchedule {
  /**
   * Run a callback once.
   * @param callback - what to run.
   * @param delayMs - delay in milliseconds.
   * @returns a disposer that cancels it.
   */
  timeout(callback: () => void, delayMs: number): () => void
  /**
   * Run a callback repeatedly.
   * @param callback - what to run.
   * @param delayMs - period in milliseconds.
   * @returns a disposer that stops it.
   */
  interval(callback: () => void, delayMs: number): () => void
}

/** What a {@link MailWatcher} calls. */
export interface WatchDeps {
  /** The service's own search, newest first. */
  readonly search: (account: string, query: string, options: SearchOptions) => Promise<SearchResult>
  /** Publish one event to the bus; rejects when the bus is unavailable. */
  readonly publish: (event: BusEventInput) => Promise<PublishOutcome>
  /** Threads one page holds at most (the service's `maxSearchResults`). */
  readonly pageSize: number
  readonly schedule: WatchSchedule
  readonly logger: { debug(message: string): void; info(message: string): void; warn(message: string): void }
}

const WATCH_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

/**
 * Fail at load on watches that cannot work.
 * @param watches - the configured watches.
 * @throws Error `gmail: watches[<i>] ...` on a bad or duplicate id, an empty account, query, or sender entry, or a bad pattern.
 */
export function assertWatches(watches: readonly MailWatch[]): void {
  const ids = new Set<string>()
  watches.forEach((watch, index) => {
    const at = `gmail: watches[${index}]`
    if (!WATCH_ID.test(watch.id)) throw new Error(`${at} id "${watch.id}" must hold lower-case letters, digits, and dashes only`)
    if (ids.has(watch.id)) throw new Error(`${at} id "${watch.id}" is used by an earlier watch`)
    ids.add(watch.id)
    if (watch.account.trim() === '') throw new Error(`${at} (${watch.id}) account is empty`)
    if (watch.query.trim() === '') throw new Error(`${at} (${watch.id}) query is empty`)
    if (watch.ignoreSenders.some(entry => entry.trim() === '')) {
      throw new Error(`${at} (${watch.id}) ignoreSenders holds an empty entry`)
    }
    compileSubjects(watch)
  })
}

/** The watch's subject patterns, compiled; an invalid one fails with the watch and the pattern. */
function compileSubjects(watch: MailWatch): RegExp[] {
  return watch.ignoreSubjects.map((source) => {
    try {
      return new RegExp(source, 'i')
    } catch (error) {
      throw new Error(`gmail: watch ${watch.id} ignoreSubjects pattern "${source}" is not a valid regular expression: ${errorText(error)}`, { cause: error })
    }
  })
}

/** The address a `From` header names, lower-cased; undefined when it holds no single plain address. */
function senderAddress(from: string): string | undefined {
  try {
    return parseMailbox(from).address.toLowerCase()
  } catch {
    // AddressProblem: a header that is not one plain address has no sender to match or to name as the actor.
    return undefined
  }
}

/** Whether a sender address is one of the entries, or in a domain that is one or below one. */
function senderIgnored(address: string, entries: readonly string[]): boolean {
  const domain = address.slice(address.lastIndexOf('@') + 1)
  return entries.some(entry => address === entry || domain === entry || domain.endsWith(`.${entry}`))
}

/** What one watch remembers between polls. */
interface WatchState {
  readonly watch: MailWatch
  readonly subjects: readonly RegExp[]
  readonly senders: readonly string[]
  /** Thread identities already published or skipped, oldest first. */
  readonly seen: Set<string>
  running: boolean
  /** Message of the failure already logged, until a poll succeeds. */
  failure: string | undefined
}

/** The identity of a thread for one watch: a new message makes it new again. */
function identity(thread: ThreadSummary): string {
  return `${thread.id}:${thread.messages}`
}

/** Polls the configured watches and publishes an event per new matching thread. */
export class MailWatcher {
  private readonly states: WatchState[]
  private stopped = false

  /**
   * @param deps - search, publish, page size, timers, and logger.
   * @param watches - validated watches (see {@link assertWatches}).
   */
  constructor(private readonly deps: WatchDeps, watches: readonly MailWatch[]) {
    this.states = watches.map(watch => ({
      watch,
      subjects: compileSubjects(watch),
      senders: watch.ignoreSenders.map(entry => entry.trim().toLowerCase()),
      seen: new Set<string>(),
      running: false,
      failure: undefined,
    }))
  }

  /**
   * Schedule every watch: a first poll right away, then one every `everyMinutes`.
   * @returns a disposer that cancels the timers and keeps polls still running from publishing.
   */
  start(): () => void {
    const disposers = this.states.flatMap((state) => {
      const tick = (): void => { void this.tick(state) }
      return [
        this.deps.schedule.timeout(tick, 0),
        this.deps.schedule.interval(tick, state.watch.everyMinutes * 60_000),
      ]
    })
    return () => {
      this.stopped = true
      for (const dispose of disposers) dispose()
    }
  }

  /** One timer firing: skipped while the watch's previous poll runs; a failed poll is logged, never thrown. */
  private async tick(state: WatchState): Promise<void> {
    if (state.running) return
    state.running = true
    try {
      await this.poll(state)
      if (state.failure !== undefined) {
        this.deps.logger.info(`gmail: watch ${state.watch.id}: polling works again`)
        state.failure = undefined
      }
    } catch (error) {
      const message = errorText(error)
      if (state.failure !== message) this.deps.logger.warn(`gmail: watch ${state.watch.id}: poll failed: ${message}`)
      state.failure = message
    } finally {
      state.running = false
    }
  }

  /** Read pages newest first while they hold something new, then handle the new threads oldest first. */
  private async poll(state: WatchState): Promise<void> {
    const { watch, seen } = state
    const fresh = new Map<string, ThreadSummary>()
    let pageToken: string | undefined
    for (let page = 0; page < watch.maxPages; page++) {
      const result = await this.deps.search(watch.account, watch.query, { max: this.deps.pageSize, pageToken })
      const news = result.threads.filter(thread => !seen.has(identity(thread)))
      for (const thread of news) fresh.set(identity(thread), thread)
      if (news.length === 0 || result.nextPageToken === null) break
      pageToken = result.nextPageToken
    }
    let ignored = 0
    let published = 0
    for (const [key, thread] of [...fresh].reverse()) {
      if (this.stopped) break
      if (this.ignores(state, thread)) {
        ignored++
      } else {
        await this.deps.publish(this.event(watch, thread))
        published++
      }
      this.remember(seen, key)
    }
    this.deps.logger.debug(`gmail: watch ${watch.id}: ${fresh.size} new, ${ignored} ignored, ${published} published`)
  }

  /** Whether a subject or sender rule skips the thread. */
  private ignores(state: WatchState, thread: ThreadSummary): boolean {
    if (state.subjects.some(pattern => pattern.test(thread.subject))) return true
    const address = senderAddress(thread.from)
    return address !== undefined && senderIgnored(address, state.senders)
  }

  /** The event of one new thread; `text` carries sender-written words. */
  private event(watch: MailWatch, thread: ThreadSummary): BusEventInput {
    return {
      source: 'gmail',
      kind: `gmail.mail.${watch.id}`,
      key: `${watch.id}:${thread.id}:${thread.messages}`,
      subject: watch.id,
      title: `New mail for ${watch.id}`,
      actor: senderAddress(thread.from),
      text: `Thread ${thread.id} · From: ${thread.from} · Subject: ${thread.subject} · ${thread.snippet}`,
      occurredAt: thread.date ?? undefined,
    }
  }

  /** Mark a thread handled, dropping the oldest identity beyond the bound. */
  private remember(seen: Set<string>, key: string): void {
    seen.add(key)
    if (seen.size > MAX_SEEN_PER_WATCH) seen.delete(seen.values().next().value as string)
  }
}
