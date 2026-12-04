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
  comment: z.object({ body: z.string().nullable().optional(), html_url: z.string().optional(), path: z.string().optional() }).optional(),
  review: z.object({ state: z.string().optional(), body: z.string().nullable().optional(), html_url: z.string().optional() }).optional(),
  workflow_run: z.object({
    name: z.string().nullable().optional(),
    conclusion: z.string().nullable().optional(),
    head_branch: z.string().nullable().optional(),
    html_url: z.string().optional(),
  }).optional(),
})

type Detail = z.infer<typeof detailSchema>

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
    case 'pull_request_review_comment':
      return { title: `review comment on PR #${pr?.number ?? '?'}: ${pr?.title ?? ''}`.trimEnd(), url: detail.comment?.html_url ?? pr?.html_url, text: detail.comment?.body }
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

/** Deliveries whose text a person wrote just now, with the action that carries it. */
const MENTION_ACTIONS: Readonly<Record<string, string>> = {
  issue_comment: 'created',
  pull_request_review_comment: 'created',
  pull_request_review: 'submitted',
  issues: 'opened',
  pull_request: 'opened',
}

const issueWithPr = z.object({ issue: z.object({ pull_request: z.unknown().optional() }).optional() })

/**
 * Whether `text` @-mentions one of `logins` as a whole login (`@name`, `@name[bot]`), case-insensitively.
 * @param text - body a person wrote.
 * @param logins - GitHub logins without `@`.
 * @returns the login mentioned first in `logins` order, or undefined.
 */
export function mentionedLogin(text: string, logins: readonly string[]): string | undefined {
  for (const login of logins) {
    const name = login.trim().replace(/^@/, '').replace(/\[bot\]$/i, '')
    if (name === '') continue
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`(?:^|[^A-Za-z0-9_-])@${escaped}(?![A-Za-z0-9_-])`, 'i').test(text)) return name
  }
  return undefined
}

/**
 * A `github.mention` event when a newly written comment, review, issue, or pull request @-mentions one of `logins`.
 * The caller decides whether the sender may address the agent; this only reads the payload.
 * @param delivery - event name and payload.
 * @param deliveryId - `X-GitHub-Delivery`, part of the key.
 * @param logins - logins that count as addressing the agent, such as the App's bot name.
 * @param maxTextChars - characters of the body kept.
 * @returns the event, or undefined when nothing mentions them.
 */
export function mentionEvent(
  delivery: GithubDelivery,
  deliveryId: string,
  logins: readonly string[],
  maxTextChars: number,
): BusEventInput | undefined {
  if (logins.length === 0) return undefined
  const head = envelope.safeParse(delivery.payload)
  if (!head.success || MENTION_ACTIONS[delivery.name] !== head.data.action) return undefined
  const parsed = detailSchema.safeParse(delivery.payload)
  if (!parsed.success) return undefined
  const detail = parsed.data
  const body = delivery.name === 'issues' ? detail.issue?.body
    : delivery.name === 'pull_request' ? detail.pull_request?.body
      : delivery.name === 'pull_request_review' ? detail.review?.body
        : detail.comment?.body
  if (!body) return undefined
  const login = mentionedLogin(body, logins)
  if (login === undefined) return undefined
  const isPr = delivery.name.startsWith('pull_request') || issueWithPr.safeParse(delivery.payload).data?.issue?.pull_request != null
  const target = detail.pull_request ?? detail.issue
  const number = target?.number ?? detail.number
  const where = `${isPr ? 'PR' : 'issue'} #${number ?? '?'}${target?.title ? `: ${target.title}` : ''}`
  const file = delivery.name === 'pull_request_review_comment' && detail.comment?.path ? ` (${detail.comment.path})` : ''
  const actor = head.data.sender?.login
  return {
    source: 'github',
    kind: 'github.mention',
    key: `${head.data.repository.full_name}:mention:${deliveryId}`,
    subject: head.data.repository.full_name,
    title: `@${login} on ${where}${file}`,
    url: detail.comment?.html_url ?? detail.review?.html_url ?? target?.html_url ?? head.data.repository.html_url ?? '',
    ...(actor === undefined ? {} : { actor }),
    text: clip(body, maxTextChars),
  }
}
