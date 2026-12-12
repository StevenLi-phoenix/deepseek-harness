---
description: "One persistent headless Chromium with model tools and a Web page where the user watches the live frame and takes the page over for a sign-in, a payment, or anything else that needs a human."
kind: "package-reference"
---

# @deepseek-ai/dsh-headless-browser

English | [中文](README.zh.md)

## Summary

Give the agent a browser it keeps between turns, and a person a way in. One headless Chromium keeps its own profile, so a sign-in survives a restart. The model opens, reads, clicks, types and closes tabs; an action guard refuses controls a person cannot see, destructive or money-moving targets, and moves to another site, since a page is data, never instructions. When a step needs a human, the model hands over a take-over page and waits until the user hands back. Cookies leave as a Cookie header, and a timed revisit keeps a sign-in alive.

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

Mount the row once in a Host composition that has the Web server and the tool registry; the browser stays closed until the first tool call or the first opened take-over page.

```yaml
- id: headless-browser
  name: '@deepseek-ai/dsh-headless-browser'
```

| Field | Default | Meaning |
|---|---|---|
| `profileDir` | `$DSH_HOME/data/headless-browser/profile` | Chromium profile directory; cookies, sign-ins, and local storage live here |
| `headless` | `true` | Run without a window; `false` runs the windowed browser, on a Linux host with no `DISPLAY` inside a virtual display the plugin starts with Xvfb (the launch fails when Xvfb is missing) |
| `displayWidth`, `displayHeight` | `1920`, `1080` | Size of that virtual display, which is also the screen its pages read |
| `timezone` | the host's | IANA time zone the pages report, such as `America/New_York` for a host whose clock runs in UTC |
| `stealth` | `true` | Launch as an ordinary browser (automation flag off, field trials on, locale and time zone set); a headless browser on macOS also reports that host's macOS Chrome identity |
| `cdpStealth` | `false` | Drive the browser without `Runtime.enable` (see "Reading sites that refuse a headless browser"); page `console` and `pageerror` events are not captured; needs the repo's patched `playwright-core` |
| `channel` | `chromium` | The build `stealth` launches: Playwright's `chromium`, or an installed Google `chrome` (its `navigator.userAgentData` carries the `Google Chrome` brand); `chrome` fails the launch when Chrome is not installed |
| `gpu` | `swiftshader` | How WebGL is drawn: Chromium's own choice (software on a host with no display GPU), or `angle-egl` for the host GPU through ANGLE's EGL backend, with one log warning when WebGL still runs in software |
| `chromiumSandbox` | `false` | Run Chromium with its own sandbox (no `--no-sandbox`); the host must let an unprivileged process create user namespaces, such as a container whose seccomp profile allows `clone`, `unshare`, and `chroot`, or Chromium does not start |
| `sensitiveActions` | `true` | Refuse a target whose name or value matches the sensitive table; `false` lets it run and records the skip as a security event |
| `screenReads` | `false` | Screen page text through `ctx.contentGuard.screen` before a read returns it, and cover the same sentences in a screenshot; a read or screenshot fails when the guard is missing or cannot screen the text |
| `screenWrites` | `false` | Check text through `ctx.contentGuard.checkWrite` before it is typed; nothing is typed when the guard refuses it, is missing, or cannot check it |
| `javascript` | `true` | Offer `headless_browser_javascript`; a script runs as the page and can press what the guard refuses by name or visibility, so `false` keeps every page action behind the guard |
| `cookies` | `true` | Offer `headless_browser_cookies`; its result puts the session cookies in the model's history and the session log, so `false` keeps them from every agent while in-process callers still read them from the browser service |
| `humanize` | `false` | Move the mouse and type as a person does, the default `headless_browser_set_config` starts from; outcomes stay the same and actions take longer |
| `humanizeSpeed` | `fast` | How much time humanized motion may take: `fastest`, `fast`, `natural` (human cadence), or `relaxed` |
| `humanizeSeed` | none | A 32-bit seed that pins the humanize persona so runs repeat; a fresh persona per start when omitted |
| `auditMode` | `off` | `audit` records agents' actions and the DOM of the pages they touch for the audits page; the default `headless_browser_set_config` starts from |
| `autoGif` | `false` | Save each Session's browser actions as GIFs with no tool call, under `<auditDir>/gifs` |
| `recordTypedText` | `false` | Record what was typed as it is: password fields' values in audit streams, and typed text in audit labels and GIF frame labels |
| `auditDir` | `$DSH_HOME/data/headless-browser/audits` | Where audits are kept: each Session's actions and each page's DOM recording, and the automatic GIFs under `gifs/` |
| `auditMaxMB` | none | Most megabytes the audits and automatic GIFs take together; past it the oldest are deleted. None deletes nothing by size |
| `auditMaxDays` | none | Days an audit or automatic GIF is kept after its last action; none keeps them at any age |
| `recordingsDir` | `$DSH_HOME/data/headless-browser/recordings` | Where teach recordings are kept, one bundle each |
| `transcribeBaseUrl` | `https://api.openai.com/v1` | OpenAI-compatible API that transcribes a teach recording's narration |
| `transcribeModel` | `whisper-1` | Transcription model; it must answer `verbose_json` with segment timestamps |
| `transcribeKeyEnv` | `OPENAI_API_KEY` | Environment variable holding the transcription key; without it the narration stays untranscribed |
| `viewportWidth` | `1280` | Page viewport width in CSS pixels |
| `viewportHeight` | `800` | Page viewport height in CSS pixels |
| `jpegQuality` | `60` | JPEG quality of live-view frames |
| `snapshotDir` | `$DSH_HOME/cache/headless-browser/snapshots` | Where `headless_browser_snapshot` writes PNG files |
| `keepalivePath` | `$DSH_HOME/data/headless-browser/keepalive.json` | JSON file that keeps the registered keepalives across a restart |
| `keepaliveEscalateAfter` | `3` | Consecutive interactive sign-in challenges after which a keepalive says a person has to sign in |
| `downloadDir` | `$DSH_HOME/cache/headless-browser/downloads` | Where downloaded files are kept, one owner-only file each |
| `maxDownloadMB` | `256` | Largest download kept; a bigger file is deleted and reported as failed |
| `downloadRetainDays` | `7` | Days a downloaded file is kept; `0` keeps every file |
| `downloadPdfs` | `true` | Download a PDF instead of opening it in the browser's viewer |
| `credentialsPath` | `$DSH_HOME/data/headless-browser/credentials.json` | Owner-only file of the site accounts `headless_browser_credential` created, passwords included |
| `uploadDirs` | `[$DSH_HOME/data/headless-browser/uploads]` | Directories whose files `headless_browser_upload` may attach; the first one also resolves bare names |
| `maxUploadMB` | `25` | Largest file `headless_browser_upload` attaches |
| `maxTabs` | `8` | Shared cap on interactive tabs (1 to 32) |
| `navigationTimeoutMs` | `45000` | Milliseconds one navigation may take before it fails (1000 to 300000); an open that misses it is tried once more |
| `tabIdleMinutes` | `30` | Idle time before a tab is eligible for periodic cleanup, in whole minutes; `0` disables both idle eviction and eviction at `maxTabs` |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-headless-browser) lists every accepted field.

### Continuing in an open tab

If a turn stops partway through a form, list the open tabs and resume the original tab if it is still open instead of reopening its URL. Ending a turn or changing who controls the browser does not itself close a tab, but automatic cleanup can close an inactive tab and discard unsaved form state.

When opening a new tab at `maxTabs`, the browser closes the least recently used tabs that do not belong to running Sessions until there is room. If no eligible tab can free a slot, the open returns a cap error. A periodic sweep closes tabs idle longer than `tabIdleMinutes`; it skips tabs owned by running Sessions, the latest caller's active tab, and the active tab during user takeover.

### Reading a page's text

A screenshot captures the viewport, so a list longer than the viewport reaches the model with its lower rows missing and no way to scroll them into a picture. `headless_browser_read` answers with the page's rendered text instead of pixels: the page's main content, or the first element that matches a CSS `selector`, cut into character windows. As in Claude in Chrome's get_page_text, the main content is the longest rendered match of the first of `article`, `main`, `[class*=articleBody]`, `[class*=article-body]`, `[class*=post-content]`, `[class*=entry-content]`, `[class*=content-body]`, `[role=main]`, `.content` and `#content` that matches anything the page renders, so navigation and footers stay out; with no match, or fewer than 10 non-blank characters a person can see in it, the read takes the whole body, and `selector: "body"` always does. The header names the selector that found it and how many it was chosen from (`text of article (the longest of 12) in t1 (…)`), never the element's tag, because a custom element's name is text the page writes. A read without a selector folds runs of spaces and blank lines as get_page_text does; a selector's text keeps its layout, so a `<pre>` read by its selector keeps its indentation. `offset` and `limit` page through it — 8000 characters by default, 20000 at most — and the result carries a `header` naming the tab, the page URL, the page, and the character range, plus `total` and the `nextOffset` of the text that remains. A URL too long for one line is shortened in the header, and a window is counted in characters, so it never ends inside a surrogate pair such as an emoji: every window is text the model can read on its own.

A screenshot keeps its use where the picture matters: `fullPage: true` captures the whole scrollable page instead of the viewport.

### Reading a page's elements

`headless_browser_read_page` lists a page as an accessibility tree, one element per line: its role, its name in quotes, a ref such as `[ref_12]`, its `href`, `type`, `placeholder`, and `value`, and its states (`checked`, `selected`, `expanded` or `collapsed`, `required`, `disabled`). A select lists its options below it, 40 at most. The default filter `all` lists every element a person can see that has a role or a name, on the whole page; `interactive` keeps only the controls inside the viewport; `ref` lists one element and what it contains. `depth` (15 by default, at most 50) and `maxChars` (20000 by default, 1000 to 50000) bound the tree, and a note says what was cut. Each embedded application page follows after a `[frame <url>]` line, and a file input the page hides behind a styled button follows the tree. `headless_browser_find` takes the words a person would use ("Apply button", "email field") and answers at most 20 lines, best match first: each line has the ref, role, and name, the record it sits in when several controls share a name, and whether it is hidden, off-screen, or disabled. A find searches the embedded pages too and also lists hidden elements. `headless_browser_click`, `_type`, `_upload`, and `_credential` take the ref as `axId`.

A ref keeps naming the same element in every later read of the page, and a tab's counter never reuses a number: after a navigation an old ref names nothing, so the action is refused instead of reaching the element that took its number. The ref map lives in the page, but only the host holds its handle, so a page script can neither read the map nor point a ref at another element. Page text that spells a ref (`ref_3`, `ʀеf_3`) reaches the model as `ref no 3`, and a password field shows only `(filled)`.

### The browser binary

`playwright-core` does not download browsers, so the deployment supplies one Chromium build for the account that runs the Host. Install it once into the account's Playwright cache, or point `PLAYWRIGHT_BROWSERS_PATH` at a shared cache:

```sh
pnpm exec playwright-core install chromium
PLAYWRIGHT_BROWSERS_PATH=/srv/dsh/ms-playwright pnpm exec playwright-core install chromium
```

An unset variable uses the platform cache (`~/Library/Caches/ms-playwright` on macOS, `~/.cache/ms-playwright` on Linux). A missing binary fails the first tool call with the launcher diagnostic, not at load.

### Reading sites that refuse a headless browser

A site's risk check (Cloudflare Turnstile, hCaptcha, Akamai) compares the browser with the one a person runs on the same kind of machine. Three things about a browser Playwright launches differ from it: `navigator.webdriver` is true, Playwright's default `--disable-field-trial-config` switch leaves out the field-trial configuration every Chrome build runs with, and a headless browser announces `HeadlessChrome`. A reported identity that disagrees with the machine underneath is a fourth: macOS strings over Linux fonts and a software GPU, or a UTC clock on an address in New York.

