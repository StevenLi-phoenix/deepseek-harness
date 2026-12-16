---
description: "Nyx 桌面伴侣的设备链路：Mac 经 `nyx/attach` 接入，声明自己服务的 Session，把 `nyx` 预设里 Agent 的原生 CUA 连接转给那台 Mac 上的官方 helper。"
kind: "package-reference"
---

# @deepseek-ai/dsh-nyx-device

[English](README.md) | 中文

## 概述

Nyx 是主人 Mac 上的桌面伴侣，连着远端的 DSH Host。这个包是它电脑操作能力的 Host 一半。Mac 应用打开 Remote 流 `nyx/attach`，说明自己服务哪些 Session，再把原生 CUA 连接转进 Mac 上未改动的 `dsh-cua-native` helper。`./cua` 子路径是 `nyx` 预设的电脑操作 provider：官方 CUA 工具（`installCua`），只是原生通道工厂改为打开这些转发连接，而不在 Host 上启动 helper。链路断开时，它承载的连接一起结束；不排队，也不重放到下一条链路。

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

中枢挂在根上，provider 挂在一个预设里、放进隔离 `computerUse` 和 `cuaAccess` 的 group；fork bundle `@deepseek-ai/nyx` 两件都做了。

```yaml
- id: nyx-device
  name: '@deepseek-ai/dsh-nyx-device'
# inside the preset's plugins:
- id: computer-use
  name: cordis:group
  group: true
  isolate: { computerUse: true, cuaAccess: true }
  config:
    - id: computer-use-registry
      name: '@deepseek-ai/dsh-computer-use'
    - id: nyx-cua
      name: '@deepseek-ai/dsh-nyx-device/cua'
```

| 字段（中枢） | 默认值 | 含义 |
|---|---|---|
| `heartbeatMs` | `10000` | 设备多久发一次 `heartbeat` |
| `deadlineMs` | `30000` | 静默超过这么久，Host 以 `nyx/heartbeat-timeout` 断开链路 |
| `maxLineBytes` | `65536` | 一条上行 `channel-data` 的 `line` 最长字节数；流的上行容量可能让 `welcome` 里的值更小 |
| `window` | `4` | 设备最多可以有多少条未确认的上行 `channel-data` |

provider 沿用官方 CUA 设置（`maxResponseBytes`、各种超时、遍历上限），只固定 `helperPath` 和 `agentPreset`：Host 上没有 helper，工具也只注册给自己所在预设的 Agent。

### `nyx/attach` 流

设备像 Web 客户端那样认证（启动 token 换 cookie），在 `/api/remote.mux` 上用 `{"args":{}}` 打开流。每条上行都会校验；不合法的一条会让流以 `nyx/protocol` 结束。

| 方向 | 条目 | 字段 |
|---|---|---|
| 上行 | `hello`（第一条，只发一次） | `protocol: 1`、`device {id, name, os, app}`、`capabilities {cua?: {runtime: 'dsh-cua-native', protocol: 1}, record?}` |
| 下行 | `welcome` | `generation`、`heartbeatMs`、`deadlineMs`、`maxLineBytes`、`window` |
| 上行 | `sessions` | `sessionIds`（最多 64 个）：这台设备服务的 Session，整体替换上一份 |
| 上行 | `targets` | `targets`（最多 256 个）：绑定的窗口（`deviceId`、`bundleId`（未知时为空串）、`appName`、`pid`、`pidStartedAt`、`windowId`、`title`、`bounds`、`scale`、`availability`、可选的 `sessionId`），供 `nyx/devices` 展示，也是给模型的窗口列表 |
| 上行 / 下行 | `heartbeat` | `seq`；Host 原样回显 |
| 下行 | `channel-open` | `channel`、`sessionId`（绑定的 Session）、`agentSessionId`、`config`（helper 协议 1 hello 的字段，`recentActivityWindowMs: 'off'`） |
| 上行 | `channel-ready` | `channel`：helper 接受了 hello |
| 下行 | `channel-data` | `channel`、`line`：一行请求，不带换行符 |
| 上行 | `channel-data` | `channel`、`line`、`more?`：一行回复；`more` 为 true 时是其中一段 |
| 下行 | `ack` | `count`：这条链路上至今收到的上行 `channel-data` 条数 |
| 下行 | `channel-close` | `channel`：关闭 helper 连接 |
| 上行 | `channel-closed` | `channel`、`reason?` |

同一设备 id 再次接入时，流以 `nyx/replaced` 结束；静默超过 `deadlineMs` 以 `nyx/heartbeat-timeout` 结束；协议错误以 `nyx/protocol` 结束。`nyx/devices` 列出在线设备及其 generation、绑定的 Session、窗口和打开的通道。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

**绑定。** CUA 原生通道工厂拿不到 Agent，所以在 `tools/execute` 里把这次工具调用的 Agent 存进 `AsyncLocalStorage`。`openChannel` 先看 Agent 自己的 Session，再逐级看子智能体的父 Session（`header.origin === 'subagent'`、`header.parentSession`，最多 32 层），在声明过其中之一的最新链路上打开通道。一条链路都没有时立刻以 `DEVICE_OFFLINE` 失败，没有链路服务它时以 `DEVICE_NOT_BOUND` 失败；不在工具调用里的调用（权限页面）也是 `DEVICE_NOT_BOUND`。

