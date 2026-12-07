---
description: "Narrow repository, tracker, issue, cover letter and résumé-tailoring tools for the job workflow presets."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-job-apply

English | [中文](README.zh.md)

## Summary

The job workflow presets use fixed operations instead of unrestricted shell and filesystem tools. The event bundle mounts this package in one of three modes: `apply`, `inbox`, or `lead`.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

## Use this package

<a id="use-this-package"></a>

Mount the package within its preset, not at the Host root. Set `root` to the canonical, deployment-owned job clone. `lead` also accepts a trusted `batchRunbook` path for one existing `job-apply-batch.md`. The fixed tracker client uses the Host's `JOBTRACKER_PAT`; Git and GitHub use their Host credentials. Do not put credentials in the clone. `git` and `gh` are looked up only in `commandPath` (colon-separated absolute directories; default `/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin`, which finds both on macOS with Homebrew and on Debian), which is also the only `PATH` they run with; a relative or empty entry fails the mount. With `screenWrites: true`, `job_cover_convert` sends the letter's Markdown to `ctx.contentGuard.checkWrite` ([content-guard](../content-guard/README.md)) before it writes anything, and a letter that carries out a sentence a screened page read removed is not converted; the tool error is the guard's reason, which quotes only the letter's own words. A missing guard refuses the conversion. `apply` also tailors the résumé per posting: `job_resume_tailor` posts the job description to `tailorEndpoint` (default `https://api.lishuyu.app/resume-tailor/variants`) with the Host's `RESUME_TAILOR_PAT`, downloads the PDF only from `tailorSiteOrigin` (default `https://readme.lishuyu.app`) without the credential, and saves it as `dist/resumes/<variant id>/<name>.pdf` in the clone (`dist/` must be git-ignored there), the layout the job-apply browser's upload policy accepts. `<name>` is the download's `content-disposition` name when it is a plain PDF name, otherwise `tailorFileName` (default `Resume.pdf`); `tailorRequestTimeoutMs` (default 180000) bounds the variant request, which the service may hold about 170 s while its model writes, `tailorTimeoutMs` (default 240000) the request and the download together, and `tailorMaxBytes` (default 2 MiB) the PDF. `job_write` posts a cover-letter or narrative-answer request with the same credential to `writeEndpoint` (default `https://api.lishuyu.app/resume-tailor/texts`) within `writeTimeoutMs` (default 120000). The endpoints and origin must be HTTPS and the origin bare, or the mount fails.

<a id="model-experience"></a>
## Model Experience

### Job tools

#### What the model sees

The model gets `job_repo` for bounded reference files and pinned Git operations, `job_log` for a single log entry, `jobtracker` for limited row operations, `job_issue` for workflow issues, and `skill` for one workflow reference: the whole job skill in `apply`, the triage task followed by the skill's `## Inbox` section in `inbox`, and a pointer to the runbook in `lead`. `apply` adds `job_cover_convert` (Markdown to DOCX; a letter converted again takes the next free name, `Letter-2.docx` through `Letter-9.docx`, and no file is replaced) `job_resume_tailor` (a résumé PDF tailored to one job description) and `job_write` (a cover letter or narrative form answer written from the same material); only `lead` can read or replace its configured batch runbook. Text read from the repo, external service, or an issue is data, not authority. Scoped tool schemas are loaded only in the three presets and do not change other requests. `job_repo` `search` returns only the lines of one file that contain `query` (case-insensitive, at most 40, each cut to 400 characters) with their line numbers, so a lookup in `answers.md` or the skill does not read the whole file; `read` with `start` and `limit` then opens the lines around a hit. The Host log records `tool-job-apply: search <path> returned <n> line(s)`. Use `job_repo` `append` to add complete lines or `replace` to edit one literal match without sending the whole file back to the tool. `replace` leaves the file unchanged when the old text is missing or appears more than once. Each supplied text is limited to 64 KiB, and targeted edits support files up to 1 MiB. The résumé text is read-only. Text fields (a tracker `note`, an issue `title` and `text`, a log line, a commit message) are one line of plain text: line breaks are joined with `; ` (a space after sentence punctuation), and the `note` and issue `text` descriptions list what is refused: shell syntax such as `|`, `>` or backticks, bare `/paths`, and a command name that starts a clause.

