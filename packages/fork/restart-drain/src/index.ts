/**
 * Restart drain: lets a deploy stop every turn at a step boundary before it restarts the process, and continues each
 * of them from that boundary afterwards. While a drain lasts, every turn holds before its next model request (a new
 * turn before its first); a cancel still ends a held turn. `commit` writes the held Sessions to the `restart_drain`
 * storage domain and ends their turns there (a subagent is suspended through the subagent runtime, so its parent is not
 * told it stopped); the next start continues each recorded Session with an empty retry message, a subagent through the
 * subagent runtime under its tree root, so its next model request is the one the drain held back. The deploy scripts
 * call it through the Remote API namespace `restartDrain` (fork/deploy/upgrade-common.sh).
 * @module @deepseek-ai/dsh-restart-drain
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import { BackgroundWork, errorText, pause, type WakeSlot } from '@deepseek-ai/dsh-service-kit'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-subagent'
import { untrustedRequestId } from '@deepseek-ai/dsh-turn-taint/origin'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import { classify, converging, quiet, StepTracker, wireState, type Activity } from './activity.ts'
import { Drain, type Held } from './drain.ts'
import type {
  RestartDrainCommitResult,
  RestartDrainEntry,
  RestartDrainOutcome,
  RestartDrainReleaseResult,
  RestartDrainRunId,
  RestartDrainRunRequest,
  RestartDrainSession,
  RestartDrainStatus,
} from './types.ts'
import { isOpen, restartDrainDomain, type WalRecord } from './wal.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    restartDrain: RestartDrainService
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The named run has no drain in this process: it never began one, released it, or the drain expired. */
    'restart-drain/not-draining': { readonly runId: string }
  }
}

/** Settings of the drain and the resume. */
export interface Config {
  /** Longest a drain lasts before it releases itself, in milliseconds; longer than the deploy's wait for turns. */
  ttlMs: number
  /** Longest `commit` waits for turns its ending sets moving (parents of ended subagents) to reach a boundary. */
  settleMs: number
  /** Tools whose call waits on a subagent: a parent with only these in flight on parked children is `waiting`. */
  delegationTools: string[]
  /**
   * Tools whose call waits for inbox input such as a child's result: a parent in one counts as delegating, and after
   * the commit it gets an empty message, so the call returns and the turn reaches its boundary.
   */
  waitTools: string[]
  /** Pause after the start before recorded Sessions are continued, so the rest of the profile finishes mounting. */
  resumeDelayMs: number
  /** Attempts to continue one recorded Session while the process cannot load it yet. */
  resumeAttempts: number
  /** Pause between those attempts. */
  resumeRetryMs: number
  /** How long a finished record is kept for the deploy's report. */
  retainMs: number
}

const RUN_ID = /^[\w.:-]{1,128}$/u
/** Answers of the Session lookup that mean the process cannot load the Session yet. */
const NOT_READY: ReadonlySet<string> = new Set(['gateway/internal', 'session/writer-held'])
const ORIGIN = 'dsh-upgrade'
/** The cancel that ends a held turn at its boundary. */
const CAUSE = { kind: 'hook', reason: 'restart-drain' } as const

/** What one attempt to continue a recorded Session came to. */
type Attempt = { readonly done: true } | { readonly done: false; readonly reason: string }
const DONE: Attempt = { done: true }

/**
 * The read view of a stored record.
 * @param record - the stored record.
 * @returns its wire form.
 */
function entryView(record: WalRecord): RestartDrainEntry {
  return {
    sessionId: record.sessionId as SessionId,
    kind: record.kind,
    parentSessionId: record.parentSessionId as SessionId | null,
    rootSessionId: record.rootSessionId as SessionId | null,
    preset: record.preset,
    state: record.state,
    error: record.error,
  }
}

/**
 * Whether the events after a record carry its continuation; `send` queues it through the inbox before anything else.
 * @param events - the Session's events since the record.
 * @param requestId - the continuation's request id.
 * @returns true when a queued message carries it.
 */
function delivered(events: readonly SessionEvent[], requestId: string): boolean {
  return events.some(event => event.type === 'agent/inbox/spliced' && event.data.inserted.some(message => Reflect.get(message.source, 'rpcId') === requestId))
}

/**
 * The restart drain service. One drain runs at a time; a `begin` for another run ends the previous one first.
 */
