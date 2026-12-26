---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-26-merge-browser-screenshot-css-viewport

[English](2026-12-26-merge-browser-screenshot-css-viewport.md) | 中文

## 概述

在上游的截图视口 coordinateSpace 之上，把上游的 2026-12-16-browser-screenshot-css-viewport 变更接入 fork 的消息来源链，覆盖双方历史都改过的四个持久化消息根。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-26-merge-browser-screenshot-css-viewport
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-14-merge-latest-reminder-source"
    after: "56ee6a6172952b3234a325c82ddf2abdde67f3af18a7edd7b7e6f4467da90572"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-14-merge-latest-reminder-source"
    after: "90c2b7f28ba9b87630dc19b7d2e18b36a0ce44ac36557490d10a8ab5cb48ab0c"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-14-merge-latest-reminder-source"
    after: "d7f38f604f41f0bf182a587a03f3c070a775cceba59ae249da7f4e3300350389"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-14-merge-latest-reminder-source"
    after: "50f09c7c1a90e8fe2b17754a35b494fd6a77926caccd45b215c66635ae012064"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

合并后的类型在上游 2026-12-16-browser-screenshot-css-viewport 记录引入的可选 attachment coordinateSpace 之上保留 fork 的消息来源分支；没有移除或改变任何既有的来源分支或字段。旧版本的读取方仍能读取每个已持久化的事件，且新增字段是可选的，因此选择 same-version。

<a id="verification"></a>
## 验证

persistence-changes 把合并后的 schema 与 fork 的 tip 对比，只报告了四个 coordinateSpace 可选属性新增，均为 same-version 允许；在本记录之后 verify-persistence-changes、verify-persistence-catalog 和 verify-persistence-formats 通过。

<a id="dev-note"></a>
## 开发备注

无。
