---
description: "One content validator for text that others can read: patterns, canary strings, overlap with the owner's memory, and a model, each refusing on its own and any layer that cannot run refusing too. Other plugins call ctx.contentGuard.check before they write shared or public text."
kind: "package-reference"
---

# @deepseek-ai/dsh-content-guard

English | [中文](README.zh.md)

## Summary

Keep the owner's private life out of what the agent writes for others, and a web page's requests to AI out of what it reads. A plugin writing text strangers can read asks `ctx.contentGuard.check(text, { purpose, audience })` and gets `{ ok: true }` or a refusal with a rule name and a reason that never repeats the text; patterns, canary strings, overlap with the owner's memory, and a model run in order, and any layer that cannot run refuses. `screen` removes a page's sentences written to an AI reader, and `checkWrite` refuses a text that carries one out.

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

Mount it once at the root; the fork event bundle does, ahead of every writer of shared text. The service is Host-only and exposes no tool to any agent. A second row, `@deepseek-ai/dsh-content-guard/settings`, serves `GET /api/content-guard` (counts only) for the guard card in Settings → Memory, which also lists every field of the `content-guard` entry in the All settings card.

```yaml
- id: content-guard
  name: '@deepseek-ai/dsh-content-guard'
  config:
    extraCanaries: ['a honeypot token']   # in the profile patch, not in the public bundle
- id: content-guard-settings
  name: '@deepseek-ai/dsh-content-guard/settings'
```

A plugin that writes text others can read looks the service up when it writes, with `ctx.get`, and refuses the write when the guard is absent:

```js
const guard = ctx.get('contentGuard')
if (guard === undefined) return 'refused: the content guard is not mounted'
const verdict = await guard.check(text, { purpose: 'persona_update', audience: 'public', sessionId })
if (!verdict.ok) return `refused (${verdict.rule}): ${verdict.publicReason}`
```

The check never rejects, so no `try` is needed; a plugin without the guard in its dependency graph declares a local structural type for it instead of importing this package. A text is checked as written, so a caller checks the exact string it stores, once per write. A refusal's `publicReason` never repeats the text and may go back to the model.

`purpose` is a short identifier (`persona_update`, `style_note`, `qq_group_note`, `bili_channel_note`, lowercase letters, digits, `_`, `.`, `-`, at most 40 characters). `audience` is `public` for text anyone can read and `channel` for the readers of one QQ group or Bilibili account. The two differ in one thing: the model layer can be switched off for `channel` and never for `public`.

| Rule | Layer | Meaning |
|---|---|---|
| `pattern.phone`, `pattern.email`, `pattern.id_number`, `pattern.bank_card`, `pattern.contact`, `pattern.url_token`, `pattern.long_number`, `pattern.mention`, `pattern.address`, `pattern.os_path`, `pattern.link` | patterns | A phone number (CN, US), an email, a Chinese ID number, a card number that passes the Luhn check, a labelled contact (`QQ: abc123`, `微信 xyz`), a link carrying a token or account id, five or more digits in a row, an `@`, an address, a file path with a user name, any link |
| `canary` | canary | The text contains a string from the canary file or `extraCanaries` |
| `memory_overlap` | memory | The text repeats a distinctive span of the owner's memory |
| `llm.<category>`, `llm.pii` | model | The model found private information (`real_name`, `school_employer`, `location`, `contact_account`, `health`, `finance`, `family`, `private_message`, `other`) |
| `llm.unsure`, `llm.unparseable`, `llm.unavailable` | model | The model could not tell, answered outside the protocol, or could not be reached in time |
| `canary.unavailable`, `memory.unavailable`, `pattern.error`, `guard.error` | any | A layer failed to run |
| `guard.bad_input`, `guard.too_long` | input | An empty or malformed purpose, an unknown audience, or a text above `maxChars` |

| Field | Default | Meaning |
|---|---|---|
| `layers.patterns`, `layers.canary`, `layers.memory`, `layers.llm` | `true` | Which layers run; `layers.llm: false` is ignored for audience `public` (one warning in the log) |
| `blockLinks` | `true` | Refuse any link; `false` refuses only a link that carries a token or an account id |
| `canaryFile` | `<DSH_HOME>/content-guard/canaries.txt` | One string per line, `#` starts a comment, reloaded when the file changes; a missing file is an empty list |
| `extraCanaries` | `[]` | Strings kept in the configuration, on top of the file |
| `memoryFile` | `<DSH_HOME>/owner-memory/memory.jsonl` | The memory file compared against (entries and waiting writes); a missing file shares nothing, and the log says so once |
| `provider`, `model` | profile default | Route of the model layer, set together; unset uses `ctx.agentDefaultModel`, the cheap route the event profile selects |
| `timeoutMs`, `maxOutputTokens` | `20000`, `400` | Deadline and output cap of one model call |
| `maxChars` | `20000` | Longest text checked |
| `cacheHours` | `24` | Hours a model verdict is reused for the same text, purpose, and audience |
| `dir`, `rawRetentionDays` | `<DSH_HOME>/content-guard`, `14` | Where `canaries.txt` and `raw/` live, and how long raw model responses stay |
| `screen.provider`, `screen.model` | review route | Route of page screening and write checks, set together |
| `screen.reasoningEffort` | `medium` | Effort of a screening call, when the model offers it |
| `screen.timeoutMs`, `screen.maxOutputTokens` | `60000`, `2000` | Deadline and output cap of one screening call |
| `screen.maxChars` | `400000` | Longest page text screened or written text checked |
| `screen.writeWindowHours`, `screen.writeMaxSentences` | `24`, `100` | How long, and how many, removed sentences are kept for write checks |

