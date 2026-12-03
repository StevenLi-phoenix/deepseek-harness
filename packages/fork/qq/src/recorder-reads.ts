/**
 * The recorder's reads for the server: groups, messages, search, members, saved images, and the digest state older versions kept
 * in `qq.db`. Every read answers only for the groups on the list.
 */

import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { Group, LegacyDigestState, MediaHeader, Member, Message, RecorderConfig } from './protocol.ts'
import { cursorOf, mediaIdOf, rowOf, toMessage } from './refs.ts'
import type { MessageRow, QqStore } from './store.ts'

/** A file the recorder cannot hand out; the server answers 404 `not-saved`. */
export class MediaNotSaved extends Error {}

const IMAGE_TYPES: Readonly<Record<string, MediaHeader['contentType']>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
}

/** What the reads need from the recorder. */
export interface ReadsEnv {
  readonly store: QqStore
  /** The directory holding `qq.db`, the saved media, and the state files. */
  readonly dataDir: string
  /** The groups on the list. */
  recordedIds(): ReadonlySet<string>
  /** The configuration in force. @throws when none has arrived. */
  settings(): RecorderConfig
  /** Messages seen from an unlisted group since the recorder started. */
  unlistedSeen(groupId: string): number
}

/** The recorder's reads. */
export class RecorderReads {
  /** @param env - the store, the group list, and the configuration. */
  constructor(private readonly env: ReadsEnv) {}

  /**
   * Every group the account is in.
   * @returns the groups, recorded ones first, then by unlisted traffic, message count, and name.
   */
  groups(): Group[] {
    const stats = new Map(this.env.store.stats().map(stat => [stat.groupId, stat]))
    const known = new Map(this.env.store.groups().map(group => [group.groupId, group]))
    for (const id of this.env.recordedIds()) if (!known.has(id)) known.set(id, { groupId: id, name: id, memberCount: null, updatedAt: 0 })
    return [...known.values()].map((group): Group => {
      const stat = stats.get(group.groupId)
      return {
        groupId: group.groupId, name: group.name, memberCount: group.memberCount, recorded: this.env.recordedIds().has(group.groupId),
        messages: stat?.messages ?? 0, firstAt: stat?.firstAt ?? null, lastAt: stat?.lastAt ?? null,
        unlistedSeen: this.env.unlistedSeen(group.groupId),
      }
    }).sort((a, b) => Number(b.recorded) - Number(a.recorded) || b.unlistedSeen - a.unlistedSeen
      || b.messages - a.messages || a.name.localeCompare(b.name))
  }

  /**
   * Recent messages of a recorded group.
   * @param groupId - the QQ group number.
   * @param options - `sinceMs` is the lower bound on the message time in epoch milliseconds, `limit` the maximum count, `userId` restricts
   *   to one sender.
   * @returns the messages, oldest first; empty for a group not on the list.
   */
  recent(groupId: string, options: { sinceMs: number; limit: number; userId?: string }): Message[] {
    if (!this.env.recordedIds().has(groupId)) return []
    const rows = this.env.store.recent(groupId,
      { sinceMs: options.sinceMs, limit: options.limit, ...options.userId === undefined ? {} : { userId: options.userId } })
    return this.withMedia(rows)
  }

  /** The protocol form of stored messages, with their media items (one query for all of them). */
  private withMedia(rows: readonly MessageRow[]): Message[] {
    const media = this.env.store.mediaForMessages(rows.map(row => row.id))
    return rows.map(row => toMessage(row, media.get(row.id)))
  }

  /**
   * A page of a recorded group's messages after a cursor.
   * @param groupId - the QQ group number.
   * @param after - the cursor of the last message already seen; undefined starts at the oldest.
   * @param limit - the maximum number of messages.
   * @returns the messages in log order, and the next cursor or null when the page is not full; empty for a group not on the list.
   * @throws {@link RangeError} when `after` is not a cursor of this recorder.
   */
  page(groupId: string, after: string | undefined, limit: number): { items: Message[]; nextCursor: string | null } {
    const row = after === undefined ? 0 : rowOf(after)
    if (row === undefined) throw new RangeError('after is not a cursor of this recorder')
    if (!this.env.recordedIds().has(groupId)) return { items: [], nextCursor: null }
    const items = this.withMedia(this.env.store.after(groupId, row, limit))
    return { items, nextCursor: items.length >= limit ? items.at(-1)?.cursor ?? null : null }
  }