export class RestartDrainService extends TypertRemoteService {
  static inject = ['agents', 'sessionController', 'storageDomain']

  /** Loader validation of {@link Config}. */
  static Config: z<Partial<Config>, Config> = z.object({
    ttlMs: z.natural().min(60_000).default(1_200_000).description('Longest a drain lasts before it releases itself (ms); must exceed the deploy\'s wait for turns (DRAIN_S).'),
    settleMs: z.natural().default(30_000).description('Longest commit waits for the parents of ended subagents to reach a step boundary (ms).'),
    delegationTools: z.array(z.string()).default(['subagent']).description('Tools whose call waits on a subagent.'),
    waitTools: z.array(z.string()).default(['wait_agent']).description('Tools whose call waits for inbox input, such as a child\'s result; after the commit they are woken so the turn reaches its boundary.'),
    resumeDelayMs: z.natural().default(5_000).description('Pause after the start before recorded Sessions are continued (ms).'),
    resumeAttempts: z.natural().min(1).default(5).description('Attempts to continue one recorded Session while the process cannot load it.'),
    resumeRetryMs: z.natural().default(15_000).description('Pause between those attempts (ms).'),
    retainMs: z.natural().min(1).default(604_800_000).description('How long a finished record is kept for the deploy report (ms).'),
  })

  private drain: Drain | undefined
  private readonly steps = new StepTracker()
  /** Tools a `waiting` Session may have in flight: the delegation tools and the wait tools. */
  private readonly delegation: ReadonlySet<string>
  private readonly waits: ReadonlySet<string>
  private readonly work: BackgroundWork
  private readonly lifetime = new AbortController()
  private readonly waiters = new Set<WakeSlot>()
  private readonly ready: Promise<Domain<typeof restartDrainDomain>>

  /**
   * @param ctx - Host with the agent registry, the Session controller, and the storage domain facility.
   * @param config - validated settings.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'restartDrain')
    this.delegation = new Set([...config.delegationTools, ...config.waitTools])
    this.waits = new Set(config.waitTools)
    this.work = new BackgroundWork((error: unknown) => { ctx.logger.warn(`restart-drain: background work failed: ${errorText(error)}`) })
    this.ready = ctx.storageDomain.open(restartDrainDomain)
    ctx.on('session/event', (session, event) => { this.steps.observe(session.id, event) }, { global: true })
    ctx.on('agent/status', () => { this.wake() })
    ctx.on('agent/pre-step', async ({ agent, turn, step, signal }, next): Promise<PreStepDecision> => {
      const drain = this.drain
      if (drain !== undefined && !signal.aborted) {
        await drain.hold({ agent, turn, step, parkedSeq: agent.session.seq }, signal)
        signal.throwIfAborted()
      }
      return next()
    }, { prepend: true })
    ctx.effect(async () => {
      const domain = await this.ready
      await this.start(domain)
      return async () => {
        this.lifetime.abort()
        const drain = this.drain
        if (drain?.committed === true) {
          // A committed drain is not released on stop: a released turn sends a model request the exit cuts, and its queued
          // record then reads `superseded`, which the deploy reports as continued (PR #70 follow-up). Each held turn is
          // recorded `pending` and ended at its boundary, so the next start continues it.
          drain.disarm()
          await Promise.all(drain.parked().map(held => this.end(drain, held)))
          ctx.logger.info(`restart-drain: the plugin stops; committed drain of run ${drain.runId} ended its held turns at their boundary`)
        } else if (drain !== undefined) {
          ctx.logger.info(`restart-drain: the plugin stops; drain of run ${drain.runId} released`)
        }
        if (drain !== undefined) {
          this.drain = undefined
          drain.release()
        }
        await this.work.drain()
        await domain.close()
      }
    }, 'restart-drain.init()')
  }

  /**
   * Begin a drain for a deploy run: from now on every turn holds before its next model request. A repeated call for
   * the same run returns its status; a call for another run ends that run's drain first, as `release` would.
   * @param request - the deploy run.
   * @returns the drain's status.
   */
  @Remote('begin')
  async begin(request: RestartDrainRunRequest): Promise<RestartDrainStatus> {
    const runId = checkRunId(request.runId)
    await this.ready
    const current = this.drain
    if (current !== undefined && current.runId === runId) return this.statusOf(current)
    if (current !== undefined) await this.finish(current, `run ${runId} begins a new drain`)
    const drain: Drain = new Drain(runId, Date.now() + this.config.ttlMs, {
      parked: (held) => { this.parked(drain, held) },
      // Only the current drain can expire: ending a drain clears its timer.
      expired: () => {
        this.ctx.logger.warn(`restart-drain: drain of run ${runId} expired after ${String(this.config.ttlMs)} ms without a restart or release; releasing it`)
        this.work.track(this.finish(drain, 'it expired').then(() => undefined))
      },
    })
    this.drain = drain
    this.ctx.logger.info(`restart-drain: drain of run ${runId} begins; turns hold before their next model request for up to ${String(this.config.ttlMs)} ms`)
    return this.statusOf(drain)
  }

