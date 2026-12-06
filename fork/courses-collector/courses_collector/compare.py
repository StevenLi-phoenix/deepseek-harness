"""Compare every platform item of a course with its saved task, field by field, and with its previous platform state.

Every item ends with exactly one outcome; nothing is dropped:

- `unchanged`: matched a record and every field the platform shows equals it.
- `changed`: matched a record and at least one field differs from the record or from the previous platform state.
- `link`: no record carries this item's identity or link, but exactly one record of the course has the same
  title; the comparison is made against it and `write` names the identity fields to save.
- `create`: no record matches; `evidence` holds everything the platform shows.
- `ambiguous`: several records fit; `candidates` lists them.
- `not_compared`: matched, no difference found, but a field the platform shows could not be read (`not_compared`
  names it and why).

A record that names a platform item the complete listing no longer has is reported under `vanished`.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Callable
from urllib.parse import parse_qs, urlsplit

from .gradescope import GRADESCOPE_ORIGIN
from .model import Attachment, Course, ReadError, TaskEvidence
from .snapshots import Snapshots
from .store import stable_url
from .text import excerpt, normalize_text, normalize_title, same_title

# The courses service keeps requirements up to this many characters.
REQUIREMENTS_LIMIT = 16_000
_PLATFORM_ID = re.compile(r'[1-9][0-9]{0,19}\Z')
_DATE_FIELDS = ('due_at', 'opens_at', 'closes_at')


@dataclass(frozen=True)
class TaskSource:
    """Identity rules for one kind of platform item."""

    label: str
    kind: str
    platform: str
    platforms: tuple[str, ...]
    course_keys: tuple[str, ...]
    key_infix: str
    # The platform_identity.task_id of an item, and whether a saved task_id belongs to this kind.
    identity_id: Callable[[str], str]
    owns_identity: Callable[[str], bool]
    # The platform ID a saved source link names in this course, or None.
    link_task_id: Callable[[str], 'str | None']


def _query_link(origin: str, course: Course, paths: tuple[str, ...], key: str) -> Callable[[str], 'str | None']:
    def link_task_id(url: str):
        try:
            parts = urlsplit(url)
            query = parse_qs(parts.query, max_num_fields=64)
        except ValueError:
            return None
        if (f'{parts.scheme}://{parts.netloc}' == origin and parts.path in paths
                and query.get('ou') == [str(course.org_unit_id)] and len(query.get(key, ())) == 1):
            return query[key][0]
        return None
    return link_task_id


def brightspace_source(course: Course, origin: str) -> TaskSource:
    """Brightspace assignment folders: identity task_id is the folder ID; links are folder pages.

    @param course: Configured course.
    @param origin: Brightspace origin.
    @returns: Matching rules for assignment folders.
    """
    return TaskSource('Brightspace', 'assignment', 'brightspace', ('brightspace', 'd2l'),
                      (str(course.org_unit_id), course.id), '-assignment-', lambda pid: pid,
                      lambda task_id: bool(_PLATFORM_ID.fullmatch(task_id)),
                      _query_link(origin, course, ('/d2l/lms/dropbox/user/folder_submit_files.d2l',
                                                   '/d2l/lms/dropbox/user/folder_user_view_feedback.d2l'), 'db'))


def quiz_source(course: Course, origin: str) -> TaskSource:
    """Brightspace quizzes: identity task_id is `quiz-<quiz ID>`; links are quiz summary pages.

    @param course: Configured course.
    @param origin: Brightspace origin.
    @returns: Matching rules for quizzes.
    """
    return TaskSource('Brightspace quiz', 'quiz', 'brightspace', ('brightspace', 'd2l'),
                      (str(course.org_unit_id), course.id), '-quiz-', lambda pid: f'quiz-{pid}',
                      lambda task_id: task_id.startswith('quiz-'),
                      _query_link(origin, course, ('/d2l/lms/quizzing/user/quiz_summary.d2l',
                                                   '/d2l/lms/quizzing/user/attempt/quiz_start_frame_auto.d2l'), 'qi'))


def gradescope_source(course: Course) -> TaskSource:
    """Gradescope assignments: identity task_id is the assignment ID; links are assignment pages.

    @param course: Configured course with a Gradescope course ID.
    @returns: Matching rules for Gradescope assignments.
    """
    prefix = f'/courses/{course.gradescope_course_id}/assignments/'

    def link_task_id(url: str):
        try:
            parts = urlsplit(url)
        except ValueError:
            return None
        if f'{parts.scheme}://{parts.netloc}' != GRADESCOPE_ORIGIN or not parts.path.startswith(prefix):
            return None
        return parts.path[len(prefix):].split('/')[0] or None
    return TaskSource('Gradescope', 'gradescope', 'gradescope', ('gradescope',),
                      (str(course.gradescope_course_id), course.id), '-gradescope-', lambda pid: pid,
                      lambda task_id: bool(_PLATFORM_ID.fullmatch(task_id)), link_task_id)


def _instant(value: Any) -> datetime | None:
    if value is None:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace('Z', '+00:00'))
        if parsed.tzinfo is not None:
            return parsed
    except ValueError:
        pass
    raise ReadError('invalid saved or observed date')


def _attachments(values: tuple[Attachment, ...] | None) -> list[dict[str, Any]]:
    return [{'name': item.name, 'size': item.size, **({'url': item.url} if item.url else {})} for item in values or ()]


def snapshot(item: TaskEvidence, key: str, observed_at: str) -> dict[str, Any]:
    """The platform state of one item as the snapshot store keeps it.

    @param item: Platform evidence.
    @param key: Item key.
    @param observed_at: Read time.
    @returns: Every field this read obtained; unread fields are left out.
    """
    unread = dict(item.unread)
    value: dict[str, Any] = {'key': key, 'kind': item.kind, 'platform_id': item.platform_id, 'title': item.title,
                             'url': item.url, 'observed_at': observed_at}
    for name in item.fields:
        if name in unread or name == 'title':
            continue
        if name == 'attachments':
            value[name] = _attachments(item.attachments)
        else:
            value[name] = getattr(item, name)
    if item.group:
        value['group'] = True
    if item.raw:
        value['unparsed'] = dict(item.raw)
    return value


def _evidence(item: TaskEvidence) -> dict[str, Any]:
    value: dict[str, Any] = {'title': item.title, 'url': item.url}
    unread = dict(item.unread)
    for name in item.fields:
        if name not in unread and name != 'title':
            value[name] = _attachments(item.attachments) if name == 'attachments' else getattr(item, name)
    value['group'] = item.group
    return value


def _date_change(before: Any, after: Any) -> dict[str, Any] | None:
    if _instant(before) == _instant(after):
        return None
    kind = 'added' if before is None else 'removed' if after is None else 'changed'
    return {'before': before, 'after': after, 'kind': kind}


def _text_change(before: str | None, after: str | None) -> dict[str, Any] | None:
    if normalize_text(before) == normalize_text(after):
        return None
    kind = 'added' if not normalize_text(before) else 'removed' if not normalize_text(after) else 'changed'
    change = {'before': before, 'after': after, 'kind': kind, 'excerpt': excerpt(before, after)}
    if after and len(after) > REQUIREMENTS_LIMIT:
        change['over_record_limit'] = REQUIREMENTS_LIMIT
    return change


def _record_diff(row: dict[str, Any], item: TaskEvidence, unread: dict[str, str],
                 record_materials: list[str] | None) -> dict[str, Any]:
    diff: dict[str, Any] = {}
    for name in item.fields:
        if name in unread:
            continue
        if name == 'title':
            if not same_title(row.get('title'), item.title):
                diff[name] = {'before': row.get('title'), 'after': item.title, 'kind': 'changed'}
        elif name in _DATE_FIELDS:
            change = _date_change(row.get(name), getattr(item, name))
            if change:
                diff[name] = change
        elif name == 'requirements':
            change = _text_change(row.get('requirements'), item.requirements)
            if change:
                diff[name] = change
        elif name == 'attachments':
            saved = {normalize_title(title) for title in record_materials or ()}
            added = [entry for entry in _attachments(item.attachments) if normalize_title(entry['name']) not in saved]
            if added:
                diff[name] = {'added': added, 'kind': 'added'}
        elif name == 'submission_status':
            old = row.get('submission_status') or 'unknown'
            if old not in ('submitted', 'not_submitted', 'unknown'):
                raise ReadError('invalid saved submission status')
            verified = row.get('submission_verified') is True
            new = item.submission_status
            # A submission once verified elsewhere is not erased by an empty LMS status.
            if (new in ('submitted', 'not_submitted') and (old != new or not verified)
                    and not (old == 'submitted' and verified and new == 'not_submitted')):
                diff[name] = {'before': old, 'after': new, 'kind': 'changed'}
    return diff


def _mark_backfills(fields: dict[str, Any], prior: dict[str, Any] | None, current: dict[str, Any]) -> dict[str, Any]:
    """Mark a difference the platform did not make as a backfill: a field the record never held, or a title or
    instructions the record words differently, while the platform shows what it showed on the previous run (or this
    is the item's first sight). A date or submission status that differs from the record is never a backfill.

    Instructions the platform shows none of, and did not remove, are no difference: the record's text came from
    elsewhere (a content page, an announcement), and clearing it would lose it. Only a platform that showed
    instructions on the previous run and shows none now reports them removed."""
    for name, change in fields.items():
        if name == 'attachments':
            before = {entry['name'] for entry in (prior or {}).get('attachments') or ()}
            same = prior is None or all(entry['name'] in before for entry in change['added'])
        elif change.get('kind') == 'added' or name == 'title':
            same = prior is None or (name in prior and prior[name] == current.get(name))
        elif name == 'requirements':
            same = prior is None or (name in prior and normalize_text(prior[name]) == normalize_text(current.get(name)))
        else:
            continue
        if same:
            change['backfill'] = True
    return {name: change for name, change in fields.items()
            if not (name == 'requirements' and change.get('kind') == 'removed' and change.get('backfill'))}


def _platform_diff(previous: dict[str, Any] | None, current: dict[str, Any]) -> dict[str, Any]:
    if previous is None:
        return {}
    diff: dict[str, Any] = {}
    for name in ('title', *_DATE_FIELDS, 'hidden', 'submission_status', 'requirements', 'attachments'):
        if name not in previous or name not in current:
            continue
        before, after = previous[name], current[name]
        if name in _DATE_FIELDS:
            change = _date_change(before, after)
        elif name == 'requirements':
            change = None if normalize_text(before) == normalize_text(after) else {
                'excerpt': excerpt(before, after), 'kind': 'changed'}
        elif name == 'attachments':
            old = {(entry['name'], entry.get('size')) for entry in before or ()}
            new = {(entry['name'], entry.get('size')) for entry in after or ()}
            change = None if old == new else {
                'added': [{'name': n, 'size': s} for n, s in sorted(new - old, key=str)],
                'removed': [{'name': n, 'size': s} for n, s in sorted(old - new, key=str)], 'kind': 'changed'}
        elif name == 'submission_status' and 'unknown' in (before, after):
            change = None
        else:
            change = None if before == after else {'before': before, 'after': after, 'kind': 'changed'}
        if change:
            diff[name] = change
    return diff


def _record_ref(row: dict[str, Any]) -> dict[str, Any]:
    return {'id': row['id'], 'version': row['version'], 'title': row.get('title'), 'due_at': row.get('due_at')}


class Matcher:
    """Match one source's items to a course's saved tasks; records claimed for an identity write are shared by
    every source of the course in one run, so two platforms never both write a record's single identity."""

    def __init__(self, rows: dict[str, dict[str, Any]], course: Course, identity_claims: set[str]):
        self.rows = rows
        self.course = course
        self.identity_claims = identity_claims

    def _same_platform(self, row: dict[str, Any], source: TaskSource) -> dict[str, Any] | None:
        identity = row.get('platform_identity')
        platform = identity.get('platform') if isinstance(identity, dict) else None
        return identity if isinstance(platform, str) and platform.casefold() in source.platforms else None

    def _links(self, row: dict[str, Any], source: TaskSource) -> set[str]:
        links = row.get('source_links') or []
        if not isinstance(links, list):
            raise ReadError('invalid saved source links')
        found = set()
        for link in links:
            if (isinstance(link, dict) and isinstance(link.get('url'), str)
                    and link.get('kind') in ('requirements', 'submission', 'evidence')):
                task_id = source.link_task_id(link['url'])
                if task_id:
                    found.add(task_id)
        return found

    def claims(self, source: TaskSource) -> tuple[dict[str, list[dict]], dict[str, list[dict]], list[dict]]:
        """Records by the platform ID their identity names, by the platform IDs their links name, and the
        records free for title matching (no identity on this platform, no link to an item of this kind)."""
        explicit: dict[str, list[dict]] = {}
        linked: dict[str, list[dict]] = {}
        free = []
        for row in self.rows.values():
            identity = self._same_platform(row, source)
            if identity is not None:
                task_id = identity.get('task_id')
                if (identity.get('course_id') in source.course_keys and isinstance(task_id, str)
                        and source.owns_identity(task_id)):
                    platform_id = task_id[len(source.identity_id('')):]
                    explicit.setdefault(platform_id, []).append(row)
                # A different explicit identity on the same platform is never overridden by a link or title.
                continue
            links = self._links(row, source)
            for platform_id in links:
                linked.setdefault(platform_id, []).append(row)
            if not links and row.get('course_id') == self.course.id:
                free.append(row)
        return explicit, linked, free


def compare_course(rows: dict[str, dict[str, Any]], course: Course, items: list[TaskEvidence], source: TaskSource,
                   snapshots: Snapshots, observed_at: str, *, listing_complete: bool, identity_claims: set[str],
                   record_materials: Callable[[dict[str, Any]], 'list[str] | None']) -> dict[str, Any]:
    """Compare a course's items of one source with its saved tasks and previous platform states.

    @param rows: The course's saved tasks by ID, as `Courses.inventory` projects them.
    @param course: Configured course.
    @param items: Every item the platform listed.
    @param source: Identity rules for these items.
    @param snapshots: Snapshot store; updated with every item's current state.
    @param observed_at: This run's read time.
    @param listing_complete: Whether `items` is the platform's whole list, so a missing item vanished.
    @param identity_claims: Record IDs another source of this course already proposed an identity write for.
    @param record_materials: Saved material titles of a task, or None when they cannot be read.
    @returns: `items`, `vanished`, `checked_ids`, `counts`, and `pending` changes for the agent.
    """
    seen = set()
    for item in items:
        if item.platform_id in seen or not _PLATFORM_ID.fullmatch(item.platform_id):
            raise ReadError(f'repeated or invalid {source.label} platform id')
        seen.add(item.platform_id)
    matcher = Matcher(rows, course, identity_claims)
    explicit, linked, free = matcher.claims(source)
    matched: dict[str, tuple[str, list[dict]]] = {}
    for item in items:
        candidates = explicit.get(item.platform_id) or linked.get(item.platform_id) or []
        how = 'identity' if explicit.get(item.platform_id) else 'link'
        if len(candidates) > 1:
            exact = [row for row in candidates if row.get('course_id') == course.id
                     and normalize_title(row.get('title')) == normalize_title(item.title)]
            candidates = exact if len(exact) == 1 else candidates
        if candidates:
            matched[item.platform_id] = (how, candidates)
    taken = {row['id'] for how, rows_ in matched.values() if len(rows_) == 1 for row in rows_}
    pool = [row for row in free if row['id'] not in taken]
    for item in items:
        if item.platform_id in matched:
            continue
        exact = [row for row in pool if normalize_title(row.get('title')) == normalize_title(item.title)]
        fits = exact or [row for row in pool if same_title(row.get('title'), item.title)]
        matched[item.platform_id] = ('title', fits)
    proposals: dict[str, int] = {}
    for how, rows_ in matched.values():
        if how == 'title' and len(rows_) == 1:
            proposals[rows_[0]['id']] = proposals.get(rows_[0]['id'], 0) + 1

    entries, checked_ids, pending = [], [], []
    for item in items:
        key = course.id + source.key_infix + item.platform_id
        url = stable_url(item.url)
        how, candidates = matched[item.platform_id]
        unread = dict(item.unread)
        current = snapshot(item, key, observed_at)
        prior = snapshots.current(key)
        previous = snapshots.record(key, current)
        platform_changes = _platform_diff(previous, current)
        identity = {'platform': source.platform, 'course_id': str(source.course_keys[0]),
                    'task_id': source.identity_id(item.platform_id)}
        entry: dict[str, Any] = {'key': key, 'kind': source.kind, 'platform_id': item.platform_id,
                                 'title': item.title, 'url': url, 'identity': identity}
        ambiguous = len(candidates) > 1 or (how == 'title' and candidates and proposals[candidates[0]['id']] > 1)
        if ambiguous:
            entry.update(outcome='ambiguous', matched_by=how, record=None,
                         candidates=[_record_ref(row) for row in candidates])
        elif not candidates:
            entry.update(outcome='create', matched_by=None, record=None)
        else:
            row = candidates[0]
            if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}', str(row.get('id'))):
                raise ReadError('invalid saved task id')
            materials = None
            if 'attachments' in item.fields and 'attachments' not in unread:
                materials = record_materials(row)
                if materials is None:
                    unread['attachments'] = 'the saved task\'s materials could not be read'
            fields = _mark_backfills(_record_diff(row, item, unread, materials), prior, current)
            entry.update(matched_by=how, record=_record_ref(row))
            if fields:
                entry['fields'] = fields
            write: dict[str, Any] = {}
            if how != 'identity':
                if matcher._same_platform(row, source) is None and not row.get('platform_identity') \
                        and row['id'] not in identity_claims:
                    write['platform_identity'] = identity
                    identity_claims.add(row['id'])
                # The record already names another platform's item: a link to this one goes beside it, and a
                # record found through its link to this item needs nothing more.
                elif how == 'title' and source.platform == 'gradescope':
                    if item.submission_status in ('submitted', 'not_submitted'):
                        write.update(submission_status=item.submission_status, submission_url=url)
                elif how == 'title':
                    write['source_url'] = url
            if write:
                entry['write'] = write
            if how == 'title':
                entry['outcome'] = 'link'
            elif platform_changes or any(not change.get('backfill') for change in fields.values()):
                entry['outcome'] = 'changed'
            elif fields:
                entry['outcome'] = 'backfill'
            elif unread:
                entry['outcome'] = 'not_compared'
            else:
                entry['outcome'] = 'unchanged'
                checked_ids.append(row['id'])
        if platform_changes:
            entry['platform_changes'] = platform_changes
        if unread:
            entry['not_compared'] = unread
        if entry['outcome'] != 'unchanged':
            entry['evidence'] = _evidence(item)
        entry['snapshot'] = snapshots.paths(key)
        if platform_changes:
            pending.append({'key': key, 'type': 'platform_item', 'kind': source.kind, 'course': course.slug,
                            'title': item.title, 'url': url, 'changed': sorted(platform_changes),
                            'record_id': entry['record']['id'] if entry.get('record') else None,
                            'snapshot': entry['snapshot']})
        entries.append(entry)

    vanished = []
    if listing_complete:
        for platform_id, rows_ in sorted({**linked, **explicit}.items()):
            if platform_id in seen:
                continue
            key = course.id + source.key_infix + platform_id
            for row in rows_:
                # An identity alone may name an item of another kind (a survey saved with a bare ID); it counts as
                # vanished only when this store saw that item listed before. A link names the item's own page.
                named_by_link = row in linked.get(platform_id, [])
                if row.get('course_id') != course.id or not (named_by_link or snapshots.current(key) is not None):
                    continue
                vanished.append({'key': key, 'kind': source.kind, 'platform_id': platform_id,
                                 'record': _record_ref(row), 'snapshot': snapshots.paths(key)})
    counts = item_counts(entries)
    counts['vanished'] = len(vanished)
    return {'items': entries, 'vanished': vanished, 'checked_ids': checked_ids, 'counts': counts,
            'pending': pending}


