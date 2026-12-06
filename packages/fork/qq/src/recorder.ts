/**
 * The recording half of the QQ channel, run by the `qq-recorder` service (an AMS service of its own process): it holds the
 * one connection to the protocol end (NapCat's OneBot server), writes the recorded groups' messages and downloads to
 * `qq.db` and the data directory, and answers reads over {@link ./server.ts}. It owns those files exclusively; DSH reaches
 * the data only through the protocol in {@link ./protocol.ts}. Settings come from DSH (`applyConfig`) and survive in
 * `recorder-config.json`, so a DSH restart or deploy never touches the connection. It decides nothing about what the data
 * means: digests, notes, tools, and the owner notice are DSH's.
 *
 * This class owns the connection state and the connection loop; the group messages, reads, downloads, backfill, login view, event
 * stream, saved configuration, and retention live in the `recorder-*`, `backfill`, `connection-state`, and `retention` modules,
 * which take narrow capabilities from it. Like it, they load no `@deepseek-ai/*` package (`tests/isolation.spec.ts`).
 *
 * Logging: routine connection trouble is `info` (DSH tells the owner about an outage); `error` is reserved for faults a
 * person has to fix, because AMS escalates `error` lines to the alert journal.
 */

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Backfiller } from './backfill.ts'
import { ConnectionState } from './connection-state.ts'
import { OneBotClient, type OneBotEvent } from './onebot.ts'
import type {
  ConfigApplied, Group, LegacyDigestState, Login, Member, Message, Refresh, MediaHeader, RecorderConfig, RecorderEvent, Status,
} from './protocol.ts'
import { configProblem, loadSavedConfig, saveConfig } from './recorder-config.ts'
import { errorText, type RecorderLogger } from './recorder-env.ts'
import { RecorderEvents } from './recorder-events.ts'
import { LoginView } from './recorder-login.ts'
import { Ingest } from './recorder-ingest.ts'
import { MediaDownloads } from './recorder-media.ts'
import { RecorderReads } from './recorder-reads.ts'
import { prune } from './retention.ts'
import { QqStore } from './store.ts'

export type { RecorderLogger } from './recorder-env.ts'
export { MediaNotSaved } from './recorder-reads.ts'

/** What the recorder needs from its host process. */
export interface RecorderDeps {
  /** Directory of `qq.db`, downloads, and the state files; the recorder is the only process that opens them. */
  dataDir: string
  logger: RecorderLogger
  /** Value of a secret by its environment name; undefined while unset. Never logged. */
  secret(name: string): string | undefined
  /** Fingerprint of the running build, reported by `hello`. */
  build?: string
  /** Replaced by tests. */
  now?: () => number
  fetch?: typeof fetch
  /** Opens the OneBot socket; tests substitute a double. */
  oneBot?: { requestTimeoutMs?: number; idleTimeoutMs?: number }
}

/** A configuration the recorder refuses; the server answers 422. */
export class ConfigRejected extends Error {}

const STALE_PHASES: ReadonlySet<string> = new Set(['restarting', 'logging-in', 'preparing', 'unknown'])
const FIRST_RETRY_MS = 2000
const MAX_RETRY_MS = 120_000
const STABLE_MS = 60_000
const GROUP_REFRESH_MS = 3_600_000
const SCHEDULE_MS = 10 * 60_000
const RETENTION_CHECK_MS = 6 * 3_600_000
const RECENT_LOGIN_MS = 10 * 60_000
const WAKE_GAP_MS = 10_000
const WAIT_CONFIG_MS = 30_000








/** The recorder. */
export class QqRecorder {
  /** The message database, `qq.db` in {@link QqRecorder.dataDir}. */
  readonly store: QqStore
  /** The directory holding the database, saved media, and the saved configuration. */
  readonly dataDir: string
  /** When this recorder instance started, in epoch milliseconds. */
  readonly startedAt: number
  private config: RecorderConfig | undefined
  private readonly abort = new AbortController()
  private readonly inflight = new Set<Promise<void>>()
  private client: OneBotClient | undefined
  private connAbort: AbortController | undefined
  private reconfigured = false
  private loop: Promise<void> | undefined
  private schedule: Promise<void> | undefined
  private aliveTimer: NodeJS.Timeout | undefined
  private stopping = false
  private started = false
  private selfId = ''
  private disconnectedSince: number | undefined
  private botOfflineAt: number | undefined
  private connState: Status['connection']['state'] = 'starting'
  private connSince: number | undefined
  private attempt = 0
  private lastError: string | undefined
  private lastWakeAt = 0
  private readonly connectionState: ConnectionState
  private openedAt: number | undefined
  private lastDisconnectAt: number | undefined
  private wakeRetry: (() => void) | undefined
  private readonly events: RecorderEvents
  private readonly login: LoginView
  private readonly downloads: MediaDownloads
  private readonly backfiller: Backfiller
  private readonly reads: RecorderReads
  private readonly ingest: Ingest
  /** The clock; tests replace it. */
  now: () => number

