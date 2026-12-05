/**
 * Follow bus-started turns and unattended reminder or monitor turns through their Session events, and hand each one to
 * the reports when it ends. A reminder turn whose Session goal goes on in automatic rounds (`ctx.goals`, an active and
 * armed goal) is held instead: its rounds keep its last answer current, and the report goes out once, when the goal
 * stops (complete, blocked with its reason, paused, cleared, or disarmed). What is followed lives in memory only, so a
 * restart loses the report of a running turn; a round of a goal a completion check owns starts following it again.
 */

// Type-only: the `compaction/summary` Session event and the `webhook` message source.
import type {} from '@deepseek-ai/dsh-compaction'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
// ctx.schedule names the task behind a reminder turn; its title, not its instruction, labels the report.
import { ScheduleId } from '@deepseek-ai/dsh-schedule'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-webhook'
import { BUS_EVENT_KIND } from './delivery.ts'
import type { BatchDispatcher } from './dispatch.ts'
import type { HostServices } from './host.ts'
import { errorText, type BackgroundWork } from '@deepseek-ai/dsh-service-kit'
import type { BusLogger } from './log.ts'
import type { PersistentSessions } from './persistent.ts'
import { failureDetail, isSilentReply, monitorLabel, reminderScheduleIds, reminderTitle } from './prompt.ts'
import type { EventQueue } from './queue.ts'
import type { BusDomain } from './records.ts'
import type { TrackedReminder, TrackedSession, TurnReporter } from './report.ts'

/** What the observer reads and calls. */
export interface TurnObserverDeps {
  /** The open storage domain, or undefined before it opens. */
  current(): BusDomain | undefined
  deliveries: Pick<BatchDispatcher, 'take'>
  persistent: Pick<PersistentSessions, 'adopt' | 'recordCompaction'>
  reporter: Pick<TurnReporter, 'reportReminder' | 'reportResult'>
  batches: Pick<EventQueue, 'markBatch'>
  host: Pick<HostServices, 'relayOwner' | 'schedule' | 'goal'>
  /** Keeps the writes and reports a Session event starts alive until the bus stops. */
  background: Pick<BackgroundWork, 'track'>
  /** Follow and report unattended reminder and monitor turns. */
  reportScheduledTurns: boolean
  logger: BusLogger
}

/** `up_comments×2, up_reply_comment×1`, or `none`. */
function formatToolCalls(calls: ReadonlyMap<string, number>): string {
  return calls.size === 0 ? 'none' : [...calls].map(([name, count]) => `${name}×${count}`).join(', ')
}

/** Context size of a turn's last model call, or `unknown` without usage. */
function formatContext(usage: TokenUsage | undefined): string {
  if (usage === undefined) return 'unknown'
  return usage.cacheReadTokens === undefined ? `${usage.inputTokens} input tokens` : `${usage.inputTokens} input tokens (${usage.cacheReadTokens} cache read)`
}

/** Narrow one content part to text. */
function isTextPart(part: unknown): part is { type: 'text'; text: string } {
  return typeof part === 'object' && part !== null
    && 'type' in part && part.type === 'text'
    && 'text' in part && typeof part.text === 'string'
}

/** Concatenated text parts of one message, or undefined when it has none. */
function messageText(content: readonly unknown[]): string | undefined {
  const text = content.filter(isTextPart).map(part => part.text).join('\n').trim()
  return text === '' ? undefined : text
}

/** The report label of a goal: its objective up to the first colon. */
function goalLabel(objective: string): string {
  return objective.replace(/:.*$/su, '').slice(0, 80)
}

/** Holds the followed turns by Session id until each one's `turn/end`. */
export class TurnObserver {
  private readonly tracked = new Map<string, TrackedSession>()
  private readonly reminders = new Map<string, TrackedReminder>()
  /** Reminder turns that ended while their goal went on, by Session id: the outcome of the last one. */
  private readonly held = new Map<string, { outcome: string; detail: string | undefined }>()
  /** The creation time of the goal whose stop was last reported, by Session id, so a later change of that goal is not reported again. */
  private readonly reported = new Map<string, number | undefined>()

