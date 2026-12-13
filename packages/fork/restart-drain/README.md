---
description: "Restart drain for deploys: every turn stops at a step boundary before the process restarts, is recorded under the service home, and continues from that boundary after the start, without a continue prompt."
kind: "package-reference"
---

# @deepseek-ai/dsh-restart-drain

English | [中文](README.zh.md)

## Summary

A deploy that restarts DSH used to cut running turns mid-request or mid-tool and ask each cut Session in words to find where it stopped. With this plugin every turn stops at its next step boundary instead: the model response in flight arrives, that step's tool calls finish, and no new model request goes out. The stopped turns are written to storage under the service home before the restart, and after the start each continues from the same boundary, so its next model request is the one the drain held back.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the row; the fork bundle `@deepseek-ai/restart-drain` does. It needs the agent registry, the Session controller and the storage domain facility, and provides `ctx.restartDrain`. Subagents are suspended and continued through the subagent runtime (`ctx.subagents`) and the session query (`ctx.sessionQuery`) when the profile mounts them.

```yaml
- id: restart-drain
  name: '@deepseek-ai/dsh-restart-drain'
  config:
    ttlMs: 1200000
```

| Field | Default | Meaning |
|---|---|---|
| `ttlMs` | `1200000` (20 min, at least 60000) | Longest a drain lasts; then it releases itself as `release` would. Keep it above the deploy's `DRAIN_S` |
| `settleMs` | `30000` | Longest `commit` waits for the turns its ending sets moving (a parent whose subagent call returns) to reach a boundary |
| `delegationTools` | `['subagent']` | Tools whose call waits on a subagent |
| `waitTools` | `['wait_agent']` | Tools whose call waits for inbox input such as a child's result; a parent in one counts as delegating, and after the commit gets an empty message so the call returns |
| `resumeDelayMs` | `5000` | Pause after the start before recorded Sessions are continued |
| `resumeAttempts` | `5` | Attempts per Session while the process cannot load it (`gateway/internal`, `session/writer-held`, or a throw) |
| `resumeRetryMs` | `15000` | Pause between attempts |
| `retainMs` | `604800000` (7 days) | How long a finished record stays for the deploy's report |

The deploy scripts call the Remote namespace `restartDrain` through `POST /api/restartDrain/<method>` with `{"request":{"runId":…}}`; a run id is 1-128 letters, digits and `_.:-`:

| Method | What it does |
|---|---|
| `begin` | Starts a drain for the run: from now on every turn holds before its next model request (a new turn before its first). A repeated call returns the status; a call for another run ends the previous drain first |
| `status` | Per running Session: `parked` at a step boundary, `waiting` (only subagent calls in flight on parked or waiting descendants), or `busy`; and `quiesced` when none is busy. `restart-drain/not-draining` when the run has no drain |
| `commit` | Records every parked Session and ends its turn at the boundary; from then on a turn that reaches a boundary is recorded and ended there too. Returns the recorded Sessions and the ones still busy |
| `release` | Ends the drain without a restart: held turns go on, and the Sessions a commit ended are continued now, in this process |
| `outcome` | The run's records and whether all are settled: `resumed`, `superseded`, `left-to-parent`, `failed` (with the reason), or still `pending`/`resuming` |

`fork/deploy/upgrade-common.sh` (`drain_turns`, `resume_after_restart`) drives it for both hosts; [the runbook](../../../fork/deploy/RUNBOOK.md#what-a-restart-does-to-running-turns) describes a deploy end to end.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**The hold.** An `agent/pre-step` listener, prepended so it runs before every other step listener (compaction may call a model there), awaits the drain before calling `next()`. `agent/pre-step` runs after the previous step's model response and its tool results, so a held turn has nothing in flight. The hold ends when the drain is released or when the turn's own signal aborts, so a cancel by the owner or a parent still ends a held turn. The loop has already claimed the step's input when the hold starts; an abort returns that claim to the queue.

**Status.** A tracker folds each Session's live events (`step/start`, `assistant/message`, `tool/call`, `tool/result`, `step/end`, turn bounds) into its open step: requesting, running tools (with the open calls), or between steps. A running Session that is not held is `busy` unless every open call is a `delegationTools` or `waitTools` call and every running child (by `parentSession`) is parked or waiting; then it is `waiting`, since nothing below it moves until the drain ends.

**Commit and the record.** `commit` writes one row per held Session to the storage domain `restart_drain` (table `entries`, keyed by Session id): run id, kind, parent, tree root, preset, turn and step, the log length when it parked, the continuation's request id `untrusted:dsh-upgrade:<uuid>`, and a state. Only then does it cancel the turn with `{ kind: 'hook', reason: 'restart-drain' }` and `keepInbox`: the turn ends `aborted` before `step/start`, so the log has no partial assistant output and no unanswered tool call, the claimed input goes back to the head of the queue, and queued input stays (until the exit; see Known Limitations). A turn that went on before its row was written is marked `superseded` and left alone. After the commit, any turn that reaches a boundary (a parent woken by its child's end, an owner message) is recorded and ended the same way, once per run. When the plugin stops (the restart's exit) after a commit, it does not release the drain: each held turn is recorded and ended at its boundary as above, so its row stays `pending` for the next start instead of sending a model request the exit cuts.

**Subagents.** A parked subagent is recorded `pending` like a root and ended through `ctx.subagents.suspend()`: its turn ends the same way, and its parent gets no settlement notice, so the parent's model never reads that the child "was stopped before it finished" (after the 2026-12-12 deploy that notice, or its absence, left the job lead's four parked workers never continued and their 12-52 steps each lost). A parent idle or waiting stays as it is. One in a `waitTools` call gets an empty `retry` message at its next step during the commit's settle, so the wait returns and the parent parks and is recorded; the empty message reaches no model. A suspended child that takes input after the commit (its parent's `send_message`) parks again and is suspended again. A child the runtime cannot suspend (no runtime, or not a resident local child) is recorded `left-to-parent` before a plain cancel, and its parent decides as before. A parent waiting on a busy child stays `busy`, and the deploy's fallback covers both.