  /**
   * Read the drain of a run and where every running Session stands.
   * @param request - the deploy run.
   * @returns the status.
   * @throws RemoteError `restart-drain/not-draining` when the run has no drain.
   */
  @Remote('status')
  status(request: RestartDrainRunRequest): RestartDrainStatus {
    return this.statusOf(this.drainOf(request))
  }

  /**
   * Record every parked Session and end its turn at the step boundary; from now on a turn that reaches a boundary is
   * recorded and ended there too. Waits up to `settleMs` for the turns this sets moving (a parent whose subagent call
   * returns) to reach a boundary.
   * @param request - the deploy run.
   * @returns the recorded Sessions and the ones still busy.
   * @throws RemoteError `restart-drain/not-draining` when the run has no drain.
   */
  @Remote('commit')
  async commit(request: RestartDrainRunRequest): Promise<RestartDrainCommitResult> {
    const drain = this.drainOf(request)
    if (!drain.committed) {
      drain.committed = true
      const parked = drain.parked()
      this.ctx.logger.info(`restart-drain: run ${drain.runId} commits; recording and ending ${String(parked.length)} parked turn(s)`)
      await Promise.all(parked.map(held => this.end(drain, held)))
    }
    await this.settle(drain)
    const domain = await this.ready
    const parked = [...domain.table('entries').entries()].flatMap(([, record]) => (record.runId === drain.runId ? [entryView(record)] : []))
    const busy = this.statusOf(drain).sessions.filter(session => session.state === 'busy')
    this.ctx.logger.info(`restart-drain: run ${drain.runId} committed: ${String(parked.length)} recorded, ${String(busy.length)} still busy${busy.length === 0 ? '' : ` (${busy.map(session => session.sessionId).join(', ')})`}`)
    return { runId: drain.runId, parked, busy }
  }

  /**
   * End a run's drain before a restart: held turns go on, and the Sessions a commit ended are continued now.
   * @param request - the deploy run.
   * @returns whether the run had a drain, and how many recorded Sessions are being continued.
   */
  @Remote('release')
  async release(request: RestartDrainRunRequest): Promise<RestartDrainReleaseResult> {
    const runId = checkRunId(request.runId)
    const drain = this.drain
    if (drain === undefined || drain.runId !== runId) return { released: false, resuming: 0 }
    return { released: true, resuming: await this.finish(drain, 'the deploy released it') }
  }

  /**
   * Read the recorded Sessions of a run and what became of them; after a restart the start continues them.
   * @param request - the deploy run.
   * @returns the run's records.
   */
  @Remote('outcome')
  async outcome(request: RestartDrainRunRequest): Promise<RestartDrainOutcome> {
    const runId = checkRunId(request.runId)
    const domain = await this.ready
    const records = [...domain.table('entries').entries()].flatMap(([, record]) => (record.runId === runId ? [record] : []))
    return { runId, settled: !records.some(isOpen), entries: records.map(entryView) }
  }

  /** The active drain of the requested run, or the stable refusal. */
  private drainOf(request: RestartDrainRunRequest): Drain {
    const runId = checkRunId(request.runId)
    const drain = this.drain
    if (drain === undefined || drain.runId !== runId) throw new RemoteError('restart-drain/not-draining', `run ${runId} has no restart drain in this process`, { runId })
    return drain
  }

