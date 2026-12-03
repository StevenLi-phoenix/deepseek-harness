/** Inbound text: what an owner message says, with its quote and the placeholders of media. */
import { ItemType, type WeixinItem, type WeixinMessage } from './api.ts'
import { fitText } from './split.ts'

/** Characters of a quoted message kept in front of the owner's text. */
const MAX_QUOTE_CHARS = 200

/** Stands in for a quoted message whose text neither the server nor the channel's records hold. */
const QUOTE_UNAVAILABLE = '（一条较早的消息，内容取不到）'
/** iLink ids carry their creation time in milliseconds above the low 22 bits. */
const ID_TIME_SHIFT = 22n
/** Decoded id times before this are not times. */
const MIN_ID_TIME = Date.UTC(2020, 0, 1)

/**
 * When a quoted message was sent: its create or update time, or the time in its id.
 * Follows xmanrui/dsh-im (MIT), `weixin-api.mjs` `weixinMessageTimestampMs`.
 * @param item - the quoted item.
 * @param now - clock, to reject ids that decode to the future.
 * @returns Unix epoch milliseconds, or undefined when the item carries no usable time.
 */
export function quotedAt(item: WeixinItem, now: number = Date.now()): number | undefined {
  for (const value of [item.create_time_ms, item.update_time_ms]) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > MIN_ID_TIME) return value
  }
  const id = item.msg_id
  let ms: number
  if (typeof id === 'string') ms = /^\d{16,20}$/.test(id) ? Number(BigInt(id) >> ID_TIME_SHIFT) : Number.NaN
  else if (typeof id === 'number' && Number.isFinite(id) && id > 0) ms = Math.floor(id / 2 ** 22)
  else return undefined
  return Number.isSafeInteger(ms) && ms >= MIN_ID_TIME && ms <= now + 86_400_000 ? ms : undefined
}

/** Text or placeholder of one item; empty for items that carry nothing usable. */
function itemText(item: WeixinItem): string {
  switch (item.type) {
    case ItemType.TEXT:
      return item.text_item?.text ?? ''
    case ItemType.VOICE: {
      const said = item.voice_item?.text?.trim()
      return said ? `[语音] ${said}` : '[语音]'
    }
    case ItemType.IMAGE:
      return '[图片]'
    case ItemType.FILE: {
      const name = item.file_item?.file_name?.trim()
      return name ? `[文件 ${name}]` : '[文件]'
    }
    case ItemType.VIDEO:
      return '[视频]'
    default:
      return ''
  }
}

/**
 * Prompt text of one inbound message: a short quote prefix, the text items,
 * speech-to-text of voice items, and placeholders for media.
 * @param message - inbound message.
 * @param recall - returns the bot-sent text for a quoted message's send time (ms), or undefined; used when the quote has no text.
 * @returns the text, or an empty string when nothing usable was sent.
 */
export function inboundText(message: WeixinMessage, recall?: (sentAt: number) => string | undefined): string {
  const lines: string[] = []
  for (const item of message.item_list ?? []) {
    const quote = item.ref_msg
    if (quote !== null && quote !== undefined) {
      let quoted = (quote.message_item ? itemText(quote.message_item) : '') || (quote.title ?? '')
      // A quoted bot message arrives as times only: look up what was sent then.
      if (quoted.trim() === '' && quote.message_item && recall !== undefined) {
        const at = quotedAt(quote.message_item)
        quoted = (at === undefined ? undefined : recall(at)) ?? QUOTE_UNAVAILABLE
      }
      const flat = quoted.replace(/\s+/g, ' ').trim()
      if (flat !== '') lines.push(`[引用] ${fitText(flat, MAX_QUOTE_CHARS)}`)
    }
    const text = itemText(item)
    if (text !== '') lines.push(text)
  }
  return lines.join('\n').trim()
}
