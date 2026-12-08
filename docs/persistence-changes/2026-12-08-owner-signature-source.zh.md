---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-08-owner-signature-source

[English](2026-12-08-owner-signature-source.md) | 中文

## 概述

新增 `owner-signature` instructions 消息来源：`@deepseek-ai/dsh-owner-signature` 在每个根 Session 里写一次，说明哪些话算主人的。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-08-owner-signature-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-06-merge-session-auto-resume-source"
    after: "f81a3ec2db70e260e81f8bbf94bf5c1a2d22adfc0a3e908e600c42d64e20de8f"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-06-merge-session-auto-resume-source"
    after: "18b7c35a3513357a150fb5bfc97c28fece1dc35ea94d38103aa9fc54ab781af8"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-06-merge-session-auto-resume-source"
    after: "cd10936daad9e98dc630b31bcaefc1396f90a7688cbde6d433880bf31ae40534"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-06-merge-session-auto-resume-source"
    after: "70e47a949ff052fb21be752bad30466810a78a05528e82a534076f94c9fbe4f0"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

该来源带有 `kind` 和 `instructions` 形式。新读者按非空的、由生产者拥有的 `kind` 接纳持久化的消息来源，Session 回放无需加载该插件即可还原这条消息。旧读者会连同 JSON 元数据保留未知的生产者来源 kind。没有读者会从来源推断权限，没有该插件的 Session 日志不变。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/fork/owner-signature 覆盖这条消息：它在每个根 Session 的 prompt 之后只送达模型一次，能从 Session 日志读回，subagent Session 里没有。pnpm run verify-persistence-changes 和 pnpm run verify-persistence-catalog 在加入本记录后通过。

<a id="dev-note"></a>
## 开发备注

无。
