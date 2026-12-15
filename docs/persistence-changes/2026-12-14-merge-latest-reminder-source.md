---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-14-merge-latest-reminder-source

English | [中文](2026-12-14-merge-latest-reminder-source.zh.md)

## Summary

Adds upstream's latest-reminder source kind to the fork's message-source chain in the four persisted message roots both histories change.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

The merged types add the latest-reminder source alternative that upstream's 2026-11-25-latest-reminder-source record introduced, without removing or reshaping a source alternative either parent already writes. In both reader directions the event discriminators, message roles and content are unchanged. Readers validate source attribution but retain unfamiliar metadata, so an installation without the latest-reminder producer still reads the advisory line without applying its source-specific behavior. The writer version is unchanged.

<a id="verification"></a>
## Verification

persistence-changes compared the merged schema with the fork's tip: the only reported differences are the latest-reminder variants of the four roots. verify-persistence-changes, verify-persistence-catalog and verify-persistence-formats pass on the merged tree.

<a id="dev-note"></a>
## Dev Note

None.
