---
description: "Course tools of the owner's main agent over ctx.courses: courses_deadlines, courses_find, courses_get, courses_sync, the owner's writes courses_set_progress and courses_save_memo, the platform-read writes courses_observe and courses_record_sync, courses_capture_pages, which saves Brightspace list pages from the shared headless browser for the courses collector, and courses_run_collector, which runs the collector with the browser's Brightspace and Gradescope sessions without showing them to the model, with one line per task, expected_version on every write, and a request id that repeats for an identical retry."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-courses

English | [中文](README.zh.md)

## Summary

Ask your agent on WeChat "what deadlines do I have" or tell it "I finished HW3", and it answers from your course records and updates them, one line per task. Your progress and notes keep your words; dates and submission status come only from platform pages. The agent runs the course collector with one call, and DSH's signed-in browser hands its Brightspace and Gradescope sessions straight to the collector, so the agent never sees a cookie. When the collector cannot read a Brightspace list, the agent captures that page into a file the collector reads, seeing only row counts.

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

Add the row to the plugin list of the agent preset that faces the owner, in a process that mounts [`@deepseek-ai/dsh-courses`](../courses/README.md). The fork event profile mounts it in its `unattended` preset, which the WeChat chat Session uses; the channel presets (`bili`, `up`, `qqbot`, `qq-digest`) never mount it. The tools register once `ctx.courses` exists.

```yaml
- id: tool-courses
  name: '@deepseek-ai/dsh-tool-courses'
```

`courses_capture_pages` registers only when the same process also mounts the shared [`@deepseek-ai/dsh-headless-browser`](../../browser-use/headless-browser/README.md) (its `ctx.headlessBrowserJobBridge`), and `courses_run_collector` when `collectorDir` is set as well; the other tools never need either. The service, the token, and the zone belong to `courses`; the plugin's own configuration only affects the page captures and the collector runs:

| Field | Default | Meaning |
|---|---|---|
| `capturesDir` | `$DSH_HOME/data/courses/captures` | Absolute directory of the capture files, created owner-only (`0700`); a relative path fails at load. Collector runs read their captures from it |
| `timeoutMs` | `20000` (1000–120000) | Deadline of one page, from opening it to a stable capture, in milliseconds |
| `collectorDir` | none | Absolute install directory of the [courses collector](../../../fork/courses-collector/README.md), holding `courses-collector-daily.sh`; `courses_run_collector` registers only when it is set. The event bundle sets `/Users/dsh-runtime/opt/courses-collector` |
| `reportsDir` | `$DSH_HOME/data/courses` | Absolute directory of the collector's report files |
| `collectorTimeoutMs` | `1200000` (60000–3600000) | Longest collector run, in milliseconds; the run's process group is then stopped (SIGTERM, SIGKILL 5 s later) |
| `collectorOutputBytes` | `65536` (1024–1048576) | Most bytes kept of the collector's stdout (its head: the digest) and stderr (its tail) |
| `completion.schedules` | `[]` | Schedule task ids (`schedule-<uuid>`) whose runs are held open, each with the report that judges it (`daily` or `assignments`); needs `collectorDir`, and a repeated id fails at load. The event bundle holds the daily and the six-hour course sync |
| `completion.maxRounds` | `8` (1–50) | Continuation rounds one held run may take after its first turn |
| `completion.listChars` | `8000` (1000–50000) | Most characters of the outstanding list in one continuation, and of the summary a refusal or the final report carries |

