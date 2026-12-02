"""Synthetic rendered captures and capture files; no browser or network required."""
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import tempfile
import unittest

from courses_collector.captures import MAX_CAPTURE_BYTES, CaptureMissing, FileCapture
from courses_collector.model import Course, NeedsUI, ReadError
from courses_collector.pages import FolderTitle, PageCapture, PageLink, PageRow, RenderedPageReader, landing_url

ORIGIN = 'https://learn.example.test'
COURSE = Course('demo', 'demo-course', 42)
AT = '2040-02-02T20:10:10Z'


def capture_for(area, rows=(), **fields):
    return PageCapture(landing_url(ORIGIN, area, COURSE.org_unit_id), rows=tuple(rows), **fields)


def reader_for(page):
    return RenderedPageReader(ORIGIN, lambda url, area: page)


class RenderedListTests(unittest.TestCase):
    def test_shell_wrong_status_url_and_loading_rejected(self):
        area = 'quizzes'
        page = capture_for(area)
        quiz = PageRow('Workshop', ('Workshop', '0 / 2'), (
            PageLink('Workshop', '/d2l/lms/quizzing/user/quiz_summary.d2l?ou=42&qi=501'),))
        for changed in (
            page, replace(page, status=403, rows=(quiz,)), replace(page, main=False, rows=(quiz,)),
            replace(page, auth_required=True, rows=(quiz,)), replace(page, busy=True, rows=(quiz,)),
            replace(page, paginated=True, rows=(quiz,)), replace(page, rows=(quiz,), url=page.url.replace('42', '43')),
            replace(page, rows=(quiz,), url=page.url + '#section'),
            replace(page, rows=(quiz,), url=page.url.replace('learn.example.test', 'other.example.test')),
        ):
            with self.subTest(changed=changed), self.assertRaises(ReadError):
                reader_for(changed)(area, COURSE, AT)

    def test_quiz_safe_link_identity_and_attempt_cell(self):
        page = capture_for('quizzes', [PageRow('Workshop\n0 / 2', ('Workshop', '0 / 2'), (
            PageLink('Workshop', '/d2l/lms/quizzing/user/quiz_summary.d2l?qi=501&ou=42&transient=example'),))])
        called = []

        def capture(url, area):
            called.append((url, area))
            return page

        reading = RenderedPageReader(ORIGIN, capture)('quizzes', COURSE, AT)
        self.assertEqual(called, [(page.url, 'quizzes')])
        self.assertEqual((reading.source, reading.count), ('page', 1))
        quiz = reading.records[0]
        self.assertEqual(quiz.id, 'demo-course-quiz-501')
        self.assertEqual(quiz.url, ORIGIN + '/d2l/lms/quizzing/user/quiz_summary.d2l?ou=42&qi=501')
        self.assertEqual(quiz.metadata['attempts_display'], '0 / 2')

    def test_unsafe_wrong_course_and_duplicate_query_quiz_links_not_evidence(self):
        for href in (
            '/d2l/lms/quizzing/user/quiz_start_frame_auto.d2l?qi=501&ou=42',
            '/d2l/lms/quizzing/user/quiz_summary.d2l?qi=501&ou=41',
            '/d2l/lms/quizzing/user/quiz_summary.d2l?qi=501&ou=42&ou=41',
            '//other.example.test/d2l/lms/quizzing/user/quiz_summary.d2l?qi=501&ou=42',
            '//learn.example.test:444/d2l/lms/quizzing/user/quiz_summary.d2l?qi=501&ou=42',
        ):
            page = capture_for('quizzes', [PageRow('Workshop', ('Workshop', '0 / 2'), (PageLink('Workshop', href),))])
            with self.subTest(href=href), self.assertRaises(ReadError):
                reader_for(page)('quizzes', COURSE, AT)

    def test_topic_rows_do_not_include_posts_or_external_links(self):
        page = capture_for('discussions', [PageRow('Forum topic\nParticipant message is not collected', (), (
            PageLink('Forum topic', '/d2l/le/42/discussions/topics/100/View?session=ephemeral'),))])
        topic, = reader_for(page)('discussions', COURSE, AT).records
        self.assertEqual((topic.id, topic.kind, topic.url, topic.text), (
            'demo-course-discussion-topic-100', 'discussion', ORIGIN + '/d2l/le/42/discussions/topics/100/View', None))

    def test_content_and_materials_attempt_fixed_index_and_fail_closed(self):
        for area in ('content', 'materials'):
            calls = []
            page = capture_for(area, content_index=True)
            reader = RenderedPageReader(ORIGIN, lambda url, purpose: (calls.append((url, purpose)), page)[1])
            with self.assertRaisesRegex(ReadError, 'cannot prove complete hierarchy or files'):
                reader(area, COURSE, AT)
            self.assertEqual(calls, [(ORIGIN + '/d2l/le/content/42/Home', area)])

    def test_grade_table_and_synthetic_stable_id(self):
        headers = PageRow('', ('Grade Item', 'Points', 'Grade'), header=True)
        stable = PageRow('Workshop: 7 / 10', ('Workshop', '7 / 10', '70%'), grade_object_id='19')
        no_id = PageRow('Essay: 8 / 10', ('Essay', '8 / 10', '80%'))
        page = capture_for('grades', [headers, stable, no_id])
        got = reader_for(page)('grades', COURSE, AT)
        self.assertEqual(got.records[0].id, 'demo-course-grade-19')
        self.assertEqual(got.records[0].metadata['points_display'], '7 / 10')
        self.assertTrue(got.records[1].id.startswith('demo-course-grade-page-'))
        page = replace(page, rows=(headers, stable, replace(no_id, cells=('Essay', '9 / 10', '90%'))))
        self.assertEqual(reader_for(page)('grades', COURSE, AT).records[1].id, got.records[1].id)

    def test_empty_requires_explicit_content_and_loaded_page(self):
        for area, exact in [('assignments', 'No assignments found.'), ('quizzes', 'There are no quizzes.'),
                            ('discussions', 'No discussions found.'), ('grades', 'No grade items found.')]:
            with self.subTest(area=area):
                page = capture_for(area, notices=(exact,))
                self.assertEqual(reader_for(page)(area, COURSE, AT).count, 0)
                with self.assertRaises(ReadError):
                    reader_for(replace(page, busy=True))(area, COURSE, AT)

    def test_partial_lists_and_ambiguous_grade_id_fail(self):
        header = PageRow('', ('Grade Item', 'Points'), header=True)
        grade = PageRow('', ('Workshop', '7 / 10'), grade_object_id='19')
        with self.assertRaises(ReadError):
            reader_for(capture_for('grades', [header, grade, grade]))('grades', COURSE, AT)
        quiz = PageRow('Workshop', ('Workshop', '0 / 2'), (
            PageLink('Workshop', '/d2l/lms/quizzing/user/quiz_summary.d2l?ou=42&qi=501'),))
        bad_quiz = PageRow('Unknown item', ('Unknown item', '0 / 1'))
        with self.assertRaises(ReadError):
            reader_for(capture_for('quizzes', [quiz, bad_quiz]))('quizzes', COURSE, AT)

    def test_assignment_status_uses_column_and_exact_unique_name_even_when_unlinked(self):
        header = PageRow('', ('Assignments', 'Completion Status', 'Evaluation Status'), header=True)
        linked = PageRow('', ('Lab', 'Not Submitted', '1 Submission'), (
            PageLink('Lab', '/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=42&db=15'),))
        closed = PageRow('', ('Lab final\nDue on Feb 2, 2040 8:00 PM', '1 Submission, 2 Files', ''))
        doubled = PageRow('', ('Repeated', '1 Submission', ''))
        group = PageRow('', ('Group 4: Essay\nDue on Feb 2, 2040 8:00 PM', '1 Submission', ''), (
            PageLink('Group 4: Essay', '/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=42&db=20'),))
        closed_group = PageRow('', ('Team A13: Team form\nDue on Feb 2, 2040 8:00 PM', '1 Submission', ''))
        spaced = PageRow('', ('Design  principles', 'Not Submitted', ''))
        rows = [header, linked, closed, doubled, doubled, group, closed_group, spaced]
        reader = reader_for(capture_for('assignments', rows))
        folders = {'15': FolderTitle('Lab'), '16': FolderTitle('Lab final'), '17': FolderTitle('Repeated'),
                   '18': FolderTitle('Missing'), '19': FolderTitle(None), '20': FolderTitle('Essay', True),
                   '21': FolderTitle('Team form', True), '22': FolderTitle('Design principles ')}
        self.assertEqual(reader.assignment_statuses(COURSE, folders), {
            '15': 'not_submitted', '16': 'submitted', '17': 'unknown', '18': 'unknown', '19': 'unknown',
            '20': 'submitted', '21': 'submitted', '22': 'not_submitted'})
        # A group prefix is never accepted for an individual folder, nor when another folder claims the row.
        individual = dict(folders, **{'21': FolderTitle('Team form')})
        self.assertEqual(reader.assignment_statuses(COURSE, individual)['21'], 'unknown')
        claimed = dict(folders, **{'23': FolderTitle('Team A13: Team form')})
        self.assertEqual(reader.assignment_statuses(COURSE, claimed)['21'], 'unknown')
        with self.assertRaises(ReadError):
            reader.assignment_task_rows(COURSE)
        with self.assertRaises(ReadError):
            reader.assignment_page(COURSE)
        single = reader_for(capture_for('assignments', [header, closed]))
        self.assertIn('Lab final\nDue on Feb 2, 2040 8:00 PM\n1 Submission, 2 Files', single.assignment_page(COURSE))
        externally_submitted = replace(COURSE, assignment_submissions=False)
        self.assertEqual(single.assignment_statuses(externally_submitted, {'16': FolderTitle('Lab final')}), {'16': 'unknown'})

    def test_assignment_list_only_uses_proven_ids_and_real_dates(self):
        header = PageRow('', ('Assignment', 'Submission Status'), header=True)
        data = PageRow('', ('Workshop\nDue on Feb 2, 2040 8:00 PM', '1 Submission'), (
            PageLink('Workshop', '/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=42&db=15'),))
        read = reader_for(capture_for('assignments', [header, data]))
        task, = read.assignment_task_rows(COURSE)
        self.assertEqual((task.platform_id, task.due_at, task.submission_status), ('15', '2040-02-02T20:00:00-05:00', 'submitted'))
        self.assertTrue(task.due_known)
        without_due = replace(data, cells=('Workshop', '1 Submission'))
        omitted_task, = reader_for(capture_for('assignments', [header, without_due])).assignment_task_rows(COURSE)
        self.assertIsNone(omitted_task.due_at)
        self.assertFalse(omitted_task.due_known)
        for unsafe in (replace(data, links=(PageLink('Workshop', data.links[0].href.replace('ou=42', 'ou=41')),)),
                       replace(data, cells=('Workshop\nDue on tomorrow', '1 Submission'))):
            with self.assertRaises(ReadError):
                reader_for(capture_for('assignments', [header, unsafe])).assignment_task_rows(COURSE)


