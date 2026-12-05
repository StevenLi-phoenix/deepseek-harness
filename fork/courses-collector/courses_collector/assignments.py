"""Read Brightspace assignment folders through the D2L REST API, not the rendered page.

A read that returns nothing is not evidence that nothing changed. Rules this module enforces, so no caller
can turn silence into a fact:
  * every course's answer carries `status`: "ok", or "failed" with a reason;
  * a payload that is not the shape the API documents is `failed`, not an empty list;
  * a course whose folder list is empty is `failed`: a real course always has some;
  * a folder's `status` is "submitted"/"not_submitted" only when a submissions payload was actually
    parsed; otherwise it stays "unknown", and "unknown" never reads as "no change".
"""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo
from typing import Any, Callable

from .model import ReadError
from .text import rich_plain, safe_link

ET = ZoneInfo("America/New_York")

# A course whose folder list is empty is treated as a broken read, not a course
# without work: every course this account takes has at least one folder.
MIN_FOLDERS = 1

# Two kinds of folder are unreadable through the student API and must be confirmed on
# the rendered page instead: group folders (D2L only grants cross-group reads to a
# teacher) and folders whose availability window has closed (the API answers 403 once
# EndDate is past, which is exactly the state of everything the owner already handed
# in). Both end up `needs_ui`, never `not_submitted`.
#
# Group folders (GroupTypeId != 0) answer 403 to the student API: D2L only lets a
# teacher read a folder's submissions across groups. The web UI shows the learner's
# own group submission, so those folders are reported as `unknown` with needs_ui=True
# and the caller must confirm them on the rendered page (with a row-presence check)
# before any record is written.


def validate_folders(payload: Any) -> list[dict[str, Any]]:
    """The folder list must be a non-empty list of objects with an integer Id and a Name."""
    if not isinstance(payload, list):
        raise ReadError(f"expected a list, got {type(payload).__name__}")
    if len(payload) < MIN_FOLDERS:
        raise ReadError("empty list")
    folders: list[dict[str, Any]] = []
    for index, row in enumerate(payload):
        if not isinstance(row, dict):
            raise ReadError(f"[{index}] expected an object")
        if type(row.get("Id")) is not int or row["Id"] < 1:
            raise ReadError(f"[{index}] missing integer Id")
        if not isinstance(row.get("Name"), str) or not row["Name"].strip():
            raise ReadError(f"[{index}] missing Name")
        folders.append(row)
    return folders


def validate_submissions(payload: Any) -> list[dict[str, Any]]:
    """The submissions payload is a list of entities, each with an optional Submissions list."""
    if not isinstance(payload, list):
        raise ReadError(f"expected a list, got {type(payload).__name__}")
    submissions: list[dict[str, Any]] = []
    for index, entity in enumerate(payload):
        if not isinstance(entity, dict):
            raise ReadError(f"[{index}] expected an object")
        rows = entity.get("Submissions")
        if rows is None:
            continue
        if not isinstance(rows, list):
            raise ReadError(f"[{index}].Submissions expected a list")
        for row in rows:
            if not isinstance(row, dict):
                raise ReadError(f"[{index}] submission is not an object")
            submissions.append(row)
    return submissions


def iso(value: Any) -> str | None:
    """D2L UTC timestamp -> ISO string in New York time; anything else is null."""
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed.astimezone(ET).isoformat() if parsed.tzinfo is not None else None


def _attachments(folder: dict[str, Any], base: str) -> tuple[list[dict[str, Any]], str | None]:
    """Files (`Attachments`: `FileId`, `FileName`, `Size`) and links (`LinkAttachments`: `LinkId`, `LinkName`,
    `Href`) a folder hands out; an entry of another shape makes the whole list unread, never shorter."""
    files, links = folder.get("Attachments") or [], folder.get("LinkAttachments") or []
    if not isinstance(files, list) or not isinstance(links, list):
        return [], "unrecognised attachment list"
    result = []
    for item in files:
        if (not isinstance(item, dict) or type(item.get("FileId")) is not int
                or not isinstance(item.get("FileName"), str) or not item["FileName"].strip()
                or item.get("Size") is not None and type(item["Size"]) is not int):
            return [], "unrecognised attachment entry"
        result.append({"name": item["FileName"], "size": item.get("Size"), "url": f"{base}/attachments/{item['FileId']}"})
    for item in links:
        if (not isinstance(item, dict) or not isinstance(item.get("LinkName"), str) or not item["LinkName"].strip()
                or not isinstance(item.get("Href"), str) or not item["Href"].startswith(("https://", "http://"))):
            return [], "unrecognised link attachment entry"
        result.append({"name": item["LinkName"], "size": None, "url": safe_link(item["Href"])})
    return result, None


