/** Accounts a webhook delivery may come from: the token's user, the organizations that user administers, and extra logins. */

import { deliveryOwner, type GithubDelivery } from './webhook.ts'

/** Accounts GitHub reports for the sensor's token. */
export interface OwnerAccounts {
  /** The token's user. */
  login: string
  /** Organizations where that user's membership role is admin. */
  adminOrgs: string[]
}

/** How the allowed set is kept; every field is resolved from validated configuration. */
export interface OwnerPolicy {
  /** Logins allowed in addition to the token's accounts; compared case-insensitively. */
  extra: readonly string[]
  /** The allowed set is reloaded when older than this many milliseconds, at the next delivery. */
  refreshMs: number
  /** Least milliseconds between two loads; a delivery from an owner outside the set triggers a load unless one ran more recently. */
  minRefreshMs: number
}

/** Where {@link OwnerGate} reports; the sensor's logger satisfies it. */
export interface GateLog {
  info: (message: string) => void
  warn: (message: string) => void
}

/** Distinct unlisted owners remembered for counting; reaching it forgets them all, so memory and warn rate stay bounded. */
const MAX_TRACKED_OWNERS = 1000

/**
 * Admits only deliveries owned by the sensor token's user, an organization that user administers, or an
 * extra listed account. A GitHub App's webhook secret signs the deliveries of every account that installs
 * it, so the signature alone does not show that a delivery concerns this deployment.
 *
 * The set is cached in memory. A failed load keeps the previous set; with no set yet, only extra accounts
 * pass, so a failure never admits a stranger.
 */
export class OwnerGate {
  private readonly extra: ReadonlySet<string>
  private allowed: ReadonlySet<string> | undefined
  private login: string | undefined
  private lastLoadAt: number | undefined
  private loading: Promise<void> | undefined
  private readonly dropped = new Map<string, number>()

  /**
   * @param policy - extra accounts and reload timing.
   * @param load - reads the token's accounts from GitHub; a rejection means the load failed.
   * @param log - receives refresh and drop lines.
   * @param now - clock in epoch milliseconds.
   */
  constructor(
    private readonly policy: OwnerPolicy,
    private readonly load: () => Promise<OwnerAccounts>,
    private readonly log: GateLog,
    private readonly now: () => number = Date.now,
  ) {
    this.extra = new Set(policy.extra.map(owner => owner.toLowerCase()))
  }

  /**
   * Whether the delivery may continue to the bus.
   * @param delivery - event name and payload.
   * @param deliveryId - `X-GitHub-Delivery`, named in the log.
   * @returns true for an allowed owner and for `ping`, which names none; false otherwise, after logging.
   */
  async admit(delivery: GithubDelivery, deliveryId: string): Promise<boolean> {
    if (delivery.name === 'ping') return true
    const owner = deliveryOwner(delivery)
    if (owner !== undefined) {
      const key = owner.toLowerCase()
      if (this.extra.has(key)) return true
      await this.ensure(this.allowed === undefined ? this.policy.minRefreshMs : this.policy.refreshMs)
      if (this.allowed?.has(key) === true) return true
      await this.ensure(this.policy.minRefreshMs)
      if (this.allowed?.has(key) === true) return true
    }
    this.drop(delivery, deliveryId, owner)
    return false
  }

  /** The token's user as last loaded, or undefined before a load succeeded. */
  get tokenLogin(): string | undefined {
    return this.login
  }

  /** Wait for a running load, or start one when the last is at least `ms` old or none ran. */
  private async ensure(ms: number): Promise<void> {
    if (this.loading !== undefined || this.lastLoadAt === undefined || this.now() - this.lastLoadAt >= ms) await this.refresh()
  }

  /** Load the set once at a time; concurrent callers share the running load. */
  private refresh(): Promise<void> {
    this.loading ??= this.reload().finally(() => { this.loading = undefined })
    return this.loading
  }

  private async reload(): Promise<void> {
    const startedAt = this.now()
    this.lastLoadAt = startedAt
    try {
      const accounts = await this.load()
      this.login = accounts.login
      this.allowed = new Set([accounts.login, ...accounts.adminOrgs].map(owner => owner.toLowerCase()))
      this.log.info(`github-sensor: webhook owners: ${accounts.login} and ${accounts.adminOrgs.length} admin organization(s) (${this.now() - startedAt} ms)`)
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error)
      this.log.warn(`github-sensor: webhook owners could not be loaded: ${detail}; ${this.allowed === undefined ? 'dropping every delivery of other accounts until a load succeeds' : 'keeping the previous set'}`)
    }
  }

  private drop(delivery: GithubDelivery, deliveryId: string, owner: string | undefined): void {
    const who = owner ?? '(none)'
    const key = `${who.toLowerCase()}\u0000${delivery.name}`
    if (this.dropped.size >= MAX_TRACKED_OWNERS && !this.dropped.has(key)) this.dropped.clear()
    const total = (this.dropped.get(key) ?? 0) + 1
    this.dropped.set(key, total)
    if (owner !== undefined && delivery.name === 'installation' && installationAction(delivery) === 'created') {
      this.log.warn(`github-sensor: webhook dropped: unlisted owner ${who} installed the App (delivery ${deliveryId})`)
    } else if (Number.isInteger(Math.log10(total))) {
      this.log.warn(`github-sensor: webhook dropped: ${delivery.name} ${deliveryId} from ${owner === undefined ? 'a payload without an owner' : `unlisted owner ${who}`}${total === 1 ? '' : ` (${total} dropped so far)`}`)
    }
  }
}

/** `action` of a delivery payload, when it is a string. */
function installationAction(delivery: GithubDelivery): string | undefined {
  const { action } = delivery.payload as { action?: unknown }
  return typeof action === 'string' ? action : undefined
}
