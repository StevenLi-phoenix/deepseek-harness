"""Read a learner's Gradescope course dashboard over HTTPS with the session cookie; no browser."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from html.parser import HTMLParser
import re
from urllib.parse import urlsplit
from urllib.request import Request

from .model import Course, ReadError, Reading, TaskEvidence
from .transport import Fetch, check_header, fetch_https

GRADESCOPE_ORIGIN = "https://www.gradescope.com"
MAX_PAGE = 8 * 1024 * 1024
_TABLE_ID = "assignments-student-table"
_ID = re.compile(r"[1-9][0-9]{0,19}\Z")
_SCORE = re.compile(r"[0-9]+(?:\.[0-9]+)?\s*/\s*[0-9]+(?:\.[0-9]+)?(?:\s|\Z)")
_MAX_NO_ID = 20


@dataclass
class _Cell:
    header: bool
    text: list[str] = field(default_factory=list)
    hrefs: list[str] = field(default_factory=list)
    button_ids: list[str] = field(default_factory=list)
    due_times: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class DashboardRow:
    title: str
    assignment_id: str | None
    submission_href: bool
    status_text: str
    due_times: tuple[str, ...]


class _Dashboard(HTMLParser):
    """Collect rows of the learner assignments table; page text is data, never followed."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables = 0
        self.instructor = False
        self.password = False
        self.rows: list[list[_Cell]] = []
        self._table_depth = 0
        self._in_body = False
        self._row: list[_Cell] | None = None
        self._cell: _Cell | None = None

    def handle_starttag(self, tag, attrs):
        values = {name: value or "" for name, value in attrs}
        classes = values.get("class", "").split()
        if tag == "input" and values.get("type", "").lower() == "password":
            self.password = True
        if values.get("data-react-class") == "AssignmentsTable":
            self.instructor = True
        if tag == "table":
            if self._table_depth:
                self._table_depth += 1
            elif values.get("id") == _TABLE_ID:
                self.tables += 1
                self._table_depth = 1
            return
        if not self._table_depth:
            return
        if tag == "tbody" and self._table_depth == 1:
            self._in_body = True
        elif tag == "tr" and self._in_body and self._table_depth == 1:
            self._row = []
        elif tag in ("th", "td") and self._row is not None and self._table_depth == 1:
            self._cell = _Cell(tag == "th")
            self._row.append(self._cell)
        elif self._cell is not None:
            if tag == "a" and values.get("href"):
                self._cell.hrefs.append(values["href"])
            elif tag == "button" and "js-submitAssignment" in classes and values.get("data-assignment-id"):
                self._cell.button_ids.append(values["data-assignment-id"])
            elif tag == "time" and "submissionTimeChart--dueDate" in classes:
                self._cell.due_times.append(values.get("datetime", ""))

    def handle_endtag(self, tag):
        if not self._table_depth:
            return
        if tag == "table":
            self._table_depth -= 1
            if not self._table_depth:
                self._close_row()
                self._in_body = False
        elif tag in ("th", "td") and self._table_depth == 1:
            self._cell = None
        elif tag == "tr" and self._table_depth == 1:
            self._close_row()
        elif tag == "tbody" and self._table_depth == 1:
            self._close_row()
            self._in_body = False

    def handle_data(self, data):
        if self._cell is not None:
            self._cell.text.append(data)

    def _close_row(self):
        if self._row:
            self.rows.append(self._row)
        self._row = None
        self._cell = None


def _text(parts: list[str]) -> str:
    return " ".join(" ".join(parts).split())


def _assignment_id(cell: _Cell, gradescope_course_id: int) -> tuple[str | None, bool]:
    prefix = f"/courses/{gradescope_course_id}/assignments/"
    for href in cell.hrefs:
        try:
            parts = urlsplit(href)
        except ValueError:
            continue
        if parts.netloc and f"{parts.scheme}://{parts.netloc}" != GRADESCOPE_ORIGIN:
            continue
        if not parts.path.startswith(prefix):
            continue
        rest = parts.path[len(prefix):].split("/")
        if rest and _ID.fullmatch(rest[0]):
            submitted = len(rest) >= 3 and rest[1] == "submissions" and bool(_ID.fullmatch(rest[2]))
            return rest[0], submitted
    for value in cell.button_ids:
        if _ID.fullmatch(value):
            return value, False
    return None, False


def parse_dashboard(html: str, gradescope_course_id: int) -> list[DashboardRow]:
    """Parse the learner assignments table of one Gradescope course page.

    @param html: Course page body; treated as untrusted data.
    @param gradescope_course_id: Gradescope course whose assignment links count as identity.
    @returns: One row per table body row with a header cell, in page order.
    @raises ReadError: The page is a sign-in form, an instructor view, or lacks exactly one learner table.
    """
    parser = _Dashboard()
    parser.feed(html)
    parser.close()
    if parser.password:
        raise ReadError("Gradescope session requires sign-in")
    if parser.tables != 1:
        reason = "instructor view, not a learner dashboard" if parser.instructor else "learner assignments table not found"
        raise ReadError(f"Gradescope page: {reason}")
    rows = []
    for cells in parser.rows:
        heads = [cell for cell in cells if cell.header]
        if not heads:
            continue
        head = heads[0]
        data = [cell for cell in cells if not cell.header]
        assignment_id, submission_href = _assignment_id(head, gradescope_course_id)
        rows.append(DashboardRow(
            title=_text(head.text), assignment_id=assignment_id, submission_href=submission_href,
            status_text=_text(data[0].text) if data else "",
            due_times=tuple(time for cell in data for time in cell.due_times)))
    return rows