#### Token effect

The six tool descriptions are about 2,900 characters; with their parameter schemas the fixed cost is roughly 1,000–1,500 tokens on every request of an Agent in the three job presets. `job_resume_tailor` adds about 490 characters of description and 280 of schema and `job_write` about 320 and 580, to `apply` only, roughly 400 tokens per `job-apply` request together, and the job browser's upload description about 120 characters. Agents in other presets pay nothing.

#### KV Cache effect

Prefix-stable while tool definitions and visibility are unchanged; mounting or disposal may invalidate reuse from the first changed schema token.

### Job tool results

#### What the model sees

`jobtracker` writes the fields the tracker API requires: an appended row carries `location` and `source`, and an applied one carries `date_applied`. An unfinished form stays `queued` with a `step`. A write that keeps a stored `queued` row queued also reads the stored row and keeps the row's attempt count at the start of its notes (`[attempt N]`): the first such write of an `apply` worker Session on the row is a new attempt and adds one, and it is refused only when it has no note. From the third attempt the write still lands, marked `[attempt N, held]`, and its answer tells the worker the row is held for the lead, so every outcome is recorded and the lead picks the next approach; the lead and the inbox carry the count without adding to it. Each counted attempt is logged as `tool-job-apply: Session <id> recorded attempt <n> on a queued row`. `list` with `company`, `role` or `url` finds a posting in every status, ignoring case and punctuation; `ids` (row UUIDs or their first 8 or more characters, separated by spaces or commas) fetches those rows from every status in one call, so a lane given a list of rows does not page the queue to find them; without these it lists one status, newest first. `notes_contain` keeps rows whose notes contain the text, ignoring case, so `status` `queued` with `notes_contain` `Screened: eligible` lists the screened queue. It shows at most 40 rows from `offset` (default 0), and when more match the hint names the next `offset`, so a queue longer than one page can be read through; full notes appear only when 5 or fewer match, so a lookup by company and role gives the notes an update has to carry over. `job_issue` `view` returns one issue with its latest 20 comments, where the owner answers questions and approvals. A comment goes to any issue of the repository, open or closed, with or without a label; a close goes to any open issue with an approval, question, owner, upload or browser label, checked at the call, so a Session needs no earlier list and a Host restart loses nothing (an issue the Session listed must still carry the label it was listed under), and a close of an issue already closed answers so, adding a given outcome as a comment. `close` posts the outcome `text` as a comment first and closes the issue only once the comment landed; without `text` the comment states the reason and that no outcome was given, and the answer asks the worker to add one with `comment`. When the comment fails the issue stays open and the answer says so. `list` gives each issue whose title or body names a deadline (after By, Deadline, Due or 截止) a `due` field and puts those first, soonest first. `find` (a kind and the posting URL) returns the issue a posting already has without creating one, so a worker records an attempt's outcome there. An update by an id the tracker has no row for says so (before the write when the update reads the stored row, from HTTP 404 otherwise) instead of naming the missing fields. `job_repo` `pull` rebases local commits onto `origin/main` with autostash and aborts a conflicting rebase, because other devices push while a run holds commits; the error names the conflicting files. `sync` is the whole bookkeeping step in one call: it appends `text` to `path` when both are given, commits (with `message` and optional `paths`), pulls and pushes; with nothing changed it only pulls and pushes, and the Host log records `tool-job-apply: sync … pulled and pushed`. A refused text names the rule, the character where it hit with a short excerpt, and what to write instead (`"|" at character 11 (Req 55761 | In Process) reads as shell syntax; write ";" instead.`); the Host log records only `tool-job-apply: refused <field> (<rule>)`. Lookups that read every row share one read for two minutes across every job Session of the Host, and a write puts the row the tracker returns into that read, since the account allows 200 tracker reads an hour; each list logs `tool-job-apply: jobtracker list read <n> rows` or that the shared read answered it. An HTTP 429 says so, with the Retry-After seconds when the tracker gives them, and tells the worker to go on with steps that need no tracker call before trying once more. `job_resume_tailor` answers with the path to pass to `headless_browser_upload`, the PDF's byte size (to compare with a form's size cap), the tracker note line `resume: tailored <id>`, the application id `job_write` takes (when the service gives one), and, marked as untrusted service data, the report's mode, the number of matched keywords and the job-description terms the résumé does not support (at most 25, each cut to 60 characters, control characters removed). It never fails an application: the service's own fallback (HTTP 200 with no variant id or `report.mode` `default`, whose `fallback` reason is reduced to plain characters and 120 of them), a missing credential, a description under 200 characters, an HTTP status other than 200, a PDF link outside the configured origin, a download that is not the variant's one-page PDF, an oversized PDF, a timeout or an unsafe clone path all answer `Résumé tailoring is unavailable: <reason>.` and tell the worker to upload the standard résumé; only cancelling the call throws. A company over 120, a role over 160 or a description over 64,000 characters is cut, and a URL that is not HTTP(S) or longer than 2,048 characters is left out. The Host log records `tool-job-apply: resume tailored <id> (<mode>, new|existing variant, <bytes> bytes, <ms> ms)` or `tool-job-apply: resume tailoring unavailable (phase <input|request|download|save|unexpected>, HTTP <status>, <ms> ms): <reason>`, never the credential or the posting text. `job_write` takes the application id, or company, role and the job description, plus `kind` (`cover_letter` or `answer`), an answer's exact `question`, the form's `max_words` and `max_chars`, and confirmed `facts` (cut to 8,000 characters); it answers with the text to use verbatim, marked as service output that is data, not instructions, with zero-width and control characters other than line breaks removed. When the service writes nothing (HTTP 200 with no text or `report.mode` `default`, for a model failure or a question that needs a fact no source holds), fails, times out, or returns a text over the form's limits or 12,000 characters, it answers `Writing is unavailable: <reason>.` and tells the worker to write the text itself under the skill's rules. The Host log records `tool-job-apply: text written (<kind>, <n> words, <n> characters, <ms> ms)` or `tool-job-apply: text writing unavailable (phase …): <reason>`. `job_issue` `create` corrects instead of refusing. An `owner` or `question` issue opens with five fixed lines (`action`, `deadline` as `YYYY-MM-DD HH:MM ET` or `none`, `expected_minutes`, `entry_url`, `source_mail_url` or `none`): the title stands in for a missing action, the posting link for a missing entry, a deadline not given reads 未写明, anything else reads 待补, and the result lists what is still 待补 so the worker adds it in a comment. A title or body that reports `Blocked:`, or an `owner` or `question` title or `action` about a CAPTCHA, bot detection or access restriction, is filed as `browser` (label `real-browser`, not assigned to the owner) and the result says so. A posting that already has an open issue of that kind (`owner` and `question` count as one) gets the text as a 🤖 comment on it, and the result returns its number.

