---
description: "部署用的重启前排空：进程重启前每个回合停在步骤边界、记在服务目录里，启动后从那个边界接着做，不需要“请继续”的提示。"
kind: "package-reference"
---

# @deepseek-ai/dsh-restart-drain

[English](README.md) | 中文

## 概述

以前部署重启 DSH 时，会把还在跑的回合在模型请求或工具调用中途打断，再用文字让每个被打断的 Session 自己找中断处。有了这个插件，部署改为让每个回合停在下一个步骤边界：正在等的模型回复会先到，这一步的工具调用会先做完，不再发出新的模型请求。停下的回合在重启前写进服务目录下的存储，启动后每个回合从同一个边界接着做，它的下一个模型请求就是排空时扣下的那一个。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

挂载这一行即可；fork 的 bundle `@deepseek-ai/restart-drain` 会挂载它。它依赖 agent 注册表、Session controller 和 storage domain，提供 `ctx.restartDrain`。

```yaml
- id: restart-drain
  name: '@deepseek-ai/dsh-restart-drain'
  config:
    ttlMs: 1200000
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `ttlMs` | `1200000`（20 分钟，至少 60000） | 一次排空最长持续多久；到时自动按 `release` 的方式结束。要大于部署的 `DRAIN_S` |
| `settleMs` | `30000` | `commit` 最多等多久，让它结束回合后跟着动起来的回合（子 agent 调用返回的父会话）走到边界 |
| `delegationTools` | `['subagent']` | 调用后要等子 agent 的工具 |
| `resumeDelayMs` | `5000` | 启动后等多久再续跑记下的 Session |
| `resumeAttempts` | `5` | 进程还加载不了 Session 时（`gateway/internal`、`session/writer-held` 或抛错）每个 Session 尝试几次 |
| `resumeRetryMs` | `15000` | 两次尝试之间的间隔 |
| `retainMs` | `604800000`（7 天） | 已结束的记录为部署报告保留多久 |

部署脚本通过 `POST /api/restartDrain/<method>`、参数 `{"request":{"runId":…}}` 调用 Remote 命名空间 `restartDrain`；run id 是 1-128 个字母、数字和 `_.:-`：

| 方法 | 作用 |
|---|---|
| `begin` | 为这次部署开始排空：此后每个回合都停在下一个模型请求之前（新回合停在第一个之前）。同一 run 重复调用返回状态；别的 run 调用会先结束上一次排空 |
| `status` | 每个运行中的 Session 是 `parked`（停在步骤边界）、`waiting`（只有在等已停下或在等待的子孙的子 agent 调用）还是 `busy`；没有 busy 时 `quiesced` 为真。run 没有排空时返回 `restart-drain/not-draining` |
| `commit` | 记下每个停住的 Session，并在边界上结束它的回合；此后走到边界的回合也一样记下并结束。返回记下的 Session 和仍在忙的 Session |
| `release` | 不重启而结束排空：停住的回合继续往下走，commit 结束的 Session 当场在本进程里续跑 |
| `outcome` | 这次 run 的记录以及是否全部了结：`resumed`、`superseded`、`left-to-parent`、`failed`（附原因），或仍是 `pending`/`resuming` |

两台主机都由 `fork/deploy/upgrade-common.sh`（`drain_turns`、`resume_after_restart`）驱动它；完整的部署流程见[运行手册](../../../fork/deploy/RUNBOOK.md#what-a-restart-does-to-running-turns)。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

**停住。** 一个用 prepend 注册的 `agent/pre-step` 监听器，在调用 `next()` 前等待排空结束，因此它排在其他所有步骤监听器之前（压缩可能在那里调用模型）。`agent/pre-step` 在上一步的模型回复和工具结果之后运行，所以停住的回合没有任何东西在途。排空释放或回合自己的 signal 中止时停住就结束，所以主人或上级的取消仍能结束停住的回合。停住开始时 loop 已经认领了这一步的输入；中止会把认领还回队列。

**状态。** 一个跟踪器把每个 Session 的实时事件（`step/start`、`assistant/message`、`tool/call`、`tool/result`、`step/end`、回合边界）折叠成它当前这一步的阶段：等模型、跑工具（带未返回的调用）或在两步之间。没停住的运行中 Session 算 `busy`，除非它未返回的调用全是 `delegationTools` 里的工具，并且每个运行中的子会话（按 `parentSession`）都已停住或在等待；这时它算 `waiting`，因为排空结束前它下面不会再有进展。

**commit 与记录。** `commit` 为每个停住的 Session 在 storage domain `restart_drain`（表 `entries`，按 Session id 作键）写一行：run id、种类、父会话、树根、preset、回合和步、停住时的日志长度、续跑消息的请求 id `untrusted:dsh-upgrade:<uuid>` 和状态。写好之后才用 `{ kind: 'hook', reason: 'restart-drain' }` 和 `keepInbox` 取消回合：回合在 `step/start` 之前以 `aborted` 结束，日志里没有半截的助手输出，也没有没回结果的工具调用；被认领的输入回到队首，排着的输入原样保留。写记录前就继续往下走的回合标为 `superseded`，不去动它。commit 之后，凡是走到边界的回合（被子会话结束唤醒的父会话、主人发来的消息）都照样记下并结束，每次 run 只记一次。commit 之后插件停止（重启时进程退出）不会 release 这次 drain：每个停住的回合照上面那样记下并在边界结束，记录保持 `pending` 留给下次启动，而不是发出一个会被退出打断的模型请求。

**子 agent。** 停住的子 agent 记为 `left-to-parent`，和其他回合一样结束。它的父会话随后得知它停了：前台调用返回，或后台父会话收到结束通知，父会话自己也走到边界并被记下。重启后只有根会话续跑；它看到子会话停了，自己决定是给子会话发后续（可续接的子会话保留着日志）还是重新派发。连子会话也续跑可能让同一份工作做两遍。父会话在等一个忙着的子会话时保持 `busy`，两者都由部署脚本的兜底处理。

**续跑。** 启动后过 `resumeDelayMs`，每条 `pending` 或 `resuming` 的根会话记录经由 `ctx.sessionController.resolveAgent()` 续跑：先把记录标为 `resuming`，再在 next-step 边界给 agent 一条使用记录里请求 id 的空 `retry` 用户消息并唤醒，最后标为 `resumed`。新回合认领这条消息（如果停住的回合认领过输入，也认领队首那条），所以它的第一个模型请求就是被扣下的那一个；提供商会丢掉空的用户消息。记录之后跑过模型步骤或正在运行的 Session 标为 `superseded`。日志里已经有续跑消息的 `resuming` 记录（发出与标记之间崩溃）只确认，不再发一遍。表示"还没就绪"的加载失败会重试；其他失败把记录标为 `failed` 并写上错误码。commit 之后调用 `release` 会在运行中的进程里做同样的续跑；TTL 到期等同 `release`。

**来源。** `turn-taint` 把带不可信请求 id 的 `retry` 消息读作 `peer:dsh-upgrade`，所以续跑的回合即使带着主人排队的消息，也从不算作主人的回合。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务本身：Remote 方法、pre-step 停住、commit、release、到期和续跑 |
| [`src/drain.ts`](src/drain.ts) | 一次排空：run id、到期定时器和停住的回合 |
| [`src/activity.ts`](src/activity.ts) | 步骤跟踪器和 parked/waiting/busy 分类 |
| [`src/wal.ts`](src/wal.ts) | storage domain `restart_drain` |
| [`src/types.ts`](src/types.ts) | 线上类型；`./types` 子路径 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [部署脚本的公共函数](../../../fork/deploy/upgrade-common.sh)
- [运行手册：升级以及重启对正在跑的回合做了什么](../../../fork/deploy/RUNBOOK.md#what-a-restart-does-to-running-turns)
- [turn-taint：回合来源](../turn-taint/README.zh.md)

<a id="model-experience"></a>
## 模型体验

无，因为停住的回合在等待期间什么也不发，续跑的回合以一条提供商会丢掉的空 `retry` 用户消息开始，所以下一个请求的历史与排空时扣下的请求相同，也没有关于重启的文字。

#### KV Cache 影响

自身没有影响；续跑的请求原样延续被扣下请求的前缀，不过重启太久可能超过提供商的缓存时长。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **忙着的回合仍会被打断**——模型请求或工具调用超过部署 `DRAIN_S` 的回合会被重启打断，由脚本像以前一样用文字提示续上。
- **子 agent 由父会话决定是否重来**——停住的子会话不会自己续跑，由父会话决定。外部提供方（ACP、Codex、Claude Code）的子会话永远不会停住，所以它们的父会话一直是 busy。
- **回合开始时的上下文会再加一次**——续跑的请求是一个新回合，所以在回合开始时添加上下文的监听器会再运行一次。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是不具权威性的工作上下文：尚未决定的探索方向与维护者备注。已交付的行为与既定理由以上文、包代码和相关 Agent Note 为准。

- 空续跑消息在测试里用脚本化模型验证过，也对照过 `llm-deepseek` 的序列化（会丢掉空的用户消息）；还没有对真实的 DeepSeek API 跑过。
- 直接续跑停住的子会话（而不是交给父会话）能保留更多进度，但需要压下父会话收到的结束通知，那属于 subagent manager 的职责。

</details>
