/** The watch tools' projections: a bus subscription and its sensor state as the model reads it, and the lines of an audit note about it. */

import type { Subscription, SubscriptionView } from '@deepseek-ai/dsh-event-bus'
import type { CredentialStatus, PollStatus, RepoStream, WatchedRepo } from '@deepseek-ai/dsh-github-sensor'
import { REPO_STREAMS, streamId } from '@deepseek-ai/dsh-github-sensor/streams'

/** An `owner/name` GitHub repository. */
export const REPO_NAME = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/
/** The event kinds a GitHub notifications watch subscribes to. */
export const NOTIFICATION_KINDS = ['github.notification.*']
/** The event kind each polled repository stream publishes. */
export const KIND_OF_STREAM: Record<RepoStream, string> = { releases: 'github.release', tags: 'github.tag', commits: 'github.commit' }
/** Characters of session instructions quoted in an audit note. */
const AUDIT_INSTRUCTION_CHARS = 200

/** One watch target as the model sees it. */
export type TargetView =
  | { kind: 'github_repo'; repo: string; streams: RepoStream[]; branch?: string }
  | { kind: 'github_notifications' }
  | { kind: 'event_filter'; sources: string[]; kinds: string[]; subjects: string[] }

/** Polling state of one stream behind a watch. */
interface PollingView {
  stream: string
  polled: boolean
  baseline: boolean
  last_poll?: { at: string; ok: boolean; detail?: string }
}

/** One watch as the model sees it. */
export interface WatchView {
  id: string
  origin: 'config' | 'agent'
  target: TargetView
  action: 'notify' | 'session'
  instructions?: string
  workspace_path?: string
  coalesce_seconds: number
  max_per_hour: number
  created_at?: string
  status: {
    pending_events: number
    batches_last_hour: number
    next_batch_at?: string
    last_batch?: { at: string; events: number; status: 'dispatched' | 'delivered' | 'completed' | 'failed'; outcome?: string; silent?: boolean; error?: string }
    polling?: PollingView[]
  }
}

/** ISO 8601 text of an epoch-milliseconds time. */
function iso(ms: number): string {
  return new Date(ms).toISOString()
}

/** True when two string lists hold the same entries in the same order. */
function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index])
}

/** Recover the model-facing target of a subscription; the sensor watch with the same id supplies the branch. */
function targetOf(subscription: Subscription, watch: WatchedRepo | undefined): TargetView {
  const github = sameList(subscription.sources, ['github'])
  if (github && sameList(subscription.kinds, NOTIFICATION_KINDS) && subscription.subjects.length === 0) return { kind: 'github_notifications' }
  const streams = subscription.kinds.map(kind => REPO_STREAMS.find(stream => KIND_OF_STREAM[stream] === kind))
  const [repo = '', ...others] = subscription.subjects
  if (github && others.length === 0 && REPO_NAME.test(repo) && streams.length > 0 && streams.every(stream => stream !== undefined)) {
    const branch = watch?.branch
    return { kind: 'github_repo', repo, streams, ...(branch === undefined ? {} : { branch }) }
  }
  return { kind: 'event_filter', sources: subscription.sources, kinds: subscription.kinds, subjects: subscription.subjects }
}

/** One-line description of a target for an audit note. */
function describeTarget(target: TargetView): string {
  switch (target.kind) {
    case 'github_repo':
      return `GitHub repo ${target.repo} [${target.streams.join(', ')}]${target.branch === undefined ? '' : ` on ${target.branch}`}`
    case 'github_notifications':
      return 'GitHub notifications'
    case 'event_filter':
      return `events sources [${target.sources.join(', ')}] kinds [${target.kinds.join(', ')}] subjects [${target.subjects.join(', ')}]`
  }
}

/**
 * Audit note lines naming a watch's target, action, and (bounded, single-line) instructions.
 * @param target - what the watch watches.
 * @param action - what a matching event does.
 * @param instructions - the Session instructions, if the action starts one.
 * @returns one line per fact.
 */
export function auditLines(target: TargetView, action: string, instructions: string | undefined): string[] {
  const lines = [`target: ${describeTarget(target)}`, `action: ${action}`]
  if (instructions !== undefined) {
    const flat = instructions.replace(/\s+/g, ' ').trim()
    lines.push(`instructions: ${flat.length > AUDIT_INSTRUCTION_CHARS ? `${flat.slice(0, AUDIT_INSTRUCTION_CHARS)}…` : flat}`)
  }
  return lines
}

