---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-08-owner-signature-source

English | [中文](2026-12-08-owner-signature-source.zh.md)

## Summary

Adds the `owner-signature` instructions message source that `@deepseek-ai/dsh-owner-signature` writes once per root Session to say whose words count as the owner's.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

The source carries its `kind` and the `instructions` form. New readers admit a durable message source by its non-empty producer-owned `kind`, and Session replay derives the message without loading the plugin. Old readers preserve an unknown producer source kind with its JSON metadata. No reader infers authority from the source, and logs from Sessions without the plugin are unchanged.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/fork/owner-signature covers the message: it reaches the model once per root Session after the prompt, is read back from the Session log, and is absent from subagent Sessions. pnpm run verify-persistence-changes and pnpm run verify-persistence-catalog pass with this record.

<a id="dev-note"></a>
## Dev Note

None.
