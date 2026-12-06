/** Outbox digests: the texts that waited for a reply window, packed into one message. */
import { fitText, WECHAT_MAX_TEXT_BYTES } from './split.ts'

/** Separator between digest entries. */
const DIGEST_RULE = '────────'

/** One undelivered text. */
export interface QueuedText {
  text: string
  /** Unix epoch milliseconds. */
  queuedAt: number
}

/** One digest message and how many queued texts it carries. */
export interface Digest {
  text: string
  count: number
}

/**
 * Pack the oldest queued texts into one message within the limits. The first
 * text is always included, cut when it does not fit on its own.
 * @param queued - queued texts, oldest first; not empty.
 * @param maxChars - code points of the message.
 * @param timeZone - IANA zone for the queue timestamps.
 * @param maxBytes - UTF-8 bytes of the message.
 * @returns the message and the number of texts it carries.
 */
export function buildDigest(
  queued: readonly QueuedText[],
  maxChars: number,
  timeZone: string,
  maxBytes: number = WECHAT_MAX_TEXT_BYTES,
): Digest {
  const stamp = new Intl.DateTimeFormat('zh-CN', {
    timeZone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  const header = (count: number): string => count === queued.length
    ? `📬 未送达的 ${count} 条消息`
    : `📬 未送达的消息 ${count}/${queued.length}（其余稍后送达）`
  // The widest header any count can produce; reserved before packing entries.
  const reserve = Array.from(header(0)).length + 4
  const entries: string[] = []
  let chars = reserve
  let bytes = Buffer.byteLength(header(0), 'utf8') + 16
  for (const item of queued) {
    const entry = `${DIGEST_RULE} ${stamp.format(item.queuedAt)}\n${item.text}`
    const entryChars = Array.from(entry).length + 2
    const entryBytes = Buffer.byteLength(entry, 'utf8') + 2
    if (entries.length > 0 && (chars + entryChars > maxChars || bytes + entryBytes > maxBytes)) break
    entries.push(entries.length === 0 ? fitText(entry, maxChars - reserve - 2, maxBytes - bytes - 2) : entry)
    chars += entryChars
    bytes += entryBytes
  }
  return { text: [header(entries.length), ...entries].join('\n\n'), count: entries.length }
}