  /**
   * @param deps - data directory, log sink, secrets, and test seams.
   */
  constructor(private readonly deps: RecorderDeps) {
    this.now = deps.now ?? Date.now
    this.startedAt = this.now()
    this.dataDir = deps.dataDir
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 })
    this.store = new QqStore(join(this.dataDir, 'qq.db'))
    this.events = new RecorderEvents(deps.logger)
    this.login = new LoginView({
      logger: deps.logger, fetch: deps.fetch, now: () => this.now(), token: () => this.token(), connected: () => this.connState === 'connected',
    })
    this.downloads = new MediaDownloads({
      store: this.store, dataDir: this.dataDir, fetch: deps.fetch, logger: deps.logger, now: () => this.now(),
      settings: () => this.live, client: () => this.client, saved: (kind) => { this.ingest.counters[kind] += 1 },
      track: (work) => { this.track(work) },
    })
    this.connectionState = new ConnectionState(join(this.dataDir, 'connection-state.json'), deps.logger)
    this.backfiller = new Backfiller({
      logger: deps.logger, state: this.connectionState, now: () => this.now(), settings: () => this.live.backfill,
      recordedIds: () => this.recordedIds, lastDisconnectAt: () => this.lastDisconnectAt, client: () => this.client,
      stopping: () => this.stopping, delay: async (ms) => { await this.delay(ms) },
      hasMessage: (groupId, messageId) => this.store.hasMessage(groupId, messageId),
      record: (event, backfilled) => this.ingest.record(event, backfilled),
    })
    this.ingest = new Ingest({
      logger: deps.logger, store: this.store, events: this.events, downloads: this.downloads, startedAt: this.startedAt,
      now: () => this.now(), recordedIds: () => this.recordedIds, selfId: () => this.selfId, groups: () => this.groups(),
    })
    this.reads = new RecorderReads({
      store: this.store, dataDir: this.dataDir, recordedIds: () => this.recordedIds, settings: () => this.live,
      unlistedSeen: groupId => this.ingest.unlistedSeen(groupId),
    })
    this.loadSavedConfig()
  }

  // ---- lifecycle ----

  /** Begin connecting (as soon as a configuration is known) and the scheduled upkeep. */
  start(): void {
    if (this.started) return
    this.started = true
    this.loop = this.run()
    this.schedule = this.scheduled()
    this.aliveTimer = setInterval(() => { if (this.client?.connected === true) this.touchAlive() }, 60_000)
    this.aliveTimer.unref()
  }

  /** Stop connecting, finish what is in flight, note the last time the connection was alive, and close the database. */
  async stop(): Promise<void> {
    if (this.stopping) return
    this.stopping = true
    clearInterval(this.aliveTimer)
    this.events.stopTimer()
    this.abort.abort(new Error('qq-recorder is stopping'))
    await Promise.allSettled([this.loop, this.schedule])
    await Promise.allSettled([...this.inflight])
    if (this.client?.connected === true || this.openedAt !== undefined) this.touchAlive()
    this.store.close()
    this.events.clear()
  }

  // ---- configuration ----

  private get configFile(): string {
    return join(this.dataDir, 'recorder-config.json')
  }

  private loadSavedConfig(): void {
    const saved = loadSavedConfig(this.configFile, this.deps.logger)
    if (saved === undefined) return
    this.config = saved
    this.login.configure(saved)
  }

  /**
   * Apply a configuration pushed by DSH. Only a different `url` or `tokenEnv` drops the connection; every other field
   * takes effect on the next use, and a group added to the list is caught up with a backfill.
   * @param next - the parsed configuration.
   * @returns its revision, and whether the connection was dropped.
   * @throws {@link ConfigRejected} when the configuration cannot work.
   */
  applyConfig(next: RecorderConfig): ConfigApplied {
    const problem = configProblem(next)
    if (problem !== undefined) throw new ConfigRejected(problem)
    const prev = this.config
    const before = this.recordedIds
    this.config = next
    this.recordedCacheSource = undefined
    saveConfig(this.configFile, next, this.deps.logger)
    const doorChanged = prev === undefined || prev.login.enabled !== next.login.enabled
      || prev.login.url !== next.login.url || prev.login.timeoutMs !== next.login.timeoutMs
    if (doorChanged) this.login.configure(next)
    const reconnect = prev !== undefined && (prev.url !== next.url || prev.tokenEnv !== next.tokenEnv)
    this.deps.logger.info(`qq-recorder: config applied ${next.revision} reconnect=${String(reconnect)}; recording ${next.groups.length} group(s)`)
    if (prev === undefined) {
      this.wakeRetry?.()
    } else if (reconnect) {
      this.reconfigured = true
      this.connAbort?.abort()
      this.wakeRetry?.()
    } else {
      this.onGroupsChanged(before)
    }
    this.events.emit({ type: 'status', status: this.status() })
    return { revision: next.revision, reconnect }
  }

  private get live(): RecorderConfig {
    if (this.config === undefined) throw new Error('no configuration yet')
    return this.config
  }

  // ---- the group list ----

  private recordedCacheSource: readonly string[] | undefined
  private recordedCache: ReadonlySet<string> = new Set()

  private get recordedIds(): ReadonlySet<string> {
    const source = this.config?.groups
    if (source === undefined) return this.recordedCache
    if (this.recordedCacheSource !== source) {
      this.recordedCacheSource = source
      this.recordedCache = new Set(source)
    }
    return this.recordedCache
  }

  private onGroupsChanged(before: ReadonlySet<string>): void {
    const now = this.recordedIds
    const added = [...now].filter(id => !before.has(id))
    const removed = [...before].filter(id => !now.has(id))
    for (const id of added) {
      this.ingest.listed(id)
      this.deps.logger.info(`qq-recorder: now recording group ${id}${this.store.groupName(id) === undefined ? '' : ` (${this.store.groupName(id)})`}`)
    }
    for (const id of removed) this.deps.logger.info(`qq-recorder: no longer recording group ${id}; what is stored ages out with retention`)
    const client = this.client
    if (client === undefined || !this.live.backfill.enabled) return
    if (added.length > 0) this.track(this.backfiller.queue(added, client))
  }

  // ---- reads, for the server ----

  /**
   * The recorder's state for `GET /v1/status` and the `status` event.
   * @returns the connection, outage clock, recorded group count, configuration revision, and counters.
   */
  status(): Status {
    const up = this.connState === 'connected'
    return {
      connection: {
        state: this.connState, since: this.connSince ?? null, attempt: up ? 0 : this.attempt,
        lastError: up ? null : this.lastError ?? null, selfId: up && this.selfId !== '' ? this.selfId : null,
      },
      outage: { disconnectedSince: this.disconnectedSince ?? null, botOfflineAt: this.botOfflineAt ?? null },
      recordedGroups: this.recordedIds.size,
      configRevision: this.config?.revision ?? null,
      counters: { ...this.ingest.counters },
    }
  }

  /**
   * Every group the account is in.
   * @returns the groups, recorded ones first, then by unlisted traffic, message count, and name.
   */
  groups(): Group[] {
    return this.reads.groups()
  }

  /**
   * Recent messages of a recorded group.
   * @param groupId - the QQ group number.
   * @param options - `sinceMs` is the lower bound on the message time in epoch milliseconds, `limit` the maximum count, `userId` restricts
   *   to one sender.
   * @returns the messages, oldest first; empty for a group not on the list.
   */
  recent(groupId: string, options: { sinceMs: number; limit: number; userId?: string }): Message[] {
    return this.reads.recent(groupId, options)
  }

  /**
   * A page of a recorded group's messages after a cursor.
   * @param groupId - the QQ group number.
   * @param after - the cursor of the last message already seen; undefined starts at the oldest.
   * @param limit - the maximum number of messages.
   * @returns the messages in log order, and the next cursor or null when the page is not full; empty for a group not on the list.
   * @throws {@link RangeError} when `after` is not a cursor of this recorder.
   */
  page(groupId: string, after: string | undefined, limit: number): { items: Message[]; nextCursor: string | null } {
    return this.reads.page(groupId, after, limit)
  }

  /**
   * Search the recorded groups' messages.
   * @param query - the text to find.
   * @param options - `groupId` limits to one group, `limit` caps the count.
   * @returns the matches, newest first; empty when `groupId` is not on the list.
   */
  search(query: string, options: { groupId?: string; limit: number }): Message[] {
    return this.reads.search(query, options)
  }

  /**
   * The stored messages of a recorded group by their OneBot ids (recalled ones included, text emptied).
   * @param groupId - the QQ group number.
   * @param messageIds - OneBot message ids; only the first 200 are used.
   * @returns the messages found, in the order asked; empty for a group not on the list.
   */
  lookup(groupId: string, messageIds: readonly string[]): Message[] {
    return this.reads.lookup(groupId, messageIds)
  }

  /**
   * The saved image behind a media reference, for `GET /v1/media/{ref}`; nothing is fetched from QQ here.
   * @param ref - a reference from a message's `media`.
   * @returns the file content and its header (content type, size, group).
   * @throws {@link MediaNotSaved} when the recorder does not hold that image.
   * @throws {@link RangeError} when the reference is not one of this recorder's.
   */
  async mediaFile(ref: string): Promise<{ bytes: Buffer; header: MediaHeader }> {
    return await this.reads.mediaFile(ref)
  }

  /**
   * The distinct member names a recorded group's messages show.
   * @param groupId - the QQ group number.
   * @returns the names; empty for a group not on the list.
   */
  members(groupId: string): Member[] {
    return this.reads.members(groupId)
  }

  /**
   * The digest state the plugin kept in `qq.db` before it moved to DSH.
   * @returns the old digests, notes, Sessions, alias salt, and last outage notice time.
   */
  legacyState(): LegacyDigestState {
    return this.reads.legacyState()
  }

  // ---- events, for the server ----

  /**
   * Listen to the recorder's notices.
   * @param listener - called with each event.
   * @returns the unsubscribe function.
   */
  subscribe(listener: (event: RecorderEvent) => void): () => void {
    return this.events.subscribe(listener)
  }

  // ---- the login door ----



  /**
   * NapCat's login as the login door reports it. When NapCat turns out to be logged in while the recorder is still backing off, the
   * recorder reconnects at once, so a scan ends in "connected" within seconds. Answers are shared for 1.5 s.
   * @param options - `fresh` skips the shared answer.
   * @returns the login state; `door` says whether the door answered.
   */
  async loginStatus(options: { fresh?: boolean } = {}): Promise<Login> {
    let login = await this.login.status(options.fresh === true)
    if (this.connState === 'connected' && login.door === 'ok' && login.state !== null && STALE_PHASES.has(login.state)) {
      login = { ...login, state: 'online', uin: login.uin ?? (this.selfId === '' ? null : this.selfId), qrUrl: null }
    }
    if (login.state === 'online' && (this.connState === 'reconnecting' || this.connState === 'starting') && this.now() - this.lastWakeAt >= WAKE_GAP_MS) {
      this.lastWakeAt = this.now()
      this.deps.logger.info('qq-recorder: NapCat is logged in; reconnecting now')
      this.wakeRetry?.()
    }
    return login
  }

  /**
   * Ask NapCat for a fresh login QR code. Refused while QQ is logged in and for ten minutes after the connection came up.
   * @returns whether a code was requested, and the reason when refused.
   */
  async refreshLogin(): Promise<Refresh> {
    let refusal: Refresh['reason'] = null
    if (this.connState === 'connected') refusal = 'logged-in'
    else if (this.openedAt !== undefined && this.now() - this.openedAt < RECENT_LOGIN_MS) refusal = 'recently-logged-in'
    let refreshed = false
    const outcome = refusal === null ? await this.login.refresh() : undefined
    if (outcome !== undefined) {
      refreshed = outcome.refreshed
      refusal = outcome.reason
    }
    this.deps.logger.info(`qq-recorder: asked NapCat for a fresh login QR from the settings page (${refreshed ? 'done' : `not done: ${refusal ?? 'no door'}`})`)
    return { login: await this.loginStatus(), refreshed, reason: refusal }
  }



  // ---- plumbing ----

  private setConnection(state: Status['connection']['state']): void {
    if (state === this.connState) return
    this.connState = state
    this.connSince = this.now()
    this.events.emit({ type: 'status', status: this.status() })
  }

  private track(work: Promise<void>): void {
    const tracked = work.catch((error: unknown) => {
      this.deps.logger.info(`qq-recorder: background work failed: ${errorText(error)}`)
    }).finally(() => this.inflight.delete(tracked))
    this.inflight.add(tracked)
  }

  /** The connection loop's wait; a login that turned out to be back, or a new configuration, ends it early. */
  private pause(ms: number): Promise<void> {
    return this.wait(ms, true)
  }

  /** A pause that ends early only when the recorder stops. */
  private delay(ms: number): Promise<void> {
    return this.wait(ms, false)
  }

  /**
   * Wait `ms`, or until the recorder stops, or (for `wakeable` waits) until `wakeRetry` runs.
   * This file runs in the recorder's own process, which loads no `@deepseek-ai/*` package, so it cannot use service-kit's `pause`.
   */
  private wait(ms: number, wakeable: boolean): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.abort.signal.removeEventListener('abort', done)
        if (this.wakeRetry === done) this.wakeRetry = undefined
        resolve()
      }
      const timer = setTimeout(done, ms)
      if (wakeable) this.wakeRetry = done
      this.abort.signal.addEventListener('abort', done, { once: true })
    })
  }

  private credentialState = ''

  /** The protocol end's token; undefined while it is missing. Never logged. */
  private token(): string | undefined {
    const name = this.config?.tokenEnv
    /* v8 ignore next -- `token()` runs only after a configuration exists (the loop and the login door both need one), so `name` is set */
    const value = name === undefined ? '' : this.deps.secret(name)?.trim() ?? ''
    const state = value === '' ? 'missing' : 'present'
    if (state !== this.credentialState) {
      this.credentialState = state
      /* v8 ignore next 3 -- `name` is always set when `token()` runs (see above), so the `name ??` fallback cannot be taken */
      this.deps.logger.info(state === 'missing'
        ? `qq-recorder: ${name ?? 'the token variable'} is not set; QQ stays offline and re-checks every 30 s`
        : 'qq-recorder: the OneBot access token was found')
    }
    return value === '' ? undefined : value
  }

  /** Stay connected while the recorder runs. */
  private async run(): Promise<void> {
    let failures = 0
    while (!this.stopping) {
      if (this.config === undefined) {
        this.setConnection('waiting-config')
        await this.pause(WAIT_CONFIG_MS)
        continue
      }
      const token = this.token()
      if (token === undefined) {
        this.setConnection('waiting-token')
        await this.pause(30_000)
        continue
      }
      const client = new OneBotClient({ url: this.config.url, token, ...this.deps.oneBot })
      const connAbort = new AbortController()
      const onStop = (): void => { connAbort.abort() }
      this.abort.signal.addEventListener('abort', onStop, { once: true })
      this.connAbort = connAbort
      this.client = client
      this.reconfigured = false
      let upAt: number | undefined
      try {
        await client.run({
          event: (event) => { this.track(this.handleEvent(event)) },
          open: () => {
            upAt = this.now()
            this.disconnectedSince = undefined
            this.botOfflineAt = undefined
            this.attempt = 0
            this.lastError = undefined
            this.openedAt = this.now()
            this.setConnection('connected')
            /* v8 ignore next -- the connection loop started this client from a configuration, which stays set */
            this.deps.logger.info(`qq-recorder: connected to the protocol end at ${this.config?.url ?? ''}`)
            this.track(this.onOpen())
          },
          close: (reason) => {
            this.lastError = `the connection closed (${reason})`
            this.deps.logger.info(`qq-recorder: the protocol end connection closed (${reason})`)
          },
        }, connAbort.signal)
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- stop() and reconfigure() set these during the await.
        if (this.stopping) return
      } catch (error: unknown) {
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- stop() and reconfigure() set these during the await.
        if (this.stopping) return
        this.lastError = errorText(error)
        this.deps.logger.info(`qq-recorder: could not reach the protocol end: ${errorText(error)}`)
      } finally {
        this.abort.signal.removeEventListener('abort', onStop)
        this.client = undefined
        this.connAbort = undefined
      }
      if (upAt !== undefined) {
        this.lastDisconnectAt = this.now()
        this.touchAlive()
      }
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- stop() and reconfigure() set these during the await.
      if (this.reconfigured) {
        failures = 0
        this.setConnection('starting')
        continue
      }
      this.disconnectedSince ??= this.now()
      failures = upAt !== undefined && this.now() - upAt >= STABLE_MS ? 1 : failures + 1
      this.attempt = failures
      this.setConnection('reconnecting')
      const wait = Math.min(FIRST_RETRY_MS * 2 ** (failures - 1), MAX_RETRY_MS)
      this.deps.logger.info(`qq-recorder: reconnecting in ${wait / 1000} s (attempt ${failures})`)
      await this.pause(wait)
    }
  }



  private touchAlive(): void {
    this.connectionState.set('lastAliveAt', this.now())
  }

  /** After a connection opens: who we are, which groups, and what was missed. */
  private async onOpen(): Promise<void> {
    const client = this.client
    /* v8 ignore next -- `open` fires while `client.run` is pending, and `this.client` is cleared only after it settles */
    if (client === undefined) return
    const { reconnectQuietMs } = this.live
    const last = this.connectionState.get('lastAliveAt')
    const quietOpen = reconnectQuietMs > 0 && last !== undefined && this.now() - last < reconnectQuietMs
    if (quietOpen) {
      this.deps.logger.info(`qq-recorder: the last connection was connected ${Math.round((this.now() - last) / 60_000)} min ago; not backfilling and not fetching the group list this time`)
    }
    this.touchAlive()
    try {
      const me = await client.call<{ user_id?: number | string; nickname?: string }>('get_login_info')
      this.selfId = String(me.user_id ?? '')
      this.deps.logger.info(`qq-recorder: logged in as ${this.selfId}`)
      this.events.emit({ type: 'status', status: this.status() })
    } catch (error: unknown) {
      this.deps.logger.info(`qq-recorder: get_login_info failed: ${errorText(error)}`)
    }
    if (!quietOpen) await this.refreshGroups()
    if (this.live.backfill.enabled && !quietOpen) await this.backfiller.onOpen(client)
  }



  private async refreshGroups(): Promise<void> {
    const client = this.client
    if (client === undefined) return
    const last = this.connectionState.get('lastGroupListAt')
    if (last !== undefined && this.now() - last < GROUP_REFRESH_MS) return
    try {
      const list = await client.call<Array<{ group_id: number | string; group_name?: string; member_count?: number }>>('get_group_list')
      const now = this.now()
      for (const group of list) {
        const groupId = String(group.group_id)
        this.store.upsertGroup({ groupId, name: group.group_name ?? groupId, memberCount: group.member_count }, now)
      }
      this.connectionState.set('lastGroupListAt', now)
      const missing = [...this.recordedIds].filter(id => !list.some(group => String(group.group_id) === id))
      this.deps.logger.info(`qq-recorder: the account is in ${list.length} group(s); ${this.recordedIds.size - missing.length} of the ${this.recordedIds.size} listed one(s) found${missing.length === 0 ? '' : `; not a member of ${missing.join(', ')}`}`)
    } catch (error: unknown) {
      this.deps.logger.info(`qq-recorder: get_group_list failed: ${errorText(error)}`)
    }
  }



  // ---- events from the protocol end ----

  private async handleEvent(event: OneBotEvent): Promise<void> {
    if (event.post_type === 'message') {
      if (event.message_type === 'group') {
        this.ingest.record(event, false)
      } else {
        this.ingest.countPrivate()
      }
      return
    }
    if (event.post_type !== 'notice') return
    if (event.notice_type === 'group_recall' && this.config?.honorRecall === true) {
      await this.ingest.recall(String(event.group_id ?? ''), String(event.message_id ?? ''))
    } else if (event.notice_type === 'bot_offline') {
      this.botOfflineAt = this.now()
      this.deps.logger.info('qq-recorder: the protocol end reports the account went offline')
      this.events.emit({ type: 'bot-offline', at: this.botOfflineAt })
      this.events.emit({ type: 'status', status: this.status() })
    }
  }

  // ---- schedule ----

  /** Media retention, the group list, and the statistics line, until the recorder stops. */
  private async scheduled(): Promise<void> {
    let lastRetention = 0
    let lastGroups = this.now()
    await this.delay(30_000)
    while (!this.stopping) {
      try {
        if (this.config !== undefined) {
          if (this.now() - lastRetention >= RETENTION_CHECK_MS) {
            lastRetention = this.now()
            await this.prune()
          }
          if (this.client?.connected === true && this.now() - lastGroups >= GROUP_REFRESH_MS) {
            lastGroups = this.now()
            await this.refreshGroups()
          }
        }
        this.ingest.logStats()
      } catch (error: unknown) {
        this.deps.logger.error(`qq-recorder: scheduled work failed: ${errorText(error)}`)
      }
      await this.delay(SCHEDULE_MS)
    }
  }

  /** Apply the retention windows: raw messages older than `retention.textDays`, downloads older than `media.retainDays`. */
  async prune(): Promise<void> {
    await prune({ store: this.store, logger: this.deps.logger, now: () => this.now(), settings: () => this.live })
  }
}
