---
description: "event 服务的家人微信频道：一位家人用自己的微信绑定一个 bot，他们的消息进入一个使用独立预置的对话 Session，并标记为不是 owner 的话；回答经 owner-relay 的 wechat-guest 频道发回。"
kind: "package-reference"
---

# @deepseek-ai/dsh-wechat-guest

[English](README.md) | 中文

## 概述

给一位家人在微信上配一个他们自己的助手。家人用自己的微信扫一个二维码（owner 在 设置 → 家人微信 里打开它，可以把截图或链接发给家人），之后他们发给这个 bot 的每条消息都进入同一个对话 Session，回答发回微信。这个 Session 用自己的预置，能聊天、搜网页、读网页，碰不到 owner 的任何东西：没有 shell、文件、owner 记忆、邮件、提醒，也不能给 owner 发通知。只有扫码的那个微信用户会得到回答。

## 目录

- [使用这个包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用这个包

把频道挂在 Web profile 里，和 [`@deepseek-ai/dsh-owner-relay`](../owner-relay/README.zh.md) 放在一起；它注册 relay 的 `wechat-guest` 频道，没有 relay 时能收消息但发不出回答。它需要 Session Controller、权限预置、Session 标题和存储域设施。event profile 通过 [`wechat-guest` bundle](../../../fork/bundles/wechat-guest/README.zh.md) 挂载它，`wechat-guest` 预置也在那里定义。

### 何时选用

当一个不是 owner 的人（通常是父母）要用自己的微信和助手聊天、又不能碰到 owner 的任何东西时选它。owner 自己的对话用 [`@deepseek-ai/dsh-wechat`](../wechat/README.zh.md)；多个人也不适合：它一次只绑定一个微信号。

### 最小配置

在 Web UI 的 **设置 → 家人微信** 里绑定：点“扫码绑定”，让家人用自己手机上的微信扫码。家人不在身边时，把二维码截图或下面的链接发给他们，在微信里打开。每张码出现约两分钟后就失效，扫过也一样，所以要发刚换的新码（点“换一张新码”），让他们扫完马上点确认；扫过的码先失效时，什么都没绑定，但他们微信里已经出现 ClawBot 对话，页面会说明；微信给他们显示一个数字时，问他们要来，填进页面给出的输入框。页面写入 `<DSH_HOME>/wechat-guest/account.json`（权限 600），运行中的频道马上读取；之后页面显示绑定（id 打码）、长连接状态、家人和助手各自最后一次发消息的时间、回复窗口和发件箱。“解绑”把文件改名为同目录下的 `account.json.bak.<时间戳>`，频道转入空转。

```yaml
- insert:
    - id: wechat-guest
      name: '@deepseek-ai/dsh-wechat-guest'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `accountFile` | `<DSH_HOME>/wechat-guest/account.json` | 设置页登录写入的账号文件 |
| `chat.workspacePath` | `/Users/dsh-runtime/wechat-guest` | 对话 Session 的绝对目录；每次转发前创建，里面不写任何东西 |
| `chat.agentPreset` | `wechat-guest` | 新对话 Session 的 agent 预置 |
| `chat.permissionPreset` | `danger-full-access` | 新对话 Session 的权限预置；没人在场批准工具调用，而这个预置只有网页搜索和读取两样工具 |
| `chat.title` | `家人微信` | 新对话 Session 的标题 |
| `chat.timeZone` | `Asia/Shanghai` | 家人的时区，随每条 prompt 发送，也用于设置页和汇总里的时间 |
| `maxMessageChars` | `2000` | 每条微信消息的字符数；更长的回答会被拆开 |
| `maxReplyParts` | `3` | 一条回答最多拆成几条消息；超出部分截掉 |
| `repliesPerToken` | `10` | 家人每发一条消息，bot 最多能发几条 |
| `contextTtlMs` | `84600000` | 家人的一条消息让回复窗口保持打开多久（23.5 小时） |
| `outboxLimit` | `30` | 保留多少条未送达的回答；最旧的先丢 |
| `accountPollMs` | `30000` | 没有可用账号时重新检查账号文件的间隔 |
| `longPollTimeoutMs` | `35000` | 长轮询期限，直到服务器给出新的值 |
| `requestTimeoutMs` | `15000` | 一次发送的期限 |
| `cdnBaseUrl` | `https://novac2c.cdn.weixin.qq.com/c2c` | 图片所在的微信 CDN；服务器给的其他来源的 `full_url` 会被拒绝 |
| `maxMediaBytes` | `20971520` | 下载的图片最大多少（20 MiB，prompt 能接受的最大图片） |
| `mediaTimeoutMs` | `60000` | 一张图片下载的期限 |

在对话里，`/new` 开始一个新的对话 Session（旧 Session 还在跑的那一轮照样会得到回答），`/help` 列出命令；命令不会交给助手。助手工作时，对话里显示微信的“对方正在输入”。文字、语音转写和引用都会交给助手；模型能看图时，图片作为图片部分交给它，否则附一条说明说图片没能显示。文件和视频不下载：助手只读到来了一个它打不开的文件或视频。没有完成的那一轮，回答末尾是 `⚠️ 助手这次没能回答完，请再发一次试试。`，而不是 owner-relay 给出的结果和失败原因，后者只写进日志。重启打断正在运行的一轮时，对话里会说明。

设置路由 `/api/wechat-guest`（只要 Host 有连接服务就注册，所以在它的登录保护之下）的应答和请求，与 owner 的 `/api/wechat` 用同一套线上类型（[`@deepseek-ai/dsh-wechat/view`](../wechat/README.zh.md)）：不含任何 bot token 或消息原文。页面是 [`@deepseek-ai/dsh-wechat-settings`](../wechat-settings/README.zh.md) 的 `wechat-guest` 分区（家人微信，顺序 54），它从本包的 `./view` 子路径读取路由名。

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-wechat-guest)是所有可接受字段的完整来源。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

