---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-26-merge-browser-screenshot-css-viewport

English | [中文](2026-12-26-merge-browser-screenshot-css-viewport.zh.md)

## Summary

Adds upstream's screenshot-viewport coordinateSpace to the fork's message-source chain in the four persisted message roots both histories change.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

The merged types add the optional attachment coordinateSpace that upstream's 2026-12-16-browser-screenshot-css-viewport record introduced, on top of the fork's message-source alternatives; no existing source alternative or field is removed or reshaped. Readers of the previous version still read every persisted event, and same-version is chosen because the added field is optional.

<a id="verification"></a>
## Verification

persistence-changes compared the merged schema with the fork tip and reported only the four coordinateSpace optional-property additions, all same-version allowed; verify-persistence-changes, verify-persistence-catalog and verify-persistence-formats pass after this record.

<a id="dev-note"></a>
## Dev Note

None.