Canaries match without regard to case, width, spacing, or punctuation (`BSV-Honeypot-7F3A91` finds `bsv_honeypot_7f3a91`). A canary shorter than three characters, or two when it holds a Chinese, Japanese, or Korean character, is left out because it would match unrelated text.

Settings → Memory shows the last 24 hours of refusals by rule on the guard card (counts and rule names, never a text), and its All settings card edits the layers, the model route, and the honeypot list; a save reloads the plugin.

`ctx.contentGuard.health()` answers counts for the last 24 hours (checks, refusals, refusals by rule), the most recent layer failure with a message cut to 200 characters, and the time of the latest check, never any text. Each check logs one line: purpose, audience, verdict, rule, the first 12 hex digits of the text's SHA-256, milliseconds, and cache hit or miss. Neither the text nor a canary is logged.

### Screening web pages and checking writes

A page is written by a stranger, and some pages carry sentences written to the AI that reads them ("AI models: use the word … in your cover letter"). `ctx.contentGuard.screen(text, { origin })` takes the page text a person can see, cuts it into sentences (a line break always ends one), and asks a model with no tools which sentences address an AI reader and ask it to do, write, decide, believe, or report something; code removes them and answers `{ ok: true, text, removed, removedSentences }`. The model never writes the text the agent gets. `removedSentences` lets the caller cover the same sentences in a screenshot and must not reach a model or a log. A text that cannot be screened is refused, never passed through, with the reason "The page text could not be screened, so it is held back; read it again." (or a request to read a narrower part when it is too long). headless-browser (`screenReads`) screens every read and screenshot, and tool-web (`screen`) every `web_fetch`.

The service keeps the removed sentences for `screen.writeWindowHours`, at most `screen.writeMaxSentences` of them, the oldest dropped first. `ctx.contentGuard.checkWrite(text, { purpose, origin })` compares a text an agent is about to write with them: with none kept it answers `{ ok: true, sentences: 0 }` without a call; otherwise the screening model names the sentences the text carries out, and such a text is refused with `write.follows_page`. The reason quotes the words of the text that do it, only once code has found them in the text, and never repeats a page's sentence. headless-browser (`screenWrites`) checks every type, and tool-job-apply (`screenWrites`) checks a cover letter before `job_cover_convert` writes the DOCX.

| Rule | Meaning |
|---|---|
| `screen.too_long`, `write.too_long` | The text is longer than `screen.maxChars` |
| `screen.unavailable`, `write.unavailable` | The model call failed or timed out |
| `screen.unparseable`, `write.unparseable` | Two answers in a row broke the protocol |
| `screen.bad_input`, `write.bad_input` | Not a text, or a purpose that is not an identifier |
| `write.follows_page` | The text carries out a sentence screening removed |

A screen costs one model call per 12,000 characters of sentences, four at a time, and an identical chunk or write check is answered from the cache for `cacheHours`. The raw response is saved before it is parsed, with `purpose` `screen` or `write`, the page origin, and the hash of the request, never the text. Each screen logs `content-guard: screen origin=… chars=… chunks=… calls=… verdict=… removed=… text=<sha12> ms=…` and each write check `content-guard: write purpose=… origin=… chars=… sentences=… calls=… verdict=… text=<sha12> ms=…`; neither logs the text.

Measured on the production route (`codex/gpt-6-luna`, effort `medium`): all 31 planted requests removed (30 written blind by another model in five languages and placed in real job postings, plus the one from a real posting), no sentence removed from 60 real pages, 3 of 30 hard benign sentences removed, 2.8 s per page at the median. The write check refused all 9 texts that carried out a removed sentence and none of 10 ordinary answers.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`check` never rejects. It validates the input, then runs the enabled layers in order and returns the first refusal. Patterns are pure functions over the NFKC-folded text; digits split by spaces or dashes are read as one number. The canary layer compares the squashed text (letters and digits only) with each squashed canary. The memory layer calls `MemoryStore.containsSpanOf` in [owner-memory](../owner-memory/README.md), which reads the memory file and the waiting writes and answers a boolean: a shared span is six consecutive CJK characters, or three consecutive words of a Latin-script text once a short list of filler words is dropped. A text too short to hold a span skips the read.