  /** Where every running Session stands. */
  private activities(drain: Drain): { agents: Agent[]; activity: Map<SessionId, Activity> } {
    const agents = this.ctx.agents.list().filter(agent => agent.status === 'running')
    const activity = classify(agents.map(agent => ({
      id: agent.id,
      parked: drain.heldBy(agent.id) !== undefined,
      parentId: parentOf(agent),
      phase: this.steps.phaseOf(agent.id),
    })), this.delegation)
    return { agents, activity }
  }

  private statusOf(drain: Drain): RestartDrainStatus {
    const { agents, activity } = this.activities(drain)
    const sessions = agents.map((agent): RestartDrainSession => {
      const header = agent.session.header
      return {
        sessionId: agent.id,
        // oxlint-disable-next-line typescript/no-non-null-assertion -- `classify` answers for every Session it is given
        state: wireState(activity.get(agent.id)!),
        kind: header.origin === 'subagent' ? 'subagent' : 'root',
        parentSessionId: parentOf(agent) ?? null,
        preset: header.agentPreset ?? null,
      }
    })
    const quiesced = [...activity.values()].every(quiet)
    if (quiesced && !drain.quiescedOnce) {
      drain.quiescedOnce = true
      this.ctx.logger.info(`restart-drain: run ${drain.runId} quiesced: ${String(sessions.length)} running Session(s), all parked or waiting on parked subagents`)
    }
    return { runId: drain.runId, committed: drain.committed, expiresAt: drain.expiresAt, quiesced, sessions }
  }

  /** A turn parked: log it, and once committed record and end it. */
  private parked(drain: Drain, held: Held): void {
    this.ctx.logger.info(`restart-drain: ${held.agent.id} parked before turn ${String(held.turn)} step ${String(held.step)}'s model request`)
    this.wake()
    if (drain.committed) this.work.track(this.end(drain, held))
  }

  /**
   * Record one parked turn, then end it at its boundary: the cancel keeps the inbox, and the loop returns the input the
   * turn had claimed to the queue. A turn that went on before the record was written is marked `superseded`. A subagent
   * is suspended through the subagent runtime, so its parent hears nothing and the next start continues it; one the
   * runtime cannot suspend is recorded `left-to-parent` before its plain cancel tells the parent it stopped.
   */
  private end(drain: Drain, held: Held): Promise<void> {
    return this.work.serialize(async () => {
      const domain = await this.ready
      const table = domain.table('entries')
      const id = held.agent.id
      const existing = table.get(id)
      if (existing?.runId === drain.runId && existing.state !== 'superseded') {
        if (this.drain !== drain || drain.heldBy(id) !== held) return
        // A suspended child that took input since (its parent's message) is suspended again, so its parent still hears nothing.
        if (existing.kind === 'subagent' && existing.state !== 'left-to-parent' && this.suspend(held.agent)) return
        held.agent.cancel(CAUSE, { keepInbox: true })
        return
      }
      const record = this.recordOf(drain, held)
      await table.put(id, record)
      if (this.drain !== drain || drain.heldBy(id) !== held) {
        await table.put(id, { ...record, state: 'superseded', updatedAt: Date.now() })
        this.ctx.logger.info(`restart-drain: ${id} went on before its record was written; not ending it`)
        return
      }
      const label = `${record.kind}${record.preset === null ? '' : `, ${record.preset}`}`
      if (record.kind === 'subagent' && this.suspend(held.agent)) {
        this.ctx.logger.info(`restart-drain: recorded ${id} (${label}) and suspended it before step ${String(held.step)} of turn ${String(held.turn)}; its parent is not told, and the next start continues it`)
        return
      }
      if (record.kind === 'subagent') await table.put(id, { ...record, state: 'left-to-parent', updatedAt: Date.now() })
      held.agent.cancel(CAUSE, { keepInbox: true })
      this.ctx.logger.info(`restart-drain: recorded ${id} (${label}) and ended turn ${String(held.turn)} before step ${String(held.step)}${record.kind === 'subagent' ? '; the subagent runtime could not suspend it, so its parent decides whether to continue it' : ''}`)
    })
  }

  /**
   * Suspend a held subagent through the subagent runtime: its turn ends like a cancel, and its parent gets no notice
   * that it stopped. A notice saying the child "was stopped before it finished" made the job lead dispatch its four
   * parked workers again after the 2026-12-12 deploy and lose their 12-52 steps each (restart-drain README).
   * @returns false, with nothing changed, when the runtime is absent or does not own a live local child of that id.
   */
  private suspend(agent: Agent): boolean {
    return this.ctx.get('subagents')?.suspend(agent.id, CAUSE) ?? false
  }