频道由 `@deepseek-ai/dsh-wechat/ilink` 里的 iLink 构件拼成，每个都用日志标签 `wechat-guest`，以及本频道自己的账号文件、存储和路由：`AccountLink`（账号文件和失效的 token）、`LongPoll`（`ilink/bot/getupdates` 循环和它的游标）、`ReplyWindow`（用家人最新一条消息的 `context_token` 发送，并计入窗口）、`Outbox`（拆分、发送或排队，以及家人下次发消息时放出队列的汇总）、`TypingIndicator` 和 `ChatTurns`（“正在输入”），还有 `WechatSettings`（扫码登录、绑定视图和解绑）。它的存储域 `wechat_guest` 和 owner 频道的 `wechat` 域表结构相同（`wechatTables()`），但互相分开。勿扰时段不起作用：那是 owner 的。

长轮询拿到的每条消息，只有来自账号绑定用户（`ownerUserId`，即扫码的微信用户）的才接受。它打开回复窗口、放出发件箱，然后要么是命令，要么是一条 prompt：对话 Session 在 `resolveAgent()` 成功时沿用存下的那个，否则用 `openPresetSession()` 新建，并在第一条 prompt 之前以频道 `wechat-guest` 向 `ctx.ownerRelay` 认领；频道注册时，记住的每个 Session（最多 50 个）都重新认领。prompt 以 `steer` 模式发出，请求 id 是 `untrustedRequestId('wechat-guest')`，所以 [`turn-taint`](../turn-taint/README.zh.md) 和 [`time-gap`](../time-gap/README.zh.md) 把这一轮读作不是 owner 的话。图片从微信 CDN 下载、在内存里解密，从不落盘；拒收图片部分的 Session（`session/attachment-invalid`）会再收到一次文字，附一条说明。

