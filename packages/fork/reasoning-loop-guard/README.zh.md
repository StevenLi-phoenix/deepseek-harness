---
description: "推理空转保护：模型回复一直输出推理块（空块 16 个或总共 48 个）却从不写文字、也不调用工具时，用一次普通 stop 截断，让回合结束或接着处理下一条输入，不会空转到传输上限。"
kind: "package-reference"
---

# @deepseek-ai/dsh-reasoning-loop-guard

[English](README.md) | 中文

## 概述

只需要等待的模型（比如等后台子智能体）可能陷入一种退化回复：一个接一个地输出推理块，多数是空的，或只是“Waiting for finder3”这类标题，却从不写文字、也不调用工具。这个包背后的事故里，一次回复在 15 分钟内输出了 619 个推理块，直到传输层切断，重试又空转了一遍。这个包统计每次 agent loop 回复的推理块，超过上限就取消 provider 的流，并用一次普通 `stop` 结束这次回复。

## 目录

- [使用这个包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后事项](#known-limitations-and-deferred-work)
- [开发笔记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用这个包

在 profile 根部挂一行，它的监听器能看到每个 agent preset 的模型调用。fork 的 event bundle 以下面的默认值挂载它。

```yaml
- id: reasoning-loop-guard
  name: '@deepseek-ai/dsh-reasoning-loop-guard'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxEmptyReasoningBlocks` | `16` | 文本为空或只有空白的已完成推理块达到多少个，就截断仍只有推理的回复；不小于 1 的整数 |
| `maxReasoningBlocks` | `48` | 不论内容，已完成的推理块达到多少个就截断这样的回复；不小于 1 的整数 |

小于 1 的值或小数会让插件在加载时失败。上限数的是块数，不是秒数。

回复要被截断必须满足：它由 agent loop 构建（摘要、标题等一次性调用不受影响），并且还没有任何文字、tool-call 或其他非推理块开始。第一个这样的块一出现，这次回复就不再被监视，之后的内容原样放行。未达上限的回复、上游的错误或中止、带 `replayState` 的结束，都原样通过。

截断时记一条 warning，写明 provider、模型、Session、两个计数和两个上限；agent loop 按任何 `stop` 之后的方式继续：这次回复的推理块记为这一步的 assistant 消息并显示，不执行工具；如果下一步的收件箱里有输入（子智能体的完成通知、转向消息），就开始下一步，否则结束回合。放行的回复不记日志。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节 — 点击展开</summary>

插件注册一个 `llm/stream` 监听器。对 `isAgentLoopRequest` 认得的请求，它把 `next()` 的流包进一个异步生成器：原样转发每个 chunk，并统计 block 为推理块的 `block-end`。只有在这样的 `block-end` 转发之后才会截断，所以不会留下半开的块。随后生成器用 `return()` 关闭上游迭代器，这个关闭会经模型运行时的 adapter 流传到 adapter，再产出一个 `finish`：`reason: { kind: 'stop' }`，不带 `replayState`。消费者提前停止或上游抛错时，同样会执行这次关闭。

agent loop 把这个 `stop` 当作普通结束：assistant 消息记录推理块，没有 tool call 的回复完成这一步，下一步收件箱里有输入时回合循环再跑一步。没有 `replayState` 时，之后的请求把这条消息当作外来的 assistant 内容（无签名的推理文本）重放，而不是 provider 加密的推理项；pi-ai adapter 会把没有内容的 `stop` 映射成 `EMPTY_RESPONSE`，但被截断的回复有内容，而且它的 finish 来自本插件，这个映射不适用。

消费者提前返回时，pi-ai adapter 的流生成器会中止它向 provider 发出的请求（其“消费者已停止”的 abort controller），所以 provider 的 HTTP 流被取消；其他 adapter 只按它们自己对 `return()` 的处理来取消。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件：配置、`llm/stream` 监听器、统计用的生成器 |

这是 fork 本地的包，见 [`../UPSTREAM.md`](../UPSTREAM.md)。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [模型运行时](../../llm/llm/README.zh.md) — `llm/stream` waterfall 和 agent loop 的请求标记
- [Agent loop](../../core/agent-loop/README.zh.md) — `stop` 如何完成一步、什么触发下一步
- [pi-ai adapter](../../llm/llm-pi-ai/README.zh.md) — 事故发生的 provider 路径

-----

<a id="model-experience"></a>
## 模型体验

### 历史里被截断的回复

#### 模型看到什么

不会往提示里加任何文字。守卫截断一次回复后，模型的下一个请求里，这次回复是一条只含截断前输出的 `reasoning` 块（最多 16 个空块或总共 48 个）的 assistant 消息，后面是开启下一步的输入，比如子智能体的完成通知。这些块不带 provider 的重放状态，所以会对推理签名或加密的 provider 以无签名的普通推理内容送出。

#### Token 影响

没有回复被截断时为零。被截断的回复在历史里保留至多 48 个推理块，多数为空或只有一行标题，直到压缩把它们移除；比起失控回复本来会输出的 600 多个块，这很小。

#### KV Cache 影响

只追加：守卫不改任何更早的请求 token、系统提示或工具列表。被截断回复的消息是追加到历史里的普通 assistant 消息，没有被截断的回复让历史和没有守卫时完全一样。

## 已知限制与延后事项

<a id="known-limitations-and-deferred-work"></a>

- **按块数，不按时间** — 上限数的是已完成的推理块。循环得很慢、块数很少的模型，或一个块永远不结束的模型，只能等传输层自己的上限。
- **部分推理保留** — 被截断的回复保留它的推理块用于显示；这一步的 assistant 消息是普通消息，下一个请求重放它时不带 provider 的推理状态。
- **传输重试不变** — 未达上限就失败的回复（循环中途的 `TRANSPORT` 错误）由 `llm-retry` 用同一个请求重试，可能再次空转；守卫把重试当作新的回复，在上限处截断。
- **取消取决于 adapter** — provider 请求在 adapter 响应 `return()` 时取消。pi-ai adapter 靠中止自己的请求做到；其他 adapter 这个包没有核对。
- **只管 loop 请求** — 不是 agent loop 构建的一次性调用，无论输出什么都不会被截断。

<a id="dev-note"></a>
### 开发笔记

<details>
<summary>维护者的工作背景 — 点击展开</summary>

这份开发笔记不具权威性，只是未定方向和维护者备忘。已发布的行为和已接受的理由在上面的章节、包代码和链接的 Agent Note 里。

- 如果某条路径正常就会输出很多短推理块，上限可以改成按模型设置。

</details>