  private recordOf(drain: Drain, held: Held): WalRecord {
    const header = held.agent.session.header
    const subagent = header.origin === 'subagent'
    const now = Date.now()
    return {
      runId: drain.runId,
      sessionId: held.agent.id,
      kind: subagent ? 'subagent' : 'root',
      parentSessionId: parentOf(held.agent) ?? null,
      rootSessionId: subagent ? this.treeRoot(held.agent) : null,
      preset: header.agentPreset ?? null,
      turn: held.turn,
      step: held.step,
      recordedSeq: held.parkedSeq,
      recordedAt: now,
      state: 'pending',
      requestId: untrustedRequestId(ORIGIN),
      error: null,
      updatedAt: now,
    }
  }

  /** The top ancestor of a subagent among the live Sessions. */
  private treeRoot(agent: Agent): SessionId {
    let current = agent
    for (let parentId = parentOf(current); parentId !== undefined; parentId = parentOf(current)) {
      const parent = this.ctx.agents.get(parentId)
      if (parent === undefined) return parentId
      current = parent
    }
    return current.id
  }

  /** Wait until no running Session is parked, waiting, delegating, or stepping, or `settleMs` passes. */
  private async settle(drain: Drain): Promise<void> {
    const deadline = Date.now() + this.config.settleMs
    while (this.drain === drain && !this.lifetime.signal.aborted) {
      this.wakeWaits(drain)
      const moving = [...this.activities(drain).activity].filter(([, activity]) => converging(activity))
      if (moving.length === 0) return
      const left = deadline - Date.now()
      if (left <= 0) {
        this.ctx.logger.warn(`restart-drain: run ${drain.runId}: ${String(moving.length)} Session(s) did not reach a boundary within ${String(this.config.settleMs)} ms: ${moving.map(([id, activity]) => `${id} ${activity}`).join(', ')}`)
        return
      }
      const slot: WakeSlot = { wake: undefined }
      this.waiters.add(slot)
      await pause(left, this.lifetime.signal, slot)
      this.waiters.delete(slot)
    }
  }

  /**
   * Give every running Session that waits in a wait tool, with nothing else in flight, one empty message at its next
   * step, so the wait returns and the turn reaches a boundary the commit records. A suspended child sends its parent no
   * result, so without this a job lead in `wait_agent` would wait out its timeout and be cut by the restart.
   */
  private wakeWaits(drain: Drain): void {
    for (const agent of this.ctx.agents.list()) {
      if (agent.status !== 'running' || drain.heldBy(agent.id) !== undefined) continue
      const phase = this.steps.phaseOf(agent.id)
      if (phase?.kind !== 'tools') continue
      const open = [...phase.open]
      if (!open.every(([, name]) => this.delegation.has(name))) continue
      const waiting = open.filter(([callId, name]) => this.waits.has(name) && !drain.woken.has(`${agent.id} ${callId}`))
      if (waiting.length === 0) continue
      for (const [callId] of waiting) drain.woken.add(`${agent.id} ${callId}`)
      agent.send(createUserMessage({ content: [], source: { kind: 'retry', rpcId: brandString<SessionRequestId>(untrustedRequestId(ORIGIN)) } }), 'next-step', false)
      this.ctx.logger.info(`restart-drain: ${agent.id} waits in ${waiting.map(([, name]) => name).join(', ')}; sent it an empty message so the wait returns and the turn reaches a boundary`)
    }
  }

  private wake(): void {
    for (const slot of this.waiters) slot.wake?.()
  }

  /**
   * End a drain: held turns go on; after a commit the run's open records are continued in this process.
   * @returns how many records are being continued.
   */
  private finish(drain: Drain, why: string): Promise<number> {
    this.drain = undefined
    drain.release()
    this.wake()
    return this.work.serialize(async () => {
      const domain = await this.ready
      const open = [...domain.table('entries').entries()].flatMap(([, record]) => (record.runId === drain.runId && isOpen(record) ? [record] : []))
      this.ctx.logger.info(`restart-drain: drain of run ${drain.runId} released (${why})${drain.committed ? `; continuing ${String(open.length)} recorded Session(s) in this process` : ''}`)
      this.work.track(this.resumeAll(open))
      return open.length
    })
  }

