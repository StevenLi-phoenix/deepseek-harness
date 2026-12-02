"""Read individual areas, reconcile stored evidence, and prepare a compact report."""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, replace
from datetime import datetime, timezone
import re
from typing import Callable
from urllib.parse import parse_qs, urlsplit

from . import assignments as legacy
from .areas import AreaReader
from .config import Config
from .gradescope import GRADESCOPE_ORIGIN, Gradescope, read_gradescope
from .model import Course, Material, NeedsUI, ReadError, Reading, TaskEvidence
from .pages import FolderTitle, approved_capture_course
from .store import Courses, stable_url
from .transport import MAX_FILE, Brightspace, ResponseTooLarge

AREAS = ("assignments", "announcements", "content", "grades", "discussions", "quizzes", "materials", "gradescope")


def assignment_url(origin: str, course: Course, folder_id: str) -> str:
    return f"{origin}/d2l/lms/dropbox/user/folder_submit_files.d2l?db={folder_id}&ou={course.org_unit_id}"


def read_assignments(client: Brightspace, course: Course, page_reader) -> Reading:
    api_path = "/d2l/api/le/" + client.le_version
    result = legacy.read_course(course.org_unit_id, "", lambda path, _: client.get_json(api_path + path),
                                attachment_base=client.base_url + api_path,
                                read_submissions=course.assignment_submissions)
    folders = [row for row in result.get("folders", []) if not row["hidden"]]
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
            if not course.assignment_submissions:
                tasks = [TaskEvidence(t.platform_id, t.title, t.url, t.due_at, due_known=t.due_known) for t in tasks]
            return Reading(tasks=tasks, source="page", fallback_http=403, count=len(tasks))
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
        status = row["status"]
        if row.get("needs_ui"):
            status = page_status.get(platform_id, "unknown")
        due_at = row["due_at"]
        due_known = row["due_known"]
        if not due_known:
            failure = failure or ReadError("assignment due date missing or malformed")
        tasks.append(TaskEvidence(platform_id, row["name"], assignment_url(client.base_url, course, platform_id),
                                  due_at, status, due_known))
    return Reading(tasks=tasks, source=source, fallback_http=fallback, count=len(tasks), failure=failure or needs_ui)


def _normalize_instant(value: str | None) -> datetime | None:
    if value is None:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is not None:
            return parsed
    except (AttributeError, ValueError):
        pass
    raise ReadError("invalid saved or observed deadline")


@dataclass(frozen=True)
class TaskSource:
    """Identity rules for matching one platform's task evidence to saved tasks."""

    label: str
    platforms: tuple[str, ...]
    course_keys: tuple[str, ...]
    id_infix: str
    # Returns the platform task ID a saved source link names in this course, or None.
    link_task_id: Callable[[str], str | None]


def brightspace_source(course: Course, origin: str) -> TaskSource:
    """Match Brightspace dropbox folders by explicit identity, then by a same-course folder link.

    @param course: Configured course.
    @param origin: Brightspace origin.
    @returns: Matching rules for Brightspace assignment evidence.
    """
    def link_task_id(url: str):
        try:
            parts = urlsplit(url)
            q = parse_qs(parts.query, max_num_fields=64)
        except ValueError:
            return None
        if (f"{parts.scheme}://{parts.netloc}" == origin and
                parts.path in ("/d2l/lms/dropbox/user/folder_submit_files.d2l",
                               "/d2l/lms/dropbox/user/folder_user_view_feedback.d2l") and
                q.get("ou") == [str(course.org_unit_id)] and len(q.get("db", ())) == 1):
            return q["db"][0]
        return None
    return TaskSource("Brightspace", ("brightspace", "d2l"), (str(course.org_unit_id), course.id),
                      "-assignment-", link_task_id)


def gradescope_source(course: Course) -> TaskSource:
    """Match Gradescope assignments by explicit identity, then by a same-course assignment link.

    @param course: Configured course with a Gradescope course ID.
    @returns: Matching rules for Gradescope assignment evidence.
    """
    prefix = f"/courses/{course.gradescope_course_id}/assignments/"

    def link_task_id(url: str):
        try:
            parts = urlsplit(url)
        except ValueError:
            return None
        if f"{parts.scheme}://{parts.netloc}" != GRADESCOPE_ORIGIN or not parts.path.startswith(prefix):
            return None
        return parts.path[len(prefix):].split("/")[0] or None
    return TaskSource("Gradescope", ("gradescope",), (str(course.gradescope_course_id), course.id),
                      "-gradescope-", link_task_id)