/**
 * Audit note lines of a watch that watch_delete just removed, from the state read before removal.
 * @param subscription - the bus subscription, if it existed.
 * @param repoWatch - the sensor's repository watch, if it existed.
 * @returns one line per fact; none when neither existed.
 */
export function deletedLines(subscription: SubscriptionView | undefined, repoWatch: WatchedRepo | undefined): string[] {
  if (subscription !== undefined) {
    const session = subscription.action === 'session' ? subscription.session : undefined
    return auditLines(targetOf(subscription, repoWatch), subscription.action, session === undefined ? undefined : session.instructions)
  }
  /* v8 ignore next -- watch_delete answers watch_not_found before this when neither side existed. */
  if (repoWatch === undefined) return []
  const branch = repoWatch.branch === undefined ? {} : { branch: repoWatch.branch }
  const target: TargetView = { kind: 'github_repo', repo: repoWatch.repo, streams: repoWatch.watch, ...branch }
  return auditLines(target, 'none (repository watch without a subscription)', undefined)
}

/** Sensor state the views read. */
export interface SensorSnapshot {
  repos: WatchedRepo[]
  credentials: CredentialStatus
  baseline: (stream: string) => boolean
  pollStatus: (stream: string) => PollStatus | undefined
}

/** Polling state of the streams behind a target, or undefined for an event filter. */
function pollingOf(target: TargetView, sensor: SensorSnapshot): PollingView[] | undefined {
  const entry = (stream: string, id: string, polled: boolean): PollingView => {
    const status = sensor.pollStatus(id)
    const detail = status?.detail === undefined ? {} : { detail: status.detail }
    return {
      stream,
      polled,
      baseline: sensor.baseline(id),
      ...(status === undefined ? {} : { last_poll: { at: iso(status.at), ok: status.ok, ...detail } }),
    }
  }
  if (target.kind === 'github_notifications') {
    return [entry('notifications', 'notifications', sensor.credentials.notifications && sensor.credentials.notificationsToken.configured)]
  }
  if (target.kind === 'event_filter') return undefined
  const polledIds = new Set(sensor.repos.flatMap(repo => repo.streams.map(stream => stream.id)))
  const repo = { repo: target.repo, watch: target.streams, ...(target.branch === undefined ? {} : { branch: target.branch }) }
  return target.streams.map((stream) => {
    const id = streamId(repo, stream)
    return entry(stream, id, polledIds.has(id))
  })
}

/**
 * Project one bus subscription and its sensor state into the model-facing view.
 * @param subscription - the bus subscription.
 * @param sensor - the sensor's current state.
 * @returns the view the model reads.
 */
export function viewOf(subscription: SubscriptionView, sensor: SensorSnapshot): WatchView {
  const watch = sensor.repos.find(repo => repo.origin === 'agent' && repo.ref === subscription.id)
  const target = targetOf(subscription, watch)
  const session = subscription.action === 'session' ? subscription.session : undefined
  const last = subscription.status.lastBatch
  const polling = pollingOf(target, sensor)
  return {
    id: subscription.id,
    origin: subscription.origin,
    target,
    action: subscription.action,
    ...(session === undefined ? {} : { instructions: session.instructions, workspace_path: session.workspacePath }),
    coalesce_seconds: subscription.coalesceMs / 1000,
    max_per_hour: subscription.maxPerHour,
    ...(subscription.createdAt === undefined ? {} : { created_at: iso(subscription.createdAt) }),
    status: {
      pending_events: subscription.status.pending,
      batches_last_hour: subscription.status.batchesLastHour,
      ...(subscription.status.nextFlushAt === undefined ? {} : { next_batch_at: iso(subscription.status.nextFlushAt) }),
      ...(last === undefined ? {} : {
        last_batch: {
          at: iso(last.createdAt),
          events: last.eventCount,
          status: last.status,
          ...(last.outcome === undefined ? {} : { outcome: last.outcome }),
          ...(last.silent === undefined ? {} : { silent: last.silent }),
          ...(last.error === undefined ? {} : { error: last.error }),
        },
      }),
      ...(polling === undefined ? {} : { polling }),
    },
  }
}