The `stealth` option, on by default, fixes the first two for every launch: the full Chromium build rather than the headless shell, `--disable-blink-features=AutomationControlled`, `--lang=en-US`, Playwright's `--disable-field-trial-config` and `--disable-ipc-flooding-protection` left out, Playwright's `--disable-features` list replaced by the same list without `ThirdPartyStoragePartitioning` (a person's Chrome keeps both protections on), and the context locale and time zone (`timezone`, or the host's). Set `headless: false` for the third: the browser runs with a window, and on a Linux host with no `DISPLAY` the plugin starts its own Xvfb virtual display for it (`displayWidth` x `displayHeight`, also the screen its pages read) and stops it with the browser. A windowed browser reports itself as it is, so nothing covers it.

On macOS a headless browser also reports that host's identity, a macOS arm64 Chrome of the version this package pins: a document-start script in every page and frame replaces `navigator.userAgentData` (including `getHighEntropyValues`), `navigator.webdriver`, `navigator.plugins`, `navigator.languages`, `window.chrome`, and the WebGL vendor and renderer strings, and a CDP `Emulation.setUserAgentOverride` per page keeps `Sec-CH-UA`, the full version list, architecture, bitness, and platform version in step. On any other host a headless browser keeps its own `HeadlessChrome` identity rather than another system's.

Measured on the Linux container host from one address: Turnstile on a Workable form passed without a click, as it does for a person's Chrome, only with the window, the field trials, and the location's time zone together; with a UTC clock it asked for a click and passed; with the macOS identity or with the field-trial switch it failed after the click; and Tesla's careers site answered "Access Denied" to the macOS identity and to a headless browser and served the page to the windowed one.

It invents no font list, spoofs no certificate, and answers no challenge, and it leaves the page's content alone. A site that still refuses the page is the owner's to take over: the take-over page keeps working, and the challenge itself is where the owner takes it. Use this for reading pages the owner has a right to read. Set `stealth: false` to keep Playwright's launch as it is.