def _matching_saved(rows: dict[str, dict], course: Course, evidence: TaskEvidence, source: TaskSource):
    explicit, exact_links = [], []
    for row in rows.values():
        identity = row.get("platform_identity")
        platform = identity.get("platform") if isinstance(identity, dict) else None
        if isinstance(platform, str) and platform.casefold() in source.platforms:
            if (identity.get("course_id") in source.course_keys
                    and identity.get("task_id") == evidence.platform_id):
                explicit.append(row)
            # A different explicit identity on the same platform is never overridden by a link.
            continue
        links = row.get("source_links") or []
        if not isinstance(links, list):
            raise ReadError("invalid saved source links")
        for link in links:
            if (not isinstance(link, dict) or not isinstance(link.get("url"), str)
                    or link.get("kind") not in ("requirements", "submission", "evidence")):
                continue
            if source.link_task_id(link["url"]) == evidence.platform_id:
                exact_links.append(row)
                break
    candidates = explicit or exact_links
    if len(candidates) == 1:
        return candidates[0], False
    if candidates:
        exact = [row for row in candidates if row.get("course_id") == course.id
                 and row.get("title") == evidence.title]
        if len(exact) == 1:
            return exact[0], False
        return None, True
    return None, False


def _task_diffs(rows: dict[str, dict], course: Course, readings: list[TaskEvidence], source: TaskSource):
    changes, unchanged, unmatched, ambiguous = [], [], [], []
    seen = set()
    for task in readings:
        if task.platform_id in seen or not re.fullmatch(r"[1-9][0-9]{0,19}", task.platform_id):
            raise ReadError("repeated or invalid assignment platform id")
        seen.add(task.platform_id)
        row, tied = _matching_saved(rows, course, task, source)
        platform_id = course.id + source.id_infix + task.platform_id
        if tied:
            ambiguous.append({"id": platform_id, "url": stable_url(task.url),
                              "reason": f"multiple saved tasks share this {source.label} identity"})
            continue
        if row is None:
            # Kept out of the summary. Operator can reconcile by actual source, not guess from the slug.
            unmatched.append({"id": platform_id, "url": stable_url(task.url)})
            continue
        task_id, version = row["id"], row["version"]
        if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}", task_id):
            raise ReadError("invalid saved task id")
        diff = {}
        if task.due_known:
            due = row.get("due_at")
            if _normalize_instant(due) != _normalize_instant(task.due_at):
                diff["due_at"] = {"before": due, "after": task.due_at}
        old_sub = row.get("submission_status") or "unknown"
        if old_sub not in ("submitted", "not_submitted", "unknown"):
            raise ReadError("invalid saved submission status")
        verified = row.get("submission_verified") is True
        if task.submission_status in ("submitted", "not_submitted") and (old_sub != task.submission_status or not verified):
            # A submission once verified elsewhere is not erased by an empty LMS status.
            if not (old_sub == "submitted" and verified and task.submission_status == "not_submitted"):
                diff["submission_status"] = {"before": old_sub, "after": task.submission_status}
        if diff:
            changes.append({"id": task_id, "platform_id": platform_id, "version": version,
                            "url": stable_url(task.url), "fields": diff})
        elif task.due_known and task.submission_status != "unknown" and verified and old_sub == task.submission_status:
            unchanged.append(task_id)
    return changes, unchanged, unmatched, ambiguous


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


