/**
 * The recorder's view of NapCat's login: the login door's answers kept for a short while, shared between callers that ask
 * at the same time, and logged once per change by state name only (never the code or the link).
 */

import { LoginDoor, type DoorResult } from './login.ts'
import type { Login, Refresh, RecorderConfig } from './protocol.ts'
import type { RecorderLogger } from './recorder-env.ts'

const LOGIN_CACHE_MS = 1500
const ONLINE_CACHE_MS = 60_000

/** What the login view needs from the recorder. */
export interface LoginViewEnv {
  readonly logger: RecorderLogger
  /** Replaced by tests; undefined uses the global `fetch`. */
  readonly fetch: typeof fetch | undefined
  now(): number
  /** The protocol end's token; undefined while it is missing. */
  token(): string | undefined
  /** Whether the protocol connection is up. */
  connected(): boolean
}

/** The login door's answers, cached. */
export class LoginView {
  private door: LoginDoor | undefined
  private cache: { at: number; login: Login } | undefined
  private inFlight: Promise<Login> | undefined
  private lastKey = ''

  /** @param env - the clock, the token, the connection state, and the log sink. */
  constructor(private readonly env: LoginViewEnv) {}

  /**
   * Take the login settings of a configuration: the door is replaced and its cached answer dropped.
   * @param config - the configuration now in force.
   */
  configure(config: RecorderConfig): void {
    this.door = config.login.enabled
      ? new LoginDoor({ url: config.login.url, timeoutMs: config.login.timeoutMs,
        ...this.env.fetch === undefined ? {} : { fetch: this.env.fetch } })
      : undefined
    this.cache = undefined
  }

  /**
   * NapCat's login as the door reports it.
   * @param fresh - skip the shared answer.
   * @returns the login; `door` says whether the door answered.
   */
  status(fresh: boolean): Promise<Login> {
    const door = this.door
    if (door === undefined) return Promise.resolve({ door: 'disabled', state: null, uin: null, nickname: null, error: null, qrUrl: null })
    const cached = this.cache
    const ttl = this.env.connected() || cached?.login.state === 'online' ? ONLINE_CACHE_MS : LOGIN_CACHE_MS
    if (!fresh && cached !== undefined && this.env.now() - cached.at < ttl) return Promise.resolve(cached.login)
    if (!fresh && this.inFlight !== undefined) return this.inFlight
    const read = (async (): Promise<Login> => {
      const token = this.env.token()
      const login = this.toLogin(token === undefined ? { kind: 'unauthorized' } : await door.status(token))
      this.cache = { at: this.env.now(), login }
      this.note(login)
      return login
    })().finally(() => { if (this.inFlight === read) this.inFlight = undefined })
    this.inFlight = read
    return read
  }

  /**
   * Ask the door for a fresh QR code.
   * @returns whether a code was requested and why not; undefined when there is no door or no token to ask with.
   */
  async refresh(): Promise<{ refreshed: boolean; reason: Refresh['reason'] } | undefined> {
    const token = this.door === undefined ? undefined : this.env.token()
    if (this.door === undefined || token === undefined) return undefined
    const answer = await this.door.refresh(token)
    this.cache = { at: this.env.now(), login: this.toLogin(answer.result) }
    this.note(this.cache.login)
    return { refreshed: answer.refreshed, reason: answer.refreshed ? null : answer.reason ?? 'unreachable' }
  }

  private toLogin(result: DoorResult): Login {
    if (result.kind !== 'ok') return { door: result.kind, state: null, uin: null, nickname: null, error: null, qrUrl: null }
    return { door: 'ok', state: result.login, uin: result.uin, nickname: result.nickname, error: result.error, qrUrl: result.qrUrl }
  }

  /** Log a change of the login picture once, by state name only: never the code or the link. */
  private note(login: Login): void {
    const key = login.door === 'ok' ? `login:${login.state}` : `door:${login.door}`
    if (key === this.lastKey) return
    this.lastKey = key
    if (login.door !== 'ok') {
      this.env.logger.info(`qq-recorder: login door: ${login.door}`)
      return
    }
    const wording: Record<string, string> = {
      online: `logged in${login.uin === null ? '' : ` as ${login.uin}`}`,
      offline: 'offline, needs a new login',
      qr: 'waiting for a scan',
      scanned: 'scanned, completing',
      'logging-in': 'logging in',
      preparing: 'preparing a QR code',
      restarting: 'reconnecting to Tencent',
      unknown: 'in a state this version does not know',
    }
    /* v8 ignore next -- an `ok` answer always carries one of the eight states `wording` lists, so neither fallback can be taken */
    this.env.logger.info(`qq-recorder: NapCat login: ${wording[login.state ?? 'unknown'] ?? 'unknown'}`)
  }
}