class FileCaptureTests(unittest.TestCase):
    NOW = datetime(2040, 2, 2, 20, 0, tzinfo=timezone.utc)

    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.dir = Path(self.folder.name)
        self.url = landing_url(ORIGIN, 'assignments', 42)
        self.capture = FileCapture(ORIGIN, self.dir, read_at=self.NOW, max_age=timedelta(minutes=120))

    def write(self, **overrides):
        envelope = {'schema_version': 1, 'area': 'assignments', 'url': self.url, 'final_url': self.url, 'status': 200,
                    'captured_at': '2040-02-02T19:30:00Z',
                    'capture': {'url': self.url, 'main': True, 'auth_required': False, 'busy': False, 'paginated': False,
                                'notices': ['Assignments'], 'rows': [
                                    {'text': 'Assignment Completion Status', 'cells': ['Assignment', 'Completion Status'],
                                     'header': True, 'links': []}]}}
        envelope.update(overrides)
        (self.dir / 'assignments-42.json').write_text(json.dumps(envelope), encoding='utf-8')

    def test_missing_capture_is_needs_ui_and_lists_the_page_once(self):
        for _ in range(2):
            with self.assertRaises(CaptureMissing):
                self.capture(self.url, 'assignments')
        self.assertEqual(self.capture.needed, [{'area': 'assignments', 'url': self.url}])

    def test_written_capture_becomes_a_page_capture(self):
        self.write()
        page = self.capture(self.url, 'assignments')
        self.assertEqual((page.url, page.status, page.rows[0].cells), (self.url, 200, ('Assignment', 'Completion Status')))
        self.assertEqual(self.capture.needed, [])

    def test_stale_capture_is_requested_again_but_a_future_one_is_rejected(self):
        self.write(captured_at='2040-02-02T17:59:00Z')
        with self.assertRaises(CaptureMissing):
            self.capture(self.url, 'assignments')
        self.assertEqual(len(self.capture.needed), 1)
        self.write(captured_at='2040-02-02T20:06:00+00:00')
        with self.assertRaisesRegex(ReadError, 'invalid capture time') as caught:
            self.capture(self.url, 'assignments')
        self.assertNotIsInstance(caught.exception, NeedsUI)

    def test_mismatched_redirected_or_malformed_captures_are_hard_failures(self):
        for overrides, reason in (
            ({'schema_version': 2}, 'does not match'), ({'area': 'quizzes'}, 'does not match'),
            ({'url': self.url + '&x=1'}, 'does not match'),
            ({'final_url': ORIGIN + '/d2l/login'}, 'did not stay'), ({'status': None}, 'no HTTP status'),
            ({'captured_at': 'yesterday'}, 'invalid capture time'), ({'capture': {'rows': []}}, 'malformed fields'),
        ):
            with self.subTest(reason=reason):
                self.write(**overrides)
                with self.assertRaisesRegex(ReadError, reason) as caught:
                    self.capture(self.url, 'assignments')
                self.assertNotIsInstance(caught.exception, NeedsUI)
        (self.dir / 'assignments-42.json').write_bytes(b' ' * (MAX_CAPTURE_BYTES + 1))
        with self.assertRaisesRegex(ReadError, 'byte limit'):
            self.capture(self.url, 'assignments')

    def test_unapproved_routes_and_announcements_are_never_requested(self):
        for url, area in ((ORIGIN + '/d2l/lms/quizzing/user/quiz_start_frame_auto.d2l?ou=42', 'quizzes'),
                          (ORIGIN + '/d2l/lms/news/main.d2l?ou=42', 'announcements'),
                          (ORIGIN + '/d2l/le/news/42/8/view?ou=42', 'announcement_detail')):
            with self.subTest(area=area), self.assertRaisesRegex(ReadError, 'approved rendered list route'):
                self.capture(url, area)
        self.assertEqual(self.capture.needed, [])


if __name__ == '__main__':
    unittest.main()