def collect(config: Config, selected: tuple[str, ...], brightspace: Brightspace, courses: Courses,
            page_reader=None, *, gradescope: Gradescope | None = None, read_at: str | None = None) -> dict:
    if not selected or len(set(selected)) != len(selected) or set(selected) - set(AREAS):
        raise ValueError("invalid selected areas")
    when = read_at or datetime.now(timezone.utc).isoformat()
    result = {"schema_version": 1, "read_at": when, "dry_run": courses.dry_run,
              "source_url": brightspace.base_url, "areas": {}}
    readers = AreaReader(brightspace, page_reader)
    for area in selected:
        area_report = {"status": "checked", "count": 0, "courses": {}}
        result["areas"][area] = area_report
        for course in config.courses:
            failures = []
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
            summary = {"status": "checked", "source": reading.source,
                       "count": reading.count if reading.count is not None else len(reading.records),
                       "fallback_http": reading.fallback_http, "http_status": None, "reason": None,
                       "changes": [], "skips": list(reading.skips), "task_changes": [], "checked_ids": [],
                       "unmatched_tasks": [], "ambiguous_tasks": []}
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
                        summary["changes"].append({"id": item.id, "action": action})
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
            if reading.tasks:
                try:
                    rows = courses.inventory(course, "task")
                    source = (gradescope_source(course) if area == "gradescope"
                              else brightspace_source(course, brightspace.base_url))
                    diffs, checked, unmatched, ambiguous = _task_diffs(rows, course, reading.tasks, source)
                    summary.update(task_changes=diffs, checked_ids=checked, unmatched_tasks=unmatched,
                                   ambiguous_tasks=ambiguous)
                except ReadError as error:
                    failures.append(error)
            if failures:
                hard_errors = [error for error in failures if not isinstance(error, NeedsUI)]
                status = "failed" if hard_errors else "needs_ui"
                summary.update(status=status,
                               http_status=next((e.http_status for e in hard_errors or failures if e.http_status), None),
                               reason="; ".join(dict.fromkeys(str(e) for e in failures)))
                if status == "failed" or area_report["status"] == "checked":
                    area_report["status"] = status
            area_report["count"] += summary["count"]
    needed = getattr(page_reader.capture, "needed", []) if page_reader is not None else []
    slugs = {str(course.org_unit_id): course.slug for course in config.courses}
    result["pages_needed"] = [
        {"area": page["area"], "course": slugs[approved_capture_course(brightspace.base_url, page["area"], page["url"])],
         "url": page["url"]} for page in needed]
    result["ok"] = all(value["status"] == "checked" for value in result["areas"].values())
    return result


def _area_status(courses: dict) -> str:
    statuses = {row["status"] for row in courses.values()}
    return "failed" if "failed" in statuses else "needs_ui" if "needs_ui" in statuses else "checked"


def merge_reports(previous: dict, current: dict) -> dict:
    """Fold a narrower rerun into the earlier report of the same day.

    Each area and course the rerun read replaces the earlier entry; area statuses, counts and `ok`
    are recomputed; `pages_needed` keeps earlier entries the rerun did not read plus the rerun's own.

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
        target["status"] = _area_status(target["courses"])
        target["count"] = sum(row["count"] for row in target["courses"].values())
    merged["pages_needed"] = ([page for page in previous.get("pages_needed", []) if (page["area"], page["course"]) not in reread]
                              + current["pages_needed"])
    merged["merged"] = [*previous.get("merged", []), {"read_at": current["read_at"], "areas": list(current["areas"]),
                        "courses": sorted({course for group in current["areas"].values() for course in group["courses"]})}]
    merged["ok"] = all(group["status"] == "checked" for group in merged["areas"].values())
    return merged


def human_summary(report: dict) -> str:
    lines = ["Courses collector " + ("DRY RUN (no writes)" if report["dry_run"] else "report")]
    for area, group in report["areas"].items():
        details = []
        for course, row in group["courses"].items():
            if row["status"] != "checked":
                status = f"HTTP {row['http_status']}; " if row["http_status"] else ""
                details.append(f"{course}: {row['status']}: {status}{row['reason']}")
            elif row["fallback_http"]:
                details.append(f"{course}: {row['source']} fallback after HTTP {row['fallback_http']}")
            elif row["source"] == "api+page":
                details.append(f"{course}: rendered confirmation for group submissions")
            download_stats = row.get("file_downloads")
            if download_stats and download_stats["http_errors"]:
                details.append(f"{course}: {download_stats['http_errors']}/{download_stats['eligible']} file downloads returned HTTP errors")
        lines.append(f"{area}: {group['status']} ({group['count']} records)" + ("; " + " | ".join(details) if details else ""))
        for course, row in group["courses"].items():
            for item in row["changes"]:
                lines.append(f"  {course} {item['action']} {item['id']}")
            for item in row["skips"]:
                reason = "no_id (see report)" if item["reason"].startswith("no_id:") else item["reason"]
                lines.append(f"  {course} skipped {item['id']}: {reason}")
            for task in row["task_changes"]:
                fields = ", ".join(f"{key} {v['before']!s} -> {v['after']!s}" for key, v in task["fields"].items())
                lines.append(f"  {course} observe {task['id']} v{task['version']}: {fields}")
            for task in row["ambiguous_tasks"]:
                lines.append(f"  {course} ambiguous {task['id']}: {task['reason']}")
            if row["unmatched_tasks"]:
                lines.append(f"  {course} {len(row['unmatched_tasks'])} unmatched assignment IDs (see report)")
    if report["pages_needed"]:
        pages = ", ".join(f"{page['area']}/{page['course']}" for page in report["pages_needed"])
        lines.append(f"pages to capture with courses_capture_pages: {pages}")
    return "\n".join(lines)