def _instant(value: str) -> str:
    for parse in (lambda v: datetime.strptime(v, "%Y-%m-%d %H:%M:%S %z"), datetime.fromisoformat):
        try:
            parsed = parse(value.strip())
        except ValueError:
            continue
        if parsed.tzinfo is not None:
            return parsed.isoformat()
    raise ReadError("invalid Gradescope due date")


def _status(row: DashboardRow) -> str:
    if row.submission_href or row.status_text.startswith("Submitted") or _SCORE.match(row.status_text):
        return "submitted"
    if row.status_text.startswith("No Submission"):
        return "not_submitted"
    return "unknown"


def assignment_url(gradescope_course_id: int, assignment_id: str) -> str:
    """Build the learner URL of one Gradescope assignment.

    @param gradescope_course_id: Gradescope course ID.
    @param assignment_id: Gradescope assignment ID.
    @returns: The fixed-origin assignment URL.
    """
    return f"{GRADESCOPE_ORIGIN}/courses/{gradescope_course_id}/assignments/{assignment_id}"


def dashboard_reading(rows: list[DashboardRow], gradescope_course_id: int) -> Reading:
    """Convert parsed rows to task evidence.

    @param rows: Output of `parse_dashboard`.
    @param gradescope_course_id: Gradescope course the rows came from.
    @returns: Tasks for identified rows; `no_id:<title>` skips for rows without an assignment ID.
    @raises ReadError: No row is identified, or a due date is malformed.
    """
    tasks, skips, omitted = [], [], 0
    for index, row in enumerate(rows, 1):
        if row.assignment_id is None:
            if len(skips) < _MAX_NO_ID:
                skips.append({"id": f"gradescope-row-{index}", "reason": f"no_id:{row.title[:120]}"})
            else:
                omitted += 1
            continue
        due = _instant(row.due_times[0]) if row.due_times else None
        status = _status(row)
        unread = []
        # A row without a due time is an item with no deadline on Gradescope (an exam graded there, a scan the
        # staff uploaded): its due date is not a platform field, so it is neither compared nor reported unread.
        fields = ('title', 'due_at', 'submission_status') if row.due_times else ('title', 'submission_status')
        if status == 'unknown':
            unread.append(('submission_status', 'the dashboard status cell is not a known submission state'))
        tasks.append(TaskEvidence(row.assignment_id, row.title, assignment_url(gradescope_course_id, row.assignment_id),
                                  due, status, due_known=bool(row.due_times), kind='gradescope',
                                  fields=fields, unread=tuple(unread)))
    if omitted:
        skips.append({"id": "gradescope-rows-omitted", "reason": f"no_id: {omitted} more rows omitted"})
    if not tasks:
        raise ReadError("no verified Gradescope assignment rows")
    return Reading(tasks=tasks, source="page", count=len(tasks), skips=skips)


class Gradescope:
    """Learner Gradescope reads; the cookie is sent only to the fixed Gradescope origin."""

    def __init__(self, cookie: str, fetch: Fetch = fetch_https):
        check_header(cookie)
        self._cookie = cookie
        self._fetch = fetch

    def course_page(self, gradescope_course_id: int) -> str:
        """Fetch one course dashboard without following redirects.

        @param gradescope_course_id: Gradescope course ID from the private configuration.
        @returns: The decoded course dashboard HTML.
        @raises ReadError: Sign-in redirect, non-200 status, or a non-HTML body.
        """
        url = f"{GRADESCOPE_ORIGIN}/courses/{gradescope_course_id}"
        reply = self._fetch(Request(url, headers={"Cookie": self._cookie, "Accept": "text/html"}), MAX_PAGE)
        if 300 <= reply.status < 400 or reply.status == 401:
            raise ReadError("Gradescope session requires sign-in", reply.status)
        if reply.status != 200:
            raise ReadError(f"Gradescope course page: HTTP {reply.status}", reply.status)
        if reply.content_type != "text/html":
            raise ReadError("Gradescope course page was not HTML", reply.status)
        try:
            return reply.body.decode("utf-8")
        except UnicodeDecodeError:
            raise ReadError("Gradescope course page was not UTF-8", reply.status) from None


def read_gradescope(client: Gradescope | None, course: Course) -> Reading:
    """Read one course's Gradescope dashboard.

    @param client: Authenticated reader, or None when the runtime supplied no Gradescope cookie.
    @param course: Configured course.
    @returns: A checked empty reading sourced from `config` when the course declares no Gradescope
        course; otherwise the dashboard reading.
    @raises ReadError: Missing cookie for a Gradescope course, or a failed read.
    """
    if course.gradescope_course_id is None:
        return Reading(source="config", count=0)
    if client is None:
        raise ReadError("runtime GS_COOKIE is required for a configured Gradescope course")
    rows = parse_dashboard(client.course_page(course.gradescope_course_id), course.gradescope_course_id)
    return dashboard_reading(rows, course.gradescope_course_id)
