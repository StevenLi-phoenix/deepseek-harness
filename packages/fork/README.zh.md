---
description: "fork 包组：fork 本地的传感器、事件总线、监控工具与微信通道，让外部事件和主人的消息在常开主机上唤醒 agent。"
kind: "package-group"
---

# fork/ — 事件驱动的 agent 运行

[English](README.md) | 中文

## 概述

在微信里和一个常开的 agent 对话，让它替你盯 GitHub，不用改配置，也不用盯面板。你说什么重要，agent 就用工具自己建监控和提醒。传感器轮询并发布事件；总线去重、抑制 agent 自己造成的回声、合批并限流；actuator 发微信消息，或启动一个无人值守的 Session，它的答案会回到微信。这个组是 fork 本地的，通过账本跟踪上游。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 作用 |
|---|---|
| [`bili/`](bili/README.zh.md) | agent 自己的 B站账号，作为 bili-svc 的客户端：读取和不发言的操作走 bili-svc 的门，owner 的私信经它的回复闸门回复，以及管理 bili-svc 的设置页（账号、扫码登录、闸门、急停、动作记录） |
| [`provider-balance/`](provider-balance/README.zh.md) | 账号设置页里列出各供应商 key 余额或配额的卡片 |
| [`service-kit/`](service-kit/README.zh.md) | 各服务和工具导入的 Host 端帮助代码：被跟踪的后台工作和可中止的等待、聊天 Session 与中继认领、JSON 设置动作、一次模型调用，以及 JSON 工具输出 |
| [`settings-kit/`](settings-kit/README.zh.md) | 各设置页内联的浏览器端帮助代码：页面可见时轮询、进行中的读取共享、时间文字、状态行，以及卡片、状态头和等待时的标记 |
| [`plugin-config/`](plugin-config/README.zh.md) | 任何设置分区都能嵌入的“全部设置”卡片（`settings.plugin-config`）：插件条目的每个 Config 字段、所在层，以及一次复核后写入主人补丁的保存 |
| [`courses/`](courses/README.zh.md) | 主人的课程记录（`ctx.courses`）：courses 服务的客户端，以及按固定规则在微信上提醒 DDL、并在课程同步坏了时告诉主人的轮询器 |
| [`courses-settings/`](courses-settings/README.zh.md) | 设置页课程 DDL：提醒开关、检查记录、课程同步健康、接下来的截止、最近发出的提醒和配置 |
| [`event-bus/`](event-bus/README.zh.md) | 去重、回环抑制、订阅、合批、限流、通知与 Session 分发 |
| [`event-ingest/`](event-ingest/README.zh.md) | `POST /hooks/events` 路由：主人自己的服务用每个来源一个的 bearer token 推送事件 |
| [`github-sensor/`](github-sensor/README.zh.md) | 用条件请求轮询 GitHub 的 release、tag、提交与通知 |
| [`gmail/`](gmail/README.zh.md) | 主人的 Gmail 账号（`ctx.gmail`）：每个账号各自一次 Google 登录、读信、草稿，以及发信关卡：账号规则和这一轮的来源要求时，把信留成草稿并在微信上带确认码问主人 |
| [`gmail-settings/`](gmail-settings/README.zh.md) | 设置页邮箱：待确认的信（确认或丢弃）、账号和各自的发信规则、经 Google 登录添加账号、OAuth client，以及登录完成后跳回的页面 |
| [`content-guard/`](content-guard/README.zh.md) | `ctx.contentGuard.check`：给别人能读到的文字用的统一校验器；正则模式、金丝雀字符串、与 owner 记忆的重合、再加一个模型，任何一层跑不起来就拒绝 |
| [`integrity-watch/`](integrity-watch/README.zh.md) | 完整性监控：操控 agent 的文件的摘要、点名告诉 owner 哪里变了的微信通知、系统 prompt 哈希，以及人格禁用口头禅的计数 |
| [`owner-memory/`](owner-memory/README.zh.md) | 跨 Session 的主人记忆：记忆块、`memory_search`、`memory_save`、`memory_forget`，以及 claude.ai 导出导入器 |
| [`wechat-settings/`](wechat-settings/README.zh.md) | 设置 → 微信（扫码绑定、通道健康、解绑）、设置 → 勿扰，以及设置 → 家人微信（家人微信通道的绑定和健康）的浏览器端 |
| [`presence/`](presence/README.zh.md) | 主人是否在睡觉（手机的睡眠专注、每日时段、设置 → 勿扰里的按钮）；这段时间微信压下不紧急的消息，醒来后合成一条发出 |
| [`qq/`](qq/README.zh.md) | 基于 OneBot v11 协议端（NapCat）的 QQ 群观察者：记录名单里的群、按计划做摘要、默认从不发言 |
| [`qqbot/`](qqbot/README.zh.md) | 官方 QQ 机器人通道，默认禁用：主人列入名单的私聊和 @ 消息各有一个对话 Session，回答经 `owner-relay` 送达 |
| [`qq-login/`](qq-login/README.zh.md) | QQ 的设置分区：观察者的连接状态、NapCat 的登录状态，以及 QQ 把账号踢下线后用手机扫码重新登录的二维码 |
| [`speaking-style/`](speaking-style/README.zh.md) | DSH 自己的说话风格：自己写的人设卡、从 QQ 群、B站和网页里学到的性格与热梗（挖掘器找出、搜索解释）和语气样本，给 unattended、up、bili、qqbot 看（`ctx.speakingStyle`；`persona_update`、`style_note`、`meme_lookup`） |
| [`speaking-style-settings/`](speaking-style-settings/README.zh.md) | 设置分区 说话风格：人设卡及其历史、带出处的热梗、可一键删除的语气样本、审核、挖掘器的上次运行、套话趋势和插件配置 |
| [`subagent-activity/`](subagent-activity/README.zh.md) | 顶栏一个按钮打开的右侧栏页面“子智能体”：一个会话的每个子智能体此刻在做什么、做了多久，已结束的怎么结束（`subagentActivity` projection） |
| [`owner-memory-admin/`](owner-memory-admin/README.zh.md) | 审阅智能体记忆的设置分区：待批准的写入、条目、带预览的回滚与彻底删除、人格反馈（它的 Host 路由是 `owner-memory` 的 `settings` 入口） |
| [`sysmon/`](sysmon/README.zh.md) | 设置里显示 Host 机器 CPU、内存、功耗、温度与各卷磁盘用量的分区 |
| [`cc-admin/`](cc-admin/README.zh.md) | 根服务 `ctx.claudeCodeSessions`：服务账号的 Claude Code 会话，供设置页列出、带第一条任务启动和停止 |
| [`event-console/`](event-console/README.zh.md) | 消息流页面，以及设置里的服务健康总览、事件订阅与定时提醒、Claude Code 会话与语音试听分区 |
| [`turn-taint/`](turn-taint/README.zh.md) | 回合来源：当前回合由谁发起、陌生人的话有没有进来；只在 owner 自己的回合里联系 Claude Code，其他回合建的一直跑下去的提醒和监控要上报 |
| [`notify-learning/`](notify-learning/README.zh.md) | 从 owner 对 agent 主动消息的反应里学到的通知规则：从微信聊天 Session 记下，每晚只在 owner 自己的原话在两次交流里一致时才学成，放在不是 owner 开启的回合之前，并可用 `notify_rules` 和 `notify_rules_forget` 查看或删除 |
| [`restart-drain/`](restart-drain/README.zh.md) | 部署用的重启前排空：重启前每个回合停在步骤边界（模型回复已收到、工具调用已做完、不发新请求）并记在服务目录里；启动后用一条空的、不可信来源的续跑消息从那个边界接着做 |
| [`nyx-device/`](nyx-device/README.zh.md) | Nyx 桌面伴侣的设备链路：Mac 经 `nyx/attach` 接入，声明自己服务的 Session，把 `nyx` 预设的原生 CUA 连接转给那台 Mac 上的官方 helper；`./cua` 是这个预设的电脑操作 provider |
| [`time-gap/`](time-gap/README.zh.md) | 所有 Session 的时间说明：安静一段时间（5 分钟）之后到达的输入，带着当前时间、Session 安静了多久，以及“按它本身来读”的提示交给模型 |
| [`reasoning-loop-guard/`](reasoning-loop-guard/README.zh.md) | 推理空转保护：模型回复只输出推理块（空块 16 个或总共 48 个）时用一次普通 stop 截断，只需等待的 Session 就能结束回合或处理下一条输入，不会空转到传输上限 |
| [`owner-signature/`](owner-signature/README.zh.md) | 主人消息签名：只有带主人 ed25519 SSH 签名的信封才算主人原话，agent 用主人密钥签名必须按《主人密钥 agent 条款》作出声明，`owner_signature_verify` 把每个信封判为 `owner`、`agent-declared`、`revoked` 或 `invalid` |
| [`tool-courses/`](tool-courses/README.zh.md) | `courses_deadlines`、`courses_find`、`courses_get`、`courses_sync`、`courses_set_progress`、`courses_save_memo`、`courses_observe`、`courses_record_sync`、`courses_capture_pages` 工具：agent 按主人的课程记录回答并更新它们，并保存自己在平台页面上读到的内容；有共享 headless 浏览器时还为课程采集器采集 Brightspace 列表页 |
| [`tool-gmail/`](tool-gmail/README.zh.md) | `gmail_accounts`、`gmail_search`、`gmail_read`、`gmail_attachment`、`gmail_draft`、`gmail_send`、`gmail_modify` 工具：agent 读、发主人的邮件，收到的邮件是不可信数据，每次发信都经过发信关卡 |
| [`tool-monitor/`](tool-monitor/README.zh.md) | `monitor_start`、`monitor_stop`、`monitor_list` 工具：命令输出的每一行都回到同一个 Session |
| [`tool-up/`](tool-up/README.zh.md) | `up_*` 工具：agent 读取创作者号的评论、私信和稿件，并向 bili-svc 回复闸门申请回复；答案只有 `sent`、`held`、`blocked` |
| [`tool-voice/`](tool-voice/README.zh.md) | `speak` 工具：agent 把文字合成语音，并把音频发给微信上的 owner |
| [`voice-call/`](voice-call/README.zh.md) | 打到 owner 手机的语音线路，默认禁用：VoIP 推送经 CallKit 让 DSH Call iOS app 响铃，经 Tailscale 的全双工 WebRTC 通话和一个通话 Session 对话，可以打断（`ctx.voiceCall`） |
| [`tool-voice-call/`](tool-voice-call/README.zh.md) | `call_owner` 工具：agent 给 owner 打电话，等通话结束，拿到结果和转写 |
| [`cc-bridge/`](cc-bridge/README.zh.md) | `cc_list_sessions`、`cc_send`、`cc_start`、`cc_stop` 工具：与 agent 自己账号下的 Claude Code 会话协作 |
| [`tool-qq/`](tool-qq/README.zh.md) | `qq_groups`、`qq_digest`、`qq_recent`、`qq_search` 工具：agent 读取 QQ 观察者记录和摘要的内容 |
| [`tool-watch/`](tool-watch/README.zh.md) | `watch_create`、`watch_list`、`watch_delete` 工具：agent 自己管理监控；`flow_read`、`flow_edit`：它自己改整条通知流程 |
| [`tool-wechat/`](tool-wechat/README.zh.md) | `wechat_send` 与 `wechat_send_file` 工具：agent 在一轮中途给 owner 发消息，以及发图片、视频和文件 |
| [`tool-job-apply/`](tool-job-apply/README.zh.md) | 求职工具：仓库与投递跟踪器搜索、issue 与 cover letter 起草、简历改写，供求职预设使用 |
| [`tool-push/`](tool-push/README.zh.md) | `owner_push` 工具：agent 把紧急消息推到主人手机，或为每日摘要排一行 |
| [`voice/`](voice/README.zh.md) | `ctx.voice`：文字转语音（feiyu）与音频文件转文字（asr-service，默认关闭） |
| [`web-search-searxng/`](web-search-searxng/README.zh.md) | `ctx.web` 的 `searxng` 搜索提供者：`web_search` 查询自建的 SearXNG 实例，免费、无需账号、不限搜索次数；所有引擎都失败时报告为搜索失败 |
| [`wechat/`](wechat/README.zh.md) | 微信（iLink bot）通道：主人对话 Session、经 `owner-relay` 送达的回答，以及 `ctx.ownerNotifier`；设置页可扫码绑定、查看通道健康和解绑；导出 `wechat-guest` 复用的 iLink 构件 |
| [`wechat-guest/`](wechat-guest/README.zh.md) | 家人微信通道：一位家人用自己的微信绑定 bot，和 `wechat-guest` 预置里的对话 Session 聊天（只能聊天和上网查），回答经 `owner-relay` 送达（`ctx.wechatGuest`） |
| [`owner-relay/`](owner-relay/README.zh.md) | `ctx.ownerRelay`：所有被认领 Session 的最终回答走同一套规则，交给认领它的通道（微信、B站私信），发不出时带标签降级到微信 |
| [`tool-bili/`](tool-bili/README.zh.md) | `bili` preset 的 B站工具：动态、借字幕看视频、评论、收件箱，经 bili-svc 点赞、投币、关注和收藏，以及日记；不发言 |

-----

<a id="related-documentation"></a>
## 相关文档

- [fork 子系统](../../docs/subsystems/fork.zh.md)——服务方法与结果记录。
- [上游账本](UPSTREAM.md)——这个组从上游复制了什么，以及如何升级。
- [Webhook runtime](../experimental/webhook/README.zh.md)——总线复用的 Session 创建接口。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

部署用的 profile 与服务文件在仓库根目录的 `/fork`。

</details>
