---
description: "Family WeChat channel for the event service: one family member binds a bot with their own WeChat, their messages reach one chat Session in a preset of its own, marked as not the owner's, and its answers go back through owner-relay's wechat-guest channel."
kind: "package-reference"
---

# @deepseek-ai/dsh-wechat-guest

English | [中文](README.zh.md)

## Summary

Give one family member their own assistant on WeChat. They scan a QR code with their own WeChat (the owner opens it in Settings → 家人微信 and can send them a screenshot or the link); every message they then send that bot reaches one chat Session, whose answer comes back on WeChat. The Session's own preset can chat, search the web, and read web pages, and reaches nothing of the owner's: no shell, files, owner memory, mail, reminders, or notes to the owner. Only the WeChat user who scanned the code is answered.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the channel in a Web profile next to [`@deepseek-ai/dsh-owner-relay`](../owner-relay/README.md), whose `wechat-guest` channel it registers; without the relay it takes messages but sends no answers. It needs the Session Controller, permission presets, Session titles, and the storage domain facility. The event profile mounts it through the [`wechat-guest` bundle](../../../fork/bundles/wechat-guest/README.md), which also defines the `wechat-guest` preset.

### When to choose it

Choose it when someone who is not the owner, usually a parent, should talk to an assistant from their own WeChat without reaching anything of the owner's. Avoid it for the owner's own chat (that is [`@deepseek-ai/dsh-wechat`](../wechat/README.md)) and for several people: it binds one WeChat account at a time.

### Minimal configuration

Bind a bot in **Settings → 家人微信** in the Web UI: choose "扫码绑定" and have the family member scan the code with WeChat on their own phone. If they are not with you, send them a screenshot of the code or the link under it to open in WeChat. A code ends about two minutes after it appears, even once scanned, so send a fresh one ("换一张新码" gives one) and have them confirm right after scanning; when a scanned code expired first, nothing is bound although WeChat already shows them the ClawBot chat, and the page says so; when WeChat shows them a number, ask them for it and type it into the field the page offers. The page writes `<DSH_HOME>/wechat-guest/account.json` (mode 600), the running channel reads it at once, and the page then shows the binding with its ids masked, the long-poll's health, when they and the assistant last wrote, the reply window, and the outbox. "解绑" moves the file to `account.json.bak.<timestamp>` beside it and the channel goes idle.

```yaml
- insert:
    - id: wechat-guest
      name: '@deepseek-ai/dsh-wechat-guest'
```

| Field | Default | Meaning |
|---|---|---|
| `accountFile` | `<DSH_HOME>/wechat-guest/account.json` | Account the Settings page's login writes |
| `chat.workspacePath` | `/Users/dsh-runtime/wechat-guest` | Absolute directory of the chat Sessions; created before every forwarded message, and nothing is written to it |
| `chat.agentPreset` | `wechat-guest` | Agent preset of a new chat Session |
| `chat.permissionPreset` | `danger-full-access` | Permission preset of a new chat Session; nobody is there to approve a tool call, and the preset's only tools are web search and fetch |
| `chat.title` | `家人微信` | Title of a new chat Session |
| `chat.timeZone` | `Asia/Shanghai` | The family member's time zone, sent with every prompt and used on the Settings page and in digests |
| `maxMessageChars` | `2000` | Characters per WeChat message; longer answers are split |
| `maxReplyParts` | `3` | Messages one answer may become; the last part is cut beyond that |
| `repliesPerToken` | `10` | Messages the bot may send per message of theirs |
| `contextTtlMs` | `84600000` | How long one of their messages keeps the reply window open (23.5 h) |
| `outboxLimit` | `30` | Undelivered answers kept; the oldest are dropped first |
| `accountPollMs` | `30000` | Account file re-check period while no usable account exists |
| `longPollTimeoutMs` | `35000` | Long-poll deadline until the server suggests another |
| `requestTimeoutMs` | `15000` | Deadline of one send |
| `cdnBaseUrl` | `https://novac2c.cdn.weixin.qq.com/c2c` | WeChat CDN for pictures; a server-provided `full_url` on another origin is refused |
| `maxMediaBytes` | `20971520` | Largest picture downloaded (20 MiB, the largest image part a prompt takes) |
| `mediaTimeoutMs` | `60000` | Deadline of one picture download |

In the chat, `/new` starts a fresh chat Session (a turn the earlier one is still running is still answered) and `/help` lists the commands; commands never reach the assistant. While the assistant works, the chat shows WeChat's typing line. Text, voice transcripts, and quotes reach the assistant; pictures reach it as image parts when its model takes images, and otherwise with a note that they could not be shown. Files and videos are not downloaded: the assistant reads that one came and that it cannot open it. An answer of a turn that did not complete ends with `⚠️ 助手这次没能回答完，请再发一次试试。` instead of owner-relay's outcome and failure reason, which go to the log. A restart that cuts off a running turn says so in the chat.

The Settings route `/api/wechat-guest` (registered whenever the Host has the connection service, so under its sign-in) answers and accepts the same wire types as the owner's `/api/wechat` ([`@deepseek-ai/dsh-wechat/view`](../wechat/README.md)): nothing that holds a bot token or a message text. The page is the `wechat-guest` section (家人微信, order 54) of [`@deepseek-ai/dsh-wechat-settings`](../wechat-settings/README.md), which reads the route's name from this package's `./view` subpath.

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-wechat-guest) is the exhaustive source for every accepted field.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The channel is built from the iLink building blocks of `@deepseek-ai/dsh-wechat/ilink`, each given the log label `wechat-guest` and this channel's own account file, storage, and route: `AccountLink` (the account file and its stale token), `LongPoll` (the `ilink/bot/getupdates` loop and its cursor), `ReplyWindow` (sending with the `context_token` of their latest message, counted against the window), `Outbox` (splitting, sending or queueing, and the digest that releases the queue when they next write), `TypingIndicator` and `ChatTurns` (the typing line), and `WechatSettings` (the QR login, binding view, and unbind). Its storage domain `wechat_guest` has the same tables as the owner channel's `wechat` domain (`wechatTables()`), apart from it. Nothing is held for quiet hours: those are the owner's.

