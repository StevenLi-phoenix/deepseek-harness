/**
 * The building blocks of an iLink channel over one bot account, as the `./ilink` library subpath. The owner channel
 * composes them in `src/index.ts`; `@deepseek-ai/dsh-wechat-guest` composes them over its own bot account, storage
 * domain (`wechatTables()`), and Settings route, each given its own log label.
 */

export { accountTyping, type AccountTypingDeps } from './account-typing.ts'
export { IlinkClient, MESSAGE_TYPE_USER, type WeixinMessage } from './api.ts'
export { ChatRecords, type ChatRecordsDeps } from './chat-records.ts'
export { inboundText } from './inbound-text.ts'
export { AccountLink, type AccountLinkDeps } from './link.ts'
export type { WechatAccount } from './login.ts'
export { downloadMedia, mediaSpec } from './media.ts'
export { Outbox, type DeliverReport, type OutboxDeps } from './outbox.ts'
export { LongPoll, type LongPollDeps } from './poll.ts'
export { WechatSettings, type SettingsChannel, type WechatSettingsOptions } from './settings.ts'
export { channelStatus, type ChannelStatusParts } from './status.ts'
export { wechatTables, type WechatTables } from './storage.ts'
export { ChatTurns } from './turns.ts'
export { TypingIndicator, type TypingIo } from './typing.ts'
export { ReplyWindow, windowKey, type ReplyWindowDeps } from './window.ts'