**代际。** 每个被接受的 `hello` 建一条新 generation 的链路。同一设备 id 的第二个 `hello` 会顶掉旧链路：旧链路的通道以 `DEVICE_LINK_REPLACED` 失败，旧流以 `nyx/replaced` 结束。链路以其他方式结束时，通道以 `DEVICE_LINK_LOST` 失败；设备主动关闭的通道以 `DEVICE_CHANNEL_CLOSED` 失败。通道的行只存在于它所在的链路上，后来的链路看不到；原生客户端读到的是失败码，所以模型会被告知重新获取句柄。

**流控。** Gateway 每条流最多缓存 256 KiB 上行，超出就以 `gateway/uplink-overflow` 结束流，而一张截图的回复有好几 MiB。所以设备按 `welcome.maxLineBytes` 把回复切段，除最后一段外都带 `more: true`，并且最多保留 `window` 条未确认的上行 `channel-data`；Host 用累计的 `ack` 确认。`maxLineBytes` 会调小到让 `window` 条、每个字符都被转义的条目仍放得进流的容量。通道仍对拼好的整行执行 provider 的 `maxResponseBytes`。

**provider。** `./cua` 调用官方 `installCua`：`capabilities` 去掉 `activate`、`launchApp`、`paste`、`toggleMouse`，`systemInput: false`、`heldInputState: true`、`acceptsPidSelector: true`，指引是官方 macOS 指引（`macosGuidance('raw', false, false)`：没有活动提示，没有系统输入），再加窗口规则。Linux Host 不安装只支持 darwin 的 `@deepseek-ai/dsh-cua-macos`，所以这段文字以快照 `src/macos-guidance.ts` 发布，由 `tests/gen-macos-guidance.ts` 生成；与官方包不一致时 `tests/cua.spec.ts` 会失败。`@deepseek-ai/dsh-cua` 和 macOS 包是开发依赖，因为 fork 包不能在运行时依赖实验包；安装好的产品自带 `dsh-cua`。`agentPreset` 固定为 `false`，原始 `cua` 工具只注册在 provider 自己的作用域；填预设 id 会给那个预设以外的每个 Agent 注册 `cua_run_code`。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 中枢：`nyx/attach`、`nyx/devices`、链路接入与替换、`openChannel` |
| [`src/link.ts`](src/link.ts) | 一条设备链路：generation、绑定的 Session、窗口、通道、确认 |
| [`src/channel.ts`](src/channel.ts) | 一条原生连接，作为链路上的 `NativeChannel` |
| [`src/budget.ts`](src/budget.ts) | `welcome.maxLineBytes` 给出的单行预算 |
| [`src/queue.ts`](src/queue.ts) | 下行队列；相邻的确认合并成一条 |
| [`src/wire.ts`](src/wire.ts) | 上行条目校验 |
| [`src/types.ts`](src/types.ts) | 线路类型；`./types` 子路径 |
| [`src/cua.ts`](src/cua.ts) | `nyx` 预设的 CUA provider；`./cua` 子路径 |
| [`src/windows.ts`](src/windows.ts) | `nyx:bound-windows` 运行时上下文的文字 |
| [`src/macos-guidance.ts`](src/macos-guidance.ts) | 生成的官方 macOS 指引快照 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [fork bundle `nyx`](../../../fork/bundles/nyx/README.zh.md)
- [CUA 工具](../../experimental/cua/README.zh.md)
- [macOS CUA provider](../../experimental/cua-macos/README.zh.md)

<a id="model-experience"></a>
## 模型体验

### 在绑定的 Mac 窗口上操作电脑

#### 模型可见内容

`nyx` 预设的 Agent 拿到官方原始 `cua` 工具和 [macOS provider 的指引](../../experimental/cua-macos/README.zh.md#model-experience)（关闭活动提示和系统输入），后面接一节 "Remote Mac"：只能操作在 Nyx 里绑定的窗口；始终传 `windowId`；没有 `activate`、`launchApp`、`paste`、`toggleMouse` 和系统输入；输入文字用 `setValue`，或先 `selectText` 再 `performAction(…, 'AXSelectedText', text)`；遇到 `WINDOW_INVALIDATED`、`REQUIRES_FOREGROUND`、`UNSUPPORTED_SCOPE`、`WINDOW_REQUIRED` 或 `REQUIRES_KEY_WINDOW` 就停下来告诉主人；`DEVICE_*` 错误之后重新 `getApp`。运行时上下文条目 `nyx:bound-windows` 列出绑定到这段对话的窗口（应用名、加引号的标题、`windowId`、`pid`、可用状态；超过 120 个字符的标题截短，并注明是来自 Mac 的数据），或者说明还没有绑定窗口、没有设备服务这段对话。连接打不开时，模型收到的是官方工具的错误，带 `DEVICE_*` 码和说明。其他预设都看不到这些。

#### Token 影响

工具 schema 和指引给 `nyx` Agent 的每个请求增加模型输入，其中 Remote Mac 一节约 1,520 个字符（按 `ceil(字符数 / 4)` 约 380 token）；结果和截图像官方工具那样进入历史。

#### KV Cache 影响

指引是预设固定的一段 system prompt，回合之间不变。窗口列表是运行时上下文：主人绑定或关闭窗口、设备连上或断开时，下一个请求带上这一条的更新。结果追加到历史。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **没有活动提示**：helper 的近期活动监视是关的（`recentActivityWindowMs: 'off'`），主人碰过模型读过的窗口时，模型不会被告知。
- **一个 Session 一台设备**：两台设备声明同一个 Session 时，以最新的链路为准。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是不具权威性的工作上下文：尚未决定的探索方向与维护者备注。已交付的行为与既定理由以上文、包代码和相关 Agent Note 为准。

- Mac 端（Swift）负责窗口范围和拒绝的方法；这个包只把它们讲给模型听。

</details>