  /** @param deps - storage, deliveries, persistent Sessions, reports, and Host services. */
  constructor(private readonly deps: TurnObserverDeps) {}

  /**
   * Sessions running a followed turn.
   * @returns bus-started Sessions, then reminder and monitor Sessions.
   */
  runningSessionIds(): string[] {
    return [...this.tracked.keys(), ...this.reminders.keys()]
  }

  /**
   * Follow one Session event of any Session.
   * @param session - the Session that recorded the event.
   * @param event - the event.
   */
  observe(session: Session, event: SessionEvent): void {
    // Job lead reports only through its relay, including when the route is unconfigured.
    if (session.header.agentPreset === 'job-lead') return
    const { background, batches, logger, reporter } = this.deps
    switch (event.type) {
      case 'goal/change': {
        const operation = event.data.operation
        if (!this.settle(session.id) && (operation === 'block' || operation === 'complete')) this.goalStopped(session.id)
        return
      }
      case 'user/message': {
        const source = event.data.source
        // `schedule` is declared by the Host schedule service, which this package does not import.
        const kind: string = source.kind
        if (kind === 'goal') {
          this.goalRound(session.id)
          return
        }
        if (kind === 'schedule') {
          const ids = reminderScheduleIds(messageText(event.data.content))
          this.trackReminder(session.id, () => (ids.length === 0 ? undefined : this.reminderLabel(ids)), '⏰')
          return
        }
        // A turn woken by a monitor's output (tool-monitor) is reported like a reminder turn.
        if (kind === 'tool-monitor') {
          const label = monitorLabel(messageText(event.data.content))
          this.trackReminder(session.id, () => label, '📡')
          return
        }
        if (source.kind !== 'webhook' || source.provider !== BUS_EVENT_KIND || this.tracked.has(session.id)) return
        const batch = this.deps.current()?.table('batches').get(source.deliveryId)
        const pending = this.deps.deliveries.take(source.deliveryId)
        const delivery = pending?.delivery ?? batch?.delivery ?? 'fresh'
        this.tracked.set(session.id, {
          batchId: source.deliveryId,
          subscription: source.source,
          title: batch?.title ?? source.source,
          text: undefined,
          delivery,
          toolCalls: new Map(),
          compactions: 0,
          usage: undefined,
        })
        background.track(batches.markBatch(source.deliveryId, { sessionId: session.id }))
        if (delivery === 'persistent-new' || delivery === 'rollover') background.track(this.deps.persistent.adopt(source.source, session.id, delivery, pending?.subject ?? batch?.subject))
        return
      }
      case 'tool/call': {
        const tracked = this.tracked.get(session.id)
        if (tracked !== undefined) tracked.toolCalls.set(event.data.name, (tracked.toolCalls.get(event.data.name) ?? 0) + 1)
        return
      }
      case 'compaction/summary': {
        const tracked = this.tracked.get(session.id)
        if (tracked !== undefined) tracked.compactions += 1
        const summary = event.data.summary.filter(isTextPart).map(part => part.text).join('\n').trim()
        background.track(this.deps.persistent.recordCompaction(session.id, summary === '' ? undefined : summary))
        return
      }
      case 'assistant/message': {
        const tracked = this.tracked.get(session.id)
        const reminder = this.reminders.get(session.id)
        if (tracked === undefined && reminder === undefined) return
        if (tracked !== undefined && event.data.usage !== undefined) tracked.usage = event.data.usage
        const text = messageText(event.data.message.content)
        if (text === undefined) return
        if (tracked !== undefined) tracked.text = text
        if (reminder !== undefined) reminder.text = text
        return
      }
      case 'turn/end': {
        const tracked = this.tracked.get(session.id)
        const reminder = this.reminders.get(session.id)
        this.tracked.delete(session.id)
        this.reminders.delete(session.id)
        const outcome = event.data.reason.kind
        const detail = failureDetail(event.data.reason)
        const ended = detail === undefined ? outcome : `${outcome} (${detail})`
        // Whoever stopped the turn (Web UI, WeChat /stop) already knows; a report would only repeat it.
        const stoppedByOwner = event.data.reason.kind === 'aborted' && event.data.reason.reason.kind === 'user'
        // The first-turn result of a bus-started Session already carries a reminder that joined that turn.
        if (tracked !== undefined) {
          logger.info(`event-bus: ${tracked.subscription} batch ${tracked.batchId} in Session ${session.id} (${tracked.delivery}) ended: ${ended}; context ${formatContext(tracked.usage)}; compaction ${tracked.compactions === 0 ? 'did not run' : `ran ${tracked.compactions} time(s)`}; tool calls ${formatToolCalls(tracked.toolCalls)}`)
          background.track(reporter.reportResult(tracked, outcome, detail, stoppedByOwner))
        } else if (reminder !== undefined) {
          // A process shutdown cut the run of a goal a completion check owns: the restarted Host resumes it, and the
          // report goes out when that goal stops.
          if (event.data.reason.kind === 'aborted' && event.data.reason.reason.kind === 'disposed' && this.ownedGoalActive(session.id)) {
            logger.info(`event-bus: reminder turn of Session ${session.id} was cut by shutdown while its goal goes on; the report waits for the goal to stop`)
            return
          }
          if (!stoppedByOwner && outcome === 'completed' && this.goalGoesOn(session.id)) {
            this.reminders.set(session.id, reminder)
            this.held.set(session.id, { outcome, detail })
            logger.info(`event-bus: reminder turn of Session ${session.id} ended, but its goal goes on; the report waits for the goal to stop`)
            return
          }
          logger.info(`event-bus: reminder turn of Session ${session.id} ended: ${ended}`)
          background.track(reporter.reportReminder(session.id, reminder, outcome, detail, stoppedByOwner))
        }
        return
      }
      default:
        return
    }
  }