OUTCOMES = ('unchanged', 'changed', 'backfill', 'link', 'create', 'ambiguous', 'not_compared')
COUNT_KEYS = ('platform_items', 'compared', *OUTCOMES, 'incomplete', 'vanished', 'fields_changed', 'fields_backfilled')


def item_counts(entries: list[dict[str, Any]]) -> dict[str, int]:
    """Count items, each once by its outcome, and differing fields separately.

    `compared` counts the items matched to one record (unchanged, changed, backfill, link); `incomplete` counts the
    items not fully compared (ambiguous, or with a field in `not_compared`); `fields_changed` and `fields_backfilled`
    count differing fields, never items.

    @param entries: Item entries of `compare_course`.
    @returns: The counts under `COUNT_KEYS`, `vanished` zero.
    """
    counts = dict.fromkeys(COUNT_KEYS, 0)
    for entry in entries:
        counts['platform_items'] += 1
        counts[entry['outcome']] += 1
        counts['compared'] += entry['outcome'] in ('unchanged', 'changed', 'backfill', 'link')
        counts['incomplete'] += entry['outcome'] == 'ambiguous' or 'not_compared' in entry
        for change in entry.get('fields', {}).values():
            counts['fields_backfilled' if change.get('backfill') else 'fields_changed'] += 1
        counts['fields_changed'] += len(entry.get('platform_changes', {}))
    return counts