def read_course(
    ou: int, cookie: str, fetch: Callable[[str, str], Any], *, attachment_base: str,
    read_submissions: bool = True,
) -> dict[str, Any]:
    """Read one course's folders, hidden ones included, with their dates, instructions and attachments.

    @param ou: Brightspace org unit ID.
    @param cookie: Passed through to `fetch`.
    @param fetch: GET of an LE API path relative to the versioned base.
    @param attachment_base: Versioned LE API base for attachment URLs.
    @param read_submissions: False when another platform owns submission evidence.
    @returns: `status` "ok" with `folders`, or "failed" with `reason` and `http_status`.
    """
    try:
        folders = validate_folders(fetch(f"/{ou}/dropbox/folders/", cookie))
    except ReadError as error:
        return {"org_unit": ou, "status": "failed", "reason": f"folders: {error}", "http_status": error.http_status}

    rows: list[dict[str, Any]] = []
    failures: list[tuple[int, ReadError]] = []
    for folder in folders:
        # A field whose payload the parser does not recognise costs only that field: it is named in `unread`
        # and its raw form kept in `raw` for the snapshot, never defaulted and never failing the folder or course.
        unread: dict[str, str] = {}
        raw: dict[str, Any] = {}
        instructions = folder.get("CustomInstructions") or {}
        if (not isinstance(instructions, dict) or not isinstance(instructions.get("Text") or "", str)
                or not isinstance(instructions.get("Html") or "", str)):
            unread["requirements"] = "unrecognised instructions payload (raw form in the snapshot)"
            raw["requirements"] = folder.get("CustomInstructions")
            instructions = {}
        attachments, attachment_error = _attachments(folder, f"{attachment_base}/{ou}/dropbox/folders/{folder['Id']}")
        if attachment_error:
            unread["attachments"] = f"{attachment_error} (raw form in the snapshot)"
            raw["attachments"] = {"Attachments": folder.get("Attachments"), "LinkAttachments": folder.get("LinkAttachments")}
        availability = folder.get("Availability") or {}
        if not isinstance(availability, dict) or any(
                availability.get(key) is not None and iso(availability[key]) is None
                for key in ("StartDate", "EndDate")):
            unread["opens_at"] = unread["closes_at"] = "unrecognised availability dates (raw form in the snapshot)"
            raw["availability"] = folder.get("Availability")
            availability = {}
        # The HTML form, reduced to plain text, drops hidden elements that D2L's own Text form keeps.
        text = rich_plain(instructions, attachment_base) or ""
        row: dict[str, Any] = {
            "folder_id": folder["Id"],
            "name": folder["Name"],
            "due_at": iso(folder.get("DueDate")),
            "due_known": "DueDate" in folder and (folder["DueDate"] is None or iso(folder["DueDate"]) is not None),
            "opens_at": iso(availability.get("StartDate")),
            "closes_at": iso(availability.get("EndDate")),
            "hidden": bool(folder.get("IsHidden")),
            "group": bool(folder.get("GroupTypeId")),
            "status": "unknown",
            "submitted_at": None,
            "files": None,
            # The assignment's own material: what it asks for and what it hands out.
            "requirements": text,
            "unread": unread,
            "raw": raw,
            "attachments": attachments,
        }
        if not read_submissions or row["hidden"]:
            rows.append(row)
            continue
        if folder.get("GroupTypeId"):
            row["needs_ui"] = True
            # D2L lets only a teacher read a group folder's submissions; the learner's own row is on the rendered list.
            row["reason"] = "group folder: the submission status comes from the rendered assignment list"
            rows.append(row)
            continue
        try:
            submissions = validate_submissions(
                fetch(f"/{ou}/dropbox/folders/{folder['Id']}/submissions/", cookie)
            )
        except ReadError as error:
            if error.http_status == 403 or "http 403" in str(error).lower():
                row["needs_ui"] = True
                row["reason"] = "the submissions API answers HTTP 403 once a folder closes: the status comes from the rendered assignment list"
            else:
                failures.append((folder["Id"], error))
                unread["submission_status"] = f"submissions read failed: {error}"
            rows.append(row)
            continue
        row["status"] = "submitted" if submissions else "not_submitted"
        if submissions:
            dated = [item for item in submissions if iso(item.get("SubmissionDate"))]
            latest = (
                max(dated, key=lambda item: iso(item.get("SubmissionDate")) or "")
                if dated
                else submissions[-1]
            )
            row["submitted_at"] = iso(latest.get("SubmissionDate"))
            files = latest.get("Files")
            row["files"] = len(files) if isinstance(files, list) else None
        rows.append(row)

    result: dict[str, Any] = {
        "org_unit": ou,
        "folders": rows,
        "counts": {
            "folders": len(rows),
            "submitted": sum(1 for row in rows if row["status"] == "submitted"),
            "not_submitted": sum(1 for row in rows if row["status"] == "not_submitted"),
            "unknown": sum(1 for row in rows if row["status"] == "unknown"),
            "needs_ui": sum(1 for row in rows if row.get("needs_ui")),
        },
    }
    if failures:
        result["status"] = "failed"
        first_id, first_error = failures[0]
        result["reason"] = f"{len(failures)} of {len(rows)} folders unreadable (folder {first_id}): {first_error}"
        result["http_status"] = first_error.http_status
    else:
        result["status"] = "ok"
    return result
