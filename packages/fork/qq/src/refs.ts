/** The recorder's names for stored rows: message cursors, media references, and the protocol form of a stored message. */

import type { Message } from './protocol.ts'
import type { MediaRow, MessageRow } from './store.ts'

/**
 * The cursor of a stored row.
 * @param rowId - the message row id.
 * @returns the cursor string.
 */
export function cursorOf(rowId: number): string {
  return `c${rowId}`
}

/**
 * The stored row a cursor names.
 * @param cursor - a cursor from {@link cursorOf}.
 * @returns the row id, or undefined when the cursor is not one of ours.
 */
export function rowOf(cursor: string): number | undefined {
  const match = /^c(\d{1,15})$/.exec(cursor)
  return match === null ? undefined : Number(match[1])
}

/**
 * The short reference of a media row.
 * @param mediaId - the media row id.
 * @returns the reference string.
 */
export function mediaRef(mediaId: number): string {
  return `m${mediaId.toString(36)}`
}

/**
 * The media row a reference names.
 * @param ref - a reference from {@link mediaRef}.
 * @returns the media row id, or undefined when the reference is not one of ours.
 */
export function mediaIdOf(ref: string): number | undefined {
  const match = /^m([0-9a-z]{1,12})$/.exec(ref)
  /* v8 ignore next -- the pattern has one mandatory group, so a match always has match[1]; `?? ''` only satisfies the index type */
  const id = match === null ? Number.NaN : Number.parseInt(match[1] ?? '', 36)
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}

/** The protocol's name for a stored media kind; anything unforeseen is a file. */
function mediaKind(kind: string): 'image' | 'voice' | 'video' | 'file' {
  return kind === 'image' || kind === 'voice' || kind === 'video' ? kind : 'file'
}

/**
 * A stored message as the protocol shows it.
 * @param row - the stored message.
 * @param media - its media rows, in segment order.
 * @returns the protocol message; a media item is `saved` when its row has a local file.
 */
export function toMessage(row: MessageRow, media: readonly MediaRow[] = []): Message {
  return {
    cursor: cursorOf(row.id), groupId: row.groupId, messageId: row.messageId, at: row.at, userId: row.userId,
    nickname: row.nickname, card: row.card, role: row.role, text: row.text, replyTo: row.replyTo, kinds: row.kinds, recalled: row.recalled,
    media: media.map(item => ({ ref: mediaRef(item.id), kind: mediaKind(item.kind), saved: item.localPath !== null })),
  }
}