The `channel` and `gpu` options (with `stealth` on) close two more differences from a person's Chrome. `channel: chrome` launches an installed Google Chrome, whose `navigator.userAgentData` carries the `Google Chrome` brand that Playwright's Chromium does not (the bot-detector page's `useragent` row). `gpu: angle-egl` adds ANGLE's EGL flags so WebGL runs on the host GPU instead of SwiftShader (its `headless` row); the container needs the GPU's DRM nodes, and after the launch the plugin reads the WebGL renderer and logs one warning when it is still software (`WebGL runs in software`); the browser starts either way. The launch also no longer sets the context `locale` (a CDP override a Web Worker does not see, which narrowed `navigator.languages` to one entry; `--lang=en-US` stays) and no longer keeps Playwright's `--disable-popup-blocking`. Measured in the container with Chrome and the Intel GPU: every bot-detector row green except `popupBlocking`, which the plugin's own tab activation keeps yellow.

Playwright also sends the CDP command `Runtime.enable` on every page, frame, and worker, and a page can tell: a console argument it serializes is read by the Runtime agent. Some verifications (Lever's hCaptcha check among them) refuse a session that shows it, even when the captcha itself was solved. `cdpStealth: true` removes it: the repo's `playwright-core` carries the rebrowser-patches change (`patches/playwright-core@<version>.patch`, in `pnpm-workspace.yaml`'s `patchedDependencies`), and with the option on, Playwright asks Chromium for an execution context's id only when a call needs it, in the page's main world (`REBROWSER_PATCHES_RUNTIME_FIX_MODE=addBinding`, set by `src/cdp-stealth.ts` before the launch). Evaluate, locators, click, fill, and type, frames, workers, file inputs, routing, and CDP sessions work as before; the audit and teach recorders keep their CDP sessions off the Runtime domain too and add their binding after each document commit. The costs: Playwright hears no `console` or `pageerror` events, so the console tool shows nothing from the page, and the option fails the launch on a `playwright-core` without the patch. It is off by default, and off means stock Playwright. After a `playwright-core` upgrade, rebase the patch (rebrowser-patches publishes one per Playwright version) before the option is trusted again.

### CAPTCHAs

A click, a drag, a snapshot, and an element read report the hCaptcha, reCAPTCHA, or Cloudflare Turnstile on the page under `captcha`, read from the frames each service draws in: `showing` with the viewport box of the part to answer (`[x0, y0, x1, y1]`, the corners a snapshot region takes) and the seconds since a call first saw it, `passed` once the page holds the service's token, and `closed` when one seen showing went away with no token. An invisible widget that never showed is left out, as iCIMS keeps one on every sign-in page. Turnstile draws in a closed shadow root, so the element tree itself never lists it; Workable shows its check a few seconds after Submit, and a click inside its box answers it. `closed` is the case a page cannot recover from: hCaptcha closes a challenge left unanswered for about 120 seconds, and iCIMS then keeps Next disabled with its spinner, so the page has to be opened again. `headless_browser_drag` reaches into the challenge frame for a tile to drag. In a `jobApply` mount a snapshot comes back as an identifier (`job-snapshot:<uuid>.png`) that `read_image` opens with or without its `.png` suffix; each Session keeps its own 16 newest, so one worker's screenshots never push out another's. A `jobApply` mount also offers `headless_browser_drag` and `headless_browser_batch` over its own scoped tools, so one call clicks a round's tiles and Verify; each step keeps its owner, tab, and argument checks. It offers `headless_browser_key` and `headless_browser_hover` as well, without `allowOrigin`: Escape on a popover, ArrowDown and Enter through an open list, Tab to the next field, and a menu that opens on hover, each judged by the guard as everywhere else.

### The take-over page

`headless_browser_hand_over` retakes the URL of `/headless-browser` on the deployment's own server. The page shows the shared page's live frame, the current holder, and the user's controls.

| Route | Purpose |
|---|---|
| `GET /headless-browser` | The page: live frame, holder, take and release buttons, a text field for text that cannot be typed key by key |
| `GET /headless-browser/status` | JSON: `holder`, the user's `reason`, `launched`, `sessionId`, `url`, the number of connected pages, `evictedTabs` with the total number of automatically evicted tabs, `security` with the newest guard events, and `keepalive` with every registered keepalive |
| `WS /headless-browser/live` | Frames, control changes, and forwarded input |

Admission is the deployment's, not this package's: the page and status use the Web server's default required policy, so the same Cookie or launch token that opens the Web UI opens them. The live socket additionally requires the owner principal, because whoever holds it can act inside a signed-in profile.

The page's input only reaches the browser while the user holds control. Taking control from the page sets the holder to `human` with the reason "用户从接管页取得控制"; the release button returns it to the agent. Both buttons are the same state transitions as the two control tools.

#### Audits

With the `audit_mode` setting at `audit` (from `auditMode`, or `headless_browser_set_config`), every browser tool call first starts recording its tab, as Claude in Chrome's audit mode does: rrweb records the page's DOM from then on, and each later document the tab loads as a stream of its own. The call is noted with its tool and a label that names its target under the DSH Session that made it; a Session idle for 30 minutes starts a new audit. The recorder runs in an isolated world, so the page's scripts can neither see nor change it; it records the DOM, not pixels, so canvas and video content are absent. A stream stops growing at 40 MB. A `jobApply` mount's calls are recorded in the shared browser's audit, on the tab each names or opens, under the worker's Session.

What an audit contains: everything the recorded pages showed, including the values of the fields an agent or a page filled in, under `auditDir`, readable by anything that can read that directory. With `recordTypedText` off, rrweb masks password fields, records a field's value when the focus leaves it, and labels name only the target; with it on, the streams hold every value as it is typed, password fields and credential-tool fills included, and labels carry the text `headless_browser_type` typed.

With `autoGif` on, every browser action `headless_browser_gif` frames (open, click, type, key, hover, drag, scroll, screenshot, upload, script, resize) also adds a frame of its tab, taken as the call returns, to its Session's automatic GIF, with that tool's marks; nothing calls a tool and the model reads nothing about it. A Session's frames are written to disk as they are taken and become `<auditDir>/gifs/<Session id>-<time>.gif`, with a `.json` beside it naming the Session, its start and end, and its frames, when the Session's turn ends, after five idle minutes, every 100 frames, and when the plugin closes; one GIF renders at a time. Frames a stopped service left unwritten are written on the next start, so only a frame being written at that moment is lost. A GIF shows the screen as it was, so it contains whatever the page displayed, and with `recordTypedText` on its labels carry the typed text. The audits page lists each audit's GIFs beside it, and a GIF no audit matches on its own; `GET /headless-browser/audits/gifs` and `/headless-browser/audits/gif?id=…` answer the owner alone. `headless_browser_gif` keeps working as before beside it, with its own recording.

`auditMaxMB` bounds the audits and the automatic GIFs together: whenever an audit starts or a GIF is written, and when the plugin starts, the oldest are deleted until the rest fit, and audits or GIFs still being made stay. `auditMaxDays` deletes them by age at the same moments. With neither set, nothing is deleted without the owner. Turning a recording off is one line in the plugin's config: `auditMode: off` or `autoGif: false`.

The take-over page's 审计回放 link opens `GET /headless-browser/audits`: the audits, newest first, with the sites each went through, and a replay of the one picked, segment by segment, beside its actions; clicking an action seeks the replay to it. `GET /headless-browser/audits/list` and `/headless-browser/audits/session?id=…` answer the owner alone, as does `POST /headless-browser/audits/delete?id=…`, which deletes an audit and the streams no other audit shows.

#### Teach recordings

The take-over page's 开始示范 button starts a teach recording, as Claude in Chrome's imitation-learning recorder does: the owner does a browser task once while narrating it, and an agent reads the recording to carry the task out and its sister tasks. While it runs, a capture in an isolated world of every tab sees what the owner's input did: clicks of one, two, or three presses, right clicks, drags, a pause over an element, committed text, Enter, Tab, Escape and shortcuts, and wheel bursts, each with a durable pointer to its element (selector, role, accessible name, text, attributes, ancestors) and what the page changed in the 700 ms after it. An Alt-click records the intent without clicking. A password field's text is never recorded; its act replays through `headless_browser_credential`. Tab openings, closings, switches, and navigations come from the tab model, the cursor is sampled every 50 ms, and a 240-pixel-high frame is taken at most once a second. The page records the microphone in ten-minute WebM segments and uploads each one; 结束示范 waits 850 ms, so the act just before it lands once the page has reacted, then stops, transcribes each segment through `transcribeBaseUrl` with the key in `transcribeKeyEnv`, and writes `recordingsDir/<id>/` with `trace.json`, `SCHEMA_v0.md`, `images/`, and `audio/`. The recording then goes to the session that called a browser tool last, as Claude in Chrome's `recording_complete` channel event reaches the connected Claude Code session: a `headless-browser-recording` notice naming the trace, its four tracks, and `SCHEMA_v0.md`, which starts a turn when that session is idle and joins its next step when it is running. The page shows the recording id and the session it reached, or says no live session took it, so the owner asks an agent to list it. A session the notice reaches has it in its own log, so no acknowledgement tool is needed, where Claude in Chrome's channel cannot tell delivery apart and asks the model to call `recording_ack`. `POST /headless-browser/teach/start`, `/stop`, `/audio?index=…&t=…`, and `GET /headless-browser/teach/status` answer the owner alone.

#### The in-app page

The package's browser half also registers 浏览器接管 as a page of the Web UI: one `main` panel keyed `browser-takeover`, selected by the sidebar row of the same id. The owner reaches the live frame by clicking that row, so the app's address bar keeps its URL instead of navigating below the site root.

The page paints the frames itself; it is not an iframe and opens no sub-URL. It reads the status route and the live socket above with the app's own origin and cookie, and its 接管 and 交回 buttons send the same control messages as this page's buttons, with a different stated reason. The standalone page stays for deployments whose browsers allow it.

### Downloads

This browser never asks where to save. It runs headless and Playwright pins every download to a private directory, so Chromium opens no save panel and no `prompt_for_download` question can appear. What used to go wrong was silent: a URL that answers `Content-Disposition: attachment` made `headless_browser_open` fail with `Download is starting`, a click on a download link did nothing the model could see, and the file sat in a temporary directory that is deleted when the browser closes.

Every page the browser opens now keeps what it downloads. A finished file is copied into `downloadDir` as `<time>-<random>-<name>`, mode `0600` in a `0700` directory. The name is the one the site suggested, reduced to a single safe segment (no separator, control character, or leading dot), so a page cannot steer the file out of the directory. A file over `maxDownloadMB` is deleted and reported as failed; a download still running after two minutes is cancelled; files older than `downloadRetainDays` are removed when the next download is saved, at most once an hour. A log line records each file with its origin and path but never the query string, which often carries a signed token.

- `headless_browser_open` on a URL that is a download returns `downloads` (path, bytes, the suggested name as untrusted text, the source address) instead of a page.
- `headless_browser_click` returns `downloads` when the click started one; it waits 250 ms for the download to begin, which Chromium does within about a hundred.
- `headless_browser_downloads` lists the newest files, and with `waitMs` waits for a slow download to start; it answers while the user holds the page.
- `downloadPdfs` writes `plugins.always_open_pdf_externally` and `download.prompt_for_download=false` into the profile's `Default/Preferences` before each launch (the file is merged, never replaced, and left alone when it is not JSON). A headless viewer shows the model an empty page, and the viewer's own Download button is the one path that opens a native save dialog (`showSaveFilePicker`) in a browser with a window; with the preference the PDF arrives as an ordinary download and the viewer is never involved. In the headless browser `showSaveFilePicker` is refused at once with `AbortError`, so a page script that calls it fails fast instead of hanging.

A downloaded file is data from the page: read it, never run it. For a very large file, `headless_browser_cookies` plus a plain HTTP request still avoids the browser's copy.

### Attaching files

A job application, a visa form, or a course submission wants a file, and the real `<input type="file">` is nearly always hidden behind a styled button, which the visibility guard refuses on purpose. `headless_browser_upload` is the path for that one legitimate invisible element. Name the input with `selector` (and `index` when the page has several); a hidden file input is expected there and needs no score. Without `index` the files go to the first matching input whose `accept` admits them, so an image-only avatar input ahead of a résumé field (SAP's SmartRecruiters form) is passed over, and an `index` whose input refuses the file type is refused before anything is attached. Or name the visible button with `trigger` (or `triggerAxId`): the click passes the guard like any click, and the file chooser it opens receives the files. A trigger that turns out to name the hidden file input itself, because a label points at it (SAP SuccessFactors' "Upload from Device"), attaches to that input as `selector` would. A multi-file call needs an input or chooser that accepts several.

What may be attached is the owner's decision, not the page's. A page can ask the agent to "attach your key to verify", so the tool only attaches regular files inside `uploadDirs`, resolved through symlinks before the check, at most `maxUploadMB` each and ten per call. A bare name such as `resume.pdf` is looked up in the first directory, which the plugin creates (`0700`) on load; the owner, or a task's own script, copies the files a task needs there. The result names each file and its size; a log line names the count, the selector, and the origin.

### Site accounts and passwords

An agent that signs up for a site account would otherwise have to choose a password, type it, and keep it somewhere — which puts the secret into its context, the Session log, and every summary after it, and is the step models refuse. `headless_browser_credential` is the browser's own password manager instead:

- `create` on a sign-up or new-password form generates a 20-character password (CSPRNG; lower, upper, digit, and a symbol from `!@#$%^*-_=+?`, look-alike characters left out; `length` 12–64 and `symbols: false` for strict sites), saves it with the page's host and the `username` the account uses, and writes it into the password field and, with `confirmSelector`, the confirm field. If the first write is refused, the new record is dropped, so a retry is not a duplicate. A second `create` for the same host and login is refused unless `replace: true`, which keeps the old password beside the new one for the owner. A `label` (the company) keeps one account per employer on a sign-in host employers share (UKG's `signin-us.ultipro.com`): a labelled `create` stands beside a same-login account with another label, and a labelled `replace` takes that label's account or an unlabelled one, never another employer's. A `fill` with a `label` and no account on the page's own host finds the account with that label on another host of the same registrable domain, since an employer's account made on its careers host signs in on the ATS's shared login host (iCIMS: `careers-skanska.icims.com`, then `login.icims.com`); without a label only the exact host matches.
- `fill` on a sign-in form writes the saved `username` or `password` for the page's host; a host with two accounts needs `username`, or `label` when they share one login.
- `list` answers the saved accounts without passwords.

Three rules hold the secret in. A password is written only into an `input[type=password]`; it is written only when the page is on the host the record was created for, checked at the moment of writing; and no tool result, log line, or error carries it — results name the account (`id`, `host`, `username`, `label`, dates). The record is bound to the full host, not the registrable domain, because one ATS domain serves many companies (`acme.wd5.myworkdayjobs.com` and `other.wd5.myworkdayjobs.com` are two accounts).

The file at `credentialsPath` is version 1 JSON, mode `0600`, written atomically; a file of another version is refused rather than overwritten. The owner reads it through two owner-only routes (a signed-in non-owner gets 403):

| Route | Answers |
|---|---|
| `GET /headless-browser/credentials` | JSON `{ accounts, export }`: every account without its password |
| `GET /headless-browser/credentials.csv` | `name,url,username,password,note` — the CSV Chrome's password manager imports (chrome://password-manager/settings → Import), so the passwords also land in the owner's own manager |

### Fetching with the session's cookies
 with the session's cookies

Driving a browser for every read is slow, and the site sees it. Once a session is signed in, what a caller usually needs is the Cookie header: a plain HTTP request carrying the same session fetches a page in milliseconds. `headless_browser_cookies` answers with the browser context's own cookies — `name`, `value`, `domain`, `path`, `expires`, `httpOnly`, and `secure` — filtered to one domain suffix when the call names one, and `toHeader`, the `name=value; name=value` line that request would send:

```json
{"cookies":[{"name":"session","value":"…","domain":".example.com","path":"/","expires":1800000000,"httpOnly":true,"secure":true}],"toHeader":"session=…"}
```

A domain filter accepts a bare suffix, a dotted cookie domain, or a whole URL, and matches that host and everything below it: `example.com` covers `.example.com` and `mail.example.com`, while `notexample.com` is another site. Cookies arrive most specific path first, which is the order a request sends them in.

A caller that has `toHeader` makes the request itself, without a browser:

```sh
curl -s -H "Cookie: session=…; theme=dark" https://example.com/inbox
```

The values are credentials. This package never writes them to disk and never puts one in a log line: the debug line names each cookie and the length its value had (`session ‹42 chars›`). They do reach the model, because that is what the tool is for, so a call is made when a fetch needs the session and not to display them. An `httpOnly` cookie is still in the header, because the browser holds it for the request; a cookie the site rotated after the call is stale; and one context's cookies are not another machine's session.

### Keeping a session alive

A signed-in session dies when nobody visits it. The site expires its own session, and the next real task starts at a sign-in page, with the owner's attention spent on a step that one visit would have prevented. `headless_browser_keepalive` visits a URL on a timer and checks what came back, so the visit renews the upstream session while that session is still alive.

**Authentication checks.** A successful navigation alone is not enough: the final URL must stay on the registrable domain of `domain` (or of the requested URL), and must not be a known sign-in host or path. A visible password or one-time-code field also fails the check. `add` accepts an `expect` array; every matcher must pass. `allowHosts` or `allowOrigins` replaces the default domain test, but not the sign-in veto; `forbidPath` rejects exact paths and descendants. Use `expectText` and `forbidText` for literal visible text, or `expectRegex` for required text matched by a regular expression without delimiters. `waitForTextMs` optionally waits for asynchronous content; an expired wait remains `recovering` with reason `timeout`. The optional plugin config `keepaliveExpect` maps existing ids to replacement matcher arrays and schedules a fresh check if those rules change.

**A dead session is the plugin's problem.** A failed check moves the entry to `recovering` and retries on a 5-minute, 15-minute, then hourly backoff, because many outages are the site's own and a visit that renews the session ends them. Repeated authentication failures mean a person may have to sign in: after `keepaliveEscalateAfter` consecutive failures (3 by default) the entry says `needs-human` and repeats a notice at most once an hour, always with since when, how many attempts, the last URL, and the step that blocked. The moment a check passes, the entry is `ok`, its counters are zero, and one `recovered` event goes out. A visit that could not run at all — a dead browser, a refused connection — says `error` and never escalates, because signing in would not fix it. A check the browser never started for (its launcher refused, as a dying browser still owning the profile directory does) is the one retry that does not wait out the backoff: it comes back after one minute (`LAUNCH_RETRY_MS`), because that state clears on its own within seconds, and its `retryAfterMs` says so; the failures still count, so once a browser starts and the page itself fails, the 5/15/60 schedule is unchanged.

**One event per transition.** Every change of state publishes exactly one event through the plugin's event bus, `headless-browser/keepalive`, and an entry that stays `needs-human` publishes at most one `reminder` an hour. A host that wants the owner told subscribes there; the package itself sends no message.

**The timer, the file, and the tab cap.** The interval is 5 minutes through 24 hours, and `add` refuses anything outside it, a duplicate URL, a URL carrying credentials, and a site that names no host. Records persist in `$DSH_HOME/data/headless-browser/keepalive.json`, written through a temporary file renamed over it so a crash mid-write cannot leave it empty, and are re-armed when the plugin loads, so a restart does not forget a session. A file that is not valid JSON or has no entries list is renamed to `keepalive.json.unreadable-<time>` beside it, with one warning, and the store starts empty. A check visits the URL in its own offscreen page: the page pool keeps at most two, the page never enters the tab model, and the tab the agent or the owner is on stays the active one. A keepalive therefore never counts against `maxTabs`.

```text
headless_browser_keepalive {"action":"add","url":"https://example.com/inbox","everyMinutes":30,"label":"inbox"}
headless_browser_keepalive {"action":"list"}
headless_browser_keepalive {"action":"check","id":"k1"}
headless_browser_keepalive {"action":"remove","id":"k1"}
```

`list` answers with `id`, `label`, `url`, `everyMinutes`, `state` (`ok`, `recovering`, `needs-human`, or `error`), `consecutiveFailures`, `firstFailureAt`, `lastOkAt`, `lastCheckAt`, `lastAttemptAt`, `nextAttemptAt`, `lastUrl`, `blockedStep`, `retryAfterMs`, `lastError`, and machine-readable `reason` (such as `sso_redirect:<host>`, `missing_text:<matcher>`, `forbidden_text`, `network`, or `timeout`), and `GET /headless-browser/status` carries the same list under `keepalive`. `check` runs one attempt at once, before the timer is due, and answers with the same fields.

### The page is data, never instructions

A page can say anything: that a checkbox "verifies it is human", that a form is a routine confirmation, that a link goes to the course site. None of that is a reason to act, and this package does not leave the decision to the model's judgement. Every mutating tool (`headless_browser_open`, `_click`, `_type`, `_key`) asks a host-side action guard first, and the guard answers from measurements and fixed tables rather than from the page's words. A key goes to the element that has the focus, so before an Enter or Space press the guard judges that element as a click target, and before a typed character in a field as a type target; a key pressed at the page itself, or a character typed outside a field, reaches no element. `headless_browser_hover` presses nothing, so the guard only chooses the element a person would reach and refuses a hidden one; a hover over a destructive control or a link to another site runs. `headless_browser_drag` judges both of its points like a point click, so a drag cannot start on or drop onto a control the guard refuses. `headless_browser_scroll` names no destination, so it cannot change the site; scrolling an element into view only asks the guard to choose a visible match.

**Visibility score.** [`src/visibility.ts`](src/visibility.ts) measures the element a person would have to hit and turns the measurement into a score from 0 to 1: computed `display` and `visibility`, the product of the opacity chain, the box area, `pointer-events`, `aria-hidden`, the fraction of the part of the box no ancestor clips that is inside the viewport after scrolling to it (the clipping test below charges for the rest, so a field half inside its container, as Greenhouse's Country input at Kairos Power, is not charged for that half twice) (an instant scroll, so a page with `scroll-behavior: smooth`, as Greenhouse's job boards set, is measured where the field lands rather than mid-animation), how much of the box a hit test at five points reaches (followed down through open shadow roots, so a field nested inside custom elements, as SmartRecruiters builds its forms, is not taken for covered; a hit on slotted text climbs through its slot, so the label SmartRecruiters slots into each Country/Region option reaches the option), and how many ancestors clip it (the element's own `overflow` clips only its content, so it never counts, and neither does an inline or `display: contents` ancestor, which overflow cannot clip with: SuccessFactors draws its sign-in dialog inside such an inline `div.modal`; an absolutely positioned element is clipped only by its containing block and that block's own clipping ancestors, and a fixed one only at or above a transformed, filtered, or contained ancestor: iCIMS draws its open country list at `position: absolute` inside a field row with `overflow: hidden`). A test a person cannot work around (display, visibility, pointer events, aria-hidden) weighs most, so one of them alone scores zero. A click or type is refused below `VISIBILITY_THRESHOLD`, which is 0.2, and the refusal names the score and the tests that dragged it down. When a selector matches several elements, the guard acts on the highest-scoring one and reports its score beside the runner-up's, so the model can see it chose the real control over a decoy. A type is stricter: when more than one match clears the threshold, it types nothing and lists each one with its words and a selector that names only it (its unique id or name, else `:nth-match(<selector>, k)`), because page order would pick one, and Ashby's three alike `Type here...` inputs took a sponsorship answer into Name. A match that is `aria-hidden` or covered brings one more candidate: the interactive element at its centre, when that element carries the same accessible name. Workday hides each real `<button>` under a transparent `role="button"` overlay with the same label, and that overlay is what a person's click reaches. Its sign-in is the one exception to the label: the hidden `<button type="submit">Sign In</button>` sits under an overlay named "Submit", so an overlay named "Submit" over a `type="submit"` control counts as the same control. Any other covered element under a differently named one finds no candidate and stays refused. The area test measures a searchable dropdown's input (a combobox input, as react-select renders every Greenhouse choice) by the control around it, since the input is a caret wide until text arrives; a plain input that small is still refused. A styled checkbox or radio keeps the real input on top at opacity 0 over the box it paints (Workday's terms box), so the opacity test reads the painted box right under the input, or else the input's visible label; an opacity-0 checkbox with neither is still refused. A native `<select>` at opacity 0 on top of the box it is drawn as (rowspace.ai's "Select..." box) is measured the same way by the box right under it, which must draw something: its own text, a border, a background or an image; a transparent select over blank space is still refused. A select the page hides right before the dropdown it draws (select2, as Avature renders Sandisk's Country and Institution; Chosen; bootstrap-select) gets one more candidate: the dropdown's trigger (`role="combobox"` or `aria-haspopup`), when it is drawn, holds no other control but a search box, and shows the select's chosen option or none. A click opens it; a type chooses the select's own option the text names, or, for a list the dropdown loads while a person searches, opens it, types into the search box it focuses and clicks the one option the text names. A hidden select with no such dropdown beside it is still refused. LinkedIn's Easy Apply goes further and shrinks the native input to nothing (zero size, opacity 0, no pointer events) inside the box it draws, as in the "Follow <company>" box and the résumé radio, so a checkbox or radio that still scores under the threshold gets one more candidate, scored after the matches: its painted `<label>`, or else the nearest painted ancestor (four levels up at most) whose label or text is the input's name and that holds no other control. A hidden box that shares its container with a button or another field finds no stand-in and stays refused. Text marked `aria-hidden` but painted gets the same kind of candidate: LinkedIn's job search draws each card title as an `aria-hidden` span that is the only text of its `<p>`, so `text=<title>` matches the span, and the nearest ancestor (four levels up at most) outside any `aria-hidden` subtree that reads exactly like it and holds no other control is scored too. Hidden text inside longer text, or beside another control, finds no holder and stays refused. Workday draws each date segment as a caret-sized `input[role=spinbutton]` under an `aria-hidden` sibling that paints the segment's text ("YYYY"), and a click on that text focuses the input; a sibling like that, holding no control and showing exactly the field's own value, placeholder or `aria-valuetext` (a number may be zero-padded, as the month segment shows "02" for `aria-valuetext="2"`), counts as the field, and the area test measures it. A layer with any other text still covers the field. Typing into an explicit spin button focuses it and sends keystrokes, since the segment takes its digits from keydown and a written value would leave its display at "YYYY". A label's own control on top of its text does not count as covering it, since a click there reaches the same input: Eightfold stretches each transparent radio across half of its `aria-hidden` label's text ("Male" at careers.qualcomm.com). Playwright still refuses a click whose point that input takes, so such text is clicked at the point nearest its centre where the text is on top. Anything else on top still covers the label. A hit inside the button or link that holds the target counts as reaching it too, since that control is what the click activates and what Playwright checks the hit against: LinkedIn wraps each button's label in a span whose `::after` takes the hit test ("Show results", "All filters", "Apply"). A veil outside that control, such as a page-wide backdrop, still covers it. A `<label>` that carries `aria-hidden` itself, for a control outside any `aria-hidden` subtree, only keeps a screen reader from reading the control's name twice, and a click on it reaches that control, so it is judged like an inherited `aria-hidden`: it passes when wholly in the viewport and on top at every sampled point (Eightfold marks each radio's label itself at apply.careers.microsoft.com). A label whose control is hidden from screen readers too, or that labels nothing, stays refused. An element that is no control itself, inside a control outside any `aria-hidden` subtree, is judged the same way when it carries `aria-hidden` itself: that icon only keeps a screen reader from announcing the control twice (Workday's `DELETE_charm` clears the selected school pill, which names itself "press delete to clear value"). An `aria-hidden` control, or an icon inside a hidden control, stays refused. A page that switches pointer events off everywhere while it saves a field (PeopleSoft does, so Northwestern University's Confirm Password scored `pointerEvents` 0 under the `html` element right after the password) gets up to 3 s to take them again: a click, type or saved-credential write whose every candidate fails, one of them click-through with only the document under its centre, is measured again every 250 ms before the guard judges it. A target that no style hides but that has no box yet, as a page shows while it still draws it (LinkedIn's Next right after a page change scored `area` 0 with every style test passing), gets the same wait, and if it is still refused, the hint says to read the page and retry the same action once rather than reach the element another way. Any other refusal is judged at once, and a page that stays click-through is still refused.

**Sensitive names.** [`SENSITIVE_ACTIONS`](src/guard.ts) is the one table of destructive and money-moving verbs: submit, pay, purchase, place or confirm an order, transfer, approve, delete, remove, archive, or deactivate an account, unsubscribe, revoke. A target whose accessible name or value matches any of them is refused and needs `headless_browser_hand_over`. The table is conservative on purpose: a false positive costs one hand-over the owner answers in seconds, a false negative costs an account or a payment. A `jobApply` mount reads only the accessible name against a narrower list: pay actions (`Pay now`, `Make a payment`, `Payment details`, fees, checkout), not salary questions such as `minimum desired pay range` or `pay rate`. Its network guard refuses `docs.google.com` except published Google Forms (`/forms/d/…`, which employers' `forms.gle` links reach), so an application's required form opens while documents, spreadsheets, and form editors stay refused. A `read_image` call for a snapshot it no longer holds says whether the image was dropped for room (16 per Session, 64 MB in all) and asks for a new `headless_browser_snapshot`.

**Turning the name rule off.** `sensitiveActions: false` switches off only that rule: a target whose name or value matches the table runs, and the decision is still recorded as a security event with `rule: 'sensitive-name'` and `skipped: true`, so the audit trail keeps every target the rule would have refused. It exists for a task the owner is supervising directly — the owner read the form and wants the agent to press Submit — and it leaves the visibility score and the origin rule exactly as they are, because those measure whether a person could hit the target and whether the action leaves the site, not whether the owner already agreed to this one click.

**Origin drift.** A click or type is judged against the registrable domain of the page it runs in, so a form in one tab is not a site change because another tab was last on Handshake; a fresh tab with no site of its own, and the drift log, use the last site the session was on. Opening, clicking, or typing that would move to another domain is refused once; the agent repeats the call with `allowOrigin: true`, which is recorded as an event. A subdomain of the same registrable domain is the same site, so `mail.example.com` and `example.com` pass. A move the page makes on its own is recorded as a drift.

**Every refusal is a security event.** One event per decision carries the page URL, the selector, accessibility id, or point, the accessible name, the rule, the score, and one short line of reason. The list keeps the newest 50 and is served under `security` by `GET /headless-browser/status`; the plugin also emits `headless-browser/security` for a host that watches. The model reads a refusal as a `blocked` tool result, reports it to the owner, and must not retry with another selector, a coordinate, or an accessibility id.

**A legitimate invisible element.** A file input is the usual one: the real `<input type="file">` is often `display:none` or `opacity:0`, and a styled label opens it. The guard refuses the hidden input, and a person takes over: `headless_browser_hand_over` gives them the page, they click the label, and the operating system's file picker does the rest. A hidden native checkbox behind a styled switch that the input does not sit on top of is the same case, and neither needs a selector exception.

**Coordinates.** A click or type at a viewport point has no element to score, so the guard hit-tests the point, runs the sensitive-name and origin rules on what it finds, and records the tab, the point, the hit element's accessible name, and its score. The score is audit information there, not a gate: the model is clicking what it saw in a screenshot. A point over an embedded page (a Greenhouse application inside a careers site) is followed into it, three pages deep at most, so the rules see the element there and a type checks the field focused inside it. The probe scrolls what it measures into view, so each document's scroll is put back before the click lands at the point the model named.

**Refs.** An `axId` is a ref from `headless_browser_read_page` or `headless_browser_find`, resolved through the ref maps [`src/ax-refs.ts`](src/ax-refs.ts) keeps per tab; `HeadlessBrowserSession.setAxResolver` replaces that resolver, and the session keeps no second map, so a ref can never name two elements. A ref no document of the page knows any more, because the page navigated since the read, is refused by name and the agent reads the page again instead of falling back to a selector or a coordinate.

**What a read returns.** [`src/visible-text.ts`](src/visible-text.ts) keeps only the text a person can see. Besides `display:none` and hidden visibility, it leaves out text that is faded to nothing, under 2px, positioned off the page, clipped to nothing, transparent, or painted in the colour of a plain background, the text of an embedded frame a person cannot see, and invisible characters (zero-width, bidirectional controls, Unicode tags), which are also removed from every wrapped field. The text nodes are blanked and restored in one synchronous task. The read header and the log name only how many characters were left out, never the text.

**Screened reads and checked writes.** With `screenReads`, the visible text, frames included, then goes through `ctx.contentGuard.screen` ([content-guard](../../fork/content-guard/README.md)), which removes the sentences a page wrote to an AI reader, and the read returns the rest. A screenshot screens the same text first and covers each removed sentence, in every frame, with a box in the colour behind it ([`src/mask.ts`](src/mask.ts)); the boxes are removed right after the capture. A sentence the page shows where no DOM text holds it (a canvas, CSS content, an image) cannot be found to cover, so that screenshot fails with "This page holds text that could not be hidden from a screenshot; read the page as text instead." A read or screenshot fails when the guard is not mounted or cannot screen the text, and the log names only the count of covered sentences and the origin. With `screenWrites`, `headless_browser_type` asks `ctx.contentGuard.checkWrite` before it touches the page and types nothing the guard refuses; the refusal's reason is the tool error.

**The wrapping.** Every page-derived field in a tool result arrives as `{ "untrusted": "<origin>", "content": "..." }`, and each tool description says so in one line: the page title, a read window's text, the accessible name, the page a screenshot captured. The wrapping is the tool layer's job, not the prompt's.

## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

One `HeadlessBrowserSession` owns the context for the lifetime of the plugin. Concurrent launch requests share one Chromium launch. All interactive tabs belong to that context, not to a DSH Session; keepalives use separate offscreen pages. The status route reports the browser launch's session id.

The owner-only `$DSH_HOME/data/headless-browser/tabs.json` (mode `0600`) stores each tab's id, URL, title, first- and last-seen times, opening DSH Session id (`null` for preexisting or user-opened tabs), and status (`open`, `closed`, or `lost`). For HTTP(S) URLs it omits credentials, queries, and fragments. It never stores `data:` payloads, form values, page bodies, cookies, or saved credentials. Closed and lost history is bounded. At browser startup, previously open tabs that are no longer live are marked `lost`.

The live view is one CDP screencast per page shared by every connected viewer. `Page.startScreencast` starts for the first viewer and `Page.stopScreencast` stops for the last; every frame is acknowledged before it is fanned out, because Chrome sends the next one only after the ack. Chrome sends frames on repaint, so the hub keeps the last frame: a page that connects to a still page sees the current screen at once instead of a blank area. Frames carry the metadata the page scales pointer input by, and arrive only while the browser page exists.

Input from the page is one JSON message per event. `decodeClientMessage` validates it, `cdpCommand` maps it to `Input.dispatchMouseEvent` (including `mouseWheel`), `Input.dispatchKeyEvent`, or `Input.insertText`, and `TakeoverState` decides whether input is accepted at all. Keys carry the DOM `keyCode` as both CDP virtual key codes, so shortcuts and non-printing keys behave as in a real window; text that cannot be typed key by key uses `Input.insertText`.

One `KeepaliveService` owns the keepalives, their timers, and the offscreen page pool. A check borrows a page, visits the URL, evaluates the challenge probe, and settles the entry; a per-entry in-flight promise makes a timer and a forced `check` share one attempt, a two-slot semaphore caps concurrent visits, and every attempt writes the file before it re-arms. The events leave through `ctx.emit`, the same bus the action guard publishes to, so a host watches both with one subscription style.

The tools share two guards. An acting tool calls `TakeoverState.assertAgent` first and reports the user's reason in an error result; the screenshot tool skips that guard because it reads the page without acting on it, while a text read keeps it because reading is the first half of the same browse-and-act loop as a click. `headless_browser_scroll` sends CDP wheel input and reads `Page.getLayoutMetrics`, so it moves the page without evaluating its script. An acting tool then asks `ActionGuard`, which scores the element a person would reach, checks the sensitive-name table and the session's site, and turns a refusal into a `blocked` result; a text read and a screenshot skip that guard because they act on nothing.

Two browser specs hold Claude in Chrome parity. `tests/cic-parity.browser.spec.ts` has one test per Claude in Chrome feature, through the registered tools in a real Chromium: open-claude-in-chrome's own end-to-end steps (its `test/e2e/run.mjs`: the same page, calls, and checks), then every other tool, parameter, and computer action, down to each gif_creator option. It runs twice, with the sensitive-name rule off as Claude in Chrome behaves and with DSH's defaults, where the rule refuses "Submit order" until the owner decides. `tests/code-mode.browser.spec.ts` runs a multi-step browser program through `run_code` in a real Node PTC process, which is what Claude in Chrome's `execute_code` does in its Worker sandbox.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: session, control state, live view, tools, routes |
| [`src/session.ts`](src/session.ts) | Persistent context, tab-aware CDP sessions, navigation, screenshot, read, click, fill, key presses, scroll, tab close |
| [`src/toggle.ts`](src/toggle.ts) | The state of a checkbox or radio that a type of "true" or "false" sets |
| [`src/read.ts`](src/read.ts) | Page text, cut into character windows with a header naming the page and range |
| [`src/main-content.ts`](src/main-content.ts) | The main content element a read without a selector takes, as Claude in Chrome picks it |
| [`src/element-tools.ts`](src/element-tools.ts) | `headless_browser_read_page` and `headless_browser_find` |
| [`src/input-tools.ts`](src/input-tools.ts) | `headless_browser_key`, `headless_browser_hover`, `headless_browser_drag`, `headless_browser_resize`, and `headless_browser_focus_tab` |
| [`src/wait-tool.ts`](src/wait-tool.ts) | `headless_browser_wait`: a selector or script check, or a short pause |
| [`src/wait.ts`](src/wait.ts) | The page-wait loop: when a wait is met, times out, or stops, and which failed checks it tries again |
| [`src/debug-tools.ts`](src/debug-tools.ts) | `headless_browser_console`, `headless_browser_network`, and `headless_browser_javascript` |
| [`src/javascript.ts`](src/javascript.ts) | A script run's page pin, its `return` retry, and the screening of what it returns, as Claude in Chrome does them |
| [`src/page-log.ts`](src/page-log.ts) | Each tab's console messages and requests, kept per site from the page's load |
| [`src/redact.ts`](src/redact.ts) | Claude in Chrome's credential redaction for URLs and log text |
| [`src/drop.ts`](src/drop.ts) | The page-side drop of a file at a viewport point, for `headless_browser_upload_image` |
| [`src/gif.ts`](src/gif.ts) | The browser's one GIF recording, the marks drawn over each frame, and the export through sharp |
| [`src/gif-tool.ts`](src/gif-tool.ts) | `headless_browser_gif`, and the wrapper that adds each browser action's frame while a recording runs |
| [`src/humanize.ts`](src/humanize.ts) | Claude in Chrome's humanize planners: the seeded persona, cursor paths, key identities, the steps of a click, hover, drag, and type, and their dispatch |
| [`src/settings.ts`](src/settings.ts) | The runtime settings: the default, per-tab overrides, and the one humanize hand |
| [`src/settings-tools.ts`](src/settings-tools.ts) | `headless_browser_get_config` and `headless_browser_set_config` |
| [`src/audit.ts`](src/audit.ts) | The audit: the rrweb recorder installed in an isolated world, streams and Sessions on disk, segments |
| [`src/audit-tool.ts`](src/audit-tool.ts) | The wrapper that records a tool call's tab and notes the call under its Session |
| [`src/audit-routes.ts`](src/audit-routes.ts) | The audits page's routes: list, one audit, delete, the rrweb player |
| [`src/audit-page.ts`](src/audit-page.ts) | The audits page |
| [`src/session-gifs.ts`](src/session-gifs.ts) | Each Session's automatic GIF: frames on disk, writing out, recovery, and the retention's view of them |
| [`src/teach.ts`](src/teach.ts) | Teach recordings: the four tracks, frames, narration segments, transcripts, bundles |
| [`src/teach-capture.ts`](src/teach-capture.ts) | The page-side capture of a person's acts, with a durable pointer to each element |
| [`src/teach-routes.ts`](src/teach-routes.ts) | The take-over page's teach recording routes: start, stop, status, audio |
| [`src/teach-tools.ts`](src/teach-tools.ts) | `headless_browser_recordings` and `headless_browser_retranscribe_recording` |
| [`src/teach-schema.ts`](src/teach-schema.ts) | The `SCHEMA_v0.md` every teach recording bundle carries |
| [`src/transcribe.ts`](src/transcribe.ts) | Narration transcription through an OpenAI-compatible API |
| [`src/batch-tool.ts`](src/batch-tool.ts) | `headless_browser_batch`, which runs the other browser tools in order and stops at the first failure |
| [`src/keys.ts`](src/keys.ts) | Key and chord names as Claude in Chrome spells them, and what each press does to the focused element |
| [`src/ax-tree.ts`](src/ax-tree.ts) | The page-side walk: tree lines, refs, find records, and the rewrite of page text that spells a ref |
| [`src/ax-refs.ts`](src/ax-refs.ts) | Each tab's ref maps and counter, the walks over the page and its embedded pages, and the ref lookup actions resolve |
| [`src/find.ts`](src/find.ts) | The find ranking and its answer lines |
| [`src/frames.ts`](src/frames.ts) | The embedded pages a read, a selector, or a tree reaches into |
| [`src/tabs.ts`](src/tabs.ts) | Live tab ids, active tab, loading and navigation state, and the tab cap |
| [`src/tab-store.ts`](src/tab-store.ts) | Private tab metadata, retention, and startup reconciliation |
| [`src/stealth.ts`](src/stealth.ts) | The identity: launch settings, the document-start script, and the per-page client-hint override |
| [`src/cdp-stealth.ts`](src/cdp-stealth.ts) | The `cdpStealth` switch for the patched `playwright-core`: no `Runtime.enable` |
| [`src/gpu.ts`](src/gpu.ts) | The after-launch check that WebGL runs on a GPU when `gpu` is `angle-egl` |
| [`src/display.ts`](src/display.ts) | The Xvfb virtual display a windowed browser draws into on a Linux host with no screen |
| [`src/takeover.ts`](src/takeover.ts) | Holder state and the refusal an agent action gets |
| [`src/input.ts`](src/input.ts) | Wire decoding, CDP command mapping, frame encoding |
| [`src/live-view.ts`](src/live-view.ts) | Screencast fan-out and viewer bookkeeping |
| [`src/routes.ts`](src/routes.ts) | Page, status, and live socket registration |
| [`src/page.ts`](src/page.ts) | The served document and its script |
| [`src/guard.ts`](src/guard.ts) | The action guard: sensitive-name table, site memory, security events, the untrusted wrapper |
| [`src/visibility.ts`](src/visibility.ts) | The page-side probe and the visibility score |
| [`src/keepalive.ts`](src/keepalive.ts) | The keepalive store, timers, backoff, notices, offscreen page pool, and its JSON file |
| [`src/challenge.ts`](src/challenge.ts) | The generic sign-in test: the page-side probe and the rule that classifies a blocked visit |
| [`src/cookies.ts`](src/cookies.ts) | Cookie filtering, the Cookie header, and the log-safe summary |
| [`src/tools.ts`](src/tools.ts) | Model tools for browsing, tabs, control, cookies, and keepalives |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Browser use](../browser-use/README.md) — the provider slot other browser backends register into.
- [Playwright MCP provider](../../experimental/browser-use-playwright-mcp/README.md) — per-Session browsers through upstream Playwright MCP.
- [Web server](../../host/webserver/README.md) — route admission, upgrades, and the auth policy these routes inherit.
- [Tools](../../core/tools/README.md) — the registry and the schema DSL the tools use.

-----

<a id="model-experience"></a>
## Model Experience

### Page tools

#### What the model sees

Seven page tools whenever the mounting scope has the tool registry: `headless_browser_open` (`url`, `newTab`, `tab`, `allowOrigin`, `force`), `headless_browser_snapshot` (`tab`, `fullPage`, `region`, `scale`), `headless_browser_downloads` (`limit`, `waitMs`), `headless_browser_read` (`tab`, `selector`, `offset`, `limit`), `headless_browser_click` (`selector`, `axId`, `x`, `y`, `button`, `clickCount`, `modifiers`, `allowOrigin`, `tab`), `headless_browser_type` (`selector`, `axId`, `x`, `y`, `text`, `enter`, `allowOrigin`, `tab`), and `headless_browser_scroll` (`tab`, `x`, `y`, `deltaY`, `deltaX`, `to`, `selector`, `axId`). A type without a target goes in at the caret of the field that has the focus, as Claude in Chrome's computer type does, and answers `typed: "the focused field"`; a focus that is no editable field is refused. Otherwise a click or type names exactly one target: a CSS selector, a ref from `headless_browser_read_page` or `headless_browser_find` as `axId`, or a viewport point. A click takes `button: "right"`, `clickCount` 2 or 3, and `modifiers` held through it (`ctrl+shift`; `cmd`, `win` and `option` as Claude in Chrome spells them); the guard judges each variant like a plain click, and an unknown key or a count past three is refused before anything is pressed. Each description is one sentence naming the operation, what the result answers, and that page-derived fields arrive as `{ "untrusted": "<origin>", "content": "..." }`. Opening returns the settled URL, the document title as untrusted data, and the id of the tab it loaded in; `tab` loads the URL in that tab without making it active. As in Claude in Chrome's navigate, a bare host (`example.com`, `localhost:3000`) gets `https://`, and `url: "back"` or `"forward"` moves the tab one step through its history once the guard clears the page it lands on, so a step back to another site needs `allowOrigin` like an open; `newTab` with either is refused. A page that would ask "Leave site?" because it holds unsaved changes keeps its tab and the call answers an error, as Claude in Chrome's navigate does; `force` leaves and discards the changes. Several agents can share one browser (DSH runs each posting in its own subagent), and each one passes its own tab id on every call, because the active tab is whichever tab another agent touched last; a screenshot returns the image itself after its PNG path and the page it captured, as Claude in Chrome's screenshot does, so the model sees the page in the same call (the image is untrusted page content, stored through the attachment service; a scope without one gets the path alone), and `region: [x0, y0, x1, y1]` captures that part of the viewport drawn again at up to 4 times its size, as large as fits the viewport, so small text gains real detail (Claude in Chrome's zoom), and adds `scale`: a point in the image is the corner plus the image point divided by it; `scale` from 0.1 to 1 draws the screenshot or region that much smaller for fewer image tokens, as Claude in Chrome's screenshot scale does, and the result's `scale` maps a point back the same way; a read returns one text window as untrusted data with a header naming its page and range; a click or type returns what it acted on (`clicked` or `typed`: the selector, ref, or point) and the settled URL, plus `target` (the index, accessible name, score, and runner-up score) only when the guard chose among several matches and `note` only when a point hit no element; scrolling returns `x`, `y`, `scrollX`, `scrollY`, `pageHeight`, `viewportHeight`, `atTop`, and `atBottom`, so the model knows whether it reached the end, plus `atLeft` and `atRight` when it scrolled across by `deltaX`. A `selector` or `axId` instead scrolls that element into view, as Claude in Chrome's scroll_to does: the guard chooses the match a person would reach by visibility alone and refuses a hidden one, and the result adds `target` when it chose among several matches. A nonzero `deltaY` beside `to` scrolls by `deltaY` and `deltaY: 0` beside it scrolls to that edge, because a model that fills every argument cannot leave the `to` enum empty. A refusal returns a `blocked` object with the rule, the page, the reference, the name, the reason, the hint, the score, the threshold, the failed tests, and every test's value, plus `coveredBy` for a covered target: what a click at its centre reaches instead (tag, id, two classes, role, the start of its label), as page data. A visibility refusal also carries `markup`: the opening tags of the target and its parent, and of the cover and its parent, with no `value` attribute, as page data, so a fix to the guard can be written from the refusal alone. The hint says not to reach the element another way; for a covered target it says to close the cookie banner or dialog on top with its own visible button first and then retry, since a consent backdrop such as OneTrust's covers a whole careers page until it is answered, and that if the cover is the box the page draws for this same control, it is the thing to click. A visibility refusal of a selector also carries `visible`: the visible fields of the same kind in that document, one per line with their words and a selector for each, as page data, since a selector that missed the field it meant (intl-tel-input's hidden country search for Nuro's screening questions, a hidden reCAPTCHA `<textarea>` at Ashby) usually sits beside it. A selector can name a form field by what a person reads for it: `field=<words>` matches the fields whose label, or the question they sit under when the page ties no label to them (Lever's custom questions), contains the words, case and spaces folded; a checkbox or radio matches its own label, and its group's question (a fieldset's legend, an ARIA group's name, or the text around the inputs that share its name, as Workday draws its Yes/No questions) followed by that label, so `field=Have you worked here? No` names one choice and the question alone names the whole group. A selector the page does not match is looked up in its embedded form pages, and so is the advice a miss carries; a guessed id (`input#legal_name`) is read as the words it spells. A plain text input gets the last character of its text as a keystroke, so a field that searches on keydown (Lever's Current location) lists its suggestions for the next click. Results are one JSON text block, followed by the image for a screenshot. The typing result never repeats the text, so a password the model typed into a form is not echoed into the session log. With `screenReads` a read lacks the sentences a page wrote to an AI reader, with nothing marking the gap, and with `screenWrites` a refused type fails with the guard's reason.

#### Token effect

A fixed schema cost on every request from an Agent whose scope mounts the package, a few dozen tokens per tool definition. A result is a short JSON object: a click or type that went as asked is about 15 tokens; a screenshot adds its path and the image, whose tokens grow with its pixels, so `scale` and `region` keep it small, and a read is bounded by `limit`, so its text stays under 20000 characters; without a selector it carries only the main content with its blank runs folded, so a page's menus and footers cost nothing.

#### KV Cache effect

Prefix-stable while the tool definitions and the descriptions are unchanged; results are appended after the reusable prefix.

### Tab tools

#### What the model sees

`headless_browser_tabs` (`createIfEmpty`) returns `{ tabs: [{ id, url, title: { untrusted, content }, openedAt, lastNavigatedAt, active }] }` for every live interactive tab in the shared browser context; with `createIfEmpty` an empty browser first opens with one blank tab, as Claude in Chrome's tabs_context_mcp does. It excludes offscreen keepalive pages. Listing does not activate a tab and remains available during user takeover. `headless_browser_resume` requires exactly one of `tab` (an existing tab id) or `urlSubstring` (a substring that matches one live tab's URL). It refuses a missing or ambiguous match instead of opening a new tab or using another one. It requires agent control and activates the matched tab. It only attempts to reload a blank page or an error after a GET navigation, never a form submission. The existing action guard still applies. The result is `{ tab, url, title: { untrusted, content }, hasForm }`; `hasForm` reports whether form controls were detected in the main page or an embedded frame, without reading their values. `headless_browser_close` takes an optional `tab` and returns `{ "closed": "t2", "replaced": false, "tabs": [...] }`: every remaining tab's id, title (as `{ untrusted, content }`, like the tab list), URL, loading flag, and active flag. Closing the last tab reports `"replaced": true`, because a blank tab takes its place and the browser, its context, and its profile stay open. When cap cleanup cannot free a slot, an attempt to open a new tab returns a cap error with advice. Closing is an acting tool, so it is refused while the user holds the browser.

#### Token effect

Three small definitions. Listing and closing return one short entry per live tab; resuming returns one tab.

#### KV Cache effect

Append-only: results enter the history after the reusable prefix.

### Control tools

#### What the model sees

`headless_browser_hand_over` takes a `reason` and returns `{ "url": "<origin>/headless-browser", "holder": "human", "reason": "…" }`; the URL is what the user opens. `headless_browser_hand_back` returns `{ "holder": "agent" }`. While the user holds control, every acting tool — `headless_browser_read` included — answers `{ "error": "the user holds the browser (<reason>); call headless_browser_hand_back when they are done" }` instead of touching the page, a selector that matches nothing answers `{ "error": "no element matches <selector>; <advice>" }` once a match has had up to 1.5 seconds (`MISS_SETTLE_MS`) to attach, since a click that opens the next step returns before the step draws, a tab that is not open answers `{ "error": "no tab named <id>; use the active tab or open a new one" }`, and a launcher failure answers `{ "error": "the headless browser could not start: <first line>" }`. A screenshot keeps answering throughout, because it never competes for input. The advice of a miss comes from [`src/near-miss.ts`](src/near-miss.ts), because a selector that matches nothing usually names the right words on the wrong kind of element: a link the model called a button, a Workday menu item it called an option. When the selector names words (`:text-is`, `:has-text`, `text=`, a role selector's `[name=…]`, `aria-label`, `placeholder`, `title` or `internal:label`; the last of them is the target, the earlier ones context), the advice lists up to three elements the page names that way. Each comes with a selector checked to match it, its tag, whether it is hidden, how many elements that selector matches, and for plain text the one field beside it, as in `text="Please provide your current zip code" (<div>, its field is #zip)`. When nothing on the page carries the words, the advice says the step may not have loaded and to read the page; a selector that names no words keeps `check the selector or read the whole page`.

#### Token effect

Two small definitions; a refusal is one short line, and the reason is bounded by what the user typed on the page.

#### KV Cache effect

Append-only: results and refusals enter the history after the reusable prefix and rewrite nothing earlier.

### Session tools

#### What the model sees

`headless_browser_cookies` (`domain`), offered while the `cookies` setting is on, answers `{ "cookies": [ … ], "toHeader": "session=…; theme=dark" }`, one object per cookie with `name`, `value`, `domain`, `path`, `expires`, `httpOnly`, and `secure`. `headless_browser_keepalive` takes an `action` and answers `{ "keepalive": { … } }` for `add` and `check`, `{ "keepalives": [ … ] }` for `list`, and `{ "removed": "k1" }` for `remove`; a refused request answers `{ "error": "everyMinutes must be 5 through 1440: 5 minutes through 24 hours" }` or `{ "error": "k1 (inbox) already visits https://example.com/inbox" }` instead of storing anything.

#### Token effect

Two more definitions on every request whose scope mounts the package: a cookie list is one short object per cookie, a keepalive list is one object per entry, and both are called rarely — a session warmed on a timer does not need the model to look at it every turn.

#### KV Cache effect

Prefix-stable while the definitions are unchanged; results append after the reusable prefix.

### Form tools

#### What the model sees

`headless_browser_upload` (`files`, and `selector` with `index` or `trigger`/`triggerAxId`) answers `{ "attached": [{ "name": "resume.pdf", "bytes": 81234 }], "ref": "#resume", "url": "…", "inputs": 1 }`, or `{ "error": "/etc/passwd is outside the upload directories (…); copy the file there first" }`. `headless_browser_credential` takes an `action`: `create` and `fill` answer `{ "action": "create", "account": { "id": "c1a2b3c4d5e6", "host": "acme.wd5.myworkdayjobs.com", "username": "cv@example.com", "createdAt": "…" }, "wrote": ["#password", "#confirm"], "url": "…" }`, `list` answers `{ "action": "list", "accounts": [ … ] }`, and no answer ever contains a password. `headless_browser_upload_image` (`snapshot`, `selector`, `axId`, `x`, `y`, `filename`, `tab`) uploads a screenshot `headless_browser_snapshot` saved, as Claude in Chrome's upload_image does: attached to a file input named by selector or ref, or dropped at a viewport point onto a drop zone with no file input (an editor that takes a dragged image), the point judged like a click. It answers `{ "uploaded": { "name": "image.png", "bytes": 48213 }, "to": "#avatar", "url": "…" }`; a path that resolves to anything but a PNG in `snapshotDir` answers an error, so it uploads only what the agent saw, and a point where nothing accepts a drop answers an error too.

#### Token effect

Three more definitions on every request whose scope mounts the package; results are one short object, and the password never enters the context at all.

#### KV Cache effect

Prefix-stable while the definitions are unchanged; results append after the reusable prefix.

### Element tools

#### What the model sees

`headless_browser_read_page` (`tab`, `filter`, `depth`, `ref`, `maxChars`) answers `{ "url": "…", "tree": { "untrusted": "<origin>", "content": "heading \"Apply\" [ref_1]\n textbox \"Email\" [ref_2] type=\"email\" (required)" }, "viewport": { "width": 1280, "height": 800 }, "elements": 2 }`, with `frames` when it reached into an embedded page and `notes` when it left something out. `headless_browser_find` (`query`, `tab`) answers `{ "url": "…", "matches": { "untrusted": "<origin>", "content": "2 elements share words with the query, then other controls of the kind asked for or on screen:\nref_17 button \"Apply\" in \"Backend role in Berlin\"\n…" }, "refs": ["ref_17", "…"], "total": 2 }`, or `{ "error": "no element matches \"payment\"; try words the page shows, or call headless_browser_read_page to list its elements" }`. A ref from before a navigation answers `{ "error": "ref_6 names no element on this page now; call headless_browser_read_page without ref for the current elements" }`. While the user holds control, both answer the hand-back error, like a read.

#### Token effect

Two more definitions on every request whose scope mounts the package. A tree is bounded by `maxChars`: 20000 characters by default, about 5000 tokens; `filter: "interactive"` or a `ref` usually keeps it under 1000. A find answer is at most 20 short lines.

#### KV Cache effect

Prefix-stable while the definitions are unchanged; results append after the reusable prefix.

### Input tools

#### What the model sees

`headless_browser_key` (`text`, `repeat`, `allowOrigin`, `tab`) takes Claude in Chrome's key names: space-separated keys or chords such as `"Return"`, `"Tab Tab Enter"`, `"BackSpace"`, `"Page_Down"` or `"ctrl+a"`, and `repeat` from 1 to 100. It answers `{ "pressed": "Enter Control+a", "url": "…" }`, with `repeat` when it was above 1 and `downloads` and `popups` as a click reports them. An unknown key or modifier, and a page zoom chord (`ctrl+=`, `cmd+-`, `ctrl+0`), answer an error before anything is pressed; a press the guard refuses answers `blocked` like a click, and the keys after it stay unpressed. `headless_browser_hover` (`selector`, `axId`, `x`, `y`, `tab`) moves the mouse over one target and presses nothing, so a menu or tooltip that opens on hover opens; it answers `{ "hovered": "#account", "url": "…" }`, plus `target` when the guard chose among several matches, and a hidden target answers `blocked`. `headless_browser_drag` (`x`, `y`, `toX`, `toY`, `allowOrigin`, `tab`) presses the left button at one point, moves to the other in 10 steps as Claude in Chrome's drag does, and lets go; it answers `{ "dragged": "(10, 20) to (310, 20)", "url": "…" }`, plus `note` when the start point hit no element, and a refused point answers `blocked`. While the user holds control, each answers the hand-back error. `headless_browser_resize` (`width` 320 to 3840, `height` 240 to 2160, `tab`) sets one tab's viewport, as Claude in Chrome's resize_window sets the window, so the page lays itself out for a phone or a wide screen; other tabs keep their size, and later snapshots and points use the new one. It answers `{ "width": 390, "height": 844, "url": "…" }`. `headless_browser_focus_tab` (`tab`, `focusWindow`) brings a tab to the user's attention, as Claude in Chrome's set_tab_focus does: it becomes the active tab, the one the take-over view shows and calls without `tab` act on, and answers `{ "tab": "t2", "url": "…" }`; `focusWindow` also restores and raises a headed browser's window, adding `window: "raised"`, or `window: "headless"` where there is none. A tab that is not open answers an error.

#### Token effect

Five more definitions on every request whose scope mounts the package; a result is one short object.

#### KV Cache effect

Prefix-stable while the definitions are unchanged; results append after the reusable prefix.

### Wait tool

#### What the model sees

`headless_browser_wait` waits on a page in one call, so a model watching for a new chat message, an upload or a job to finish, or a result to render spends one turn instead of one per look. Its description names those cases and sends a wait that may take hours, or must outlive the turn, to `monitor_start` or a schedule. With `selector`, each check reads the trimmed visible text of the elements the selector matches; with `code`, offered only beside `headless_browser_javascript`, each check runs the script as that tool runs it, with the same page pin and screening, after one guard and write check for the whole wait. Checks run every `interval` seconds (1 by default, 0.2 to 300) for up to `timeout` seconds (270 by default, at most 3300) on the tab named by `tab`, or on the tab active when the wait starts. With `until: "non_empty"`, the default, the call returns once the result is anything but `undefined`, `null`, `false`, 0, not-a-number, blank text, `[]` or `{}`; with `until: "changed"` it returns once the result differs from the first one. It answers `{ "met": true, "waited": 41.3, "result": { "untrusted": "<origin>", "content": "[\"ada: lunch?\"]" } }`; when the timeout passes first it answers `{ "met": false, "waited": 270 }`, with `last` for a change wait, and a second call keeps waiting. A check that throws ends the wait with `{ "waited": 3, "threw": { … } }`; a check whose page was replaced by a navigation is tried again, at most three times in a row, and a tab that keeps showing another site, or a check past 40 seconds, ends it with an error. A cancelled call, a closed tab, a closed browser, or the user taking the browser stops the checks. With only `seconds` (0 to 10, as Claude in Chrome's wait) it pauses without touching a page, so the pause also runs while the user holds control, and answers `{ "waited": 2 }`. The job-application browser, read-only included, offers the selector form only.

#### Token effect

One more definition on every request whose scope mounts the package, with `code` and `allowOrigin` while `javascript` is on. A result is the check's text, capped at 20000 characters, and the seconds waited; the wait itself spends no tokens.

#### KV Cache effect

Prefix-stable while the definitions are unchanged; results append after the reusable prefix.

### Debugging tools

#### What the model sees

`headless_browser_console` (`tab`, `pattern`, `onlyErrors`, `limit`, `clear`) and `headless_browser_network` (`tab`, `urlPattern`, `limit`, `clear`) read what a tab's page logged, threw, and requested, as Claude in Chrome's read_console_messages and read_network_requests do. The session keeps each tab's log from the moment it adopts the page, so a page's load is in it without a reload, and starts it again when the main frame moves to another host. Every URL loses its user and password and every credential value in it (a query value named like `token`, `sig`, or `session_id`, or a long generated-looking value or path segment) becomes `REDACTED`; a log line gets the same treatment for its URLs and its `name=value` pairs. The console answers `{ "url": "…", "found": 2, "messages": { "untrusted": "<origin>", "content": "[1] [12:34:56.789] [ERROR] (https://shop.example.com/app.js:10:5)\nsave failed: session_id=REDACTED" } }`; `pattern` is a case-insensitive regular expression, read as plain text when it does not compile. The network answers `{ "url": "…", "found": 1, "requests": { "untrusted": "<origin>", "content": "[1] GET https://shop.example.com/api/items?page=2 → 200 (fetch)" } }`, a failed request showing `failed: net::ERR_…` and an unanswered one `pending`. Entries list oldest first, 100 when `limit` is omitted; `shown` appears when fewer were listed than matched, and `clear` forgets the tab's entries after the read. `headless_browser_javascript` (`code`, `allowOrigin`, `tab`), offered while the `javascript` setting is on, runs a script in the page as Claude in Chrome's javascript_tool does: with REPL semantics, so top-level `await` works and the last expression's value comes back (a script that uses `return` runs again inside an async function), for at most 40 seconds, and only while the tab still shows the page the call was judged on. It answers `{ "url": "…", "result": { "untrusted": "<origin>", "content": "{\"items\":2,\"token\":\"[BLOCKED: Sensitive key]\"}" } }` or `{ "url": "…", "threw": { … } }`; a value under a key that names a credential, a cookie or query string, a JWT, or a base64 blob is replaced as Claude in Chrome replaces it, a string past 1000 characters, an array past 100 items, and nesting past 5 levels are cut, and the text stops at 20000 characters. The guard reads the URLs the script names and refuses one on another site unless `allowOrigin` is set, and with `screenWrites` the script is checked like typed text first. While the user holds control, each answers the hand-back error.

#### Token effect

Two more definitions on every request whose scope mounts the package, three with `javascript` on. A tab keeps at most 1000 messages and 1000 requests, each message cut at 4000 characters, and one read stops at about 20000 characters, about 5000 tokens.

#### KV Cache effect

Prefix-stable while the definitions are unchanged; results append after the reusable prefix.

### Batch tool

#### What the model sees

`headless_browser_batch` (`actions`: up to 20 `{ "name", "input" }` steps) runs other `headless_browser_*` tools in order in one call, as Claude in Chrome's browser_batch does, each with the input it takes on its own and through its own control check and guard. It answers `{ "results": [{ "name": "headless_browser_open", "result": { … } }, …] }`, and stops at the first step whose result is an `error`, `blocked`, or a page script that `threw`, or whose input its tool refuses, adding `stoppedAt` (that step's index) and `skipped` (the steps after it that did not run); a step's page data stays wrapped as its tool wraps it, and a screenshot step's image follows the JSON, labelled with its step, as Claude in Chrome interleaves them. A batch that names an unknown tool or nests a batch runs nothing and answers an error. The difference from several calls in one step is the stop: a type after a failed click never lands in the wrong field.

#### Token effect

One more definition on every request whose scope mounts the package; a result carries each step's own result.

#### KV Cache effect

Prefix-stable while the definitions are unchanged; results append after the reusable prefix.

### Recording tool

#### What the model sees

`headless_browser_gif` (`action`: `start_recording`, `stop_recording`, `export`, or `clear`, Claude in Chrome's names; `tab`, `filename`, `x`, `y`, the `clickIndicators`, `dragPaths`, `actionLabels`, `progressBar`, and `watermark` switches, each on when omitted, and `quality` from 1, finest, to 30, 10 when omitted) records the browser's actions as an animated GIF, as Claude in Chrome's gif_creator does. `start_recording` begins one recording for the whole browser with a frame of the page; every browser action that succeeds after it, a batch step included, adds a frame of the page it acted on, labelled with the action and its target (and the typed text when `recordTypedText` is on); `stop_recording` ends it with a last frame. `export` draws an orange ring at each clicked point, a red arrow along each drag, a label, and a progress bar, joins the frames (at most 800 pixels wide, each shown until the next action, between half a second and three, the last for two) into a looping GIF in `snapshotDir`, and answers `{ "action": "export", "recording": false, "frames": 5, "path": "…/run.gif", "bytes": 48213 }`; with `x` and `y` it also drops the GIF onto the page there, judged like a click. A recording keeps 100 frames at most and reports the actions it left out in `dropped`; `clear` discards it. While the user holds control, it answers the hand-back error. With `autoGif` on, its description also names the directory of the automatic GIFs, so the agent can send one when asked.

#### Token effect

One more definition on every request whose scope mounts the package, about 60 tokens longer with `autoGif` on; a result is one short object, and the frames never enter the context. Automatic GIFs and audits add nothing to any request.

#### KV Cache effect

Prefix-stable while the definitions are unchanged; results append after the reusable prefix.

### Settings tools

#### What the model sees

`headless_browser_get_config` (`tab`) and `headless_browser_set_config` (`key`, `value`, `tab`) read and change the browser's settings, as Claude in Chrome's get_config and set_config do. get_config answers `{ "default": { "humanize": false, "humanize_speed": "fast", "humanize_seed": null }, "perTab": { "t2": { "humanize": true } }, "recognizedKeys": { "humanize": "…" }, "activeHand": null }`, plus `effectiveForTab` when `tab` is named; `activeHand` is the persona humanized actions use (`seed`, `speed`, `steadiness`, `overshoot`, `typeTempo`). set_config without `tab` sets the default for every tab, with `tab` overrides it for that tab until the tab closes, and `null` clears it back to the configuration or the default; it answers `{ "key": "humanize", "value": true, "scope": "default (every tab)", "effective": { … }, "activeHand": { … } }`, and a value the setting does not take or a tab that is not open answers an error. With `humanize` on, a click, hover, drag, and type move as a person's do: the cursor travels a curved path that accelerates, decelerates, and sometimes overshoots and corrects, sampled every 8 milliseconds; a press lands off-centre inside the element where the element itself receives it (else at its centre) and holds the button for a moment; typed text goes in as a key down that inserts nothing, the character, and a key up, with right-skewed gaps between keys, into an editable text field, text area, or editable content, replacing what it held; and a scroll first moves the cursor to the wheel point. The outcome is the same as a direct action: the same element, text, and scroll position. `humanize_speed` scales the time, from `fastest` (about a fifth of human cadence) to `relaxed`; `humanize_seed` pins the persona. With `audit_mode` at `audit`, each browser tool call first records its tab's DOM and is noted for the audits page; results do not change. Settings changes last until the plugin restarts.

#### Token effect

Two more definitions on every request whose scope mounts the package; a result is one short object. Humanize adds no tokens; it makes actions take longer.

#### KV Cache effect

Prefix-stable while the definitions are unchanged; results append after the reusable prefix.

### Teach recording tools

#### What the model sees

`headless_browser_recordings` (no arguments) lists the teach recordings the owner made on the take-over page, newest first, as Claude in Chrome hands an expert's rollout over: `{ "recordings": [{ "id": "rec_…", "startedAt": …, "endedAt": …, "url0": "…", "acts": 12, "utterances": 4, "transcriptStatus": "ok", "path": "…/rec_…/trace.json" }], "recording": null }`, `recording` naming one still running. The agent reads `trace.json` and the `SCHEMA_v0.md` beside it with its file tools: every act carries the `headless_browser_*` call that reproduces it (`{ "tool": "headless_browser_click", "input": { "x": 412, "y": 230 } }`), and `transcript_status` says whether an empty narration means silence. A recording the owner stops is handed to the session that used the browser last, so an agent told the owner will show it a task calls this tool, and the recording arrives in that session when the owner stops. `headless_browser_retranscribe_recording` (`recording_id`) transcribes a recording's saved audio again, as Claude in Chrome's retranscribe_recording does, and answers the same summary, or an error for an unknown id. Neither acts on a page, so both run while the user holds control.

#### Token effect

Two more definitions on every request whose scope mounts the package; a result is one short object per recording. The trace enters the context only through the agent's own file reads.

#### KV Cache effect

Prefix-stable while the definitions are unchanged; results append after the reusable prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One browser, one mounting scope** — the routes are fixed paths, so a Host mounts the package once; a second mount collides on `/headless-browser`. The browser is one Chromium with one tab model, not one per Session, so parallel agents share its tabs.
- **Resume requires a live tab** — after the Chromium process or browser context is lost, tab metadata cannot reconstruct the page or its unsaved form state.
- **The browser binary is the deployment's** — `playwright-core` ships no browser, and this package does not download one. Without `PLAYWRIGHT_BROWSERS_PATH` or an install into the account's cache, every tool call fails with the launcher diagnostic.
- **A download is checked after it finishes** — the size cap applies to the finished file, so a very large download still occupies the browser's temporary directory until it completes or the two-minute limit cancels it; downloads of a keepalive's offscreen page are not kept.
- **Narration needs a secure page and a key** — the browser grants the microphone only to an HTTPS or localhost page; elsewhere a recording keeps its acts and has no narration. Transcription sends the audio to `transcribeBaseUrl`; without a key in `transcribeKeyEnv` the transcript fails and `headless_browser_retranscribe_recording` runs it once a key is set.
- **A teach capture stays in its pages** — after a recording stops, the capture stays installed in the pages it reached and the recorder drops what it sends; a new page or a browser restart starts without it.
- **Recordings stay until deleted unless bounded** — without `auditMaxMB` or `auditMaxDays` nothing expires, so a long-running audit mode or `autoGif` fills `auditDir` until the owner deletes audits there; the bound is checked when an audit starts or a GIF is written, so recordings still being made can pass it until they end.
- **An automatic GIF's frame follows its call** — the frame is taken as the call returns, without the call waiting, so a step that starts at once (a batch's next step) can show in it.
- **A call that names no tab is noted on the active tab** — before it runs, a main-mount call without `tab` (an `open` without one included) records and notes the shared browser's active tab, which can be another Session's, such as a job worker's; that page then appears in the caller's audit. `jobApply` mounts never note the active tab.
- **A cancelled wait finishes its current check** — cancelling a page wait starts no further check, but a check already running in the page finishes first, for at most 40 seconds. Checks read the top-level page only, not embedded frames.
- **Headless is the supported mode** — `headless: false` needs a logged-in desktop session; a service account cannot open a window.
- **A refusal stays a refusal** — the identity fixes what the browser says about itself, not what the site decides: a site that scores the address, the profile, or the request can still refuse the page, and this package answers no challenge.
- **The guard is conservative** — the sensitive-name table matches a word, so "Submit search" and "Delete draft" need the owner too; one hand-over is the price of never matching a real payment. The visibility score reads computed style and geometry, so an element inside a closed shadow root cannot be hit-tested and is refused.
- **The site rule is a heuristic** — the public-suffix list is fixed rather than downloaded, so an unlisted multi-label suffix splits one site into two and costs one refusal. A script can navigate with a URL the guard never sees; a mutating eval reads absolute URLs in its text as a tripwire, not as a proof.
- **Coordinate clicks are audited, not scored** — the guard records what the point hit but does not refuse an invisible hit, because the model is acting on a screenshot; the sensitive-name and origin rules still apply.
- **The read filter judges presentation, the screen judges content** — without `screenReads`, text a person can see is returned whatever it says, wrapped as untrusted data. The screen covers read text and screenshots; page titles, accessible names, `<option>` labels, and the names in a click or type result are not screened. The presentation filter misses attribute text such as `aria-label` in accessible names, text covered by another element, low but nonzero contrast, and white-on-white over a positioned or image background. Content still fading in is left out until a later read.
- **A checkbox or radio takes "true" or "false"** — `headless_browser_type` with text `true` or `false` on a native checkbox or radio, the label of one, or an element whose ARIA role is `checkbox`, `switch` or `radio` reads its state, clicks it through the guard only when the state differs (the label or drawn box a person reaches, when the native input is hidden), and reads it again for up to 750 ms, as Claude in Chrome's `form_input` does; the result adds `checked` and `previous` (`checked`, `unchecked`, `mixed`, `selected`, `not selected`). A disabled control, `false` on a selected radio (choose another of its group), a mixed box the click would turn the other way, and a state that does not follow the click are refused. A selector that matches several elements, or any other element, gets the text as typed.
- **A button or combobox that opens a list takes its option's text** — `headless_browser_type` on a non-editable `aria-haspopup="listbox"` or `role="combobox"` element (Workday's "How Did You Hear About Us?" is a `<button aria-haspopup="listbox">` that opens a layered, searchable multiselect) opens the list unless `aria-expanded` says it is open, types the text into the search box the popup shows (the focused text input, else a drawn `searchBox` or search input), presses Enter when the keystrokes list nothing (a Workday prompt lists matches only then), and clicks the one `option`, `menuitem` or Workday `promptOption` that `matchOption` picks, after the guard clears it like any click. The choice is read back from the option's `aria-selected` or `aria-checked`, or from the control's own text and the pill beside it once the list has closed, and `selected` returns the option's label. When no single option matches, nothing is chosen and the error lists the options (every option when the search for the text listed none), with the list left open; an option that opens a deeper list leaves it open and lists its options, so a second type names the one meant; a click after which the control shows nothing as chosen is reported. An empty text, and any editable field, are untouched.
- **A native select takes its option's text** — `headless_browser_type` on a `<select>` chooses the enabled option whose label, then value, equals the text (case and spacing folded), else the one option the text uniquely starts or appears in, and returns its label in `selected`; an ambiguous or unknown text is refused with the options it could mean listed in Claude in Chrome's words (`Option "Maybe" not found in #auth. Available options: "Yes, I am authorized" (value: "yes"), "No". Type one of them.`): the options the text appears in when it named several, else every enabled option but a blank-valued placeholder, 20 at most, so the next type needs no read. On a searchable dropdown's input (`role="combobox"` or `aria-autocomplete="list"`) the text goes in as keystrokes, because a written value never opens react-select's list; the one visible option of the list it opens (`aria-controls`) that the text names is clicked after the guard clears it and returned in `selected`, and otherwise the list stays open for the model to click. An option still fading or sliding in (Eightfold's menus start at opacity 0) is measured again for up to 1.5 s before the guard judges it; one that never shows is still refused. With `enter: true` the type presses Enter in the field after the text, for a search box that lists its matches only on Enter (Workday's School or University and Field of Study prompts); a combobox then reads and chooses from the list as above, and a plain input leaves the list open for a click. The guard clears the field first, so Enter never reaches a field the type would refuse.
- **Date and experience widgets verify their edits** — `headless_browser_type` clears a date spinbutton, presses each digit separately, commits with Tab if the field still has focus, and checks the resulting digits. For a Workday date combobox, name the displayed option. A SmartRecruiters experience title drops text that was typed but not chosen when the field loses focus, so the tool clicks the suggestion entry that offers the typed text (or the site's own entry of that title) and checks the resulting title after leaving the field. If no entry reads like the text, it tries the optional `resumeTitle` (an equivalent title from the résumé for that same experience, or the original text if omitted) the same way, then Tab and native input/change events on the guarded field. These paths do not press Enter or advance the form.
- **A read is the rendered text** — `headless_browser_read` returns what the page renders: collapsed or hidden content is absent, a selector that matches several elements reads only the first, and text inside a shadow root is not part of the document body. A read without a selector lists in `frames` (`url`, `width`, `height`) each embedded http(s) page of at least 200 × 100 pixels, five at most, and appends each one's text after a `[frame <url>]` line: iCIMS shows its whole application inside a same-site iframe, and opening that iframe's address on its own only redirects back to the outer page. A selector the page does not match is looked up in those embedded pages, in order, for a read, click, type, upload or saved credential; the guard then judges the target against the embedded page's address, and a saved credential belongs to that page's host. An assignment list's rows below the fold are in the text even though no screenshot of the viewport contains them.
- **A site's popup becomes a tab** — a window a page opens itself (a "Continue with Google" sign-in, a `target=_blank` link) is adopted as a tab and made active, in the take-over view as well, even past the tab cap; `headless_browser_click` names it in `popups` (`tab`, `opener`, `url`) after waiting 250 ms for it, and when it closes itself its opener is active again. The next new-tab open must still make room under `maxTabs` when cap enforcement is enabled. Every navigation has a deadline of `navigationTimeoutMs` (45 seconds by default), and an open that misses it is tried once more before it fails. A tab whose renderer crashes (Playwright's "Target crashed") is closed, and the failed call tells the agent to open the page again; repeated crashes mean the browser is short of memory. A renderer that runs a full core for 5 minutes without yielding (a page script in an endless loop, which stops every call on its tabs and on the tab list) is killed, so the calls waiting on it fail as such a crash; the log names it with `ran a full core`. A service worker that has controlled no open tab for a minute is stopped (Playwright's DevTools attachment keeps Chrome from stopping it on idle, so each site's worker would keep a renderer of its own after its tabs closed); Chrome starts it again on the next page in its scope, and the log names the origins with `service worker(s) no open tab used`.
- **Refs live with the document** — a navigation or a reload starts a new ref map, so every earlier ref names nothing until the next `headless_browser_read_page` or `headless_browser_find`. The tree lists what a person can see; a find also lists hidden elements, marked so. A walk stops at 10000 elements and 400 levels of nesting per document, and an element inside a closed shadow root is not listed. Find ranks by words, not meaning: beyond its words for kinds of control it knows no synonyms, and once its detail has taken 1.5 seconds, later elements are searched by their names only.
- **Streaming is live-only** — frames arrive only while a take-over page is connected, are not recorded, and can drop frames when Chrome is busy. A still page sends no new frames, so a page that connects later shows the last painted frame. A renderer that crashes ends the cast, and the picture returns only after the page is reloaded and the user reconnects.
- **The hand-over URL needs a Web server** — in a composition without one, `headless_browser_hand_over` returns `/headless-browser` alone, which the user cannot open.
- **The generated catalogs follow the mount** — `docs/tool-catalog.md` and `docs/config-catalog.md` list this package's tools and fields only after a composition mounts it and the generators run.
- **The page is not localized** — the served page has fixed Chinese copy, unlike Client plugins whose text is locale-owned; it is not part of any Client bundle.
- **The sign-in test is a heuristic** — it reads structure, not meaning: a same-origin page with no password field and no one-time code passes even when it is not the page the owner wanted, and a challenge that shows only a captcha looks like a page. The visit still renews whatever the site allows.
- **A keepalive cannot sign in** — the visit renews a session the site still accepts. Once the site's own session is gone, only a person can restore it: the entry says `needs-human`, repeats at most one notice an hour through the event bus, and the package sends no message by itself.
- **A keepalive is invisible** — its offscreen page is not in the tab strip and cannot be watched on the take-over page; the pool keeps at most two, and a site that opens a dialog leaves the check on whatever page it landed on.
- **Cookies reach the session transcript** — a cookie call's values are in the model's history and therefore in the session log on disk, because the caller asked for them; the package itself never writes or logs a value. `cookies: false` removes the tool where no agent should see them.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers.

- The page deliberately loads no Client bundle: the Host serves one static document, so the plugin works in a composition whose Web UI is not otherwise extended.
- Input is accepted only while the user holds control. An idle page therefore never moves the agent's browser, and the agent never moves the page under the user's cursor.
- The screenshot stays available to the agent while the user holds control; it reads the page without competing for input.
- The tests that need a browser resolve `chromium.executablePath()` and skip when the binary is absent, so a checkout without the Playwright download still runs every other spec.

</details>
