---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-24-session-auto-resume-source

English | [中文](2026-11-24-session-auto-resume-source.zh.md)

## Summary

Adds the `session-auto-resume` message source kind, which the optional Session auto-resume bundle writes on the continuation `user/message` it sends to a Session a Host restart interrupted.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Existing records remain valid; no existing variant changes. MessageSource is merge-extensible and every reader falls through an unknown kind: model request reconstruction keeps the message as user input, and the Web Chat shows it as a generic Turn-trigger row titled “Execution requested”. An older reader therefore interprets a newer log safely, and a newer reader reads every older log unchanged.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/session-auto-resume: the Loader composition test resumes an interrupted Session through the production agent loop, and the model request carries the continuation message with source kind session-auto-resume.

<a id="dev-note"></a>
## Dev Note

None.
