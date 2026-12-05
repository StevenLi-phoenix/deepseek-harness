"""Values shared by the collector's transport, readers and report pipeline."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


class ReadError(Exception):
    """A source read or storage operation that did not yield usable evidence."""

    def __init__(self, reason: str, http_status: int | None = None):
        super().__init__(reason)
        self.http_status = http_status


class NeedsUI(ReadError):
    """A verified learner-API permission gap requiring rendered evidence."""


@dataclass(frozen=True)
class Course:
    slug: str
    id: str
    org_unit_id: int
    # When a different platform owns submissions, the Brightspace status is not evidence.
    assignment_submissions: bool = True
    # None means the private configuration declares no Gradescope course.
    gradescope_course_id: int | None = None
    # Slack and Discord channels where the course posts, for the agent's own reading: each `platform`, `name`, `url`.
    channels: tuple[dict[str, str], ...] = ()


@dataclass(frozen=True)
class Material:
    id: str
    title: str
    url: str
    kind: str
    text: str | None = None
    file: bytes | None = None
    filename: str | None = None
    download_path: str | None = None
    expected_size: int | None = None
    metadata: dict[str, Any] = field(default_factory=dict)
    skip_reason: str | None = None
    # The body as plain text for the agent (hidden elements dropped); never stored in the courses service.
    plain: str | None = None


@dataclass(frozen=True)
class Attachment:
    """A file an assignment hands out, as the platform lists it."""
    name: str
    size: int | None
    url: str | None = None


@dataclass(frozen=True)
class TaskEvidence:
    """One platform item that is work for the owner: an assignment folder, a quiz, or a Gradescope assignment.

    `fields` names what this platform shows for the item and the comparison covers; `unread` names a field the
    platform shows but this read could not obtain, with the reason, so the item is not fully compared.
    """
    platform_id: str
    title: str
    url: str
    due_at: str | None
    submission_status: str = 'unknown'
    due_known: bool = True
    kind: str = 'assignment'
    opens_at: str | None = None
    closes_at: str | None = None
    requirements: str | None = None
    attachments: tuple[Attachment, ...] | None = None
    hidden: bool | None = None
    group: bool = False
    fields: tuple[str, ...] = ('title', 'due_at', 'submission_status')
    unread: tuple[tuple[str, str], ...] = ()
    # The platform's raw form of each field the parser did not recognise, kept in the snapshot only.
    raw: tuple[tuple[str, Any], ...] = ()


@dataclass
class Reading:
    records: list[Material] = field(default_factory=list)
    source: str = 'api'
    fallback_http: int | None = None
    count: int | None = None
    tasks: list[TaskEvidence] = field(default_factory=list)
    failure: ReadError | None = None
    skips: list[dict[str, str]] = field(default_factory=list)
    # False when the item list may omit items (a rendered list hides hidden folders), so a saved
    # record without a platform item is not reported as vanished.
    listing_complete: bool = True
    # Platform items the read listed but could not compare at all, with the reason.
    uncompared: list[dict[str, str]] = field(default_factory=list)
