/**
 * GitHub webhook deliveries mapped into bus events. Releases, tags, and
 * default-branch commits get the same keys polling gives them, so a change
 * seen both ways is one event; webhooks bring it within seconds and polling
 * still covers a missed delivery. Other repository events become
 * `github.<event>.<action>` kinds keyed by delivery.
 */

import { type BusEventInput } from '@deepseek-ai/dsh-event-bus'
import { clip } from '@deepseek-ai/dsh-event-bus/prompt'
import { z } from 'zod'
import { occurredAt, parseRelease, releaseEvent, tagEvent } from './github.ts'

/** The adapter's event as `dsh-webhook-github` delivers it. */
export interface GithubDelivery {
  /** `X-GitHub-Event`, such as `push`. */
  readonly name: string
  readonly payload: unknown
}

/** Deliveries about the App itself, not a repository, and per-job CI chatter that workflow_run already summarizes. */
const HOUSEKEEPING: ReadonlySet<string> = new Set([
  'ping', 'installation', 'installation_repositories', 'installation_target', 'github_app_authorization', 'workflow_job',
])

const login = z.object({ login: z.string() })
const ownerFields = z.object({
  action: z.string().optional(),
  repository: z.object({ owner: login.optional() }).optional(),
  installation: z.object({ account: login.nullable().optional() }).optional(),
  account: login.optional(),
})

/** Events about an App installation; their owner is the installed account. */
const INSTALLATION_EVENTS: ReadonlySet<string> = new Set(['installation', 'installation_repositories', 'installation_target'])

/** Distinct unlisted owners remembered for counting; reaching it forgets them all, so memory and warn rate stay bounded. */
const MAX_TRACKED_OWNERS = 1000

/**
 * GitHub account that owns the subject of one delivery.
 * @param delivery - event name and payload.
 * @returns the login: the installed account for installation events, else the repository owner; undefined when the payload names none.
 */
export function deliveryOwner(delivery: GithubDelivery): string | undefined {
  const fields = ownerFields.safeParse(delivery.payload)
  if (!fields.success) return undefined
  const { repository, installation, account } = fields.data
  if (INSTALLATION_EVENTS.has(delivery.name)) return installation?.account?.login ?? account?.login ?? repository?.owner?.login
  return repository?.owner?.login
}

/** Where {@link OwnerGate} reports; the sensor's logger satisfies it. */
export interface GateLog {
  warn: (message: string) => void
}

/**
 * Admits only deliveries owned by listed GitHub accounts. A GitHub App's webhook secret signs the
 * deliveries of every account that installs it, so the signature alone does not show that a
 * delivery concerns this deployment.
 */
export class OwnerGate {
  private readonly owners: ReadonlySet<string>
  private readonly dropped = new Map<string, number>()

  /**
   * @param owners - allowed account logins, compared case-insensitively.
   * @param log - receives one warning per unlisted owner and event kind, then one at each power of ten of its drops.
   */
  constructor(owners: readonly string[], private readonly log: GateLog) {
    this.owners = new Set(owners.map(owner => owner.toLowerCase()))
  }

  /**
   * Whether the delivery may continue to the bus.
   * @param delivery - event name and payload.
   * @param deliveryId - `X-GitHub-Delivery`, named in the log.
   * @returns true for a listed owner and for `ping`, which names none; false otherwise, after logging.
   */
  admit(delivery: GithubDelivery, deliveryId: string): boolean {
    if (delivery.name === 'ping') return true
    const owner = deliveryOwner(delivery)
    if (owner !== undefined && this.owners.has(owner.toLowerCase())) return true
    const who = owner ?? '(none)'
    const key = `${who.toLowerCase()}\u0000${delivery.name}`
    if (this.dropped.size >= MAX_TRACKED_OWNERS && !this.dropped.has(key)) this.dropped.clear()
    const total = (this.dropped.get(key) ?? 0) + 1
    this.dropped.set(key, total)
    const installed = owner !== undefined && delivery.name === 'installation' && ownerFields.safeParse(delivery.payload).data?.action === 'created'
    if (installed) {
      this.log.warn(`github-sensor: webhook dropped: unlisted owner ${who} installed the App (delivery ${deliveryId})`)
    } else if (Number.isInteger(Math.log10(total))) {
      this.log.warn(`github-sensor: webhook dropped: ${delivery.name} ${deliveryId} from ${owner === undefined ? 'a payload without an owner' : `unlisted owner ${who}`}${total === 1 ? '' : ` (${total} dropped so far)`}`)
    }
    return false
  }
}

const envelope = z.object({
  action: z.string().optional(),
  repository: z.object({ full_name: z.string(), default_branch: z.string().optional(), html_url: z.string().optional() }),
  sender: z.object({ login: z.string() }).nullable().optional(),
})

const pushSchema = z.object({
  ref: z.string(),
  deleted: z.boolean().optional(),
  commits: z.array(z.object({
    id: z.string(),
    message: z.string(),
    timestamp: z.string().optional(),
    url: z.string(),
    author: z.object({ name: z.string().optional(), username: z.string().optional() }).optional(),
  })).optional(),
})

