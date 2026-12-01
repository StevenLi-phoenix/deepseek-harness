---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-01-merge-message-sources

English | [中文](2026-12-01-merge-message-sources.zh.md)

## Summary

Combines the upstream and fork source kinds in the four persisted message roots shared by their acknowledgement histories.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

The merged types add source alternatives from both parents without removing or reshaping a source alternative already written by either. The upstream additions are im, plugin-reference, and todo-reminder; plugin-reference and todo-reminder include their context-form variants. In both reader directions the event discriminators, message roles and content are unchanged. Readers validate source attribution but retain unfamiliar metadata; an installation without the producing plugin can still read the message without applying that plugin’s source-specific behavior. The writer version is unchanged.

<a id="verification"></a>
## Verification

persistence-review compared the merged schema with both parents. The canonical envelope, plugin reference, and todo reminder suites passed 280 tests.

<a id="dev-note"></a>
## Dev Note

None.
