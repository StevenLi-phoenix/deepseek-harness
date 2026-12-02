"""Rendered list captures written by DSH's browser tool `courses_capture_pages`; parsed here, never fetched."""
from __future__ import annotations

from datetime import datetime, timedelta
import json
from pathlib import Path

from .model import NeedsUI, ReadError
from .pages import PageCapture, PageLink, PageRow, approved_capture_course, exact_landing

SCHEMA_VERSION = 1
MAX_CAPTURE_BYTES = 16 * 1024 * 1024
# A capture from a clock slightly ahead of this host still counts as fresh.
_CLOCK_SKEW = timedelta(minutes=5)


class CaptureMissing(NeedsUI):
    """No capture of this rendered list exists yet; the report lists the page in `pages_needed`."""


def make_capture(raw: dict, url: str, status: int) -> PageCapture:
    """Bound and convert the capture script's object into a `PageCapture`.

    @param raw: The object the capture script returned in the page.
    @param url: The requested landing URL, used when the object omits its own.
    @param status: HTTP status of the landing document.
    @returns: The structured capture.
    @raises ReadError: The object exceeds the capture bounds or lacks required fields.
    """
    try:
        raw_rows, raw_notices = raw.get('rows', []), raw.get('notices', [])
        if len(raw_rows) > 1000 or len(raw_notices) > 5000:
            raise ReadError('rendered list exceeded capture bounds')
        rows = []
        for row in raw_rows:
            if len(row['text']) > 65_536 or len(row['cells']) > 64 or len(row['links']) > 128:
                raise ReadError('rendered list row exceeded capture bounds')
            rows.append(PageRow(row['text'], tuple(row['cells']),
                                tuple(PageLink(link['text'], link['href']) for link in row['links']),
                                row['header'], row.get('grade_object_id', ''), row.get('dom_id', '')))
        return PageCapture(
            url=raw.get('url', url), status=status, main=raw['main'], rows=tuple(rows),
            notices=tuple(sorted(set(raw_notices))), busy=raw.get('busy', False),
            paginated=raw.get('paginated', False), auth_required=raw['auth_required'],
            content_index=raw.get('content_index', False),
        )
    except (AttributeError, KeyError, TypeError):
        raise ReadError('rendered capture has missing or malformed fields') from None


class FileCapture:
    """Serve captures from the directory DSH's browser tool writes, one `<area>-<ou>.json` per list page."""

    def __init__(self, origin: str, directory: Path, *, read_at: datetime, max_age: timedelta):
        self.origin = origin
        self.directory = directory
        self.read_at = read_at
        self.max_age = max_age
        self.needed: list[dict[str, str]] = []

    def __call__(self, url: str, area: str) -> PageCapture:
        ou = approved_capture_course(self.origin, area, url)
        path = self.directory / f'{area}-{ou}.json'
        try:
            with path.open('rb') as handle:
                data = handle.read(MAX_CAPTURE_BYTES + 1)
        except FileNotFoundError:
            raise self._missing(area, url, 'rendered page not captured yet') from None
        except OSError:
            raise ReadError('rendered capture file is unreadable') from None
        if len(data) > MAX_CAPTURE_BYTES:
            raise ReadError('rendered capture file exceeds its byte limit')
        try:
            envelope = json.loads(data)
        except (UnicodeDecodeError, ValueError):
            raise ReadError('rendered capture file is not JSON') from None
        if (not isinstance(envelope, dict) or envelope.get('schema_version') != SCHEMA_VERSION
                or envelope.get('area') != area or envelope.get('url') != url
                or not isinstance(envelope.get('final_url'), str) or not isinstance(envelope.get('capture'), dict)):
            raise ReadError('rendered capture file does not match the requested page')
        if not exact_landing(envelope['final_url'], url):
            raise ReadError('rendered page did not stay on the requested course list')
        try:
            captured_at = datetime.fromisoformat(str(envelope.get('captured_at')).replace('Z', '+00:00'))
        except ValueError:
            raise ReadError('rendered capture has an invalid capture time') from None
        if captured_at.tzinfo is None or captured_at > self.read_at + _CLOCK_SKEW:
            raise ReadError('rendered capture has an invalid capture time')
        if captured_at < self.read_at - self.max_age:
            raise self._missing(area, url, 'rendered capture is older than the allowed age')
        status = envelope.get('status')
        if type(status) is not int:
            raise ReadError('rendered capture has no HTTP status')
        return make_capture(envelope['capture'], url, status)

    def _missing(self, area: str, url: str, reason: str) -> CaptureMissing:
        if {'area': area, 'url': url} not in self.needed:
            self.needed.append({'area': area, 'url': url})
        return CaptureMissing(reason)