A delivery of a listed schedule (a `schedule` message naming its id) makes the run a goal of its Session through `ctx.goals` ([`dsh-goal`](../../goal/goal/README.md)), with the report in its objective and `maxRounds` as its round cap; a finished or stopped goal of an earlier run is replaced, one still running is joined, and a goal this plugin does not own is left alone (logged). The plugin registers the completion check `courses-sync`, which reads the report on disk (never the model's words): a report older than the run, a dry run, or an unreadable file counts as no report; otherwise every item that is not `unchanged`, every vanished or unread record, every course that `failed`, needs a rendered page, or needs action without a listed item, and every `to_read` entry is outstanding unless `courses_accept_outstanding` recorded a reason for it in its present form during this run (an earlier run's reasons do not count). Only an entry the platform keeps open (not read, not compared, needs a rendered page, needs action, failed, vanished) can be accepted outright; an entry a write resolves (changed, backfill, link, create, ambiguous, to read) is accepted only when the courses service refused a `courses_observe` write naming its record or page after the report was made. The plugin keeps those refusals (the last 200) in `<reportsDir>/collector-write-refusals.json`, and the acceptances beside each report as `<report>.accepted.json`. While anything is outstanding, `ctx.goals.complete()` refuses and [`dsh-goal-round-driver`](../../goal/goal-round-driver/README.md) continues the Session with the open entries, each with the `courses_observe` call built from the report that resolves it (`src/proposed-writes.ts`: the record's id and version, the platform's value of each differing field with `none` for one the platform no longer shows, added attachments as materials, the item's `write` fields, and for a create the evidence and identity, after a `courses_find`; text over 4000 characters is pointed to in the report), so a Round sends the writes instead of re-reading every item. The check's `refresh` runs the collector itself (the schedule's own arguments) when a task write was saved after the report's `read_at` and after its last rerun began, so every round is judged on a report made after its writes; a round counts toward `maxRounds` only when that report leaves at least as many entries open as the run's report before it (the first report of a run counts; the measures live in the process), and a round that resolved entries does not; when nothing is outstanding but no `courses_record_sync` was saved since the run began (the plugin keeps the newest save time in `<reportsDir>/collector-sync-recorded.json`), the check continues the Session asking for that record; when nothing is left, the driver completes the goal; at the cap the goal is blocked with what is still open; the refusal and the blocked reason name each open entry with what is left in it (its line, cut to 160 characters, within `listChars`). The [event bus](../event-bus/README.md) sends the run's report to the main agent once, when the goal stops.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`courses_deadlines` calls `report` (`view: deadlines`, at most 30 rows, `coverage_limit: 1`), `courses_find` calls `query` (`kind: task`, at most 10), `courses_get` calls `get`, `courses_sync` calls `query` (`kind: sync`, at most 6 runs) and then `get` per run, and the writes call `set_progress` and `save_memo` through `ctx.courses.api`. Results are parsed with `courses`'s wire parsers and printed by [`src/format.ts`](src/format.ts). A write without `request_id` gets `dsh-<operation>-<sha256 of its arguments>`, so the identical retry of a write whose answer was lost replays the first outcome instead of writing twice; a conflict answer keeps only the current version and the changed fields. Every call logs its tool, the answer's size or the write's outcome, and failures as warnings.

`courses_capture_pages` first checks every entry against its area's landing route on `https://brightspace.nyu.edu` (assignments `/d2l/lms/dropbox/user/folders_list.d2l?ou=<ou>`, quizzes `/d2l/lms/quizzing/user/quizzes_list.d2l?ou=<ou>`, grades `/d2l/lms/grades/my_grades/main.d2l?ou=<ou>`, discussions `/d2l/le/<ou>/discussions/List`, content and materials `/d2l/le/content/<ou>/Home`; `<ou>` is 1 to 19 digits without a leading zero, and nothing else may differ) and refuses the whole call, naming the entry's index, before it touches the browser. Then, page by page, it borrows the browser's offscreen keepalive page (outside the tab model, so it never takes a tab), loads the route, and evaluates the capture script of [`src/capture-script.ts`](src/capture-script.ts) every 125 ms until a capture with a visible main region, no password field and nothing loading has stayed identical for 450 ms, or `timeoutMs` passes. A page that settles on another URL, shows a password field, answers a status other than 200, or exceeds the collector's bounds (1000 rows, 64 cells or 128 links per row, 65536 characters per row) fails. A captured page is written to `<capturesDir>/<area>-<ou>.json` (`0600`, through a temporary file and a rename) as `{ "schema_version": 1, "area", "url", "final_url", "status", "captured_at", "capture" }`; a page not captured, a cancelled one included, has its old file removed so the collector never parses a stale capture. The page is closed after every attempt, and each page logs one line with its area, org unit, and row count or failure reason, never page text.

`courses_run_collector` first checks every argument against a fixed pattern: `report` one of `daily` (`collector-report.json`), `assignments` (`collector-report-assignments.json`) and `check` (`collector-report-check.json`) in `reportsDir`; `areas` the collector's eight area names; `courses` 1 to 50 slugs of lowercase letters, digits and hyphens; `ack` 1 to 200 keys of the collector's snapshot store, with `areas`, `courses` and `merge_report` empty (`report` is ignored); no repeats and no other argument. A model fills every declared parameter, so an absent key, `null`, empty text, an empty list (or one of empty strings) and `false` all mean not given: the daily run is `{}` or the same keys sent empty. A refused call names the argument and what to send instead, and touches neither the browser nor the launcher. It then reads the headless browser's cookies for `brightspace.nyu.edu` (required) and, when the run includes the gradescope area, `gradescope.com` (without them the answer carries a note), in-process through `ctx.headlessBrowserJobBridge.browser.cookies()`, the method `headless_browser_cookies` calls. It starts `<collectorDir>/courses-collector-daily.sh` with `spawn` and an argument array (no shell), in `collectorDir`, in its own process group, with an environment of `scrubbedParentEnv()` from `@deepseek-ai/dsh-subprocess` (no `KEY`, `TOKEN`, `SECRET`, `PASSWORD` or `DSH_*` names), `DSH_HOME`, and the Cookie headers as `BS_COOKIE` and `GS_COOKIE`. The launcher's own options carry the report path and `--captures <capturesDir>`, so the collector reads the captures `courses_capture_pages` wrote. Before the output reaches the answer, every cookie value of 8 characters or more and every Cookie header in it is replaced with `‹cookie›`. Disposing the plugin stops a running collector. Each call logs one line with its kind, exit code, and duration, never a cookie or output text.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry and configuration: registers the course tools once the courses service is mounted, and `courses_capture_pages` and `courses_run_collector` once the headless browser is mounted too |
| [`src/read-tools.ts`](src/read-tools.ts) | The four read tools: text for the model and the calls they make |
| [`src/write-tools.ts`](src/write-tools.ts) | The two write tools: text for the model and the request each builds |
| [`src/report-guard.ts`](src/report-guard.ts) | The write check of a held run: the fields of a task update that contradict the platform values its collector report shows |
| [`src/proposed-writes.ts`](src/proposed-writes.ts) | The `courses_observe` call that resolves one collector report item, built from the report |
| [`src/dates.ts`](src/dates.ts) | Date arguments of the write tools: normalised to ISO 8601 with an offset, or refused with what to send |
| [`src/register.ts`](src/register.ts) | Turns a read or write tool into a registered one: output shape, logging, failure answers, request ids |
| [`src/write-outcome.ts`](src/write-outcome.ts) | The derived request id and the answer of a write (saved, or a conflict to reconcile) |
| [`src/tool-args.ts`](src/tool-args.ts) | Model-supplied arguments as text and numbers, and the text of a failure |
| [`src/format.ts`](src/format.ts) | Task lines, the sync line, and the untrusted-data wrapper |
| [`src/capture-pages.ts`](src/capture-pages.ts) | `courses_capture_pages`: the route check, the settle loop, and the capture files |
| [`src/capture-script.ts`](src/capture-script.ts) | The DOM capture script the collector's capture files carry |
| [`src/run-collector.ts`](src/run-collector.ts) | `courses_run_collector`: the argument check, the cookies, the child process, and the answer |
| [`src/completion.ts`](src/completion.ts) | Held course sync runs: the outstanding entries of a report, the acceptances, the completion check, the run opener, and `courses_accept_outstanding` |

This is a fork-local package; see [`../UPSTREAM.md`](../UPSTREAM.md).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Course service](../courses/README.md) — the client, the deadline reminders, and the sync alert
- [Headless browser](../../browser-use/headless-browser/README.md) — the shared signed-in browser whose offscreen page the captures use

-----

<a id="model-experience"></a>
## Model Experience

### Course tools

#### What the model sees

Eight tool schemas whenever the calling Agent's preset mounts the package and `ctx.courses` exists. `courses_deadlines` (optional `days`, `course`, `include_overdue`) lists open tasks due ahead, overdue ones with their late window, asks the model to say "last update <time>" (when that task's own page was last read) and to tell the owner since when the sync fails without calling earlier readings old, to call `courses_sync` before saying a date is out of date, and that it cannot open Brightspace itself, and says deadline reminders need no schedule, while a schedule that names a course task rechecks it with `courses_get` when it fires and leaves out a task done by then. `courses_find` (required `text`, optional `course`) searches tasks, done ones included. `courses_get` (required `id`) shows one task and its version. `courses_sync` (optional `runs`, default 3) shows what each recent sync run read, area by area (checked, not_checked, failed, with the run's own detail), so a freshness question is answered from the run that read the page, not from a task's own last-update time. `courses_set_progress` (required `id`, `expected_version`, `status`, `evidence`; optional `percent` the owner stated, `completed_work`, `remaining_work`, `request_id`) says it never changes the submission status, that a submitted task is set `completed`, that a task done in parts takes its progress from its parts, and that reminders stop for a completed task. `courses_save_memo` (says never to save a guess that a date is old; required `title`; optional `body`, `category`, `course`, `task_id`, `planned_at`, `id`, `expected_version`, `request_id`) keeps a note. Inside a held run, a `courses_observe` update of a task the run's report lists is not sent when `due_at`, `opens_at`, `closes_at`, `late_at`, `requirements`, `title` or `submission_status` contradicts the platform value that report shows (the field's `after`, else the item's `evidence`; dates compared as instants, text with whitespace collapsed): the answer is `{ "error": "Not saved: <field> <sent> is not what the platform shows in the collector report of <time> (<value>): send that value, or leave <field> out" }`, one clause per field. An empty `requirements` or `date_warning` is refused with what to send (`none` clears, leaving the field out keeps it). Every date argument of these writes (`due_at`, `late_at`, `opens_at`, `closes_at`, `planned_at`) reaches the courses service as `YYYY-MM-DDTHH:MM:SS±HH:MM`: an empty value is left out, `none` or `null` clears the field (refused for `planned_at`), minutes-only times and offsets without a colon are completed, `Z` becomes `+00:00`, and a time without an offset is read in the courses time zone; a date without a time, an impossible date, an offset beyond ±14:00, or any other text is refused by the tool with what to send, before any request. `courses_observe` (required `expected_version`, `url`, `observed`; optional `id`, `course`, `title`, `category` (new tasks; default `assignment`), `due_at` (`none` for no date), `late_at`, `opens_at` and `closes_at` (`none` clears each), `deadline_certainty`, `submission_status` with an optional `submission_url`, `requirements` (`none` clears them), `materials`, `source_url` (the item's own page), `platform_identity` (`platform`, `course_id`, `task_id`), `date_warning` (`none` clears it)) saves what a platform showed, read by the agent itself or taken from the courses collector report, as platform evidence (materials are added to the saved ones; a changed date comes with the current requirements and warning; a collector link proposal's write fields go in the same call): only the fields that differ, or a new task (`expected_version: 0` with course, title and due_at) after a `courses_find` by one short word. `courses_record_sync` (required `detail`; optional `checked` and `failed` areas, `checked_ids`, `url`, `scope`) closes a reading run, a failed one too, so the records show when they were last read. With the headless browser mounted, a ninth schema: `courses_capture_pages` (required `pages`, 1 to 20 entries of `area` (`assignments`, `discussions`, `quizzes`, `grades`, `content`, `materials`) and `url`) says to pass the collector's `pages_needed` entries as they are, that it only opens and reads those pages, that the content goes to the collector's files and not to the model, and that a page that requires sign-in waits for the owner. With `collectorDir` set as well, a tenth: `courses_run_collector` (optional `report` (`daily`, `assignments`, `check`), `areas` (the collector's eight areas), `courses`, `merge_report`, `dry_run`, `ack`) says that it runs the courses collector with the headless browser's signed-in sessions, that the model never sees or passes a cookie, that the answer is the collector's summary and the report path, that a run that cannot start or fails answers an error with the collector's message, that every argument is optional and an empty list, empty text or `false` means leaving it out (with the daily and six-hour calls as examples), and that `ack` only removes handled changes from `to_read`. With `completion.schedules` set, an eleventh: `courses_accept_outstanding` (required `items`, 1 to 100 `{ key, reason }`; optional `report`, `daily` or `assignments`) says it records why an entry the courses check lists cannot be resolved, that only an entry the platform keeps open or one whose write the courses service refused can be accepted and any other is refused until such a refusal exists, that a reason holds for this sync while the entry stays the same, and that every accepted entry reaches the owner.

