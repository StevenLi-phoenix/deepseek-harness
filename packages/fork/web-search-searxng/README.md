---
description: "Self-hosted SearXNG search backend for ctx.web: how a deployment points web_search at its own metasearch instance, free, with no account and no search cap."
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-searxng

English | [中文](README.zh.md)

## Summary

With `dsh-web-search-searxng`, the model's `web_search` runs against a SearXNG instance you host, so a search costs no model request and no API key, and nothing limits how many searches run. The provider registers as `searxng` in the web service (`ctx.web`), sends one `GET /search?format=json` per query, and returns the instance's results as citeable sources. A search whose engines all failed is reported as a failure with the engines and reasons, never as an empty result.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Run a SearXNG instance with the `json` format enabled (`search.formats: [html, json]` in its `settings.yml`), mount the provider in a composition that loads the web service, and select it with `searchProvider: searxng`. The fork event profile mounts it against the instance AMS runs on the Mac mini, in `fork/bundles/event/cordis.patch.yml`.

```yaml
- id: web
  config:
    searchProvider: searxng
- id: web-search-searxng
  name: '@deepseek-ai/dsh-web-search-searxng'
  config:
    baseURL: http://127.0.0.1:8888
```

| Field | Default | Meaning |
|---|---|---|
| `baseURL` | `http://127.0.0.1:8888` | Instance base URL, with an optional path prefix; `/search` is appended |
| `count` | `10` | Results kept per search (1–50); a smaller `maxResults` of the request wins |
| `categories` | `general` | SearXNG categories, comma-separated |
| `language` | `auto` | Result language |
| `safesearch` | `0` | `0` off, `1` moderate, `2` strict |
| `engines` | instance defaults | Comma-separated engines to query |
| `timeoutMs` | `15000` | Deadline of one search |

A request is `GET {baseURL}/search?q=…&format=json&categories=…&language=…&safesearch=…&pageno=1`, plus `engines=…` when set. A redirect is an error and is never followed. The provider is available when `baseURL` is an http(s) URL; availability sends nothing. The provider sets no rate limit and no result cap beyond `count` and the request's `maxResults`.

Results map to sources `{ url, title, snippet, publishedAt }`; entries without an http(s) URL are dropped and the first entry of a repeated URL stays. Instant `answers` of the instance go into the result's `content`.

Failures throw `WebError` with code `WEB_PROVIDER_ERROR` (an HTTP status, a body that is not SearXNG JSON, a redirect, a refused connection, the deadline) or `WEB_ABORTED` (the caller cancelled). Each search logs one debug line under `web-search-searxng`: the query length, the result count, the engines that did not answer, and the latency; the query text is never logged.

<a id="model-experience"></a>
## Model Experience

### Search results

#### What the model sees

The model reads results through `dsh-tool-web`, which renders each source's title, URL and snippet (and the instance's instant answer, when it has one). When the instance returns no result because its engines did not answer, the model reads an error that lists them (`google: CAPTCHA; brave: HTTP error`) and that this is a failed search, not proof that nothing exists. A query nothing matched, with every engine answering, is an ordinary empty result.

#### Token effect

At most `count` sources per search, further bounded by the tool's `searchMaxResults`; the provider adds no text of its own beyond the failure messages.

#### KV Cache effect

Append-only; each result follows the reusable request prefix and does not invalidate existing KV Cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **First page only** — a search reads page 1 of the instance's results.
- **Search quality is the instance's** — engines that block the instance (CAPTCHA, rate limits) lower the result count, and a search that gets nothing from them fails with their names.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers. Shipped behavior and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- The instance itself is an AMS service on the mini, not a DSH process; this package only talks to it over loopback HTTP.

</details>