  /** Drop old finished records and continue the open ones after `resumeDelayMs`. */
  private async start(domain: Domain<typeof restartDrainDomain>): Promise<void> {
    const table = domain.table('entries')
    const now = Date.now()
    const records = [...table.entries()].map(([, record]) => record)
    const stale = records.filter(record => !isOpen(record) && now - record.updatedAt > this.config.retainMs).map(record => record.sessionId)
    if (stale.length > 0) await table.deleteMany(stale)
    const open = records.filter(isOpen)
    if (open.length === 0) return
    this.ctx.logger.info(`restart-drain: ${String(open.length)} recorded Session(s) to continue after the restart (${open.map(record => record.sessionId).join(', ')}); starting in ${String(this.config.resumeDelayMs)} ms`)
    this.work.track((async () => {
      await pause(this.config.resumeDelayMs, this.lifetime.signal)
      await this.resumeAll(open)
    })())
  }

  /**
   * Continue recorded Sessions: the roots together, then each subagent after its recorded ancestors, so a child's tree
   * root is loaded and a nested child's parent is live again to receive its result.
   */
  private async resumeAll(open: readonly WalRecord[]): Promise<void> {
    await Promise.all(open.filter(record => record.kind === 'root').map(record => this.resume(record)))
    const children = new Map(open.filter(record => record.kind === 'subagent').map(record => [record.sessionId, record]))
    // A subagent record always names its parent; parents form no cycle.
    const depth = (record: WalRecord): number => {
      let count = 0
      const parentOf = (child: WalRecord): WalRecord | undefined => children.get(child.parentSessionId as string)
      for (let parent = parentOf(record); parent !== undefined; parent = parentOf(parent)) count += 1
      return count
    }
    for (const record of [...children.values()].toSorted((a, b) => depth(a) - depth(b))) await this.resume(record)
  }

  /** Continue one recorded Session, trying again while the process cannot load it. */
  private async resume(record: WalRecord): Promise<void> {
    for (let attempt = 1; !this.lifetime.signal.aborted; attempt += 1) {
      const result = await this.resumeOnce(record)
      if (result.done) return
      if (attempt >= this.config.resumeAttempts) {
        await this.mark(record, 'failed', result.reason)
        this.ctx.logger.warn(`restart-drain: could not continue ${record.sessionId} after ${String(attempt)} attempt(s): ${result.reason}`)
        return
      }
      this.ctx.logger.info(`restart-drain: ${record.sessionId} cannot be loaded yet (${result.reason}); trying again in ${String(this.config.resumeRetryMs)} ms`)
      await pause(this.config.resumeRetryMs, this.lifetime.signal)
    }
  }

  private async resumeOnce(record: WalRecord): Promise<Attempt> {
    if (record.kind === 'subagent') return this.resumeChild(record)
    const id = record.sessionId as SessionId
    const agent = await this.load(record, id, '')
    if ('done' in agent) return agent
    const events = await agent.session.readEvents(SessionLogOffset(record.recordedSeq))
    if (record.state === 'resuming' && delivered(events, record.requestId)) {
      await this.mark(record, 'resumed', null)
      this.ctx.logger.info(`restart-drain: ${id} had already been continued (its log carries the continuation)`)
      return DONE
    }
    if (agent.status === 'running' || events.some(event => event.type === 'step/start')) {
      await this.mark(record, 'superseded', null)
      this.ctx.logger.info(`restart-drain: ${id} went on without the resume (it ran a model step since it was recorded); not continuing it`)
      return DONE
    }
    await this.mark(record, 'resuming', null)
    agent.send(createUserMessage({ content: [], source: { kind: 'retry', rpcId: brandString<SessionRequestId>(record.requestId) } }), 'next-step', true)
    await this.mark(record, 'resumed', null)
    this.ctx.logger.info(`restart-drain: continued ${id} from turn ${String(record.turn)} step ${String(record.step)}'s boundary (request ${record.requestId})`)
    return DONE
  }