const linked = z.object({
  number: z.number().optional(), title: z.string().optional(), html_url: z.string().optional(), body: z.string().nullable().optional(),
})
const detailSchema = z.object({
  number: z.number().optional(),
  pull_request: linked.optional(),
  issue: linked.optional(),
  comment: z.object({ body: z.string().nullable().optional(), html_url: z.string().optional() }).optional(),
  review: z.object({ state: z.string().optional(), body: z.string().nullable().optional(), html_url: z.string().optional() }).optional(),
  workflow_run: z.object({
    name: z.string().nullable().optional(),
    conclusion: z.string().nullable().optional(),
    head_branch: z.string().nullable().optional(),
    html_url: z.string().optional(),
  }).optional(),
})

type Detail = z.infer<typeof detailSchema>

/** Title, link, and body excerpt of a non-polled event; undefined drops it. */
/** What the bus shows for one non-polled event. */
interface Described {
  title: string
  url?: string | undefined
  text?: string | null | undefined
}

function describe(name: string, action: string | undefined, detail: Detail): Described | undefined {
  const pr = detail.pull_request
  const issue = detail.issue
  switch (name) {
    case 'pull_request':
      return { title: `PR #${detail.number ?? pr?.number ?? '?'} ${action ?? 'updated'}: ${pr?.title ?? ''}`.trimEnd(), url: pr?.html_url, text: pr?.body }
    case 'issues':
      return { title: `issue #${issue?.number ?? '?'} ${action ?? 'updated'}: ${issue?.title ?? ''}`.trimEnd(), url: issue?.html_url, text: issue?.body }
    case 'issue_comment':
      return { title: `comment on #${issue?.number ?? '?'}: ${issue?.title ?? ''}`.trimEnd(), url: detail.comment?.html_url ?? issue?.html_url, text: detail.comment?.body }
    case 'pull_request_review':
      return { title: `review ${detail.review?.state ?? action ?? ''} on PR #${pr?.number ?? '?'}: ${pr?.title ?? ''}`.trimEnd(), url: detail.review?.html_url ?? pr?.html_url, text: detail.review?.body }
    case 'check_suite':
    case 'check_run':
      // Only a finished check says anything; requested and in-progress ones arrive several times per push.
      return action === 'completed' ? { title: `${name.replace('_', ' ')} completed` } : undefined
    case 'workflow_run': {
      const run = detail.workflow_run
      // Requested and in-progress runs say nothing yet; only a finished run has news.
      if (action !== 'completed' || run?.conclusion == null) return undefined
      return { title: `workflow ${run.name ?? ''} ${run.conclusion}${run.head_branch ? ` on ${run.head_branch}` : ''}`.replace(/\s+/g, ' '), url: run.html_url }
    }
    default:
      return { title: `${name}${action === undefined ? '' : ` ${action}`}` }
  }
}

/**
 * Bus events of one verified delivery.
 * @param delivery - event name and payload.
 * @param deliveryId - `X-GitHub-Delivery`, the key of events polling never sees.
 * @param maxTextChars - characters of bodies kept.
 * @returns events to publish; empty for housekeeping, unexpected shapes, and changes polling does not report.
 */
export function deliveryEvents(delivery: GithubDelivery, deliveryId: string, maxTextChars: number): BusEventInput[] {
  if (HOUSEKEEPING.has(delivery.name)) return []
  const head = envelope.safeParse(delivery.payload)
  if (!head.success) return []
  const repo = head.data.repository.full_name
  const action = head.data.action
  const actor = head.data.sender?.login

  switch (delivery.name) {
    case 'release': {
      const release = parseRelease((delivery.payload as { release?: unknown }).release)
      return action === 'published' && release !== undefined ? [releaseEvent(repo, release, maxTextChars)] : []
    }
    case 'create': {
      const { ref_type: refType, ref } = delivery.payload as { ref_type?: unknown; ref?: unknown }
      return refType === 'tag' && typeof ref === 'string' ? [tagEvent(repo, { name: ref, commit: { sha: '' } })] : []
    }
    case 'push': {
      const push = pushSchema.safeParse(delivery.payload)
      const branch = head.data.repository.default_branch
      if (!push.success || push.data.deleted === true || branch === undefined || push.data.ref !== `refs/heads/${branch}`) return []
      return (push.data.commits ?? []).map((commit): BusEventInput => {
        const firstLine = commit.message.split('\n', 1).join('').trim()
        const author = commit.author?.username ?? commit.author?.name
        return {
          source: 'github',
          kind: 'github.commit',
          key: `${repo}:commit:${commit.id}`,
          subject: repo,
          title: firstLine === '' ? `commit ${commit.id.slice(0, 7)}` : firstLine,
          url: commit.url,
          ...(author === undefined ? {} : { actor: author }),
          ...(commit.message === '' ? {} : { text: clip(commit.message, maxTextChars) }),
          ...occurredAt(commit.timestamp),
        }
      })
    }
    default: {
      const detail = detailSchema.safeParse(delivery.payload)
      const described = describe(delivery.name, action, detail.success ? detail.data : {})
      if (described === undefined) return []
      return [{
        source: 'github',
        kind: `github.${delivery.name}${action === undefined ? '' : `.${action}`}`,
        key: `${repo}:${delivery.name}:${deliveryId}`,
        subject: repo,
        title: described.title,
        url: described.url ?? head.data.repository.html_url,
        ...(actor === undefined ? {} : { actor }),
        ...(described.text ? { text: clip(described.text, maxTextChars) } : {}),
      }]
    }
  }
}
