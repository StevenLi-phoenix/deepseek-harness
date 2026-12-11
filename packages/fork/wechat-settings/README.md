---
description: "Browser half of Settings → WeChat (bind the owner's bot by QR code, channel health, reply window, unbind), Settings → 勿扰 (quiet hours: Sleep Focus signal, daily window, buttons), and Settings → 家人微信 (bind a family member's bot); the Host routes are served by wechat, presence, and wechat-guest."
kind: "package-reference"
---

# @deepseek-ai/dsh-wechat-settings

English | [中文](README.zh.md)

## Summary

Manage the owner's WeChat channel, quiet hours, and the family WeChat channel from any browser. **Settings → WeChat** binds the bot by QR code, shows its binding, long-poll health, reply window, and outbox, and unbinds after a second click. **Settings → 勿扰** shows whether you count as asleep and why, holds non-urgent messages until you wake, and shows the latest Sleep Focus signal from `focus-watch`. **Settings → 家人微信** is the same page for a family member's bot, which they bind by scanning its QR code with their own WeChat. Pages poll every few seconds while open.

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

Mount the row next to the Web bundles; the fork event bundle mounts it. It needs the settings shell (`@deepseek-ai/dsh-client-ui-settings-general`, which declares the `settings.section` list). The pages are useful once their Host routes exist: `/api/wechat` comes with [`@deepseek-ai/dsh-wechat`](../wechat/README.md#understand-the-implementation) `/api/presence` with [`@deepseek-ai/dsh-presence`](../presence/README.md), and `/api/wechat-guest` with [`@deepseek-ai/dsh-wechat-guest`](../wechat-guest/README.md), each mounted by its own row.

```yaml
- id: wechat-settings
  name: '@deepseek-ai/dsh-wechat-settings'
```

The package has no configuration. Its sections are `wechat` (order 52), `presence` (order 53), and `wechat-guest` (order 54), with dictionaries in eight languages; the `wechat-guest` dictionaries are the `wechat` ones with the lines that address the owner worded for a family member's bot.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half is an empty `apply`, so the plugin appears in the Loader and the browser half (`exports["./client"]`, found through `dsh.client` in `package.json`) is delivered. The routes are not here because they need the live channel and the presence service, which a package with a browser face may not import at runtime; the Host packages keep them and stay host-only. The wire types the routes answer belong to the Host packages (`src/view.ts` of `@deepseek-ai/dsh-wechat` and `@deepseek-ai/dsh-presence`, their `./view` subpaths), which stay free of this package; the page imports them type-only through `src/view.ts`, which also declares the few constants the page reads, because a bundled page may not import another plugin's values.

Each page has one store and one loader that share a request in flight, keep the last view when a request fails, and post the page's actions to the same route. The WeChat page also polls an open QR login every 2 seconds, draws the code from the module rows the Host sends (an SVG path on a white card, so it scans in a dark theme too), and offers the link only when it is an HTTPS link on a WeChat domain. It shows how many seconds the code has been up (iLink ends a code about two minutes after it appears), offers a fresh code while the login waits for a scan, and says when a scanned code expired before the scan was confirmed. Neither page shows a token or a message text: the Host masks ids and answers times, counts, and codes, and nothing on the pages can carry the ingest token.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Node half: the empty `apply` |
| [`src/view.ts`](src/view.ts) | The routes' wire types re-exported type-only from `@deepseek-ai/dsh-wechat/view` and `@deepseek-ai/dsh-presence/view`, and the constants the page reads (the family route's name checked against `@deepseek-ai/dsh-wechat-guest/view`) |
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: registers the three sections |
| [`src/client/wechat/`](src/client/wechat) | The WeChat and family WeChat sections: one store and loader each over their own route, QR drawing, the section, dictionaries (`guest-locales.ts` for the family one) |
| [`src/client/presence/`](src/client/presence) | The quiet-hours section: store, loader, the section, dictionaries |
| [`src/client/SectionFrame.tsx`](src/client/SectionFrame.tsx), [`action.ts`](src/client/action.ts), [`ago.ts`](src/client/ago.ts) | What both sections share: the status line and error around the cards, one owner action's busy and error state, and the time-ago text; polling and the shared read are `@deepseek-ai/dsh-settings-kit`'s |

This is a fork-local package; see [`../UPSTREAM.md`](../UPSTREAM.md).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [wechat](../wechat/README.md) — the channel and the `/api/wechat` route
- [presence](../presence/README.md) — presence and the `/api/presence` route
- [Settings domain](../../client/ui-settings/README.md) — the `settings.section` slot these sections fill
- [owner-memory-admin](../owner-memory-admin/README.md) — the browser-only package whose layout this follows

-----

<a id="model-experience"></a>
## Model Experience

None, as the sections are browser chrome; nothing here reaches a model request.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Copied constants** — a change to a route path, login phase list, or input pattern in a Host `view.ts` needs the same change in `src/view.ts`; `tests/view.spec.ts` fails until it is made.
- **Only while open** — nothing is polled while nobody has a section open.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers. Shipped behavior and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- The two pages share one package because they are small and ship together; splitting them would need a second package with the same layout.

</details>
