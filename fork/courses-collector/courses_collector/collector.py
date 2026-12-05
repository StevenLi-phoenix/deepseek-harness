"""Read every area, compare every platform item with its record and previous state, and write the report.

The report is raw material for the agent, not a verdict: each platform item has one outcome with the fields that
differ and the paths of its current and previous snapshots, archive changes and changed items stay listed under
`to_read` until acknowledged, and a course is `checked` only when every item it lists was compared.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import replace
from datetime import datetime, timezone
import json
from typing import Any

from . import assignments as legacy
from .areas import AreaReader
from .compare import COUNT_KEYS, TaskSource, brightspace_source, compare_course, gradescope_source, quiz_source
from .config import Config
from .gradescope import Gradescope, read_gradescope
from .model import Attachment, Course, Material, NeedsUI, ReadError, Reading, TaskEvidence
from .pages import FolderTitle, approved_capture_course
from .snapshots import Snapshots
from .store import Courses
from .text import plain_text
from .transport import MAX_FILE, Brightspace, ResponseTooLarge

AREAS = ("assignments", "announcements", "content", "grades", "discussions", "quizzes", "materials", "gradescope")
TASK_AREAS = ("assignments", "quizzes", "gradescope")
STATUS_ORDER = ("checked", "needs_action", "needs_ui", "failed")
SCHEMA_VERSION = 2
# courses_record_sync keeps a detail of up to this many characters.
SYNC_DETAIL_LIMIT = 16_000
_FOLDER_FIELDS = ("title", "due_at", "opens_at", "closes_at", "requirements", "attachments", "hidden")


def assignment_url(origin: str, course: Course, folder_id: str) -> str:
    return f"{origin}/d2l/lms/dropbox/user/folder_submit_files.d2l?db={folder_id}&ou={course.org_unit_id}"


def _page_task(task: TaskEvidence, course: Course) -> TaskEvidence:
    reason = "the rendered assignment list shows no instructions, attachments, availability dates or hidden flag"
    fields = _FOLDER_FIELDS + (("submission_status",) if course.assignment_submissions else ())
    unread = [(name, reason) for name in ("opens_at", "closes_at", "requirements", "attachments", "hidden")]
    if not task.due_known:
        unread.append(("due_at", "the rendered row shows no due date"))
    return replace(task, kind="assignment", fields=fields, unread=tuple(unread),
                   submission_status=task.submission_status if course.assignment_submissions else "unknown")


def read_assignments(client: Brightspace, course: Course, page_reader) -> Reading:
    """Read every assignment folder of a course, hidden, group and past-due ones included.

    @param client: Brightspace reader.
    @param course: Configured course.
    @param page_reader: Rendered-list reader for submission rows the API refuses, or None.
    @returns: One task per folder with every field the API gives; a field it could not read is in `unread`.
    """
    api_path = "/d2l/api/le/" + client.le_version
    result = legacy.read_course(course.org_unit_id, "", lambda path, _: client.get_json(api_path + path),
                                attachment_base=client.base_url + api_path,
                                read_submissions=course.assignment_submissions)
    folders = result.get("folders", [])
    source = "api"
    fallback = None
    failure = None
    needs_ui = None
    page_status = {}
    if result["status"] == "failed":
        failure = ReadError(result["reason"], result.get("http_status"))
    if failure and failure.http_status == 403 and not folders:
        if page_reader is None:
            return Reading(failure=NeedsUI(str(failure), 403), fallback_http=403)
        try:
            tasks = page_reader.assignment_task_rows(course)
            if not tasks:
                raise ReadError("no verified assignment rows")
            tasks = [_page_task(task, course) for task in tasks]
            return Reading(tasks=tasks, source="page", fallback_http=403, count=len(tasks), listing_complete=False)
        except ReadError as error:
            return Reading(source="page", fallback_http=403, failure=NeedsUI(f"listing API HTTP 403; {error}", 403))
    needs_page = [row for row in folders if row.get("needs_ui")]
    if needs_page:
        fallback = 403 if any(not row["group"] for row in needs_page) else None
        page_label = "submissions API HTTP 403" if fallback else "group submissions require rendered evidence"
        if page_reader is not None:
            source = "api+page"
            try:
                title_counts = Counter(row["name"] for row in folders)
                known = {str(row["folder_id"]): FolderTitle(row["name"] if title_counts[row["name"]] == 1 else None,
                                                            row["group"])
                         for row in folders}
                page_status = page_reader.assignment_statuses(course, known)
            except ReadError as error:
                needs_ui = NeedsUI(f"{page_label}; {error}", fallback)
        unresolved = sum(page_status.get(str(row["folder_id"])) not in ("submitted", "not_submitted")
                         for row in needs_page)
        if unresolved:
            needs_ui = needs_ui or NeedsUI(f"{page_label}: {unresolved} submission rows not verified on rendered page", fallback)
    tasks = []
    for row in folders:
        platform_id = str(row["folder_id"])
        unread = dict(row["unread"])
        status = row["status"]
        if row.get("needs_ui"):
            status = page_status.get(platform_id, "unknown")
            if status == "unknown":
                unread["submission_status"] = f"{row['reason']}; not resolved on the rendered list"
        if not row["due_known"]:
            failure = failure or ReadError("assignment due date missing or malformed")
            unread["due_at"] = "due date missing or malformed in the API answer"
        fields = _FOLDER_FIELDS + (("submission_status",) if course.assignment_submissions and not row["hidden"] else ())
        attachments = tuple(Attachment(item["name"], item["size"], item["url"]) for item in row["attachments"])
        tasks.append(TaskEvidence(platform_id, row["name"], assignment_url(client.base_url, course, platform_id),
                                  row["due_at"], status, row["due_known"], kind="assignment",
                                  opens_at=row["opens_at"], closes_at=row["closes_at"],
                                  requirements=row["requirements"], attachments=attachments, hidden=row["hidden"],
                                  group=row["group"], fields=fields, unread=tuple(sorted(unread.items())),
                                  raw=tuple(sorted(row["raw"].items()))))
    return Reading(tasks=tasks, source=source, fallback_http=fallback, count=len(tasks), failure=failure or needs_ui)


class FileOverLimit(Exception):
    """An attachment exceeded the byte cap before any storage operation."""


class FileDownloadHTTPError(ReadError):
    """The Brightspace GET for a positively identified file returned an HTTP error."""


def _save_item(brightspace: Brightspace, courses: Courses, course: Course,
               item: Material, when: str) -> str:
    if item.download_path is None:
        return courses.material(course, item, when)
    if item.expected_size is not None and item.expected_size > MAX_FILE:
        raise FileOverLimit
    try:
        data = brightspace.get_file(item.download_path)
    except ResponseTooLarge:
        raise FileOverLimit from None
    except ReadError as error:
        if error.http_status is not None and 400 <= error.http_status <= 599:
            raise FileDownloadHTTPError(str(error), error.http_status) from None
        raise
    if len(data) > MAX_FILE:
        raise FileOverLimit
    if item.expected_size is not None and len(data) != item.expected_size:
        raise ReadError("Brightspace attachment byte count does not match metadata")
    return courses.material(course, replace(item, file=data, download_path=None), when)


_TIME_KEYS = ("modified_at", "posted_at", "created_at", "released_at", "starts_at", "due_at")


def _archive_snapshot(item: Material, observed_at: str) -> dict[str, Any]:
    value: dict[str, Any] = {"key": item.id, "kind": item.kind, "title": item.title, "url": item.url,
                             "text": item.plain, "observed_at": observed_at}
    value.update({key: item.metadata[key] for key in sorted(item.metadata)
                  if key not in ("platform_id", "links", "body_format") and isinstance(item.metadata[key], (str, int, float, bool))})
    return value


def _replaced_snapshot(item: Material, old: dict[str, Any] | None) -> dict[str, Any] | None:
    if old is None:
        return None
    content = old.get("content")
    text = plain_text(content) if isinstance(content, str) and item.metadata.get("body_format") == "html" else content
    return {"key": item.id, "kind": item.kind, "title": old.get("title"), "url": old.get("url"), "text": text,
            "observed_at": None, "from": "the archived record this run replaced"}


def _archive_change(area: str, course: Course, item: Material, action: str, snapshots: Snapshots,
                    courses: Courses, observed_at: str) -> dict[str, Any]:
    snapshots.record(item.id, _archive_snapshot(item, observed_at),
                     fallback_previous=_replaced_snapshot(item, courses.replaced.get(item.id)))
    time = next((item.metadata[key] for key in _TIME_KEYS if isinstance(item.metadata.get(key), str)), None)
    return {"key": item.id, "id": item.id, "type": "archive", "area": area, "course": course.slug, "kind": item.kind,
            "action": action, "title": item.title, "url": item.url, "time": time, "record_id": item.id,
            "snapshot": snapshots.paths(item.id)}


def _status(statuses) -> str:
    return max(statuses, key=STATUS_ORDER.index, default="checked")


def _sum_counts(rows) -> dict[str, int]:
    return {key: sum(row.get("counts", {}).get(key, 0) for row in rows) for key in COUNT_KEYS}


def _source(area: str, course: Course, origin: str) -> TaskSource:
    if area == "gradescope":
        return gradescope_source(course)
    return quiz_source(course, origin) if area == "quizzes" else brightspace_source(course, origin)


def collect(config: Config, selected: tuple[str, ...], brightspace: Brightspace, courses: Courses,
            page_reader=None, *, gradescope: Gradescope | None = None, read_at: str | None = None,
            snapshots: Snapshots | None = None) -> dict:
    """Read the selected areas of every configured course and build the report.

    @param config: Collector configuration.
    @param selected: Areas to read, a subset of `AREAS`.
    @param brightspace: Brightspace reader.
    @param courses: Courses service client.
    @param page_reader: Rendered-list reader, or None.
    @param gradescope: Gradescope reader, or None without `GS_COOKIE`.
    @param read_at: This run's read time.
    @param snapshots: Snapshot store; an in-memory one when None.
    @returns: The report (see report.schema.json).
    """
    if not selected or len(set(selected)) != len(selected) or set(selected) - set(AREAS):
        raise ValueError("invalid selected areas")
    when = read_at or datetime.now(timezone.utc).isoformat()
    snapshots = snapshots if snapshots is not None else Snapshots(None)
    result: dict[str, Any] = {"schema_version": SCHEMA_VERSION, "read_at": when, "dry_run": courses.dry_run,
                              "source_url": brightspace.base_url,
                              "snapshots": str(snapshots.root) if snapshots.root is not None else None,
                              "areas": {}}
    readers = AreaReader(brightspace, page_reader)
    identity_claims: dict[str, set[str]] = {course.id: set() for course in config.courses}
    for area in selected:
        area_report: dict[str, Any] = {"status": "checked", "count": 0, "courses": {}}
        result["areas"][area] = area_report
        for course in config.courses:
            failures: list[ReadError] = []
            try:
                if area == "assignments":
                    reading = read_assignments(brightspace, course, page_reader)
                elif area == "gradescope":
                    reading = read_gradescope(gradescope, course)
                else:
                    reading = readers.read(area, course, when)
            except ReadError as error:
                fallback = "page fallback:" in str(error)
                reading = Reading(source="page" if fallback else "api",
                                  fallback_http=error.http_status if fallback else None, failure=error)
            summary: dict[str, Any] = {
                "status": "checked", "source": reading.source,
                "count": reading.count if reading.count is not None else len(reading.records),
                "fallback_http": reading.fallback_http, "http_status": None, "reason": None,
                "changes": [], "skips": list(reading.skips), "checked_ids": []}
            area_report["courses"][course.slug] = summary
            if reading.failure:
                failures.append(reading.failure)
            ids = set()
            file_errors = []
            eligible_files = 0
            for item in reading.records:
                if item.id in ids:
                    failures.append(ReadError("duplicate material id in source"))
                    continue
                ids.add(item.id)
                if item.skip_reason is not None:
                    summary["skips"].append({"id": item.id, "reason": item.skip_reason})
                    continue
                try:
                    action = _save_item(brightspace, courses, course, item, when)
                    eligible_files += item.download_path is not None
                    if action != "unchanged":
                        change = _archive_change(area, course, item, action, snapshots, courses, when)
                        summary["changes"].append(change)
                        snapshots.flag(change, when)
                except FileOverLimit:
                    summary["skips"].append({"id": item.id, "reason": "file exceeds the 100 MiB size limit"})
                except FileDownloadHTTPError as error:
                    eligible_files += 1
                    file_errors.append(error)
                    summary["skips"].append({"id": item.id, "reason": str(error)})
                    if area != "materials":
                        failures.append(error)
                except ReadError as error:
                    eligible_files += item.download_path is not None
                    failures.append(error)
            if area == "materials":
                summary["file_downloads"] = {"eligible": eligible_files, "http_errors": len(file_errors)}
                if len(file_errors) * 5 > eligible_files:
                    failures.append(ReadError(f"{len(file_errors)}/{eligible_files} file downloads returned HTTP errors (more than 20%)",
                                              file_errors[0].http_status))
            summary["uncompared"] = list(reading.uncompared)
            if area in TASK_AREAS and reading.source != "config":
                _compare(area, course, reading, summary, failures, brightspace, courses, snapshots, when,
                         identity_claims[course.id])
            status = "checked"
            incomplete = summary.get("counts", {}).get("incomplete", len(summary["uncompared"]))
            if failures:
                hard_errors = [error for error in failures if not isinstance(error, NeedsUI)]
                status = "failed" if hard_errors else "needs_ui"
                summary.update(http_status=next((e.http_status for e in hard_errors or failures if e.http_status), None),
                               reason="; ".join(dict.fromkeys(str(e) for e in failures)))
            elif incomplete:
                status = "needs_action"
                summary["reason"] = f"{incomplete} platform items not fully compared"
            summary["status"] = status
            area_report["status"] = _status([area_report["status"], status])
            area_report["count"] += summary["count"]
        if area in TASK_AREAS:
            area_report["counts"] = _sum_counts(area_report["courses"].values())
    needed = getattr(page_reader.capture, "needed", []) if page_reader is not None else []
    slugs = {str(course.org_unit_id): course.slug for course in config.courses}
    result["pages_needed"] = [
        {"area": page["area"], "course": slugs[approved_capture_course(brightspace.base_url, page["area"], page["url"])],
         "url": page["url"]} for page in needed]
    result["channels"] = {course.slug: [dict(channel) for channel in course.channels] for course in config.courses}
    result["to_read"] = snapshots.pending()
    return _finish(result)


def _compare(area: str, course: Course, reading: Reading, summary: dict[str, Any], failures: list[ReadError],
             brightspace: Brightspace, courses: Courses, snapshots: Snapshots, when: str,
             claims: set[str]) -> None:
    listed = bool(reading.tasks) or reading.failure is None or isinstance(reading.failure, NeedsUI)
    uncompared = summary["uncompared"] + [
        {"key": item.id, "title": item.title, "url": item.url, "reason": "the rendered quiz list shows no dates or instructions"}
        for item in reading.records if area == "quizzes" and reading.source == "page"]
    summary.update(items=[], vanished=[], uncompared=uncompared,
                   counts={**{key: 0 for key in COUNT_KEYS}, "platform_items": len(uncompared),
                           "not_compared": len(uncompared), "incomplete": len(uncompared)})
    if not listed:
        return
    try:
        rows = courses.inventory(course, "task")

        def record_materials(row: dict[str, Any]) -> list[str] | None:
            if row.get("materials") is not None:
                return row["materials"]
            try:
                return courses.task_materials(row["id"])
            except ReadError:
                return None
        compared = compare_course(rows, course, reading.tasks, _source(area, course, brightspace.base_url),
                                  snapshots, when, listing_complete=reading.listing_complete and reading.failure is None,
                                  identity_claims=claims, record_materials=record_materials)
    except ReadError as error:
        failures.append(error)
        return
    for key in ("platform_items", "not_compared", "incomplete"):
        compared["counts"][key] += len(uncompared)
    summary.update(items=compared["items"], vanished=compared["vanished"], checked_ids=compared["checked_ids"],
                   counts=compared["counts"])
    for change in compared["pending"]:
        snapshots.flag({**change, "area": area}, when)


def _sync_detail(report: dict[str, Any]) -> str:
    lines = []
    for area, group in report["areas"].items():
        counts = group.get("counts")
        head = f"{area}: {group['status']}"
        if counts:
            head += "; " + _count_line(counts)
        lines.append(head)
        for slug, row in group["courses"].items():
            if row["status"] != "checked":
                prefix = "needs_ui: " if row["status"] == "needs_ui" else ""
                lines.append(f"  {prefix}{slug} {row['status']}: {row['reason']}")
            for item in row.get("items", []):
                if item["outcome"] == "ambiguous" or "not_compared" in item:
                    why = "ambiguous" if item["outcome"] == "ambiguous" else ", ".join(sorted(item["not_compared"]))
                    lines.append(f"  {slug} not compared {item['key']} ({why})")
            for item in row.get("uncompared", []):
                lines.append(f"  {slug} not compared {item['key']} ({item['reason']})")
    text = "\n".join(lines)
    return text if len(text) <= SYNC_DETAIL_LIMIT else text[:SYNC_DETAIL_LIMIT - 40] + "\n… (cut; see the collector report)"


def _finish(report: dict[str, Any]) -> dict[str, Any]:
    """Recompute the totals, the suggested courses_record_sync arguments, and `ok` from the areas."""
    task_groups = [group for area, group in report["areas"].items() if area in TASK_AREAS]
    report["counts"] = {**_sum_counts([{"counts": group.get("counts", {})} for group in task_groups]),
                        "not_read": sum(len(row.get("uncompared", [])) for area, group in report["areas"].items()
                                        if area not in TASK_AREAS for row in group["courses"].values()),
                        "to_read": len(report.get("to_read", []))}
    checked_ids = []
    for group in report["areas"].values():
        for row in group["courses"].values():
            checked_ids.extend(row.get("checked_ids", []))
    report["record_sync"] = {
        "checked": [area for area, group in report["areas"].items() if group["status"] == "checked"],
        "failed": [area for area, group in report["areas"].items() if group["status"] != "checked"],
        "checked_ids": list(dict.fromkeys(checked_ids))[:500],
        "url": report["source_url"],
        "detail": _sync_detail(report),
    }
    report["ok"] = all(group["status"] == "checked" for group in report["areas"].values())
    return report


def merge_reports(previous: dict, current: dict) -> dict:
    """Fold a narrower rerun into the earlier report of the same day.

    Each area and course the rerun read replaces the earlier entry; area statuses, counts, `record_sync` and `ok`
    are recomputed; `pages_needed` keeps earlier entries the rerun did not read plus the rerun's own; `to_read` is
    the rerun's, which already holds every unacknowledged change.

    @param previous: The earlier full report.
    @param current: The rerun's report.
    @returns: The merged report, with `merged` listing each rerun's read time, areas and courses.
    @raises ReadError: The reports differ in schema, source, or dry-run mode.
    """
    if (previous.get("schema_version") != current["schema_version"] or previous.get("source_url") != current["source_url"]
            or previous.get("dry_run") != current["dry_run"] or not isinstance(previous.get("areas"), dict)):
        raise ReadError("the earlier report cannot be merged with this run")
    merged = {**previous, "areas": {area: {**group, "courses": dict(group["courses"])}
                                    for area, group in previous["areas"].items()}}
    reread = set()
    for area, group in current["areas"].items():
        target = merged["areas"].setdefault(area, {"status": "checked", "count": 0, "courses": {}})
        for course, row in group["courses"].items():
            target["courses"][course] = row
            reread.add((area, course))
        target["status"] = _status(row["status"] for row in target["courses"].values())
        target["count"] = sum(row["count"] for row in target["courses"].values())
        if area in TASK_AREAS:
            target["counts"] = _sum_counts(target["courses"].values())
    merged["pages_needed"] = ([page for page in previous.get("pages_needed", []) if (page["area"], page["course"]) not in reread]
                              + current["pages_needed"])
    merged["to_read"] = current["to_read"]
    merged["merged"] = [*previous.get("merged", []), {"read_at": current["read_at"], "areas": list(current["areas"]),
                        "courses": sorted({course for group in current["areas"].values() for course in group["courses"]})}]
    return _finish(merged)


def _count_line(counts: dict[str, int]) -> str:
    outcomes = ", ".join(f"{counts[key]} {key.replace('_', ' ')}" for key in
                         ("unchanged", "changed", "backfill", "link", "create", "ambiguous", "not_compared") if counts.get(key))
    text = f"{counts['platform_items']} items ({outcomes or 'none'})"
    if counts.get("incomplete"):
        text += f", {counts['incomplete']} not fully compared"
    if counts.get("vanished"):
        text += f", {counts['vanished']} vanished records"
    if counts.get("not_read"):
        text += f"; {counts['not_read']} other items not read"
    return text


def _clip(text: Any, limit: int = 300) -> str:
    value = " ".join(str(text).split())
    return value if len(value) <= limit else value[:limit - 1] + "…"


def _value(value: Any) -> str:
    return "none" if value is None else _clip(value, 120)


def _field_lines(name: str, change: dict[str, Any], prefix: str = "") -> list[str]:
    tag = ""
    if change.get("backfill"):
        tag = (" (backfill: the record never held it)" if change.get("kind") == "added"
               else " (backfill: the record words it differently; the platform did not change it)")
    if name == "requirements":
        quote = change.get("excerpt") or {}
        return [f"      {prefix}{name} {change['kind']}{tag}:",
                f"        before: “{_clip(quote.get('before', ''))}”",
                f"        after:  “{_clip(quote.get('after', ''))}”"]
    if name == "attachments":
        parts = [f"+{entry['name']}" + (f" ({entry['size']} B)" if entry.get("size") is not None else "")
                 for entry in change.get("added", [])]
        parts += [f"-{entry['name']}" for entry in change.get("removed", [])]
        return [f"      {prefix}{name}{tag}: {' '.join(parts)}"]
    return [f"      {prefix}{name}{tag}: {_value(change.get('before'))} → {_value(change.get('after'))}"]


def _item_lines(item: dict[str, Any]) -> list[str]:
    record = item.get("record")
    head = f"  [{item['outcome']}] {_clip(item['title'], 100)} · {item['kind']} {item['platform_id']}"
    head += f" · record {record['id']} v{record['version']}" if record else ""
    lines = [head + f" · {item['url']}"]
    for name, change in item.get("fields", {}).items():
        lines += _field_lines(name, change)
    for name, change in item.get("platform_changes", {}).items():
        lines += _field_lines(name, change, "since the last run, ")
    if item["outcome"] == "create":
        evidence = item.get("evidence", {})
        facts = [f"due {_value(evidence.get('due_at'))}"]
        facts += [f"{key} {_value(evidence[key])}" for key in ("opens_at", "closes_at", "submission_status") if evidence.get(key)]
        if evidence.get("hidden"):
            facts.append("hidden on the platform")
        if evidence.get("attachments"):
            facts.append("attachments " + ", ".join(entry["name"] for entry in evidence["attachments"]))
        if evidence.get("requirements"):
            facts.append(f"instructions “{_clip(evidence['requirements'], 200)}”")
        lines.append("      " + "; ".join(facts))
    for candidate in item.get("candidates", []):
        lines.append(f"      candidate {candidate['id']} v{candidate['version']} “{_clip(candidate.get('title'), 80)}” due {_value(candidate.get('due_at'))}")
    for name, reason in item.get("not_compared", {}).items():
        lines.append(f"      not compared {name}: {reason}")
    if item.get("write"):
        lines.append("      write with courses_observe: " + json.dumps(item["write"], ensure_ascii=False))
    return lines


def digest(report: dict[str, Any], report_path: str | None = None) -> str:
    """What the agent needs to act, in reading order: totals, statuses and failures, then per area and course the
    counts and every item that is not unchanged with its record, its differing fields (before → after, the changed
    passage for instructions), what could not be compared and why, then `to_read` and pages to capture. The JSON
    report keeps every detail.

    @param report: Collector report.
    @param report_path: Where the JSON report is.
    @returns: Plain text.
    """
    counts = report["counts"]
    lines = [("Courses collector digest, DRY RUN (nothing written)" if report["dry_run"] else "Courses collector digest")
             + f", read {report['read_at']}" + (f"; full report {report_path}" if report_path else ""),
             "Items are counted once each, by outcome; fields are counted separately.",
             f"Totals: {_count_line(counts)}.",
             f"Fields: {counts['fields_changed']} real changes (on the platform, or a date or status the record has wrong), "
             f"{counts['fields_backfilled']} backfills (the record never held them or words them differently, and the platform "
             f"did not change them); {counts['to_read']} to read.",
             "Status: " + " · ".join(f"{area} {group['status']}" for area, group in report["areas"].items())]
    for area, group in report["areas"].items():
        for slug, row in group["courses"].items():
            if row["status"] in ("failed", "needs_ui"):
                http = f"HTTP {row['http_status']}: " if row["http_status"] else ""
                lines.append(f"  {area}/{slug} {row['status']}: {http}{row['reason']}")
    for area, group in report["areas"].items():
        rows = {slug: row for slug, row in group["courses"].items()
                if row.get("counts", {}).get("platform_items") or row["changes"] or row.get("uncompared") or row["skips"]}
        if not rows:
            continue
        lines.append(f"== {area} ==")
        for slug, row in rows.items():
            if row.get("counts"):
                lines.append(f"{slug}: {_count_line(row['counts'])}")
            for item in row.get("items", []):
                if item["outcome"] != "unchanged":
                    lines += _item_lines(item)
            for item in row.get("vanished", []):
                record = item["record"]
                lines.append(f"  [vanished] record {record['id']} v{record['version']} “{_clip(record.get('title'), 80)}” "
                             f"names {item['kind']} {item['platform_id']}, which the platform no longer lists")
            for item in row.get("uncompared", []):
                lines.append(f"  [not read] {_clip(item['title'], 100)} · {item['key']}: {item['reason']}")
            no_id = sum(skip["reason"].startswith("no_id:") for skip in row["skips"])
            for skip in row["skips"]:
                if not skip["reason"].startswith("no_id:"):
                    lines.append(f"  [skipped] {skip['id']}: {skip['reason']}")
            if no_id:
                lines.append(f"  [skipped] {no_id} entries without an ID: no_id (see report)")
    if report.get("to_read"):
        lines.append(f"== to read ({len(report['to_read'])}; acknowledge each after handling it) ==")
        for entry in report["to_read"]:
            what = entry.get("action") or "changed " + ", ".join(entry.get("changed", []))
            snapshot = entry.get("snapshot") or {}
            lines.append(f"  {entry['key']}: {entry.get('kind')} {what} in {entry['course']}, “{_clip(entry.get('title'), 100)}”"
                         + (f" at {entry['time']}" if entry.get("time") else "") + f", first seen {entry['first_seen']}, {entry['url']}")
            if snapshot.get("current"):
                lines.append(f"      text now: {snapshot['current']}" + (f"; before: {snapshot['previous']}" if snapshot.get("previous") else ""))
    if report["pages_needed"]:
        lines.append("Pages to capture with courses_capture_pages, then rerun with merge_report: "
                     + ", ".join(f"{page['area']}/{page['course']}" for page in report["pages_needed"]))
    return "\n".join(lines)


def human_summary(report: dict) -> str:
    """The digest without the report path (kept for callers that print to a terminal).

    @param report: Collector report.
    @returns: `digest(report)`.
    """
    return digest(report)
