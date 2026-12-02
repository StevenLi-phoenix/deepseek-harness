---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-02-headless-browser-recording-source

English | [中文](2026-12-02-headless-browser-recording-source.zh.md)

## Summary

Adds the `headless-browser-recording` notice message source that `@deepseek-ai/dsh-headless-browser` writes when it hands a stopped teach recording to the session that used the browser last.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

The source carries its `kind`, the `notice` form, and a `summary` string. New readers admit a durable message source by its non-empty producer-owned `kind`, and Session replay derives the message without loading the browser plugin. Old readers preserve an unknown producer source kind with its JSON metadata. No reader infers authority from the source, and logs without teach recordings are unchanged.

<a id="verification"></a>
## Verification

pnpm exec vitest run scripts/im-persistence.spec.ts: 3 tests passed. They encode and strictly decode released V4 rows, restore them through the current catalog, and derive messages without loading either producer, with no producer source, with an IM relay source, and with a `{kind: 'headless-browser-recording', form: 'notice'}` source. pnpm exec vitest run packages/browser-use/headless-browser/tests/teach-tools.spec.ts packages/browser-use/headless-browser/tests/teach.spec.ts covers the notice and its delivery.

<a id="dev-note"></a>
## Dev Note

None.
