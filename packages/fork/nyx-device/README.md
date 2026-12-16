---
description: "Device links for the Nyx desktop companion: a Mac attaches over `nyx/attach`, declares the Sessions it serves, and carries the native CUA connections of the `nyx` preset's Agents to the official helper on that Mac."
kind: "package-reference"
---

# @deepseek-ai/dsh-nyx-device

English | [中文](README.zh.md)

## Summary

Nyx is a desktop companion on the owner's Mac that talks to a remote DSH Host. This package is the Host half of its computer use. The Mac app opens the Remote stream `nyx/attach`, says which Sessions it serves, and relays native CUA connections into the unmodified `dsh-cua-native` helper on the Mac. The `./cua` subpath is the `nyx` preset's computer-use provider: the official CUA tool (`installCua`) with a native-channel factory that opens those relayed connections instead of starting a helper on the Host. A link that drops ends its connections; nothing is queued or replayed into the next link.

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

Mount the hub at the root and the provider inside one preset, in a group that isolates `computerUse` and `cuaAccess`; the fork bundle `@deepseek-ai/nyx` does both.

```yaml
- id: nyx-device
  name: '@deepseek-ai/dsh-nyx-device'
# inside the preset's plugins:
- id: computer-use
  name: cordis:group
  group: true
  isolate: { computerUse: true, cuaAccess: true }
  config:
    - id: computer-use-registry
      name: '@deepseek-ai/dsh-computer-use'
    - id: nyx-cua
      name: '@deepseek-ai/dsh-nyx-device/cua'
```

| Field (hub) | Default | Meaning |
|---|---|---|
| `heartbeatMs` | `10000` | How often the device sends `heartbeat` |
| `deadlineMs` | `30000` | Silence after which the Host drops a link with `nyx/heartbeat-timeout` |
| `maxLineBytes` | `65536` | Longest `line` of one uplink `channel-data` item; the stream's uplink capacity can lower the value sent in `welcome` |
| `window` | `4` | Uplink `channel-data` items the device may have unacknowledged |

The provider takes the official CUA settings (`maxResponseBytes`, timeouts, traversal limits) except `helperPath` and `agentPreset`, which it fixes: there is no Host helper, and the tool is registered for the Agents of its own preset only.

### The `nyx/attach` stream

The device authenticates like the Web client (launch token to cookie) and opens the stream on `/api/remote.mux` with `{"args":{}}`. Every uplink item is validated; an invalid one ends the stream with `nyx/protocol`.