relay 频道没有 `fallbackLabel`，所以发不出去的回答在发件箱里等，永远不会变成 owner 对话里的一条通知。频道不记得的 Session 的回答留在那个 Session 里（`kept`）。为绑定用户之外的人建的 Session 的回答也一样：发件箱不按用户分，发送时发给当时绑定的人。绑定用户的 id 与已存 Session 的创建者不同时（解绑后换了别人扫码），频道在发出任何内容之前先忘掉上一位用户的 Session（并释放它们的 relay 认领）、回复窗口、活动记录、引用缓存和全部排队的文字：新用户的第一条消息或第一个到达的回答，谁先到就在谁那里做；同一个微信用户 id 重新扫码则全部保留，没有人绑定时到达的回答留在发件箱里等他。回答不经过 `ctx.contentGuard`，和 `qqbot` 频道的私聊回复一样：读者是绑定 bot 的家人，不是陌生人，而且预置碰不到任何需要拦下的 owner 数据。挂了 `ctx.eventBus` 时，当前的对话 Session 用 `protectSessions('wechat-guest', …)` 认领，自动归档不会动它。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务、配置及加载时检查、生命周期、`wechat-guest` relay 频道、设置路由和它展示的状态 |
| [`src/inbound.ts`](src/inbound.ts) | 绑定用户的消息：回复窗口和发件箱、`/new` 和 `/help`、图片、prompt |
| [`src/chat.ts`](src/chat.ts) | 对话 Session：沿用、在访客预置里新建、relay 认领、`/new` |
| [`src/answer.ts`](src/answer.ts) | 转发回答的文字，换掉 owner-relay 给未完成一轮加的警告 |
| [`src/texts.ts`](src/texts.ts) | 家人看到的固定文字，以及给模型看的附件说明 |
| [`src/storage.ts`](src/storage.ts) | `wechat_guest` 存储域 |
| [`src/view.ts`](src/view.ts) | 路由路径；设置页拿来核对自己那份的 `./view` 子路径 |

这是 fork 本地包；[`../UPSTREAM.md`](../UPSTREAM.md) 说明 `fork` 组怎样跟踪上游。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [微信频道](../wechat/README.zh.md) —— owner 的频道，以及这里复用的 iLink 构件
- [Owner relay](../owner-relay/README.zh.md) —— 每轮结束时决定对话 Session 的回答发什么
- [微信设置](../wechat-settings/README.zh.md) —— 家人微信分区
- [Session Controller](../../api/session-controller/README.zh.md) —— 创建、解析和提示对话 Session
- [存储域](../../storage/storage-domain/README.zh.md) —— 持久化表

-----

<a id="model-experience"></a>
## 模型体验

### 对话 Session

#### 模型看到什么

每条接受的消息都作为一条普通的 user prompt 到达，带着配置的 `chat.timeZone`，内容是微信送来的原话：文字；语音消息是 `[语音] <转写>`；回复之前某条消息时前面有 `[引用] <被引用的文字>`；媒体是 `[图片]`、`[文件 <文件名>]` 或 `[视频]`。模型收到的图片后面跟着 `[The picture marked [图片] is attached.]` 和一个图片部分；拿不到的图片后面是一条说明，让它说自己看不到并问图里是什么；文件或视频后面是 `[You cannot open files or videos ([文件], [视频]); ask what is in them if it matters.]`。`wechat-guest` 预置的人设告诉模型：写信的是谁（owner 的一位家人，不是 owner）、怎样写得适合在手机上看、它能做什么不能做什么、什么时候该让对方去看医生或打急救电话，以及要提醒对方防诈骗。每一轮的最终回答作为微信回复发回。

#### Token 影响

每条微信消息一条 user 消息；带附件的消息另加约 20 个 token 的说明，以及每张图片的图片 token。Session 长期存在，上下文一直增长，直到压缩或 `/new`。

#### KV Cache 影响

消息追加到同一个 Session，每一轮都复用对话已缓存的前缀。`/new` 开始一个空 Session，前缀重新开始。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **只有一位家人** —— 频道一次只绑定一个微信号；第二个人需要第二个账号文件和第二个频道行。
- **回复窗口** —— 微信只让 bot 在家人发消息后约一天内回复约十次；之后的回答要等家人再发消息，所以助手不能主动开启对话，也不能提醒什么。
- **没有提醒、文件，也联系不到 owner** —— 预置里有意都不放；每加一样，都扩大了一条消息或一个网页能左右的范围。
- **最多一次接收** —— 长轮询的游标在处理一批消息之前就前移，所以中间崩溃会丢掉这些消息，而不会重复发 prompt。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是不具权威性的工作上下文：尚未决定的探索方向与维护者备注。已交付的行为与既定理由以上文、包代码和相关 Agent Note 为准。

- 不在 owner 屏幕前的家人扫码已经成功登记过一次，推测是用微信发过去的截图识别的；长按截图识别是否总能成功还没验证，而一张码只活约两分钟，留给发送和确认的时间很紧。
- 在家人要求时、或助手看到紧急情况时通知 owner 的工具，还没决定。

</details>
