---
description: "GitHub polling sensor for the fork event bus: new releases, tags, branch commits, and notification-thread updates from configured repositories and from watches the agent creates at run time, polled with conditional requests so unchanged repositories cost no rate limit."
kind: "package-reference"
---

# @deepseek-ai/dsh-github-sensor

English | [中文](README.zh.md)

## Summary

Watch any GitHub repository you can read, including ones where you cannot install a webhook, and hear about new releases, tags, commits, and notification updates within a minute. Repositories come from the configuration or from the agent itself through `watch_create`. Each poll is a conditional request, so an unchanged repository costs nothing against an authenticated rate limit. The first poll of a new watch only records what already exists, so adding a watch never floods you. Polling pauses on rate limits and resumes on its own, follows a repository that was renamed, and slows down on a stream that keeps failing.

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

Mount it beside `@deepseek-ai/dsh-event-bus` and give it two tokens: a fine-grained read-only token as `GITHUB_SENSOR_TOKEN` for repositories and, for notifications, a classic token with only the `notifications` scope as `GITHUB_SENSOR_NOTIFICATIONS_TOKEN` (the notifications API accepts classic tokens only). List repositories in the configuration, or let the agent add them with `@deepseek-ai/dsh-tool-watch`.

### When to choose it

Choose it when webhooks are unavailable or you do not own the repository. Watching a repository on GitHub routes its issues, pull requests, and discussions into `/notifications`, which this sensor follows. Avoid it for sub-minute latency; use a webhook adapter instead.

### Minimal configuration

```yaml
- insert:
    - id: github-sensor
      name: '@deepseek-ai/dsh-github-sensor'
      config:
        repos:
          - repo: deepseek-ai/deepseek-harness
            watch: [releases, tags]
          - repo: octo/service
            watch: [commits]
            branch: main
```

The row needs no `config` at all when the agent creates every watch.

| Field | Default | Meaning |
|---|---|---|
| `repos[].repo` | required | `owner/name` |
| `repos[].watch` | `[releases]` | Any of `releases`, `commits`, `tags`, published in this order |
| `repos[].branch` | default branch | Branch for `commits` |
| `notifications` | `true` | Follow `/notifications`; without the notifications token the stream is skipped after one info log |
| `intervalMs` | `60000` | Poll period; `X-Poll-Interval` can stretch the notifications stream |
| `tokenEnv` / `notificationsTokenEnv` | `GITHUB_SENSOR_TOKEN` / `GITHUB_SENSOR_NOTIFICATIONS_TOKEN` | Credential references |
| `perPage` | `20` | Items per list request; more new items than this between polls are missed |
| `maxTextChars` | `2000` | Characters of release notes and commit messages kept |
| `maxSeenPerStream` | `200` | Seen ids remembered per stream |
| `webhookOwners` | `[]` | Extra GitHub logins (case-insensitive) whose webhook deliveries are accepted, beyond the token's user and the organizations that user administers |
| `webhookOwnersRefreshMs` | none | Age in milliseconds after which the token's user and administered organizations are read again, at the next delivery; required when a webhook runtime is mounted (the sensor fails to load without it, and the rule refuses to register if the runtime arrives later), not for polling alone |
| `webhookOwnersMinRefreshMs` | none | Least milliseconds between two such reads; a delivery from an owner outside the known set triggers a read unless one ran more recently; required together with `webhookOwnersRefreshMs` |
| `mentions` | `[]` | Logins (the App's bot name) whose @-mention in a new comment, review, review comment, issue, or pull request also publishes `github.mention` |
| `mentionSenders` | `[]` | Logins (case-insensitive) whose mentions count besides the token's user; anyone else's mention stays a plain comment event and is logged |
| `timeoutMs` | `20000` | Per-request deadline |
| `apiBase` | `https://api.github.com` | REST origin |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-github-sensor) is the exhaustive source for every accepted field.

### Run-time watches