  /**
   * Report a held reminder turn once its goal no longer goes on. Called on each durable goal change and each change of
   * a goal's automatic continuation.
   * @param sessionId - the Session whose goal changed.
   * @returns whether a reminder turn was held for the Session.
   */
  settle(sessionId: SessionId): boolean {
    const held = this.held.get(sessionId)
    const reminder = this.reminders.get(sessionId)
    if (held === undefined || reminder === undefined) return false
    let goal: ReturnType<HostServices['goal']>
    try {
      goal = this.deps.host.goal(sessionId)
    } catch (error: unknown) {
      this.deps.logger.warn(`event-bus: could not read the goal of Session ${sessionId}: ${errorText(error)}; reporting its reminder turn now`)
      goal = undefined
    }
    const view = goal?.view
    if (view?.phase === 'active' && view.activation === 'armed') return true
    this.held.delete(sessionId)
    this.reminders.delete(sessionId)
    let { outcome, detail } = held
    if (view === undefined) outcome = 'goal-cleared'
    else if (view.phase === 'blocked') {
      outcome = 'goal-blocked'
      detail = view.blockedReason === undefined ? undefined : `${view.blockedReason.code}: ${view.blockedReason.message}`
      // The owner hears what a blocked goal left undone even when the last round answered the silent reply.
      if (isSilentReply(reminder.text)) reminder.text = undefined
    } else if (view.phase !== 'complete') outcome = `goal-${view.phase === 'paused' ? 'paused' : 'disarmed'}`
    this.reported.set(sessionId, view?.createdAt)
    this.deps.logger.info(`event-bus: the goal of Session ${sessionId} stopped (${view?.phase ?? 'cleared'}); reporting its reminder turn as ${outcome}`)
    this.deps.background.track(this.deps.reporter.reportReminder(sessionId, reminder, outcome, detail, false))
    return true
  }

