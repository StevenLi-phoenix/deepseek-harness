---
description: "Profile layer for the event service's restart drain: before a deploy restarts the process every turn stops at a step boundary and is recorded, and after the start it continues from there."
kind: "package-bundle"
---

# @deepseek-ai/restart-drain

English | [中文](README.zh.md)

## Summary

This layer mounts the restart drain that both deploy paths call before they restart DSH. While a deploy drains, every turn stops before its next model request, so the model response in flight arrives and that step's tool calls finish first; no new request goes out. The stopped turns are recorded under the service home, and after the restart each one continues from the same step boundary without a "please continue" message.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

### Install into the event profile

The layer ships with this repository: `fork/deploy/setup-profile.sh` links every directory under `fork/bundles/` into `$DSH_HOME/profiles/event/node_modules/@deepseek-ai/` and writes the profile manifest, so a deploy mounts it without a per-deployment edit. To add it by hand, link it and name it at the end of `dsh.profile.bundles`.

### What you get

| Row | Package | What it mounts |
|---|---|---|
| `restart-drain` | `@deepseek-ai/dsh-restart-drain` | the Remote namespace `restartDrain` the deploy scripts call, the step-boundary hold, and the resume at start |

### What it needs

Nothing beyond the skeleton: the Session controller, the agent registry, and the storage domain facility the base bundle mounts. `ttlMs` must exceed the deploy's `DRAIN_S`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The row has no dependency on another feature layer, so it mounts last. Its `agent/pre-step` listener is prepended and holds a turn before every other step listener, including compaction, which may call a model itself. `fork/bundles/event/README.md` holds the mount order.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Restart drain package](../../../packages/fork/restart-drain/README.md)
- [Runbook: what a restart does to running turns](../../deploy/RUNBOOK.md#what-a-restart-does-to-running-turns)

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- A process without this layer drains the old way: the deploy waits for whole turns, then cuts and prompts what still runs.
