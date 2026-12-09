---
description: "Profile layer for the event service's family WeChat channel: ctx.wechatGuest and the wechat-guest preset."
kind: "package-bundle"
---

# @deepseek-ai/wechat-guest

English | [中文](README.zh.md)

## Summary

This layer mounts the family WeChat channel and its `wechat-guest` preset. One family member binds a bot with their own WeChat in Settings → 家人微信 and talks to a separate assistant there; the assistant can chat, search the web, and read web pages, and reaches nothing of the owner's.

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
| `wechat-guest` | `@deepseek-ai/dsh-wechat-guest` | the channel, idle until a bot is bound |
| `preset-wechat-guest` | `@deepseek-ai/dsh-agent-preset` | the `wechat-guest` preset: persona, time, web search and fetch, and compaction |

### What it needs

`owner-relay` for the `wechat-guest` channel, the root `web` service for search and fetch, and `wechat-settings` for the Settings page. The family member scans the code on that page with their own WeChat, or opens its link in WeChat.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The profile applies every layer as one flattened patch list in `dsh.profile.bundles` order, and an `insert` appends, so this layer mounts after the skeleton rows it uses (`owner-relay`, `web`) and before the owner's profile patch. The preset stays whole in this layer because a later layer cannot insert into an agent preset's plugin list. The chat Sessions' time zone is the channel's `chat.timeZone`, `Asia/Shanghai` by default; a profile patch row `wechat-guest` changes it and must restate every other field it sets. `fork/bundles/event/README.md` holds the mount order.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Family WeChat channel package](../../../packages/fork/wechat-guest/README.md)
- [Owner relay package](../../../packages/fork/owner-relay/README.md)

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- One family member per deployment: the channel binds one WeChat account at a time.
- The preset has no reminders, no files, and no way to reach the owner; adding a tool to it widens what a message or a web page can steer.