  /**
   * A goal a completion check owns completed or blocked while no reminder turn was held or running: after a restart,
   * the resumed run reached its round limit or its check passed before another round started. It is reported once,
   * labelled by the goal, as its held reminder turn would have been.
   */
  private goalStopped(sessionId: SessionId): void {
    if (this.reminders.has(sessionId) || this.tracked.has(sessionId)) return
    const goal = this.ownedGoal(sessionId)
    if (goal === undefined || (this.reported.has(sessionId) && this.reported.get(sessionId) === goal.view.createdAt)) return
    this.trackReminder(sessionId, () => goalLabel(goal.view.objective), '⏰')
    if (!this.reminders.has(sessionId)) return
    this.held.set(sessionId, { outcome: 'completed', detail: undefined })
    this.settle(sessionId)
  }

  /** The Session's goal when a completion check owns it; a goal that cannot be read counts as not owned. */
  private ownedGoal(sessionId: SessionId): NonNullable<ReturnType<HostServices['goal']>> | undefined {
    try {
      const goal = this.deps.host.goal(sessionId)
      return goal?.owned() === true ? goal : undefined
    } catch (error: unknown) {
      this.deps.logger.warn(`event-bus: could not read the goal of Session ${sessionId}: ${errorText(error)}`)
      return undefined
    }
  }

  /** Whether a completion check owns the Session's goal and that goal is still active. */
  private ownedGoalActive(sessionId: SessionId): boolean {
    return this.ownedGoal(sessionId)?.view.phase === 'active'
  }

  /** Whether the Session's goal will run another automatic round after this turn. */
  private goalGoesOn(sessionId: SessionId): boolean {
    try {
      const view = this.deps.host.goal(sessionId)?.view
      return view?.phase === 'active' && view.activation === 'armed'
    } catch (error: unknown) {
      this.deps.logger.warn(`event-bus: could not read the goal of Session ${sessionId}: ${errorText(error)}; its reminder turn is reported now`)
      return false
    }
  }

  /**
   * A goal round starts: a held reminder turn runs again. After a restart nothing is held, so a round of a goal a
   * completion check owns starts following the Session again, labelled by the goal, as a reminder turn would be.
   */
  private goalRound(sessionId: SessionId): void {
    if (this.held.delete(sessionId) || this.reminders.has(sessionId) || this.tracked.has(sessionId)) return
    const goal = this.ownedGoal(sessionId)
    if (goal === undefined) return
    this.trackReminder(sessionId, () => goalLabel(goal.view.objective), '⏰')
  }

  /**
   * Start following a reminder turn unless reports are off, the bus already follows the Session, or a relay channel
   * claimed it. `label` runs only for a followed turn.
   */
  private trackReminder(sessionId: string, label: () => string | Promise<string> | undefined, icon: string): void {
    if (!this.deps.reportScheduledTurns || this.tracked.has(sessionId) || this.reminders.has(sessionId)) return
    const owner = this.deps.host.relayOwner(sessionId)
    if (owner !== undefined) {
      this.deps.logger.info(`event-bus: Session ${sessionId} is relayed by ${owner}; its ${icon} turn is not reported`)
      return
    }
    this.reminders.set(sessionId, { label: label() ?? `Session ${sessionId}`, icon, text: undefined })
  }

  /**
   * The label of a reminder turn: the titles of its schedule tasks, read when the turn starts (a one-shot task may be
   * gone by its end). A task `ctx.schedule` cannot read, or a Host without it, leaves {@link reminderTitle}'s fallback.
   */
  private async reminderLabel(ids: readonly string[]): Promise<string> {
    const schedule = this.deps.host.schedule()
    const titles = await Promise.all(ids.map(async (id) => {
      if (schedule === undefined) return undefined
      try {
        const view = await schedule.view({ id: ScheduleId(id) })
        if ('code' in view) {
          this.deps.logger.info(`event-bus: schedule task ${id} is gone; its reminder report has no title`)
          return undefined
        }
        return view.title
      } catch (error: unknown) {
        this.deps.logger.warn(`event-bus: schedule task ${id} could not be read: ${errorText(error)}`)
        return undefined
      }
    }))
    return reminderTitle(titles)
  }
}
