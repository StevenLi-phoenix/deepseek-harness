---
description: "event 服务的家人微信频道层：ctx.wechatGuest 和 wechat-guest 预置。"
kind: "package-bundle"
---

# @deepseek-ai/wechat-guest

[English](README.md) | 中文

## 概述

这一层挂载家人微信频道和它的 `wechat-guest` 预置。一位家人在 设置 → 家人微信 里用自己的微信绑定一个 bot，在那里和一个独立的助手聊天；这个助手能聊天、搜网页、读网页，碰不到 owner 的任何东西。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

### 装进 event profile

这一层随仓库发布：`fork/deploy/setup-profile.sh` 把 `fork/bundles/` 下的每个目录链接进 `$DSH_HOME/profiles/event/node_modules/@deepseek-ai/`，并写好 profile 清单，所以部署时不用为每台机器单独改。手动添加时，先链接，再把它写在 `dsh.profile.bundles` 末尾。

### 得到什么

| 行 | 包 | 挂载什么 |
|---|---|---|
| `wechat-guest` | `@deepseek-ai/dsh-wechat-guest` | 频道本身，绑定 bot 之前空转 |
| `preset-wechat-guest` | `@deepseek-ai/dsh-agent-preset` | `wechat-guest` 预置：人设、时间、网页搜索和读取、压缩 |

### 依赖什么

`owner-relay` 提供 `wechat-guest` 频道，根上的 `web` 服务提供搜索和读取，`wechat-settings` 提供设置页。家人用自己的微信扫那个页面上的二维码，或者在微信里打开它的链接。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

profile 按 `dsh.profile.bundles` 的顺序把所有层摊平成一份 patch 列表依次应用，`insert` 是追加，所以这一层挂在它用到的骨架行（`owner-relay`、`web`）之后、owner 的 profile patch 之前。预置整块留在这一层，因为后面的层没法往 agent 预置的插件列表里插东西。聊天 Session 的时区是频道的 `chat.timeZone`，默认 `Asia/Shanghai`；要改就在 profile patch 里写一行 `wechat-guest`，并把它设置的其他字段一并写全。挂载顺序见 `fork/bundles/event/README.md`。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [家人微信频道包](../../../packages/fork/wechat-guest/README.zh.md)
- [Owner relay 包](../../../packages/fork/owner-relay/README.zh.md)

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与后续工作

- 每个部署只有一位家人：频道一次只绑定一个微信号。
- 这个预置没有提醒、没有文件，也没有办法联系 owner；往里加工具，就扩大了一条消息或一个网页能左右的范围。