  /**
   * Search the recorded groups' messages.
   * @param query - the text to find.
   * @param options - `groupId` limits to one group, `limit` caps the count.
   * @returns the matches, newest first; empty when `groupId` is not on the list.
   */
  search(query: string, options: { groupId?: string; limit: number }): Message[] {
    if (options.groupId !== undefined && !this.env.recordedIds().has(options.groupId)) return []
    return this.withMedia(this.env.store.search(query, options).filter(row => this.env.recordedIds().has(row.groupId)))
  }

  /**
   * The stored messages of a recorded group by their OneBot ids (recalled ones included, text emptied).
   * @param groupId - the QQ group number.
   * @param messageIds - OneBot message ids; only the first 200 are used.
   * @returns the messages found, in the order asked; empty for a group not on the list.
   */
  lookup(groupId: string, messageIds: readonly string[]): Message[] {
    if (!this.env.recordedIds().has(groupId)) return []
    const rows: MessageRow[] = []
    for (const id of messageIds.slice(0, 200)) {
      const row = this.env.store.byMessageId(groupId, id)
      if (row !== undefined) rows.push(row)
    }
    return this.withMedia(rows)
  }

  /**
   * The saved image behind a media reference, for `GET /v1/media/{ref}`. Nothing is fetched from QQ here: the file was downloaded when its
   * message arrived (never for a backfilled one), so serving it cannot start a download.
   * @param ref - a reference from a message's `media`.
   * @returns the file content and its header (content type, size, group).
   * @throws {@link MediaNotSaved} when the recorder does not hold that image (images are off, the download failed or was skipped, the file
   *   aged out, the message was recalled, or the group is no longer recorded).
   * @throws {@link RangeError} when the reference is not one of this recorder's.
   */
  async mediaFile(ref: string): Promise<{ bytes: Buffer; header: MediaHeader }> {
    const id = mediaIdOf(ref)
    if (id === undefined) throw new RangeError('not a media reference of this recorder')
    const config = this.env.settings()
    if (!config.media.images) throw new MediaNotSaved('images are not saved: media.images is off')
    const item = this.env.store.mediaById(id)
    if (item === undefined || item.kind !== 'image') throw new MediaNotSaved('there is no saved image with that reference')
    if (!this.env.recordedIds().has(item.groupId)) throw new MediaNotSaved('that group is no longer recorded')
    if (item.localPath === null) throw new MediaNotSaved(item.error ?? 'the image was not downloaded')
    const contentType = IMAGE_TYPES[extname(item.localPath).toLowerCase()]
    if (contentType === undefined) throw new MediaNotSaved('the saved file is not a picture a model can read')
    let bytes: Buffer
    try {
      bytes = await readFile(item.localPath)
    } catch {
      throw new MediaNotSaved('the saved file is gone')
    }
    if (bytes.length === 0 || bytes.length > config.media.maxImageBytes) throw new MediaNotSaved('the saved file is larger than media.maxImageBytes')
    return { bytes, header: { contentType, bytes: bytes.length, groupId: item.groupId } }
  }

  /**
   * The distinct member names a recorded group's messages show.
   * @param groupId - the QQ group number.
   * @returns the names; empty for a group not on the list.
   */
  members(groupId: string): Member[] {
    return this.env.recordedIds().has(groupId) ? this.env.store.members(groupId) : []
  }

  /**
   * The digest state the plugin kept in `qq.db` before it moved to DSH.
   * @returns the old digests, notes, Sessions, alias salt, and last outage notice time.
   */
  legacyState(): LegacyDigestState {
    let outageNoticeAt: number | null = null
    let saved: { lastNoticeAt?: unknown } | null = null
    try {
      saved = JSON.parse(readFileSync(join(this.env.dataDir, 'outage-notice.json'), 'utf8')) as { lastNoticeAt?: unknown } | null
    } catch (_error) {
      // No notice was ever recorded, or the file is unreadable: nothing to carry over.
    }
    if (typeof saved?.lastNoticeAt === 'number' && Number.isFinite(saved.lastNoticeAt)) outageNoticeAt = saved.lastNoticeAt
    return {
      digests: this.env.store.legacyDigests().map(row => ({
        groupId: row.groupId, fromCursor: cursorOf(row.fromRow), toCursor: cursorOf(row.toRow), messageCount: row.messageCount,
        text: row.text, model: row.model, usage: row.usage, rawPath: row.rawPath, createdAt: row.createdAt,
      })),
      notes: this.env.store.legacyNotes(),
      groupSessions: this.env.store.legacySessions(),
      aliasSalt: this.env.store.getMeta('alias-salt') ?? null,
      outageNoticeAt,
    }
  }
}
