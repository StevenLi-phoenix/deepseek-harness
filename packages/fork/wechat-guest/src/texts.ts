/** Fixed texts of the guest channel: what the bound user reads, and the notes the guest chat Session's model reads. */

/** Name of the channel through which `ctx.ownerRelay` relays the guest chat Sessions' answers. */
export const WECHAT_GUEST_RELAY_CHANNEL = 'wechat-guest'

/** Exact text that starts a fresh chat Session. */
export const NEW_CHAT_COMMAND = '/new'
/** Exact text that lists the commands. */
export const HELP_COMMAND = '/help'

/** Reply to `/new`. */
export const NEW_CHAT_REPLY = '好的，已开始新对话，之前聊的内容不再带上。'
/** Answer to `/help`. */
export const HELP_REPLY = [
  '直接发消息就行：文字、语音、图片都可以。',
  '',
  '/new   开始新对话（之前聊的内容不再带上）',
  '/help  显示这份说明',
].join('\n')
/** Sent when the message could not be handed to the assistant. */
export const FORWARD_FAILED_REPLY = '⚠️ 消息没能送到助手那里，请过一会儿再发一次。'
/** Replaces owner-relay's warning under the answer of a turn that did not complete; the reason goes to the log only. */
export const UNFINISHED_REPLY = '⚠️ 助手这次没能回答完，请再发一次试试。'
/** Sent when the channel stops while a chat turn runs, so the question does not vanish silently. */
export const RESTART_CUT_REPLY = '⚠️ 助手刚才重启了，上一条消息没来得及回完。过半分钟再发一次就好。'

/**
 * The model-facing note on the attachments of one message, appended after its text.
 * @param counts - pictures attached as image parts, pictures the model could not get, and files or videos.
 * @returns the note, or an empty string when there is nothing to say.
 */
export function attachmentNote(counts: { readonly attached: number; readonly unseen: number; readonly other: number }): string {
  const lines: string[] = []
  if (counts.attached > 0) lines.push(`[The ${counts.attached === 1 ? 'picture' : `${counts.attached} pictures`} marked [图片] ${counts.attached === 1 ? 'is' : 'are'} attached.]`)
  if (counts.unseen > 0) lines.push(`[${counts.unseen === 1 ? 'A picture' : `${counts.unseen} pictures`} marked [图片] could not be shown to you; say you cannot see ${counts.unseen === 1 ? 'it' : 'them'} and ask what ${counts.unseen === 1 ? 'it shows' : 'they show'}.]`)
  if (counts.other > 0) lines.push('[You cannot open files or videos ([文件], [视频]); ask what is in them if it matters.]')
  return lines.join('\n')
}
