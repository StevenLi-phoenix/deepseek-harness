/**
 * The recorder's backfill: catching up on what was missed while the connection was down, gently. Not after a connection that
 * follows the previous drop closely, at most `maxGroups` groups per connection, one small page per group, and a pause (with
 * jitter) between two groups.
 */

import type { ConnectionState } from './connection-state.ts'
import type { OneBotClient, OneBotEvent } from './onebot.ts'
import type { RecorderConfig } from './protocol.ts'
import { errorText, type RecorderLogger } from './recorder-env.ts'

const NO_HISTORY = /消息undefined不存在/

/** What the backfill needs from the recorder. */
export interface BackfillEnv {
  readonly logger: RecorderLogger
  readonly state: ConnectionState
  now(): number
  /** The backfill settings in force. @throws when no configuration has arrived. */
  settings(): RecorderConfig['backfill']
  /** The groups on the list. */
  recordedIds(): ReadonlySet<string>
  /** When the previous connection dropped; undefined before the first drop. */
  lastDisconnectAt(): number | undefined
  /** The current protocol connection. */
  client(): OneBotClient | undefined
  stopping(): boolean
  /** Wait that ends early only when the recorder stops. */
  delay(ms: number): Promise<void>
  hasMessage(groupId: string, messageId: string): boolean
  /** Record a group message; true when a new row was stored. */
  record(event: OneBotEvent, backfilled: boolean): boolean
}

/** The backfill queue. */
export class Backfiller {
  private cursor = 0
  private tail: Promise<void> = Promise.resolve()
  private lastEnd = 0

  /** @param env - the settings, the connection, the stored messages, and the recorder's clock. */
  constructor(private readonly env: BackfillEnv) {}

  /**
   * Backfill after a connection opens, unless the previous connection dropped, or the last backfill ran, too recently.
   * @param client - the connection that just opened.
   */
  async onOpen(client: OneBotClient): Promise<void> {
    const { skipWithinMs, maxGroups, minIntervalMs } = this.env.settings()
    const lastDrop = this.env.lastDisconnectAt()
    if (skipWithinMs > 0 && lastDrop !== undefined && this.env.now() - lastDrop < skipWithinMs) {
      this.env.logger.info(`qq-recorder: the previous connection dropped ${Math.round((this.env.now() - lastDrop) / 60_000)} min ago; not backfilling this time`)
      return
    }
    const lastBackfill = this.env.state.get('lastBackfillAt')
    if (minIntervalMs > 0 && lastBackfill !== undefined && this.env.now() - lastBackfill < minIntervalMs) {
      this.env.logger.info(`qq-recorder: the last backfill was ${Math.round((this.env.now() - lastBackfill) / 60_000)} min ago; not backfilling this time`)
      return
    }
    const ids = [...this.env.recordedIds()]
    if (ids.length === 0) return
    this.env.state.set('lastBackfillAt', this.env.now())
    const start = this.cursor % ids.length
    const turn = [...ids.slice(start), ...ids.slice(0, start)].slice(0, maxGroups)
    this.cursor = (start + turn.length) % ids.length
    if (turn.length < ids.length) this.env.logger.info(`qq-recorder: backfilling ${turn.length} of ${ids.length} group(s) now; the others follow on later connections`)
    await this.queue(turn, client)
  }

  /**
   * Backfill groups one at a time, behind any backfill already running, with a pause (and jitter) between two groups.
   * @param ids - the groups to catch up on.
   * @param client - the connection to read through; the work ends when it is no longer the current one.
   * @returns when the queue has gone through these groups.
   */
  queue(ids: readonly string[], client: OneBotClient): Promise<void> {
    const run = async (): Promise<void> => {
      for (const groupId of ids) {
        if (this.superseded(client)) return
        const wait = this.lastEnd + this.gap() - Date.now()
        if (this.lastEnd > 0 && wait > 0) await this.env.delay(wait)
        if (this.superseded(client)) return
        await this.backfill(groupId).catch((error: unknown) => {
          this.env.logger.info(`qq-recorder: backfill of group ${groupId} failed: ${errorText(error)}`)
        })
        this.lastEnd = Date.now()
      }
    }
    this.tail = this.tail.then(run, run)
    return this.tail
  }

  private superseded(client: OneBotClient): boolean {
    return this.env.stopping() || this.env.client() !== client
  }

  private gap(): number {
    const gap = this.env.settings().gapMs
    return gap + Math.random() * gap / 2
  }

  /** Fetch a group's history backwards until it meets a message already stored, or the cap. */
  private async backfill(groupId: string): Promise<void> {
    const client = this.env.client()
    /* v8 ignore next -- the caller has just checked `superseded(client)` and nothing awaits in between, so the client is still current */
    if (client === undefined) return
    let seq: string | undefined
    let fetched = 0
    let added = 0
    while (fetched < this.env.settings().maxMessages && this.env.client() === client) {
      let data: { messages?: OneBotEvent[] }
      try {
        data = await client.call<{ messages?: OneBotEvent[] }>('get_group_msg_history', { group_id: Number(groupId), count: Math.min(50, this.env.settings().maxMessages - fetched), ...seq === undefined ? {} : { message_seq: Number(seq) } })
      } catch (error: unknown) {
        if (seq !== undefined || !NO_HISTORY.test(errorText(error))) throw error
        this.env.logger.info(`qq-recorder: group ${groupId} has no history to backfill`)
        return
      }
      const messages = data.messages ?? []
      if (messages.length === 0) break
      let known = false
      for (const message of [...messages].reverse()) {
        fetched += 1
        if (this.env.hasMessage(groupId, String(message.message_id))) known = true
        else if (this.env.record({ ...message, post_type: 'message', message_type: 'group', group_id: groupId }, true)) added += 1
      }
      const oldest = messages[0]?.message_seq === undefined ? undefined : String(messages[0].message_seq)
      if (known || oldest === undefined || oldest === seq) break
      seq = oldest
    }
    if (added > 0) this.env.logger.info(`qq-recorder: backfilled ${added} message(s) of group ${groupId}`)
  }
}
