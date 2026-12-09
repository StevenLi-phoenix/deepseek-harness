---
description: "event 服务的重启前排空层：部署重启进程前，每个回合停在步骤边界并记下来，重启后从那里接着做。"
kind: "package-bundle"
---

# @deepseek-ai/restart-drain

[English](README.md) | 中文

## 概述

这一层挂载两条部署路径在重启 DSH 前调用的 restart drain。部署排空期间，每个回合都停在下一个模型请求之前，所以正在等的模型回复会先到、这一步的工具调用会先做完；不会发出新的请求。停下的回合记在服务目录里，重启后每个回合从同一个步骤边界接着做，不注入“请继续”之类的消息。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

### 装进 event profile

这一层随仓库发布：`fork/deploy/setup-profile.sh` 会把 `fork/bundles/` 下的每个目录链接进 `$DSH_HOME/profiles/event/node_modules/@deepseek-ai/`，并写好 profile 清单，所以部署时不用逐台改动。手动加入就自己建链接，把名字加到 `dsh.profile.bundles` 末尾。

### 这一层挂载什么

| 行 | 包 | 挂载什么 |
|---|---|---|
| `restart-drain` | `@deepseek-ai/dsh-restart-drain` | 部署脚本调用的 Remote 命名空间 `restartDrain`、步骤边界上的等待，以及启动时的续跑 |

### 它依赖什么

只依赖骨架：base bundle 挂载的 Session controller、agent 注册表和 storage domain。`ttlMs` 必须大于部署的 `DRAIN_S`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

这一行不依赖别的功能层，所以挂在最后。它的 `agent/pre-step` 监听器用 prepend 注册，在其他所有步骤监听器（包括自己可能调用模型的压缩）之前让回合停下。挂载顺序写在 `fork/bundles/event/README.md`。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [restart-drain 包](../../../packages/fork/restart-drain/README.zh.md)
- [运行手册：重启对正在跑的回合做了什么](../../deploy/RUNBOOK.md#what-a-restart-does-to-running-turns)

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与后续工作

- 没有这一层的进程按老办法排空：部署等整个回合结束，到时间后打断仍在跑的回合并用文字提示续上。
