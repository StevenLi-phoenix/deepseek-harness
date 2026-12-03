/**
 * The job-lead route: the persistent job-lead Session's answers go to the main agent, and a
 * context overflow replaces the Session with a fresh one, within a rolling reset limit. The relay
 * routes the Session's events; this class owns the route state and the recovery.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-schedule'
import { errorText } from '@deepseek-ai/dsh-service-kit'
import { SessionId, type Session } from '@deepseek-ai/dsh-session'
import { untrustedRequestId } from '@deepseek-ai/dsh-turn-taint/origin'
import type {} from '@deepseek-ai/dsh-working-directory'
import { WorkspaceActiveSessionError } from '@deepseek-ai/dsh-workspace'
import { jobLeadStateFile, readJobLeadState, writeJobLeadState, type JobLeadState } from './job-lead-state.ts'
import { truncateForwardedText } from './rules.ts'

/** Channel name and agent preset of the job-lead route. */
export const JOB_LEAD = 'job-lead'

const RESET_COOLDOWN_MS = 30 * 60_000
const RESET_WINDOW_MS = 24 * 60 * 60_000
const RESET_LIMIT = 3
const BOOT_PROMPT = 'Read the batch runbook via job_repo and recover durable state from the job repo, tracker, and issues. Continue the job pipeline.'

/**
 * The state and recovery of the job-lead route. Without a configured Session ID the route is
 * disabled: `sessionId` is undefined and `recover` does nothing.
 */
export class JobLeadRoute {
  private state: JobLeadState | undefined
  private readonly file: string | undefined
  private recovering = false
  private lastFailedResetAt = Number.NEGATIVE_INFINITY

  /**
   * @param ctx - the context whose controllers, workspace, and notifier the recovery uses.
   * @param seedId - the profile's job-lead Session ID; blank or omitted disables the route.
   * @param maxForwardBytes - UTF-8 byte cap for text forwarded to the main agent.
   * @param track - runs the recovery as background work that teardown waits for.
   */
  constructor(
    private readonly ctx: Context,
    seedId: string | undefined,
    private readonly maxForwardBytes: number,
    private readonly track: (work: Promise<void>) => void,
  ) {
    const id = seedId?.trim()
    if (id !== undefined && id !== '') {
      this.file = jobLeadStateFile()
      this.state = readJobLeadState(this.file, SessionId(id))
    }
  }

  /** The sole target of the job-lead route, updated when a replacement is committed. */
  get sessionId(): SessionId | undefined { return this.state?.jobLeadSessionId }

  /** Whether a route is configured. */
  get enabled(): boolean { return this.file !== undefined }

  /**
   * Whether a Session is a retired job-lead target.
   * @param sessionId - Session to check.
   * @returns true when a reset replaced it.
   */
  wasReplaced(sessionId: string): boolean {
    return this.state?.resets.some(reset => reset.oldSessionId === sessionId) === true
  }

  /**
   * Hand a text to the main agent.
   * @param text - what the main agent reads; the caller bounds its size.
   * @throws when no main-agent notifier is mounted or it refuses the text.
   */
  async tellMainAgent(text: string): Promise<void> {
    const notifier = this.ctx.get('ownerNotifier')
    if (notifier?.tellMainAgent === undefined) throw new Error('no main-agent notifier is mounted')
    await notifier.tellMainAgent({ text, from: JOB_LEAD, origin: 'job' })
  }

  /**
   * Replace the job-lead Session after a context overflow, unless one is running, a reset is too
   * recent, or the reset limit was reached and reported. The work runs in the background.
   * @param session - the overflowed Session.
   * @param code - the error code that ended its turn.
   */
  recover(session: Session, code: string): void {
    const state = this.state
    const file = this.file
    if (state === undefined || file === undefined || this.recovering) return
    const now = Date.now()
    const resets = state.resets.filter(reset => now - reset.at < RESET_WINDOW_MS)
    if (resets.length >= RESET_LIMIT && state.limitReported === true) return
    if (resets.length < RESET_LIMIT && (now - this.lastFailedResetAt < RESET_COOLDOWN_MS
      || resets.some(reset => now - reset.at < RESET_COOLDOWN_MS))) return

    this.recovering = true
    const work = this.replace(session, code, file, state, resets).catch(async (error: unknown) => {
      this.lastFailedResetAt = Date.now()
      this.ctx.logger.warn(`owner-relay: job-lead recovery of Session ${session.id} failed: ${errorText(error)}`)
      await this.notice(session.id, 'job-lead 上下文溢出，自动换新会话失败；请查看中继日志。')
    }).finally(() => { this.recovering = false })
    this.track(work)
  }