  /**
   * Continue one suspended subagent through the subagent runtime: load its tree root (which starts no turn), then send
   * the empty continuation, which restores the child under that root; the child's result then reaches its parent as
   * any background child's does. A child that ran a model step since its record (its parent messaged it) is superseded.
   */
  private async resumeChild(record: WalRecord): Promise<Attempt> {
    const id = record.sessionId as SessionId
    const subagents = this.ctx.get('subagents')
    const query = this.ctx.get('sessionQuery')
    if (subagents === undefined || query === undefined) return { done: false, reason: 'the subagent runtime or the session query is not mounted' }
    // A subagent record always names its tree root (recordOf).
    const rootId = record.rootSessionId as SessionId
    const root = await this.load(record, rootId, `tree root ${rootId}: `)
    if ('done' in root) return root
    let events: readonly SessionEvent[]
    try {
      using observation = await query.observeSession(id, { projectionMode: 'none', signal: this.lifetime.signal })
      events = await observation.data.readEvents(SessionLogOffset(record.recordedSeq))
    } catch (error: unknown) {
      return { done: false, reason: errorText(error) }
    }
    // The request id is this record's own, so a log that carries it was continued by an attempt that failed after sending.
    if (delivered(events, record.requestId)) {
      await this.mark(record, 'resumed', null)
      this.ctx.logger.info(`restart-drain: ${id} had already been continued (its log carries the continuation)`)
      return DONE
    }
    if (this.ctx.agents.get(id)?.status === 'running' || events.some(event => event.type === 'step/start')) {
      await this.mark(record, 'superseded', null)
      this.ctx.logger.info(`restart-drain: ${id} went on without the resume (it ran a model step since it was recorded); not continuing it`)
      return DONE
    }
    await this.mark(record, 'resuming', null)
    try {
      await subagents.deliverPrompt(id, [], { delivery: 'steer', source: { kind: 'retry', rpcId: brandString<SessionRequestId>(record.requestId) }, signal: this.lifetime.signal })
    } catch (error: unknown) {
      return { done: false, reason: errorText(error) }
    }
    await this.mark(record, 'resumed', null)
    this.ctx.logger.info(`restart-drain: continued subagent ${id} from turn ${String(record.turn)} step ${String(record.step)}'s boundary under its tree root ${rootId} (request ${record.requestId})`)
    return DONE
  }

  /**
   * Load a Session through the Session controller, which starts no turn.
   * @param record - the record being continued; it is marked `failed` when the Session cannot be loaded at all.
   * @param id - the Session to load: the record's own, or a subagent's tree root.
   * @param failure - prefix of the failure reason, naming the Session when it is not the record's.
   * @returns its Agent, or the attempt's outcome: not done while the process is not ready, done once marked `failed`.
   */
  private async load(record: WalRecord, id: SessionId, failure: string): Promise<Agent | Attempt> {
    let found: Awaited<ReturnType<Context['sessionController']['resolveAgent']>>
    try {
      found = await this.ctx.sessionController.resolveAgent(id)
    } catch (error: unknown) {
      return { done: false, reason: errorText(error) }
    }
    if ('agent' in found) return found.agent
    const code: string = found.error.code
    if (NOT_READY.has(code)) return { done: false, reason: code }
    await this.mark(record, 'failed', `${failure}${code}`)
    this.ctx.logger.warn(`restart-drain: ${record.sessionId} cannot be continued: ${failure}${code}`)
    return DONE
  }

  /** Store a record's new state, unless a later run has recorded the Session since. */
  private async mark(record: WalRecord, state: WalRecord['state'], error: string | null): Promise<void> {
    const domain = await this.ready
    const table = domain.table('entries')
    if (table.get(record.sessionId)?.runId !== record.runId) return
    await table.update(record.sessionId, current => ({ ...current, state, error: error?.slice(0, 500) ?? null, updatedAt: Date.now() }))
  }
}

/**
 * Validate a run id at the wire boundary.
 * @param value - the run id the caller sent.
 * @returns the branded id.
 * @throws RemoteError `gateway/bad-request` for anything but 1-128 letters, digits and `_.:-`.
 */
function checkRunId(value: string): RestartDrainRunId {
  if (!RUN_ID.test(value)) throw new RemoteError('gateway/bad-request', 'runId must be 1-128 letters, digits, or _.:-', {})
  return brandString<RestartDrainRunId>(value)
}

/** The direct creator of a subagent Session, or undefined for a root Session. */
function parentOf(agent: Agent): SessionId | undefined {
  const header = agent.session.header
  return header.origin === 'subagent' ? header.parentSession : undefined
}

export default RestartDrainService
