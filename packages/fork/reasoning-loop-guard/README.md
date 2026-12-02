---
description: "Reasoning loop guard: a model response that streams reasoning blocks (16 empty or 48 in all) without ever writing text or calling a tool is cut with a plain stop, so the turn ends or takes its next input instead of looping until the transport limit."
kind: "package-reference"
---

# @deepseek-ai/dsh-reasoning-loop-guard

English | [中文](README.zh.md)

## Summary

A model that only has to wait, for background subagents say, can fall into one degenerate response: reasoning block after reasoning block, most empty or a title such as "Waiting for finder3", and never text or a tool call. In the incident behind this package one response streamed 619 reasoning blocks in 15 minutes until the transport cut it, and the retry looped again. This package counts each agent-loop response's reasoning blocks and, past a limit, cancels the provider stream and ends the response with a plain `stop`.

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

Mount one row at the profile root; its listener sees the model calls of every agent preset. The fork event bundle mounts it with the defaults below.

```yaml
- id: reasoning-loop-guard
  name: '@deepseek-ai/dsh-reasoning-loop-guard'
```

| Field | Default | Meaning |
|---|---|---|
| `maxEmptyReasoningBlocks` | `16` | Finished reasoning blocks whose text is empty or whitespace that cut a response still showing only reasoning; an integer of at least 1 |
| `maxReasoningBlocks` | `48` | Finished reasoning blocks of any content that cut such a response; an integer of at least 1 |

A value below 1 or a fraction fails the plugin at load. The limits count blocks, not seconds.

What a response must do to be cut: it is built by the agent loop (summary, title, and other one-shot calls are not touched), and no text, tool-call, or other non-reasoning block has started. The first such block ends the watch for that response, and everything after it passes through untouched. A response below the limits, an upstream error or abort, and a finish with its `replayState` all pass through unchanged.

When the guard cuts, it logs one warning naming the provider, the model, the Session, both counts, and both limits, and the agent loop continues as after any `stop`: the response's reasoning blocks are recorded as the step's assistant message and shown, no tool runs, and the loop starts another step when an input is waiting for the next step (a subagent's completion notice, steering) or ends the turn otherwise. Responses that pass through log nothing.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin registers one `llm/stream` listener. For a request that `isAgentLoopRequest` recognises it wraps `next()`'s stream in an async generator that forwards every chunk unchanged and counts `block-end` chunks whose block is a reasoning block. A cut happens only right after such a `block-end` has been forwarded, so no block is left half open. The generator then closes the upstream iterator with `return()`, which propagates through the model runtime's adapter stream to the adapter, and yields one `finish` with `reason: { kind: 'stop' }` and no `replayState`. The same close runs when the consumer stops early or the upstream throws.

The agent loop treats that `stop` as an ordinary finish: the assistant message records the reasoning blocks, a response with no tool calls completes its step, and the turn loop runs another step while the next-step inbox holds input. Without a `replayState`, a later request replays the message as foreign assistant content (unsigned reasoning text), not as the provider's encrypted reasoning items; the pi-ai adapter maps an empty `stop` to `EMPTY_RESPONSE`, but the cut response has content and its finish comes from this plugin, so that mapping does not apply.

When the consumer returns early, the pi-ai adapter's stream generator aborts the request it made to the provider (its consumer-stopped abort controller), so the provider HTTP stream is cancelled; other adapters are cancelled only as far as their own `return()` handling goes.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin: configuration, the `llm/stream` listener, the counting generator |

This is a fork-local package; see [`../UPSTREAM.md`](../UPSTREAM.md).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Model runtime](../../llm/llm/README.md) — the `llm/stream` waterfall and the agent-loop request marker
- [Agent loop](../../core/agent-loop/README.md) — how a `stop` completes a step and what starts the next one
- [pi-ai adapter](../../llm/llm-pi-ai/README.md) — the provider route of the incident

-----

<a id="model-experience"></a>
## Model Experience

### Cut response in the history

#### What the model sees

No text is added to the prompt. When the guard cuts a response, the model's next request holds that response as an assistant message made only of the `reasoning` blocks it streamed before the cut (up to 16 empty ones or 48 in all), followed by whatever input started the next step, such as a subagent's completion notice. The blocks carry no provider replay state, so a provider that signs or encrypts reasoning receives them as plain unsigned reasoning content.

#### Token effect

Zero when no response is cut. A cut response keeps up to 48 reasoning blocks, mostly empty or one-line titles, in the history until compaction removes them; that is small beside the 600 or more blocks a runaway response would otherwise stream.

#### KV Cache effect

Append-only: the guard changes no earlier request token, system prompt, or tool list. The cut response's message is an ordinary assistant message appended to the history, and a response that is not cut leaves the history exactly as without the guard.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Counts, not time** — the limits count finished reasoning blocks. A model that loops slowly with few blocks, or one that never ends a block, is cut only by the transport's own limit.
- **Partial reasoning stays** — a cut response keeps its reasoning blocks for display; the step's assistant message is a normal one, and the next request replays it without provider reasoning state.
- **Transport retries are unchanged** — a response that fails before the limits (a `TRANSPORT` error mid-loop) is retried by `llm-retry` with the same request, which may loop again; the guard sees the retry as a new response and cuts it at the limits.
- **Cancellation depends on the adapter** — the provider request is cancelled when the adapter reacts to `return()`. The pi-ai adapter does so by aborting its request; this package has not checked the other adapters.
- **Loop requests only** — a one-shot call that is not built by the agent loop is never cut, whatever it streams.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers. Shipped behavior and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- Limits could become per-model if a route legitimately streams many short reasoning blocks.

</details>
