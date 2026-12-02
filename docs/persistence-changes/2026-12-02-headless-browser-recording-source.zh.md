---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-02-headless-browser-recording-source

[English](2026-12-02-headless-browser-recording-source.md) | 中文

## 概述

新增 `headless-browser-recording` 通知消息来源：`@deepseek-ai/dsh-headless-browser` 把停止的示范录制交给最近使用浏览器的会话时写入它。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-headless-browser-recording-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-01-merge-message-sources"
    after: "f681385e40bd866a4dbade28fb6d2c94f060c7fb3accd6b339494bf227fb3f9b"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-01-merge-message-sources"
    after: "6cefb435f54c7ab6bd33d7f3f5a2f7a32c8af8e9bd4e31943c14a886643e4160"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-01-merge-message-sources"
    after: "0e8c4756e1af872f1b32fcaa77f6bb54ec3d6f76f6fbbaedc3b6a4b481372cb7"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-01-merge-message-sources"
    after: "3d4ab236e831d0d6ea8eafd7e24a6a4c39fc47010a5cb53ff5deb61e538a1eb0"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

该来源带有 `kind`、`notice` 形式和一个 `summary` 字符串。新读取方凭非空、由生产方拥有的 `kind` 接纳持久化的消息来源，会话回放不加载浏览器插件也能推导出这条消息。旧读取方保留未知的生产方来源 kind 及其 JSON 元数据。没有读取方会从来源推断权限，不含示范录制的日志不受影响。

<a id="verification"></a>
## 验证

pnpm exec vitest run scripts/im-persistence.spec.ts：3 个测试通过。它们编码并严格解码已发布的 V4 行，经当前目录还原，并在不加载任一生产方的情况下推导消息，分别覆盖没有生产方来源、IM relay 来源和 `{kind: 'headless-browser-recording', form: 'notice'}` 来源。pnpm exec vitest run packages/browser-use/headless-browser/tests/teach-tools.spec.ts packages/browser-use/headless-browser/tests/teach.spec.ts 覆盖通知内容及其投递。

<a id="dev-note"></a>
## 开发备注

无。
