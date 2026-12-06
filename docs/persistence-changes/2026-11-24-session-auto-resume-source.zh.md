---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-24-session-auto-resume-source

[English](2026-11-24-session-auto-resume-source.md) | 中文

## 概述

新增 `session-auto-resume` 消息来源类型，可选的会话续跑 bundle 在向被 Host 重启中断的会话发送继续 `user/message` 时写入它。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-24-session-auto-resume-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-02-headless-browser-recording-source"
    after: "f364266408b93ad51b14f8b7988e5ff9810803dd15bbbd4d4ac78638b3f44be3"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-02-headless-browser-recording-source"
    after: "c95b5ee3d44128efab370cd931e74f8fd01d0dc9eab5c612fe5b3e4629709e53"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-02-headless-browser-recording-source"
    after: "ed1fce6e2338449cc164d9881d11b368cf5d6d118f5115bd820f014effc7c341"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-02-headless-browser-recording-source"
    after: "e1108e6386a1beff598a0a131994e64d03eff49c2e3602f776296b9cbc407473"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效，现有变体均未改变。MessageSource 可通过声明合并扩展，所有读取方都会对未知类型走默认分支：模型请求重建把该消息作为用户输入保留，Web 对话界面把它显示为标题为“收到执行请求”的通用回合触发行。因此旧读取方可以安全解读新日志，新读取方读取旧日志的方式不变。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/session-auto-resume：Loader 组合测试通过生产 agent loop 恢复被中断的会话，模型请求携带来源类型为 session-auto-resume 的继续消息。

<a id="dev-note"></a>
## 开发备注

无。
