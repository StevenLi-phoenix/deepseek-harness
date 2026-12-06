---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-06-merge-session-auto-resume-source

[English](2026-12-06-merge-session-auto-resume-source.md) | 中文

## 概述

在双方历史都改动的四个持久化消息根上，把上游的 session-auto-resume 来源种类并入 fork 的消息来源链。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-06-merge-session-auto-resume-source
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

合并后的类型加入上游 2026-11-24-session-auto-resume-source 记录引入的 session-auto-resume 来源分支，没有删除或改变任一父记录已写入的来源分支。两个读取方向上，事件判别字段、消息角色和内容都不变。读取方校验来源归属但保留不认识的元数据，因此没有装 Session 自动续接 bundle 的安装仍能读取续接消息，只是不套用该来源的专门行为。写入版本不变。

<a id="verification"></a>
## 验证

persistence-changes 把合并后的 schema 与 fork 的最新记录比较：报告的差异只有四个根上的 session-auto-resume 分支。持久化开发者字段、IM 持久化和持久化格式测试通过，verify-persistence-changes、verify-persistence-catalog 和 verify-persistence-formats 在合并后的树上通过。

<a id="dev-note"></a>
## 开发备注

无。
