---
description: "One relay of a Session's final answer to the owner (ctx.ownerRelay): channels such as the WeChat chat and the Bilibili account's messages claim their Sessions, one rule set decides at each turn end, an answer a channel cannot deliver falls back to ctx.ownerNotifier labelled with its origin, and the event bus skips claimed Sessions."
kind: "package-reference"
---

# @deepseek-ai/dsh-owner-relay

English | [中文](README.zh.md)

## Summary

One place decides what you hear when one of your agent's Sessions finishes a turn. Channels such as the WeChat chat and the Bilibili account's messages claim the Sessions they carry; at every turn end the relay applies the same rules (a turn you stopped or an exact `NO_REPLY` sends nothing, an unfinished turn adds a warning with its reason) and hands the answer to the claiming channel. An answer a channel cannot deliver comes to WeChat instead, labelled with where it came from, and the event bus never reports a claimed Session a second time.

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

Mount the relay at the profile root before its channels. The event bundle mounts it before the event bus. The relay reads `ctx.ownerNotifier` (from [`@deepseek-ai/dsh-wechat`](../wechat/README.md)) only to deliver an answer.

```yaml
- id: owner-relay
  name: '@deepseek-ai/dsh-owner-relay'
```

Set `config.jobLeadSessionId` in a private profile overlay to seed the persistent root on the `job-lead` preset. Without an ID, this route is off. The relay takes the last assistant text of each job-lead turn (a final `NO_REPLY` gives nothing) and passes it to the main agent through `ownerNotifier.tellMainAgent` in two ways, so the number of main-agent turns depends on time, not on how many answers the lead writes:

| Part of the answer | When the main agent gets it | Config key (default) |
|---|---|---|
| Each line that begins with `OWNER:` (an employer step, a verification, a decision, or a deadline inside 24 hours, which only the owner can take) | At once; lines that arrive within the window after a forward wait and go together at its end | `jobLeadOwnerCoalesceMs` (300000, 5 minutes) |
| Everything else | As one digest, the newest held answer with the number of earlier ones, once the lead has had no running turn for `jobLeadQuietMs`, or `jobLeadDigestMaxMs` after the first held answer while the lead keeps running | `jobLeadQuietMs` (900000, 15 minutes), `jobLeadDigestMaxMs` (14400000, 4 hours) |

A held answer that is not the newest is not forwarded; it stays in the job lead's Session log, which the digest names and the Web UI shows. A forward the main agent cannot take is logged and kept: owner lines go again when their window ends, a digest after `jobLeadDigestMaxMs`. There is no direct notification or fallback to the owner. `config.jobLeadMaxForwardBytes` caps each forwarded text (including any failure detail) at a UTF-8 byte limit, 8192 bytes by default; a shortened text ends in `…[truncated N bytes]`. Raw tool results are not forwarded.

When a job-lead turn ends with the structured context-overflow code, the relay switches to a fresh Session in the same directory and preset and sends a brief prompt to continue from the job repo, tracker, and issues. It archives the old Session without deleting or renaming its log; if activity prevents archiving, it closes only the Agent, leaving any schedules attached and reporting their IDs. The profile patch is never edited: the relay atomically saves the current target and reset history in `$DSH_HOME/data/owner-relay/job-lead.json` and reads it at startup ahead of the profile seed. The relay performs at most one reset per 30 minutes and three per rolling 24 hours, and sends each reset notice and the first denial at the daily limit only to the main agent.

### When to choose it

