---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-14-merge-latest-reminder-source

[English](2026-12-14-merge-latest-reminder-source.md) | 中文

## 概述

在双方历史都改动的四个持久化消息根上，把上游的 latest-reminder 来源种类并入 fork 的消息来源链。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-14-merge-latest-reminder-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-08-owner-signature-source"
    after: "119c1cf095de3cdf0121d5562f3dcb97022dd963cf33f85b6c855549021397b3"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-08-owner-signature-source"
    after: "ec69008759b957128b0b98a39b6b55e46eb6bbbd7ce80a861b51945c1a253d6a"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-08-owner-signature-source"
    after: "717f5309ed3e53f8eb280979114edd8bce69038ecb8451035a3141d9153bd5e7"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-08-owner-signature-source"
    after: "ba1a0c1fd3f709bd62a4819548ae60fda06c6296be07d7a5439ee9d654230b11"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

合并后的类型加入上游 2026-11-25-latest-reminder-source 记录引入的 latest-reminder 来源分支，没有删除或改变任一父记录已写入的来源分支。两个读取方向上，事件判别字段、消息角色和内容都不变。读取方校验来源归属但保留不认识的元数据，因此没有 latest-reminder 生产方的安装仍能读取这行提示，只是不套用该来源的专门行为。写入版本不变。

<a id="verification"></a>
## 验证

persistence-changes 把合并后的 schema 与 fork 的最新记录比较：报告的差异只有四个根上的 latest-reminder 分支。verify-persistence-changes、verify-persistence-catalog 和 verify-persistence-formats 在合并后的树上通过。

<a id="dev-note"></a>
## 开发备注

无。
