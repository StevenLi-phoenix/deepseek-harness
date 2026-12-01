---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-01-merge-message-sources

[English](2026-12-01-merge-message-sources.md) | 中文

## 概述

在上游和分支确认历史共有的四种持久化消息根中，合并两边的来源类型。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-01-merge-message-sources
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-27-notify-learning-source"
    after: "56fe75f645a6b5da0dda26f05babec8b018c72e51c164028fb707ec30ea1e83a"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-27-notify-learning-source"
    after: "bbf06512f30127acb1ad12c2807562756eb1e1b82e950237a4e2498f90171303"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-27-notify-learning-source"
    after: "d59ba08457fc2a7512025859e3d773114f06f59f625d353a26a9f3e94de8c347"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-27-notify-learning-source"
    after: "b3ffc7babd3132a3700514847621e2a32e1b572f5f147a4eefd026dfa6270415"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

合并类型加入两边的来源分支，不删除或改变任一父提交已写出的来源分支。上游加入 im、plugin-reference 和 todo-reminder，后两种包含各自的上下文形式分支。两个读取方向的事件区分字段、消息角色和内容均不变。读取端验证来源归属，但保留不熟悉的元数据；没有生产方插件的安装仍可读取消息，而不会应用该插件针对某个来源的行为。写入版本不变。

<a id="verification"></a>
## 验证

persistence-review 将合并的 schema 与两个父提交分别比较；规范事件信封、插件引用及待办提醒套件共通过 280 个测试。

<a id="dev-note"></a>
## 开发备注

无。