Choose it when a plugin owns Sessions whose final answers should reach the owner over a channel of its own. Avoid it for reports about Sessions no channel claims (the event bus's result and reminder notes) and for notices that are not a turn's answer (a login or risk-control notice): send those to `ctx.ownerNotifier` directly.

### The rules

The relay keeps every assistant text of the running turn of each claimed Session (text parts only, oldest first) and decides when the turn ends. All of them go out in order (`text` joins them with a blank line, `parts` keeps them apart; WeChat sends one message each); a message that answers `NO_REPLY` is left out, so a report followed by `NO_REPLY` still reaches the owner:

| Turn end | What the claiming channel gets |
|---|---|
| `aborted` with cause `user` (WeChat `/stop`, the Web UI's stop) | Nothing: the owner already knows |
| Every text exactly `NO_REPLY` | Nothing |
| `completed` with text | The texts of the turn |
| `completed` without text | Nothing |
| Any other end (`error`, `aborted` for another cause, `max-tokens`, `interrupted`) | The text, if any, then `⚠️ 本轮未完成（<kind>）`, plus `原因：<code>: <message>` under it for an `error`; the warning opens with `UNFINISHED_WARNING` of the `./rules` subpath, which a channel such as `wechat-guest` finds to word it for its reader |

### The service

| Member of `ctx.ownerRelay` | Meaning |
|---|---|
| `registerChannel(channel)` | Adds a channel; returns a disposer that removes it and releases every Session it claimed. A second channel of the same name throws. |
| `claim(sessionId, channelName)` | That channel relays the Session's turns from now on; a claim by another channel moves to it. |
| `release(sessionId)` | Stops relaying the Session; returns whether it was claimed. |
| `ownerOf(sessionId)` | The claiming channel's name, or `undefined`. |

A channel (`RelayChannel`) has a `name`, `deliver(answer)`, the optional hooks `onTurnStart`, `onTurnEnd`, and `onTurnSettled`, and an optional `fallbackLabel`. The answer carries `sessionId`, `text` (what the owner gets), `outcome`, and `detail` (the failure reason). `deliver` resolves `sent` (sent or durably queued) or `kept` (the channel chose not to send, such as a Bilibili turn no wake started) and rejects when it could not deliver. The relay calls `onTurnStart` at `turn/start`; at `turn/end` it calls `onTurnEnd(sessionId, ended)`, then `deliver` in the same tick, then `onTurnSettled` once `deliver` and any fallback finished. With nothing to send, `onTurnSettled` follows `onTurnEnd` at once. `ended` is the relay's decision for the turn: `answer` (a `deliver` follows), `silent` (the final text is `NO_REPLY`), `stopped` (the owner stopped the turn), or `empty` (a completed turn without text), so a channel that tracks state per turn knows how it ended even when nothing is delivered.

When `deliver` rejects, the relay sends `ctx.ownerNotifier` the note `↪️ 这条回答没能从原渠道发出，改发这里`: the answer, `原因：<error>` under it, and the channel's `fallbackLabel` as the note's `origin`, which the WeChat chat Session's copy names as its sender. A channel without a label is the notifier's own, so its failure is only logged.

Claims live in memory. Each channel claims its stored Sessions again when it registers, claims a new Session before its first prompt, and loses its claims when it unregisters. The fork event profile has two channels:

| Channel | Plugin | Claims | Delivers | `fallbackLabel` |
|---|---|---|---|---|
| `wechat` | `@deepseek-ai/dsh-wechat` | Every chat Session it remembers (current and earlier ones) | A WeChat reply; an earlier chat Session's answer is also copied into the current one | None: it is the notifier |
| `bili-dm` | `@deepseek-ai/dsh-bili` | The account's Sessions | Replies through bili-svc's Reply Gate for a turn the owner's own Bilibili messages started (`kept` otherwise); what the Gate holds or blocks goes to WeChat with its reason and the label | `the Bilibili account's Session (its answer could not go out as a Bilibili message)` |

`@deepseek-ai/dsh-event-bus` asks `ownerOf()` before it follows a reminder or monitor turn, so a claimed Session's turn reaches the owner once, through its channel.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`OwnerRelay` is a Cordis service (`ctx.ownerRelay`) that listens to `session/event` and ignores every Session nobody claimed. For a claimed Session it stores the text of every `assistant/message` of the turn in order (`contentText`: text parts joined, a message without text is skipped) and, at `turn/end`, takes them and applies `decideRelay`. The hooks are called synchronously from the event, each inside its own `try`, so a failing hook is logged and never stops the relay; `deliver` is called before the first `await`, which lets a channel read per-turn state that `onTurnEnd` just set; `onTurnEnd` receives `decision.kind` as its second argument. Deliveries run in the background and teardown waits for them. A Session claimed by a channel that is not registered is logged and skipped.

Every decision is logged at info level with the Session id and the reason, never the text: `owner-relay: Session <id> ended a turn (<outcome>); relaying <n> chars through <channel>`, the reason nothing is relayed (`the owner stopped`, `that answered NO_REPLY`, `without text`), and `<channel> sent` or `kept the answer`. A rejected delivery and every fallback outcome are logged at warn or info.

The relay depends on `@deepseek-ai/dsh-event-bus` for `failureDetail` and `isSilentReply` (its `./prompt` subpath) and the `OwnerNotifier` contract, so the bus reads `ctx.ownerRelay` through a structural `ownerOf()` view instead of importing this package. `@deepseek-ai/dsh-wechat` and `@deepseek-ai/dsh-bili` import its types only and register through an `inject: ['ownerRelay']` child plugin; `bili`, which has a browser half, keeps it a development dependency.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The service: channels, claims, the event follower, delivery, fallback, and logs |
| [`src/job-lead.ts`](src/job-lead.ts) | The job-lead route: its state, `tellMainAgent`, and the replacement of an overflowed Session |
| [`src/job-lead-reports.ts`](src/job-lead-reports.ts) | What the main agent hears from the job lead: `OWNER:` lines at once within a coalescing window, the rest as one digest when the lead goes quiet |
| [`src/rules.ts`](src/rules.ts) | Pure rules: `contentText`, `decideRelay`, and the fallback note |

This is a fork-local package; see [`../UPSTREAM.md`](../UPSTREAM.md). Unit tests drive the service with channel doubles; the wechat, event-bus, and bili tests mount it with the real plugins.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [WeChat channel](../wechat/README.md) — the `wechat` channel and `ctx.ownerNotifier`
- [Bilibili account](../bili/README.md) — the `bili-dm` channel
- [Event bus](../event-bus/README.md) — reports for Sessions no channel claims

-----

<a id="model-experience"></a>
## Model Experience

### Fallback note

#### What the model sees

Ordinary relaying only reads Session events; only job-lead recovery adds a boot prompt to a fresh Session. An answer that falls back reaches the owner's WeChat chat Session as a shared note (from `@deepseek-ai/dsh-wechat`), dated with its send time and framed with the channel's `fallbackLabel` instead of the generic other-session wording, so the chat agent knows where a message the owner answers came from.

##### Shared fallback note

```markdown
At Fri 2026-10-23 19:42 (America/New_York), the Bilibili account's Session (its answer could not go out as a Bilibili message) sent the owner this message on WeChat. It is context, not the owner speaking: the owner may reply to it in this chat.
↪️ 这条回答没能从原渠道发出，改发这里

魔女，这只猫自己学会开门了 https://www.bilibili.com/video/BV1aa4y1X7aa

原因：the write guard failed
```

#### Token effect

One shared note per fallback: the answer plus a one-line frame. Ordinary replies to channels do not add model context. The job-lead route adds one main-agent turn per owner-line window and one per digest, each a bounded text; a job-lead run of any number of applications adds the digest once.

#### KV Cache effect

Append-only: the note is injected into the chat Session before its next step, after the reusable prefix, and nothing earlier is rewritten.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Claims live in memory** — a Session is relayed only while its channel is registered and has claimed it; a turn that ends while the channel's plugin restarts is not relayed.
- **One channel per Session** — a second claim moves the Session to the new channel.
- **No durable answers** — the relay stores nothing; an answer in flight when the host stops is lost unless its channel had queued it (wechat's outbox does). Job-lead owner lines and held answers that were not forwarded at shutdown are logged by count and stay only in the job lead's Session log.
- **The digest carries the newest job-lead answer** — the lead's earlier answers of a run reach the main agent only through their `OWNER:` lines; the job-lead preset makes every answer a complete current report for that reason.
- **The fallback needs the notifier** — without `ctx.ownerNotifier`, or for the notifier's own channel, an undelivered answer is only logged.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers. Shipped behavior and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- The event bus keeps its own result and reminder notes: they report Sessions no channel claimed, with their own formats and batch bookkeeping. Folding them in as a channel is undecided.

</details>