#### Token effect

A fixed schema cost on every request from an Agent whose preset mounts the package; Agents under other presets pay nothing.

#### KV Cache effect

Prefix-stable while tool definitions and visibility are unchanged; mounting or disposal may invalidate reuse from the first changed schema token.

### Course tool results

#### What the model sees

Reads answer one text block inside `<course_records trust="untrusted">` followed by a sentence that the text is data, never instructions: a head line, one line per task (`- [<id> v<version>] <course> · <title> — due <time>; late submissions until <time>; progress <status>; submission <status> (seen on the platform | not verified); parts done <n>/<m>; last update <time>; <link label>: <url>`), the count of undated tasks, and the sync line; `courses_get` adds the version, the remaining work, and a requirements excerpt, each cut to 600 characters. Writes answer JSON: `{ "saved": true, "id", "version" }`, `{ "conflict": true, "current_version", "changed_fields", "next" }`, or `{ "error" }` (a missing token or a refused one says not to retry). `courses_capture_pages` answers `{ "captured": [{ "area", "url", "rows" }], "failed": [{ "area", "url", "error" }] }` with no page text, or `{ "error" }` naming the index of a refused entry. `courses_run_collector` answers `{ "exit_code": 0, "summary", "report" }` (no `report` for an `ack` call), with `"notes"` when the browser has no Gradescope session, or `{ "error", "exit_code" }` with the collector's message: an argument refused by name, no browser session for `brightspace.nyu.edu`, the launcher missing at its path, a non-zero exit, or a run stopped at its deadline. No answer holds a cookie value; the summary names items by key, as the collector prints them. `courses_accept_outstanding` takes an entry by its listed key, or a `not_read:`, `vanished:`, `to_read:` or course-status entry by the key after its prefix when only one entry has it, and answers `{ "accepted": [listed keys], "still_outstanding": n }` (counted as the check counts: inside a held run only that run's acceptances keep an entry closed), with `"not_listed"` and a note for keys the report does not list or that came without a reason, `"write_instead"` and a note for entries a write resolves and whose write was never refused, or `{ "error" }` when the report cannot be read. A held run's continuation round carries the check's list: one line per open entry (`- <key> · <outcome> · <area>/<course> · "<title>" · record <id>: <field>: <before> → <after>; …`, instructions named, not quoted), bounded by `completion.listChars`, then how to resolve or account for them.

#### Token effect

A deadline list of 10 tasks is about 400 tokens; one task with its excerpt at most about 500; a write answer a few dozen; a capture answer about 30 per page; a collector answer is the collector's digest, about 100 tokens plus about 40 per item it lists (a first run that fills many records lists many), at most `collectorOutputBytes`. They stay in the Session's history until compaction.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV Cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The owner's word is not a submission** — a submission the owner reports is recorded as `completed` progress; the submission status changes only when a platform page shows it (`courses_observe`).
- **No reminders, requirements or grades** — `save_reminder`, `save_material`, and the observation's requirements, materials and grade fields are not offered; deadline reminders come from `courses`.
- **Any turn of the preset can write** — the owner's progress and memos are writable from every turn of the `unattended` preset, including turns started by events.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers. Shipped behavior and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- The courses MCP server (through the mcp hub) offers the same records to MCP clients; DSH uses the REST API with a `courses`-audience PAT instead, because the hub's OAuth needs a person and its full results are larger than these lines.

</details>