**Resume.** At start, after `resumeDelayMs`, the `pending` and `resuming` root records are continued together, then the subagent records one at a time, each after its recorded ancestors, so a nested child's parent is live again to receive its result. A root is continued through `ctx.sessionController.resolveAgent()`: the row is marked `resuming`, the agent gets an empty `retry` user message under the recorded request id at the next-step boundary with a wake, and the row is marked `resumed`. The new turn claims that message (and the head of the queue, if the held turn had claimed input), so its first model request is the held one; providers drop an empty user message. A Session that ran a model step since its record, or is running, is `superseded`. A `resuming` row whose log already holds the continuation (a crash between sending and marking) is confirmed, not sent again. A subagent is continued through the subagent runtime: its tree root is loaded through `resolveAgent()` (no turn starts), its log since the record is read through `ctx.sessionQuery`, and `ctx.subagents.deliverPrompt()` steers the same empty `retry` message into it, which restores a cold child under that root; the residency that runs it reports its result to its parent like any background child. A child that ran a model step since its record (its parent messaged it first) is `superseded`, and a log that already carries the record's request id is confirmed. Loading failures that mean "not ready", a missing runtime, an unreadable log, and a refused delivery are retried; a root or tree root the controller refuses otherwise marks the row `failed` with the code. `release` after a commit runs the same resume in the running process; a TTL expiry does what `release` does.

**Origin.** `turn-taint` reads a `retry` message with an untrusted request id as `peer:dsh-upgrade`, so a resumed turn never counts as the owner's, even when it carries the owner's queued prompt.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The service: Remote methods, the pre-step hold, commit, release, expiry, and the resume |
| [`src/drain.ts`](src/drain.ts) | One drain: run id, deadline timer, and the held turns |
| [`src/activity.ts`](src/activity.ts) | The step tracker and the parked/waiting/busy classification |
| [`src/wal.ts`](src/wal.ts) | The `restart_drain` storage domain |
| [`src/types.ts`](src/types.ts) | Wire types; the `./types` subpath |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Deploy scripts' shared helpers](../../../fork/deploy/upgrade-common.sh)
- [Runbook: upgrades and what a restart does to running turns](../../../fork/deploy/RUNBOOK.md#what-a-restart-does-to-running-turns)
- [turn-taint: turn origin](../turn-taint/README.md)

<a id="model-experience"></a>
## Model Experience

None, as a held turn sends nothing while it waits and a resumed turn, a subagent's included, starts with an empty `retry` user message that providers drop, so the next request has the history of the request the drain held back and no words about the restart. A suspended child's parent gets no settlement notice. A parent in a `waitTools` call sees that call return early (`wait_agent` answers `{"timedOut":false}` with no visible input).

#### KV Cache effect

None of its own; the resumed request extends the held request's prefix unchanged, though a long restart can outlast the provider's cache.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Busy turns are still cut** — a turn whose model request or tool call outlasts the deploy's `DRAIN_S` is cut by the restart and prompted with text by the script, as before.
- **Children of external providers never park** — ACP, Codex and Claude Code children run outside the agent loop, so their parents stay busy and are cut by the restart as before.
- **Input queued for a recorded Session is dropped at the exit** — Agent disposal at the process exit cancels the queue (the job lead's log on 2026-12-12, seq 129806), so input that waited behind a recorded turn, a message sent to a suspended child after the commit included, is not there after the restart.
- **A child whose parent was cut reports to no one** — a continued child whose direct parent was busy at the restart (cut, not recorded) and is not loaded when the child finishes loses its result, as a background child whose parent ended does.
- **Turn-start context is added again** — the resumed request is a new turn, so listeners that add context at a turn's start run again.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers. Shipped behavior and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- The empty continuation was checked against the scripted model in tests and against `llm-deepseek`'s serializer, which drops empty user messages; it has not run against the live DeepSeek API.

</details>
