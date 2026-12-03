/**
 * What the recorder does with a group message the protocol end delivers: record it when its group is listed, count and
 * name the traffic of unlisted groups (counts only, nothing kept), drop what a recall retracts, and report the counters.
 */

import { removeMedia } from './media.ts'
import type { OneBotEvent } from './onebot.ts'
import type { Group } from './protocol.ts'
import type { RecorderEvents } from './recorder-events.ts'
import type { RecorderLogger } from './recorder-env.ts'
import type { MediaDownloads, MediaJob } from './recorder-media.ts'
import type { QqStore } from './store.ts'
import { displayName, parseMessage } from './text.ts'

/** What the ingest needs from the recorder. */
export interface IngestEnv {
  readonly logger: RecorderLogger
  readonly store: QqStore
  readonly events: RecorderEvents
  readonly downloads: MediaDownloads
  /** When the recorder started, in epoch milliseconds. */
  readonly startedAt: number
  now(): number
  /** The groups on the list. */
  recordedIds(): ReadonlySet<string>
  /** The account's own QQ number; empty until the connection reported it. */
  selfId(): string
  /** Every group the account is in, as the group list shows it. */
  groups(): Group[]
}

/** The recording of group messages and its counters. */
export class Ingest {
  /** Counts since the last report; the status shows a copy. */
  readonly counters = { messages: 0, media: 0, voices: 0, dropped: 0, private: 0 }
  private readonly seenUnlisted = new Set<string>()
  private readonly unlistedCounts = new Map<string, number>()

  /** @param env - the store, the group list, the downloads, and the event stream. */
  constructor(private readonly env: IngestEnv) {}

  /**
   * Messages seen from a group that is not on the list since the recorder started.
   * @param groupId - the QQ group number.
   * @returns the count; 0 for a group never seen.
   */
  unlistedSeen(groupId: string): number {
    return this.unlistedCounts.get(groupId) ?? 0
  }

  /** Count a private message; nothing of it is kept. */
  countPrivate(): void {
    this.counters.private += 1
  }

  /**
   * Allow a group that was just added to the list to be named again if it falls off it later.
   * @param groupId - the QQ group number.
   */
  listed(groupId: string): void {
    this.seenUnlisted.delete(groupId)
  }

  /**
   * Drop a recalled message's text and files, when its group is listed.
   * @param groupId - the QQ group number.
   * @param messageId - the OneBot message id.
   */
  async recall(groupId: string, messageId: string): Promise<void> {
    if (!this.env.recordedIds().has(groupId)) return
    const paths = this.env.store.recall(groupId, messageId)
    if (paths === undefined) return
    for (const path of paths) await removeMedia(path)
    this.env.logger.info(`qq-recorder: a message of group ${groupId} was recalled; its text and ${paths.length} file(s) were dropped`)
  }

  /**
   * Record a group message when its group is listed.
   * @param event - the OneBot message event.
   * @param backfilled - whether it came from a history read; its files are not fetched.
   * @returns whether a new row was stored.
   */
  record(event: OneBotEvent, backfilled: boolean): boolean {
    const groupId = String(event.group_id ?? '')
    const userId = String(event.user_id ?? event.sender?.user_id ?? '')
    if (groupId === '' || userId === '' || event.message_id === undefined) return false
    if (userId === this.env.selfId() && this.env.selfId() !== '') return false
    if (!this.env.recordedIds().has(groupId)) {
      this.counters.dropped += 1
      this.unlistedCounts.set(groupId, (this.unlistedCounts.get(groupId) ?? 0) + 1)
      if (!this.seenUnlisted.has(groupId)) {
        this.seenUnlisted.add(groupId)
        this.env.logger.info(`qq-recorder: not recording group ${groupId}${this.env.store.groupName(groupId) === undefined ? '' : ` (${this.env.store.groupName(groupId)})`}: it is not in groups`)
      }
      return false
    }
    const parsed = parseMessage(event.message)
    const sender = event.sender ?? {}
    const at = typeof event.time === 'number' ? event.time * 1000 : this.env.now()
    const row = this.env.store.insertMessage({
      groupId, messageId: String(event.message_id), seq: event.message_seq === undefined ? undefined : String(event.message_seq), at,
      userId, nickname: sender.nickname ?? '', card: sender.card ?? '', role: sender.role ?? '', text: parsed.text, replyTo: parsed.replyTo,
      kinds: parsed.kinds, raw: JSON.stringify(event.message ?? []), backfilled,
    }, parsed.media, this.env.now())
    if (row === undefined) return false
    this.counters.messages += 1
    this.env.logger.debug(`qq-recorder: recorded message ${event.message_id} of group ${groupId} from ${displayName(sender, userId)} (${Array.from(parsed.text).length} chars, ${parsed.media.length} media)`)
    for (const media of this.env.store.mediaOf(row)) {
      const item: MediaJob = {
        rowId: row, groupId, at, mediaId: media.id, kind: media.kind,
        url: media.url ?? undefined, file: media.file ?? undefined, name: media.name ?? undefined,
      }
      // A backfilled message is old: its files are not fetched (that is more traffic to the CDN and the account), only noted.
      if (backfilled) this.env.store.setMediaError(media.id, 'not fetched for a backfilled message')
      else this.env.downloads.enqueue(item)
    }
    if (!backfilled) this.env.events.noteMessage(groupId, row)
    return true
  }

  /** Log the counters since the last report (and the busiest unlisted groups), then reset them. */
  logStats(): void {
    const c = this.counters
    if (this.unlistedCounts.size > 0 && c.dropped > 0) {
      const top = this.env.groups().filter(group => !group.recorded).slice(0, 30).map(group => `${group.groupId} ${group.name} ${group.unlistedSeen}`).join(' | ')
      this.env.logger.info(`qq-recorder: messages seen per unlisted group since ${new Date(this.env.startedAt).toISOString()} (counts only, nothing kept): ${top}`)
    }
    if (c.messages + c.dropped + c.private + c.media + c.voices === 0) return
    this.env.logger.info(`qq-recorder: since the last report: ${c.messages} message(s) recorded, ${c.media} image(s) and ${c.voices} voice(s) saved, ${c.dropped} from unlisted groups dropped, ${c.private} private message(s) ignored; downloads hold ${this.env.store.mediaBytes()} bytes`)
    this.counters.messages = this.counters.media = this.counters.voices = this.counters.dropped = this.counters.private = 0
  }
}