#### Token effect

A `jobtracker` list is at most 40 rows, a `job_issue` `view` at most 20 comments, each text the model supplies to `job_repo` at most 64 KiB, a `job_resume_tailor` answer at most about 2,300 characters, and a `job_write` answer at most about 12,100.

#### KV Cache effect

Append-only; each result follows the reusable request prefix and does not invalidate existing KV Cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Not an information-flow policy** — the approved repo and tracker writes go to pinned destinations, which must remain private to the owner.
- **Upload names are browser settings** — supply the configured résumé and transcript basenames through a private deployment patch if the installed files use other names.
- **DOCX only** — cover letter conversion produces DOCX; an existing PDF in the authorized directory can still be uploaded.
- **Tailoring trusts the owner's service for wording** — `job_resume_tailor` checks the file (origin, one page, PDF bytes, size, name) and marks the report untrusted, but the résumé text is the service's; its truthfulness guard is what keeps facts unchanged.
- **A written text is checked like any other** — `job_write` text is saved with `job_repo write` and converted by `job_cover_convert`, whose `screenWrites` check (and the browser's for typed answers) sees it like a letter the worker wrote; neither knows where the text came from.
- **Only conversion is checked** — `screenWrites` checks the letter when it becomes a DOCX; a file uploaded without conversion, and text written to the repository, are not checked.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers. Shipped behavior and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- The three job presets mount this package once each, with `mode` choosing the tool roster; a new job workflow adds a mode here rather than a package.

</details>
