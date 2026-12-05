---
description: "Fetch every course platform item in full, compare it with its record and previous version, and hand the agent a complete report."
kind: "package-reference"
---

# Courses collector

English | [中文](README.zh.md)

## Summary

Fetch every item of every course from Brightspace and Gradescope in full, keep its current and previous platform version, compare it field by field with its record in the courses service, and report one outcome per item. The collector guarantees completeness and raw material; the agent that runs it reads both versions of everything flagged, judges what changed, writes the records and tells the owner ([daily prompt](DAILY.md), [six-hour prompt](SIX-HOURLY.md)). It saves changed archive records (announcements, content, grades, discussions, quizzes, files) itself; it never submits work, starts quizzes, posts, or writes task observations. [Report schema](report.schema.json)

## Table of Contents

- [Configuration and invocation](#configuration-and-invocation)
- [Coverage and change semantics](#coverage-and-change-semantics)
- [Dev Note](#dev-note)

<a id="configuration-and-invocation"></a>
## Configuration and invocation

Use Python 3.9 or later. From this directory run `./run-bs-tests.sh` for the offline suite. The collector uses only the standard library and opens no browser. When the learner API answers 403, it reads the rendered list from `--captures` (default `$DSH_HOME/data/courses/captures`), where DSH's tool [`courses_capture_pages`](../../packages/fork/tool-courses/README.md) writes `<area>-<org unit>.json` from the one signed-in DSH browser. A missing capture, or one older than `--capture-max-age-minutes` (default 120), leaves the course `needs_ui` and lists the page in the report's `pages_needed`; capture those pages, then rerun just those areas and courses with `--merge-report`, which folds the rerun into the existing `--report`. `courses-collector-daily.sh` runs `python3`; `PYTHON` overrides it, and a later `--report` overrides its default report path (the six-hour run keeps its own report).

The snapshot store (`--snapshots`, default `$DSH_HOME/data/courses/snapshots`, owner-only; a dry run uses its `dry-run/` subdirectory) holds `current/<key>.json` and `previous/<key>.json` for each item and `pending.json`, the changes waiting for the agent. A changed item or archive record stays in the report's `to_read` until `--ack <key>...` removes it; `--ack` reads nothing and needs no credentials. One run holds the store's lock.

Supply the existing authenticated Brightspace cookie header (`BS_COOKIE`) and courses audience PAT (`COURSES_PAT`) in the execution environment via the host's existing secret-aware launcher. A course with `gradescope_course_id` also needs the Gradescope cookie header (`GS_COOKIE`); without it, only that course's Gradescope area fails. Do not paste either into a model prompt, command arguments, or a file in a repository. The collector does not discover credentials or inspect browser profiles; an expired session is a failed read. Before any authenticated request it checks for the exact NYU origin and [canonical courses API base](https://api.lishuyu.app/courses/agents.md); another host, mirror, or proxy is not accepted. `GS_COOKIE` goes only to `https://www.gradescope.com`. In DSH, [`courses_run_collector`](../../packages/fork/tool-courses/README.md) runs the launcher: it reads both cookie headers from the signed-in headless browser and passes them in the launcher's environment, so the agent never sees them; its arguments map to `--report`, `--captures`, `--areas`, `--course`, `--merge-report`, `--dry-run` and `--ack`. The checked-in wrapper reads `COURSES_PAT` from `$DSH_HOME/.env` when the environment lacks it; it does not provision or rotate any credential.

Non-secret configuration lives in `$DSH_HOME/data/courses/collector.json` (default `$HOME/.dsh/data/courses/collector.json`); `--config` overrides it. Use actual service record IDs and Brightspace org-unit IDs at runtime, never in this checkout. `assignment_submissions: false` means a different platform owns submission evidence, so this collector compares Brightspace assignments without their submission status for that course. `gradescope_course_id` names the course's Gradescope course; omit it when the course has none. `channels` lists the course's Slack and Discord channels (`platform` `slack` or `discord`, `name`, HTTPS `url`); the collector does not read them, it validates them and repeats them in the report for the agent, who reads them and maintains the list.

```json
{
  "brightspace_origin": "https://brightspace.nyu.edu",
  "courses_base_url": "https://api.lishuyu.app/courses",
  "le_version": "1.67",
  "courses": {"sample": {"id": "sample-term-course", "org_unit_id": 900001, "assignment_submissions": false,
                          "gradescope_course_id": 900002,
                          "channels": [{"platform": "slack", "name": "#sample", "url": "https://example.slack.com/archives/C000"}]}}
}
```

```sh
python3 -m courses_collector --areas quizzes --course sample --dry-run
python3 -m courses_collector --areas announcements,content,materials --dry-run --report /private/path/report.json
python3 -m courses_collector --ack sample-term-course-assignment-900123
```

Without `--report`, stdout is JSON and stderr is the digest. With it, the JSON report is replaced atomically with owner-only permissions, the digest is written beside it as `<report>.digest.txt`, and stdout is the digest: totals, area statuses and failures, then per area and course every item that is not unchanged with its record, the differing fields (before → after, the changed passage of instructions), what was not compared and why, the changes to read, and pages to capture. Items are counted once each by outcome and fields separately ([fields](DAILY.md#report-fields)). Exit `0` means only that the report was written in full; what changed or failed is in the report. Exit `2` means setup, the snapshot store, or report output failed and there is no usable report. Dry-run performs reads, including file downloads and baseline comparisons, but never uploads or calls `save_material`.

<a id="coverage-and-change-semantics"></a>
## Coverage and change semantics

| Area | Source |
| --- | --- |
| Assignments | Dropbox folder and submission API, every folder including hidden, group and past-due ones: title, due date, availability start and end, instructions, attachments (`Attachments` files by name and size, `LinkAttachments` links), hidden flag, and submission status for visible folders. Rendered assignment rows for 403/group submission status. Only explicit, uniquely attributable status is evidence: a row with a folder link counts for that folder; a closed row without one counts only when its title, whitespace-normalized, fits exactly one API folder, where a group folder may show as `<group>: <title>`. A rendered list instead of the API leaves instructions, attachments, availability and the hidden flag not compared. |
| Announcements | News API only; a 403 fails, because announcement bodies are not captured. |
| Content | Content table of contents API. The report counts visible module/topic descriptors and saves descriptions present in that response, not details from individual topics. Rendered index fallback fails closed when it cannot verify the inventory. |
| Grades | Learner's own grade values API; rendered grades table on 403. |
| Discussions | Forums and topic metadata API; rendered discussion list when the forum list answers 403. A forum whose topic list answers 403 is listed under `uncompared` with that reason (the rendered list shows only forum names) and the course is `needs_action`. Does not fetch posts. |
| Quizzes | Paged quiz metadata API: active quizzes with title, due, start and end dates, description and instructions, compared with their records like assignments. Rendered learner quiz list on 403 or 404, whose items are listed as not compared because it shows no dates. Does not fetch attempts or questions. |
| Materials | Content references and recognized native files. Ambiguous topics use their fixed same-course detail route; video and link targets are stored as references, never fetched. Attachment bytes use only the fixed Brightspace routes. |
| Gradescope | Learner course dashboard over HTTPS with `GS_COOKIE`, no browser: assignment ID from the assignment link or submit button, submission status from a submission link, `Submitted`, a score, or `No Submission`, and the first due date, compared with records like assignments; a row with no due time (an exam graded there) has no due date to compare. A course without `gradescope_course_id` is `checked` with source `config` and no request. A sign-in redirect is a hard failure. |

A 403 never counts as an empty list. Coverage includes the originating HTTP status and whether a rendered fallback succeeded. An incomplete render never counts as checked. A capture counts only if it names the requested area and landing URL, stayed on that URL, and carries a capture time within the allowed age. Announcement bodies are never captured, so a 403 on the news API stays unresolved. A paginated status page resolves its visible rows only when the API already listed every assignment; the rest stay unverified. A course's status is `failed` for any hard error, else `needs_ui` for a learner permission gap with unverified rendered evidence, else `needs_action` when a platform item was not compared (an ambiguous match or an unread field), else `checked`; an area takes its worst course. Count is the sum of source rows for that area, not a count of writes. Every status but `checked` goes to `courses_record_sync.failed`, and the report's `record_sync.detail` names each item not compared. Omitted areas were not attempted. Materials are downloaded one at a time. A file over 100 MiB is reported under `skips` and is not uploaded; the other files still run. The count includes the inventoried skipped files. A real file download HTTP error is listed under `skips`; the course fails if more than 20% of its eligible file reads returned HTTP errors. References and policy skips do not enter that ratio. Mismatched byte counts, invalid responses and storage errors still fail. A ToC entry, attachment parent, or attachment without an ID is skipped. Identified ToC descendants still count, but no attachment download is inferred without its parent ID. Each course reports up to 20 `no_id:<title>` notices plus an omitted count in JSON, while the human summary omits these untrusted titles. HTML, body text, filenames and page links are data; no page-supplied destination receives a bearer token or LMS cookie. See the [D2L LE reference](https://docs.valence.desire2learn.com/http-scopestable.html) for permissions.

Records use stable IDs; for announcements, `<course-id>-announcement-<newsId>`. The collector compares exact stored payloads and its content fingerprint, stores source text without trimming, and stores file bytes by SHA-256 before creating a reference. It rejects ToC descriptions over 2 MiB in total without truncating them, does not retire missing records, and does not treat a material identity conflict as a saved change. Opaque inventory IDs stay in record metadata; only a safe single segment goes into a fixed attachment route. Every new or changed archive record is listed with its title, time, URL and record ID, and enters `to_read`.

Every assignment, quiz and Gradescope item gets one outcome. A saved task matches by its explicit platform identity (`brightspace`/`d2l` with the folder ID or `quiz-<quiz ID>`, `gradescope` with the assignment ID), then by a source link to the item's own page; a unique exact title breaks a tie among those. An item no record names is matched by title among the course's tasks that name no item of that kind: titles compare after NFKC, dash unification, case folding, whitespace collapsing and a dropped trailing period, first exactly, then with a leading `<label>: ` (a group name) removed from either side. One fit is `link`, with `write` holding the fields that attach the item (its `platform_identity`; for a record already identified on the other platform, `source_url`, or `submission_status` with `submission_url` for Gradescope); none is `create`, with every platform field in `evidence`; several are `ambiguous`, with the `candidates`. A matched item is `changed` when a field differs from the record (`fields`: title, dates, instructions, attachments missing from the record's materials, submission status) or from the previous platform version (`platform_changes`, which also covers the hidden flag, attachment sizes and removed attachments, which a record cannot hold); `backfill` when every difference is a field the record never held while the platform did not change it (or this is the item's first sight); `not_compared` when a field the platform shows could not be read; else `unchanged`, and its record ID is in `checked_ids`. A field whose payload the parser does not recognise costs only that field: it is named in `not_compared`, its raw form is kept in the snapshot under `unparsed`, and the item's other fields and the course are still compared. A record that names an item a complete API listing no longer has is `vanished` when it links the item's page or this store listed the item before; an identity alone may name an item of another kind. Dates compare as instants; `added` and `removed` mark a side that was empty.

Platform HTML becomes plain text before it is compared or reported: markup, scripts, styles, embedded objects, and elements the capture script treats as invisible that can be decided without a browser (`hidden`, `inert`, `aria-hidden="true"`, inline `display:none`, `visibility:hidden`, `opacity:0`, `font-size:0`, zero size with `overflow:hidden`) are dropped; headings, list items, table rows, bold and italic marks, image alt text, and links as `text (URL)` are kept, without credential or tracking query parameters. Class-based styles are not evaluated. Instructions compare after that reduction with entities resolved, NFKC, soft hyphens, zero-width characters and `*` marks removed, and whitespace collapsed, so wrapping, markup and spacing never count as a change while any changed word does. A changed instructions field carries both full texts and an excerpt around the difference; changed announcement and content texts are in the snapshot files. No raw HTML, API JSON, credentials, grade values or file bytes enter the report.

<a id="dev-note"></a>
## Dev Note

Every network read and write uses an injected HTTP transport; page fallback reads capture files that DSH's browser wrote. The offline suite uses synthetic fixtures. Live student permissions and rendering are verified separately in a dry run before scheduling.