`ctx.githubSensor` exposes what `watch_create`, `watch_list`, and `watch_delete` use:

- `watch(ref, { repo, watch, branch? })` — validates `owner/name`, a non-empty subset of streams, and a branch only with `commits`; stores the watch under `ref` (replacing one with the same ref) and starts a poll right away so the baseline is recorded at once.
- `unwatch(ref)` — returns whether the watch existed and deletes the cursors of streams nobody polls anymore, so watching again records a fresh baseline instead of replaying what happened in between.
- `watchedRepos()` — configuration and agent watches with `origin`, `ref`, and per-stream baseline and latest poll outcome.
- `probe(repo, signal?)` — `GET /repos/{owner}/{name}` with the repository token when one resolves; returns `{ ok: true, fullName, private, defaultBranch }` or `{ ok: false, status, message }` (status 0 without a response) and never throws.
- `credentialStatus()` — whether each token reference resolves and whether notification polling is on; never the values.
- `cursor(stream)` and `pollStatus(stream)` — one stream's stored cursor and latest poll outcome.

### Events

| Kind | Key | Subject | Actor |
|---|---|---|---|
| `github.release` | `<repo>:release:<id>` | repository | release author |
| `github.tag` | `<repo>:tag:<name>` | repository | — |
| `github.commit` | `<repo>:commit:<sha>` | repository | GitHub login, else git author name |
| `github.notification.<type>` | `notification:<thread>:<updated_at>` | repository | — |
| `github.<event>.<action>` (webhooks only) | `<repo>:<event>:<delivery id>` | repository | sender login |
| `github.mention` (webhooks only) | `<repo>:mention:<delivery id>` | repository | sender login (the token's user or a `mentionSenders` login) |

### Webhooks

With `@deepseek-ai/dsh-webhook` and `@deepseek-ai/dsh-webhook-github` mounted, the sensor also registers one webhook rule (`github-sensor`, kind `github`). A verified delivery is mapped and published to the bus, and the rule never starts a Session itself: a published release, a created tag, and commits pushed to the default branch become the events above with the same keys, so a change seen by both a webhook and a poll is one event; a webhook brings it within seconds and polling covers a missed delivery. Pull requests, issues, issue comments, reviews, finished workflow runs, and other repository events become `github.<event>.<action>`, for example `github.pull_request.opened` or `github.workflow_run.completed`. `ping` and App installation events are dropped. Before any mapping, a delivery is dropped, and never reaches the bus, unless its owner is the user of the sensor's `tokenEnv` token (`GET /user`), an organization where that user has the admin role (`GET /user/memberships/orgs`, which needs the `read:org` scope), or a login in `webhookOwners`: GitHub signs every installation's deliveries of one App with the same secret, so a stranger who installs a public App would otherwise feed events to subscriptions. The owner is `repository.owner.login`, or `installation.account.login` for installation events; a delivery that names none is dropped too. The set is cached in memory and read again when older than `webhookOwnersRefreshMs`, and when a delivery comes from an owner outside it, at most once per `webhookOwnersMinRefreshMs`, so an organization joined or an admin role gained takes effect on the next delivery. A failed read keeps the previous set; before any read has succeeded every delivery except those of `webhookOwners` is dropped and a warning says why. Trust extends to every admin of those organizations, since they can install the App there. Each read logs one line (login, admin organization count, milliseconds). The first drop per owner and event name is a warning with the delivery id, then one more at each power of ten of drops with the total; an unlisted account installing the App is a warning every time. The fork event service receives a GitHub App's deliveries through the `github-relay` service on phm (see the [runbook](../../../fork/deploy/RUNBOOK.md)).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

One tick polls the union of configured and agent-created repositories, each stream once even when several watches name it, and never overlaps the previous tick; a watch created during a tick gets a follow-up tick right after it. Each stream keeps a cursor in the `github_sensor` storage domain, keyed `repo:<owner/name>:<kind>`, or `repo:<owner/name>:commits@<branch>` when a branch is set so two branches never share one: `ETag` and `Last-Modified` validators, the newest seen ids, a baseline flag, and the next allowed poll from `X-Poll-Interval`. A 304 changes nothing. A 200 publishes unseen items oldest first and only then advances the cursor; if a publish fails, the validators are dropped so the next poll refetches and the bus deduplicates what already arrived. A response for a stream unwatched while its request was in flight is discarded. Drafts are ignored rather than marked seen, so their later publication still counts. A 403 or 429 carrying `retry-after` or an exhausted `x-ratelimit-reset` pauses all streams until then. Requests follow redirects: when GitHub answers a renamed or transferred repository with a 301, the sensor reads its current name once, logs it, and polls that name until the process restarts, while stream ids and events keep the watched name, so existing subscriptions still match. A stream that fails (no response, an error status, or a malformed body) is retried at the normal period twice; from the third failure in a row the wait doubles up to an hour, each attempt logs one line with the count and the next try, and the first usable answer restores the normal period. Agent watches live in the `watches` table of the same domain.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service, configuration, run-time watches, probe, tick, conditional fetch, renames, rate-limit and failure backoff |
| [`src/streams.ts`](src/streams.ts) | The repository streams and their cursor keys; the `./streams` subpath, which `tool-watch` imports |
| [`src/github.ts`](src/github.ts) | Response parsing and event mapping |
| [`src/webhook.ts`](src/webhook.ts) | Webhook delivery mapping and owner extraction |
| [`src/owners.ts`](src/owners.ts) | Owner gate: the allowed accounts, their reload, and drop logging |
| [`src/storage.ts`](src/storage.ts) | Cursor and watch tables |

This is a fork-local package; see [`../UPSTREAM.md`](../UPSTREAM.md). `tests/fake-github.ts` is a REST double with ETag, Last-Modified, X-Poll-Interval, redirect, and rate-limit behavior; the `@deepseek-ai/dsh-tool-watch` tests reuse it.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [fork event bus](../event-bus/README.md) — what happens to published events
- [Watch tools](../tool-watch/README.md) — how the agent creates watches
- [GitHub webhook adapter](../../experimental/webhook-github/README.md) — the push alternative when you own the repository

-----

<a id="model-experience"></a>
## Model Experience

### Event data in Session prompts

#### What the model sees

This sensor adds no prompt or tool of its own. Its events reach a model only through a `session` subscription of `@deepseek-ai/dsh-event-bus`, as entries of `events_json` with `kind`, `subject`, `title`, `url`, `actor`, `occurredAt`, and `text` (release notes or a commit message, at most `maxTextChars` characters); `watch_list` from `@deepseek-ai/dsh-tool-watch` reports each stream's `baseline` and `last_poll`.

#### Token effect

Release notes and commit messages dominate: up to `maxTextChars` characters per event, cut again by the subscription's own `maxTextChars` and `maxPromptEvents`.

#### KV Cache effect

Independent of polling: events only ever open new Sessions, which establish rather than invalidate a reusable prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Bounded catch-up** — more than `perPage` new items in one stream between two polls are partly missed.
- **Poll status is in memory** — `lastPoll` starts empty after a restart until each stream is polled again.
- **No read marking** — notification threads stay unread on GitHub; each thread update is a new event.
- **A renamed repository keeps its watched name in polled events** — webhook deliveries carry the new name, so a subscription that matches both names gets the same change twice until the watch names the new repository.
- **Classic token for notifications** — GitHub's notifications API does not accept fine-grained tokens.
- **Webhook commits are default-branch only** — a push to another branch is not an event, even when a watch follows that branch's commits by polling.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers. Shipped behavior and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- Without `GITHUB_SENSOR_TOKEN`, GitHub counts every poll, 304 responses included, against its 60-per-hour unauthenticated limit; each repository polls up to three streams every 60 seconds, so such a deployment pauses on rate limits within minutes.

</details>