| Direction | Item | Fields |
|---|---|---|
| up | `hello` (first, once) | `protocol: 1`, `device {id, name, os, app}`, `capabilities {cua?: {runtime: 'dsh-cua-native', protocol: 1}, record?}` |
| down | `welcome` | `generation`, `heartbeatMs`, `deadlineMs`, `maxLineBytes`, `window` |
| up | `sessions` | `sessionIds` (at most 64): the Sessions this device serves, replacing the previous list |
| up | `targets` | `targets` (at most 256): the bound windows (`deviceId`, `bundleId` (empty when unknown), `appName`, `pid`, `pidStartedAt`, `windowId`, `title`, `bounds`, `scale`, `availability`, optional `sessionId`), for `nyx/devices` and the model's window list |
| up / down | `heartbeat` | `seq`; the Host echoes it |
| down | `channel-open` | `channel`, `sessionId` (the bound Session), `agentSessionId`, `config` (the helper's protocol-1 hello fields, `recentActivityWindowMs: 'off'`) |
| up | `channel-ready` | `channel`: the helper accepted the hello |
| down | `channel-data` | `channel`, `line`: one request line without its newline |
| up | `channel-data` | `channel`, `line`, `more?`: a reply line, or a piece of one when `more` is true |
| down | `ack` | `count`: uplink `channel-data` items received on this link so far |
| down | `channel-close` | `channel`: close the helper connection |
| up | `channel-closed` | `channel`, `reason?` |

The stream ends with `nyx/replaced` when the same device id attaches again, `nyx/heartbeat-timeout` after `deadlineMs` of silence, or `nyx/protocol`. `nyx/devices` lists the online devices with their generation, bound Sessions, targets and open channels.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Binding.** A tool call's Agent is captured from `tools/execute` in an `AsyncLocalStorage`, because the CUA native-channel factory receives no Agent. `openChannel` walks the Agent's Session, then each subagent parent (`header.origin === 'subagent'`, `header.parentSession`, at most 32 levels), and opens the channel on the newest link that declared one of them. No link at all fails at once with `DEVICE_OFFLINE`, no serving link with `DEVICE_NOT_BOUND`; a call outside a tool call (the permission page) is `DEVICE_NOT_BOUND` too.

**Generations.** Each accepted `hello` makes a link with a fresh generation. A second `hello` from the same device id drops the older link: its channels fail with `DEVICE_LINK_REPLACED` and its stream ends with `nyx/replaced`. A link that ends any other way fails its channels with `DEVICE_LINK_LOST`; a channel the device closes fails with `DEVICE_CHANNEL_CLOSED`. A channel's lines live only on its link, so a later link never sees them, and the native client reads the failure code, so the model is told to acquire fresh handles.

**Flow control.** The Gateway buffers at most 256 KiB of uplink per stream and ends it with `gateway/uplink-overflow` beyond that, while a screenshot reply is several MiB. The device therefore splits a reply into pieces of `welcome.maxLineBytes` with `more: true` on all but the last, and keeps at most `window` uplink `channel-data` items unacknowledged; the Host acknowledges each with a cumulative `ack`. `maxLineBytes` is lowered so `window` items, with every character escaped, fit the stream's capacity. A channel still enforces the provider's `maxResponseBytes` on the joined line.

**The provider.** `./cua` calls the official `installCua` with `capabilities` without `activate`, `launchApp`, `paste` and `toggleMouse` and with `systemInput: false`, `heldInputState: true`, `acceptsPidSelector: true`, and the official macOS guidance (`macosGuidance('raw', false, false)`: no activity notices, no system input) plus window rules. The Linux Host does not install the darwin-only `@deepseek-ai/dsh-cua-macos`, so that text ships as the snapshot `src/macos-guidance.ts`, written by `tests/gen-macos-guidance.ts`; `tests/cua.spec.ts` fails when it drifts. `@deepseek-ai/dsh-cua` and the macOS package are development dependencies because a fork package may not declare an experimental one at runtime; the installed product carries `dsh-cua`. `agentPreset` is fixed to `false` so the raw `cua` tool is registered on the provider's own scope only; a preset id would register `cua_run_code` for every Agent outside that preset.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The hub: `nyx/attach`, `nyx/devices`, link admission and replacement, `openChannel` |
| [`src/link.ts`](src/link.ts) | One device link: generation, bound Sessions, targets, channels, acknowledgements |
| [`src/channel.ts`](src/channel.ts) | One native connection as a `NativeChannel` over a link |
| [`src/budget.ts`](src/budget.ts) | The line budget `welcome.maxLineBytes` carries |
| [`src/queue.ts`](src/queue.ts) | The downlink queue; consecutive acknowledgements fold into one |
| [`src/wire.ts`](src/wire.ts) | Validation of uplink items |
| [`src/types.ts`](src/types.ts) | Wire types; the `./types` subpath |
| [`src/cua.ts`](src/cua.ts) | The `nyx` preset's CUA provider; the `./cua` subpath |
| [`src/windows.ts`](src/windows.ts) | The `nyx:bound-windows` runtime-context text |
| [`src/macos-guidance.ts`](src/macos-guidance.ts) | Generated snapshot of the official macOS guidance |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [The `nyx` fork bundle](../../../fork/bundles/nyx/README.md)
- [CUA tool](../../experimental/cua/README.md)
- [macOS CUA provider](../../experimental/cua-macos/README.md)

<a id="model-experience"></a>
## Model Experience

### Computer use on the bound Mac windows

#### What the model sees

Agents of the `nyx` preset get the official raw `cua` tool and the [macOS provider's guidance](../../experimental/cua-macos/README.md#model-experience) with activity notices and system input off, followed by a "Remote Mac" section: operate only the windows bound in Nyx, always pass `windowId`, `activate`, `launchApp`, `paste`, `toggleMouse` and system input are unavailable, enter text with `setValue` or with `selectText` and then `performAction(…, 'AXSelectedText', text)`, stop and tell the owner on `WINDOW_INVALIDATED`, `REQUIRES_FOREGROUND`, `UNSUPPORTED_SCOPE`, `WINDOW_REQUIRED` or `REQUIRES_KEY_WINDOW`, and call `getApp` again after a `DEVICE_*` error. A runtime-context entry `nyx:bound-windows` lists the windows bound to the conversation (app name, quoted title, `windowId`, `pid`, availability; titles over 120 characters shortened, marked as data from the Mac), says that no window is bound yet, or that no device serves the conversation. A connection that cannot open reaches the model as the official tool's error with its `DEVICE_*` code and message. No other preset sees any of it.

#### Token effect

The tool schema and the guidance, with the Remote Mac section of about 1,520 characters (about 380 tokens by `ceil(characters / 4)`), add model input to every request of a `nyx` Agent; results and screenshots enter history as the official tool's do.

#### KV Cache effect

The guidance is a fixed system-prompt section of the preset and does not change between turns. The window list is runtime context: when the owner binds or closes a window, or the device connects or drops, the next request carries an update of that entry. Results append to history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No activity notices** — the helper's recent-activity watch is off (`recentActivityWindowMs: 'off'`), so the model is not told when the owner touched a window it read.
- **One device per Session** — when two devices declare the same Session, the newest link wins.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers. Shipped behavior and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- The Mac side (Swift) enforces the window scope and the refused methods; this package only describes them to the model.

</details>