  private async replace(
    session: Session, code: string, file: string, state: JobLeadState,
    resets: JobLeadState['resets'],
  ): Promise<void> {
    if (resets.length >= RESET_LIMIT) {
      const stopped = { ...state, resets, limitReported: true } as const
      await writeJobLeadState(file, stopped)
      this.state = stopped
      await this.notice(session.id, 'job-lead 再次上下文溢出，过去 24 小时内已重置 3 次，已暂停自动重置，请排查原因。')
      return
    }

    const controller = this.ctx.get('sessionController')
    const workspace = this.ctx.get('workspaceRegistry')
    const agent = this.ctx.get('agents')?.get(session.id)
    const cwd = this.ctx.get('workingDirectory')?.get(session) ?? session.header.cwd
    if (controller === undefined || workspace === undefined || agent === undefined || cwd === undefined) {
      throw new Error('job-lead recovery requires a live Agent, its directory, and the Session and workspace controllers')
    }
    await agent.whenIdle()
    // Commit the fresh target before retiring the old one. A restart cannot pick an already archived profile seed.
    const { sessionId } = await controller.create({ cwd, agentPreset: JOB_LEAD })
    const replacement: JobLeadState = {
      ...state, jobLeadSessionId: sessionId,
      resets: [...resets, { at: Date.now(), oldSessionId: session.id, reason: code }],
    }
    delete replacement.limitReported
    await writeJobLeadState(file, replacement)
    this.state = replacement

    let scheduleIds: string[] = []
    let retirementFailed = false
    try {
      await workspace.archiveSession(session.id)
    } catch (error: unknown) {
      if (error instanceof WorkspaceActiveSessionError) {
        scheduleIds = error.activity.filter(activity => activity.kind === 'schedule').flatMap(activity => (activity.items ?? []).map(item => item.id))
      } else {
        retirementFailed = true
        this.ctx.logger.warn(`owner-relay: cannot archive Session ${session.id}: ${errorText(error)}`)
      }
    }
    try {
      await agent.ctx.fiber.dispose()
    } catch (error: unknown) {
      retirementFailed = true
      this.ctx.logger.warn(`owner-relay: cannot close Agent ${session.id}: ${errorText(error)}`)
    }
    let followup = retirementFailed ? '；旧会话归档或关闭失败，请查看中继日志' : ''
    if (scheduleIds.length > 0) {
      followup += `；旧会话仍绑定日程：${truncateForwardedText(scheduleIds.join('、'), this.maxForwardBytes)}`
      const attached = new Set([...state.poisonedSessionStillscheduled ?? [], ...scheduleIds])
      const scheduled = { ...replacement, poisonedSessionStillscheduled: [...attached] }
      try {
        await writeJobLeadState(file, scheduled)
        this.state = scheduled
      } catch (error: unknown) {
        this.ctx.logger.warn(`owner-relay: could not record schedules still on Session ${session.id}: ${errorText(error)}`)
      }
    }
    try {
      await controller.prompt({
        requestId: untrustedRequestId('job-lead-reset') as SessionRequestId,
        sessionId, mode: 'queue', content: [{ type: 'text', text: BOOT_PROMPT }],
      }, new AbortController().signal)
    } catch (error: unknown) {
      followup += '；启动指令未入队，请查看中继日志'
      this.ctx.logger.warn(`owner-relay: cannot boot replacement Session ${sessionId}: ${errorText(error)}`)
    }
    await this.notice(sessionId, `job-lead 上下文溢出，已换新会话（第 ${replacement.resets.length} 次/24h）${followup}`)
  }

  private async notice(sessionId: SessionId, text: string): Promise<void> {
    try {
      await this.tellMainAgent(text)
    } catch (error: unknown) {
      this.ctx.logger.warn(`owner-relay: job-lead recovery notice for Session ${sessionId} failed: ${errorText(error)}`)
    }
  }
}