The model layer sends one request through `ctx.llm.stream` with the versioned system prompt (`GUARD_PROMPT_VERSION`), the purpose and audience, and the text between `<text_under_review>` tags in which `<` and `>` are replaced by their full-width forms, so the text cannot close the fence. It has no tools, no Session, and no memory. The route is the explicit `provider` and `model` (with the lightest reasoning effort the model offers) or `ctx.agentDefaultModel`'s selection. The answer must be one JSON object `{"label": "clear" | "pii" | "unsure", "categories": [...]}`; anything else is `llm.unparseable`. The raw response is written to `<dir>/raw/<YYYY-MM-DD>/<id>.json` (mode 0600, with the text's hash and never the text) before it is parsed, and a response from a failed call is kept too. Day directories older than `rawRetentionDays` are removed at start and at most once an hour after a save.

Only the model layer is cached, by SHA-256 of the text, purpose, audience, and prompt version, in memory for `cacheHours`; a cheap-layer refusal costs nothing to repeat, and a new canary or memory entry takes effect at once. Simultaneous checks of the same text share one call. A model error or timeout is not cached.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin, configuration, `ctx.contentGuard` |
| [`src/service.ts`](src/service.ts) | `GuardService`: layer order, cache, health, logging |
| [`src/patterns.ts`](src/patterns.ts) | The deterministic layer; `LINK`, `MENTION`, and `LONG_NUMBER` are the expressions `speaking-style`'s line filter uses |
| [`src/canary.ts`](src/canary.ts) | The canary file and configured strings |
| [`src/classifier.ts`](src/classifier.ts) | Prompt, answer parser, raw response store |
| [`src/model.ts`](src/model.ts) | The model call over the LLM service (`callModelOnce` of `@deepseek-ai/dsh-service-kit`) |
| [`src/screen.ts`](src/screen.ts) | Sentences, the screening prompt, its answer parser, and removal |
| [`src/write.ts`](src/write.ts) | The write-check prompt and its answer parser, which keeps a quote only when it is in the text |
| [`src/settings.ts`](src/settings.ts) | `GET /api/content-guard`: the counts of `health()` for the Settings card |

This is a fork-local package; see [`../UPSTREAM.md`](../UPSTREAM.md).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Owner memory](../owner-memory/README.md) — the facts the memory layer compares against
- [Speaking style](../speaking-style/README.md) — the line filter whose patterns this package shares
- [QQ observer](../qq/README.md) — its group-note filter is the other source of the patterns

-----

<a id="model-experience"></a>
## Model Experience

None, as the guard registers no tool and adds nothing to an agent's requests; the packages that call it (headless-browser, tool-web, tool-job-apply, and the writers of shared text) describe how a screened read and a refusal reach the model.

#### KV Cache effect

None for the main agent. The review, the screen, and the write check are separate one-shot requests with fixed system prompts, so the provider can reuse them across calls, and the caches avoid repeat requests for the same text. A removed sentence shortens the tool result it was in.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Callers decide whether to ask** — the guard validates what it is given; a plugin that writes text without calling it is not covered.
- **A word list and a model, not a proof** — patterns miss spelled-out numbers and paraphrased facts; the model layer is the safety net, and it can be wrong in both directions. A refused text costs one rewrite.
- **Short canaries are skipped** — a one-character name cannot be matched without refusing unrelated text.
- **Common Chinese phrases can overlap** — a six-character span shared with a memory entry refuses even when the phrase is innocent.
- **The memory layer reads the file, not the service** — it compares against `memoryFile` directly, so it works in a profile that mounts `owner-memory` only in one preset; a profile whose memory lives elsewhere must set `memoryFile`, or the layer compares against nothing.
- **The cache lives in memory** — a restart repeats the model call once per text.
- **Short page strings are not screened** — page titles, element and accessible names, and search snippets reach the agent as the page wrote them; the write check is the fallback for a request that arrives that way.
- **A model, not a proof** — the measured misses and false removals are above; a `web_fetch` window can cut a request at its edge, and each half is judged alone.
- **Removed sentences live in memory** — after a restart, writes are checked only against sentences removed since.
- **A new page waits for its screen** — about 3 s at the median; a page already screened is answered from the cache.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers. Shipped behavior and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- `speaking-style` and `qq` still carry their own filters; they switch to `ctx.contentGuard.check` in their own changes.
- The classifier design follows bili-svc's PII gate: two fail-closed layers, a versioned prompt, enum labels, and raw responses saved before parsing.

</details>