Each message the long-poll returns is accepted only from the account's bound user (`ownerUserId`, the WeChat user who scanned). It opens a reply window, flushes the outbox, and is then a command or a prompt: the chat Session is the stored one while `resolveAgent()` succeeds, otherwise a new one created with `openPresetSession()` and claimed with `ctx.ownerRelay` as channel `wechat-guest` before its first prompt; every remembered Session (at most 50) is claimed again when the channel registers. The prompt goes in `steer` mode with the request id `untrustedRequestId('wechat-guest')`, so [`turn-taint`](../turn-taint/README.md) and [`time-gap`](../time-gap/README.md) read the turn as not the owner's. Pictures are downloaded from the WeChat CDN and decrypted in memory and never written to disk; a Session that refuses image parts (`session/attachment-invalid`) gets the text again with a note instead.

The relay channel has no `fallbackLabel`, so an answer that cannot go out waits in the outbox and never becomes a note in the owner's chat. An answer of a Session the channel does not remember stays in that Session (`kept`). So does an answer of a Session created for a user other than the bound one: the outbox is not keyed by user and sends to whoever is bound when it flushes. When the bound user's id differs from the one the stored Sessions were created for (an unbind followed by another person's scan), the channel forgets the previous user's Sessions (releasing their relay claims), reply windows, activity, quote cache, and every queued text before sending anything, at the new user's first message or the first answer to arrive, whichever comes first; a user who scans again with the same WeChat user id keeps all of it, and an answer that arrives while nobody is bound waits in the outbox for that. Answers do not pass `ctx.contentGuard`, as the `qqbot` channel's private replies do not: the reader is the family member who bound the bot, not a stranger, and the preset reaches no owner data for a guard to keep back. When `ctx.eventBus` is mounted, the current chat Session is claimed with `protectSessions('wechat-guest', …)`, so the auto-archive sweep leaves it alone.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service, configuration and its load-time checks, lifecycle, the `wechat-guest` relay channel, the Settings route, and the status the route shows |
| [`src/inbound.ts`](src/inbound.ts) | Messages of the bound user: reply window and outbox flush, `/new` and `/help`, pictures, and the prompt |
| [`src/chat.ts`](src/chat.ts) | The chat Session: reuse, creation in the guest preset, the relay claim, and `/new` |
| [`src/answer.ts`](src/answer.ts) | The text of a relayed answer, with owner-relay's unfinished-turn warning replaced |
| [`src/texts.ts`](src/texts.ts) | Fixed texts the family member reads, and the model-facing note on attachments |
| [`src/storage.ts`](src/storage.ts) | The `wechat_guest` storage domain |
| [`src/view.ts`](src/view.ts) | The route's path; the `./view` subpath the Settings page checks its copy against |

This is a fork-local package; [`../UPSTREAM.md`](../UPSTREAM.md) describes how the `fork` group tracks upstream.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [WeChat channel](../wechat/README.md) — the owner's channel and the iLink building blocks this one reuses
- [Owner relay](../owner-relay/README.md) — decides at each turn end what a chat Session's answer sends
- [WeChat settings](../wechat-settings/README.md) — the 家人微信 section
- [Session Controller](../../api/session-controller/README.md) — creates, resolves, and prompts the chat Sessions
- [Storage domain](../../storage/storage-domain/README.md) — durable tables

-----

<a id="model-experience"></a>
## Model Experience

### Chat Session

#### What the model sees

Each accepted message arrives as an ordinary user prompt, with the configured `chat.timeZone`, in the words WeChat delivered: text, `[语音] <transcript>` for a voice message, `[引用] <quoted text>` before a reply to an earlier message, and `[图片]`, `[文件 <name>]`, or `[视频]` for media. A picture the model receives is followed by `[The picture marked [图片] is attached.]` and an image part; one it cannot get, by a note to say it cannot see it and ask what it shows; a file or video, by `[You cannot open files or videos ([文件], [视频]); ask what is in them if it matters.]`. The `wechat-guest` preset's persona tells the model who is writing (a family member of the owner, not the owner), how to write for a phone, what it can and cannot do, when to send them to a doctor or the emergency number, and to warn about scams. The final answer of each turn goes back as the WeChat reply.

#### Token effect

One user message per WeChat message, plus about 20 tokens of note for a message with attachments and the image tokens of each picture. The Session is long-lived, so its context grows until compaction or `/new`.

#### KV Cache effect

Messages are appended to one Session, so each turn reuses the cached prefix of the conversation. `/new` starts an empty Session with a new prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One family member** — the channel binds one WeChat account at a time; a second person needs a second account file and channel row.
- **Reply windows** — WeChat lets the bot answer about ten times within about a day of their message; an answer after that waits until they write again, so the assistant cannot start a conversation or remind them of anything.
- **No reminders, files, or owner contact** — the preset has none of these, on purpose; each would widen what a message or a web page can steer.
- **At-most-once intake** — the long-poll cursor moves before a batch is handled, so a crash in between drops those messages rather than repeating prompts.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers. Shipped behavior and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- A family member far from the owner's screen has had a scan registered, presumably from a screenshot sent over WeChat; whether a long-pressed screenshot always works is untested, and the two minutes a code lasts leave little time for sending it and confirming.
- A tool that tells the owner when the family member asks for it, or when the assistant sees an emergency, is undecided.

</details>
