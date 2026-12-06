---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-06-merge-session-auto-resume-source

English | [中文](2026-12-06-merge-session-auto-resume-source.zh.md)

## Summary

Adds upstream's session-auto-resume source kind to the fork's message-source chain in the four persisted message roots both histories change.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

The merged types add the session-auto-resume source alternative that upstream's 2026-11-24-session-auto-resume-source record introduced, without removing or reshaping a source alternative either parent already writes. In both reader directions the event discriminators, message roles and content are unchanged. Readers validate source attribution but retain unfamiliar metadata, so an installation without the Session auto-resume bundle still reads the continuation message without applying its source-specific behavior. The writer version is unchanged.

<a id="verification"></a>
## Verification

persistence-changes compared the merged schema with the fork's tip: the only reported differences are the session-auto-resume variants of the four roots. The persistence developer, IM persistence and persistence formats suites pass, and verify-persistence-changes, verify-persistence-catalog and verify-persistence-formats pass on the merged tree.

<a id="dev-note"></a>
## Dev Note

None.
