"""Acceptance paths of the complete comparison: every platform item ends with an outcome, every difference is
surfaced with both versions, and a course is `checked` only when everything it lists was compared."""
from __future__ import annotations

import contextlib
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from courses_collector.cli import main
from courses_collector.collector import collect, human_summary
from courses_collector.config import Config, load_config
from courses_collector.model import Course, ReadError
from courses_collector.pages import PageCapture, PageLink, PageRow, RenderedPageReader
from courses_collector.snapshots import Snapshots
from courses_collector.store import Courses
from courses_collector.text import normalize_text, plain_text
from courses_collector.transport import Brightspace, Reply

from test_collector import BASE, COURSE, LE, NOW, ORIGIN, FakeWire

LATER = '2026-11-28T12:30:00+00:00'
LIST_PAGE = ORIGIN + '/d2l/lms/dropbox/user/folders_list.d2l?ou=900001'
FOLDER = ORIGIN + '/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=900001&db={}'
KEY = COURSE.id + '-assignment-{}'


def folder(folder_id, name, due='2026-12-05T04:59:00.000Z', *, group=0, hidden=False, html=None, attachments=()):
    row = {'Id': folder_id, 'Name': name, 'DueDate': due, 'IsHidden': hidden, 'GroupTypeId': group,
           'Attachments': [{'FileId': index + 1, 'FileName': file, 'Size': size} for index, (file, size) in enumerate(attachments)]}
    if html is not None:
        row['CustomInstructions'] = {'Text': '', 'Html': html}
    return row


class ComparisonTests(unittest.TestCase):
    def setUp(self):
        self.wire = FakeWire()
        self.config = Config(ORIGIN, BASE, (COURSE,))
        self.lms = Brightspace(ORIGIN, '1.67', 'd2lSessionVal=fictional', self.wire)
        self.snapshots = Snapshots(None)

    def run_areas(self, *areas, page=None, at=NOW, snapshots=None):
        return collect(self.config, areas, self.lms, Courses(BASE, 'fictional', self.wire, dry_run=True),
                       page, read_at=at, snapshots=snapshots or self.snapshots)

    def folders(self, *rows, submissions=None):
        self.wire.lms[f'{LE}/dropbox/folders/'] = list(rows)
        for row in rows:
            if not row['GroupTypeId'] and not row['IsHidden']:
                self.wire.lms[f"{LE}/dropbox/folders/{row['Id']}/submissions/"] = submissions or [{'Submissions': []}]

    def task(self, task_id, title, *, due=None, links=(), identity=None, **data):
        self.wire.rows[task_id] = {'id': task_id, 'kind': 'task', 'version': 3, 'data': {
            'course_id': COURSE.id, 'title': title, 'due_at': due, 'submission_status': 'not_submitted',
            'submission_verified': True, 'source_links': [{'url': url, 'kind': 'requirements'} for url in links],
            **({'platform_identity': identity} if identity else {}), **data}}

    def row(self, report, area='assignments'):
        return report['areas'][area]['courses']['demo']

    def item(self, report, key, area='assignments'):
        return next(item for item in self.row(report, area)['items'] if item['key'] == key)

    def test_moved_due_date_on_a_group_folder_linked_to_the_list_page_is_found_through_the_title(self):
        self.folders(folder(55, 'Usability test', '2026-12-09T04:59:00.000Z', group=7))
        self.task('task-dsh-usability', 'Group 4: Usability test', due='2026-12-04T23:59:00-05:00', links=(LIST_PAGE,))
        page = RenderedPageReader(ORIGIN, lambda url, area: PageCapture(url, rows=(
            PageRow('', ('Assignments', 'Completion Status'), header=True),
            PageRow('', ('Group 4: Usability test', 'Not Submitted')),
        )))
        report = self.run_areas('assignments', page=page)
        item = self.item(report, KEY.format(55))
        self.assertEqual((item['outcome'], item['matched_by'], item['record']['id']), ('link', 'title', 'task-dsh-usability'))
        self.assertEqual(item['fields']['due_at'], {'before': '2026-12-04T23:59:00-05:00',
                                                    'after': '2026-12-08T23:59:00-05:00', 'kind': 'changed'})
        self.assertNotIn('title', item['fields'])
        self.assertEqual(item['write']['platform_identity'], {'platform': 'brightspace', 'course_id': '900001', 'task_id': '55'})
        self.assertEqual(item['evidence']['url'], FOLDER.format(55).replace('ou=900001&db=55', 'db=55&ou=900001'))
        self.assertEqual(self.row(report)['status'], 'checked')
        self.assertEqual((report['counts']['link'], report['counts']['fields_changed']), (1, 1))
        self.assertIn('due_at: 2026-12-04T23:59:00-05:00 → 2026-12-08T23:59:00-05:00', human_summary(report))

    def test_rewritten_instructions_are_surfaced_with_both_texts_and_whitespace_or_markup_changes_are_not(self):
        saved = 'Submit a two-page report.\nInclude the survey results.'
        self.task('lab', 'Lab', due='2026-12-04T23:59:00-05:00', identity={'platform': 'brightspace', 'course_id': '900001', 'task_id': '21'},
                  requirements=saved)
        self.folders(folder(21, 'Lab', html='<p>Submit a   two-page report.</p>\n<p>Include the&nbsp;survey results.</p>'))
        item = self.item(self.run_areas('assignments'), KEY.format(21))
        self.assertEqual(item['outcome'], 'unchanged')
        self.folders(folder(21, 'Lab', html='<p>Submit a four-page report.</p><p>Include the survey results.</p>'))
        item = self.item(self.run_areas('assignments', at=LATER), KEY.format(21))
        change = item['fields']['requirements']
        self.assertEqual((item['outcome'], change['kind'], change['before']), ('changed', 'changed', saved))
        self.assertEqual(change['after'], 'Submit a four-page report.\nInclude the survey results.')
        self.assertIn('four-page', change['excerpt']['after'])
        self.assertIn('two-page', change['excerpt']['before'])
        self.assertIn('requirements', item['platform_changes'])

    def test_attachment_added_is_compared_with_the_record_and_one_removed_with_the_previous_platform_state(self):
        identity = {'platform': 'brightspace', 'course_id': '900001', 'task_id': '21'}
        self.task('lab', 'Lab', due='2026-12-04T23:59:00-05:00', identity=identity,
                  materials=[{'title': 'template.docx'}])
        self.folders(folder(21, 'Lab', attachments=[('template.docx', 100), ('data.csv', 20)]))
        item = self.item(self.run_areas('assignments'), KEY.format(21))
        self.assertEqual(item['fields']['attachments']['added'][0]['name'], 'data.csv')
        self.folders(folder(21, 'Lab', attachments=[('data.csv', 25)]))
        report = self.run_areas('assignments', at=LATER)
        change = self.item(report, KEY.format(21))['platform_changes']['attachments']
        self.assertEqual([entry['name'] for entry in change['removed']], ['data.csv', 'template.docx'])
        self.assertEqual(change['added'], [{'name': 'data.csv', 'size': 25}])
        self.assertEqual([entry['key'] for entry in report['to_read']], [KEY.format(21)])

    def test_item_without_record_is_to_create_with_its_full_evidence(self):
        self.folders(folder(31, 'Project proposal', html='<p>One page.</p>', attachments=[('rubric.pdf', 10)]))
        report = self.run_areas('assignments')
        item = self.item(report, KEY.format(31))
        self.assertEqual((item['outcome'], item['record']), ('create', None))
        self.assertEqual(item['evidence']['requirements'], 'One page.')
        self.assertEqual(item['evidence']['attachments'][0]['name'], 'rubric.pdf')
        self.assertEqual(item['evidence']['due_at'], '2026-12-04T23:59:00-05:00')
        self.assertEqual((report['counts']['create'], self.row(report)['status']), (1, 'checked'))

    def test_two_candidate_records_are_ambiguous_and_keep_the_course_from_checked(self):
        self.folders(folder(41, 'Essay'))
        self.task('essay-a', 'Essay')
        self.task('essay-b', 'essay')
        report = self.run_areas('assignments')
        item = self.item(report, KEY.format(41))
        self.assertEqual(item['outcome'], 'ambiguous')
        self.assertEqual(sorted(c['id'] for c in item['candidates']), ['essay-a', 'essay-b'])
        self.assertEqual(self.row(report)['status'], 'needs_action')
        self.assertEqual(report['record_sync']['failed'], ['assignments'])
        self.assertEqual((report['counts']['ambiguous'], report['counts']['incomplete']), (1, 1))

    def test_a_field_that_cannot_be_compared_keeps_the_course_from_checked_and_names_the_item(self):
        identity = {'platform': 'brightspace', 'course_id': '900001', 'task_id': '21'}
        self.task('lab', 'Lab', due='2026-12-04T23:59:00-05:00', identity=identity, material_ids=['m1'])
        self.wire.rows['lab'] = {**self.wire.rows['lab']}
        self.folders(folder(21, 'Lab', attachments=[('a.pdf', 1)]))
        report = self.run_areas('assignments')
        item = self.item(report, KEY.format(21))
        self.assertEqual(item['outcome'], 'not_compared')
        self.assertIn('attachments', item['not_compared'])
        self.assertEqual(self.row(report)['status'], 'needs_action')
        self.assertFalse(report['ok'])
        self.assertIn(f'not compared {KEY.format(21)} (attachments)', report['record_sync']['detail'])
        self.assertNotIn('lab', report['record_sync']['checked_ids'])

    def test_a_record_whose_platform_item_disappeared_is_reported_only_from_a_complete_listing(self):
        self.task('stray', 'Feedback survey', identity={'platform': 'brightspace', 'course_id': '900001', 'task_id': '14013999'})
        self.folders(folder(21, 'Lab'), folder(99, 'Old quiz prep'))
        first = self.run_areas('assignments')
        # An identity alone that this store never saw listed may name an item of another kind: not vanished.
        self.assertEqual(self.row(first)['vanished'], [])
        del self.wire.rows['stray']
        self.folders(folder(21, 'Lab'))
        self.task('lab', 'Lab', due='2026-12-04T23:59:00-05:00', links=(FOLDER.format(21),))
        self.task('old', 'Old quiz prep', identity={'platform': 'brightspace', 'course_id': '900001', 'task_id': '99'})
        report = self.run_areas('assignments')
        self.assertEqual([(v['key'], v['record']['id']) for v in self.row(report)['vanished']], [(KEY.format(99), 'old')])
        self.assertEqual(report['counts']['vanished'], 1)
        self.assertIn('vanished', human_summary(report))
        self.wire.lms[f'{LE}/dropbox/folders/'] = Reply(403, b'')
        page = RenderedPageReader(ORIGIN, lambda url, area: PageCapture(url, rows=(
            PageRow('', ('Assignments', 'Completion Status'), header=True),
            PageRow('', ('Lab', 'Not Submitted'), (PageLink('Lab', FOLDER.format(21)),)),
        )))
        report = self.run_areas('assignments', page=page)
        self.assertEqual(self.row(report)['vanished'], [])
        self.assertEqual(self.item(report, KEY.format(21))['outcome'], 'not_compared')

    def test_unexpected_payload_shapes_are_named_failures_not_empty_results(self):
        self.task('lab', 'Lab', identity={'platform': 'brightspace', 'course_id': '900001', 'task_id': '21'})
        for payload, field in ((folder(21, 'Lab') | {'Attachments': [{'Id': 1}]}, 'attachments'),
                               (folder(21, 'Lab') | {'Availability': 'soon'}, 'opens_at')):
            with self.subTest(field=field):
                self.folders(payload)
                snapshots = Snapshots(None)
                report = self.run_areas('assignments', snapshots=snapshots)
                row = self.row(report)
                # The unrecognised field costs that field only: the item's other fields are compared, the course
                # is not failed, and the raw form is kept in the snapshot.
                self.assertEqual(row['status'], 'needs_action')
                item = self.item(report, KEY.format(21))
                self.assertIn('raw form in the snapshot', item['not_compared'][field])
                self.assertEqual(item['record']['id'], 'lab')
                self.assertTrue(snapshots.current(KEY.format(21))['unparsed'])
                self.assertIn(f'not compared {field}', human_summary(report))
        self.wire.lms[f'{LE}/dropbox/folders/'] = {'Objects': []}
        row = self.row(self.run_areas('assignments'))
        self.assertEqual((row['status'], row['items']), ('failed', []))
        self.wire.lms[f'{LE}/quizzes/'] = {'Objects': [{'QuizId': 5, 'Name': 'Q', 'DueDate': 'Friday'}], 'Next': None}
        row = self.row(self.run_areas('quizzes'), 'quizzes')
        self.assertEqual(row['status'], 'failed')
        self.assertIn('quiz date', row['reason'])

    def test_quizzes_are_compared_and_a_rendered_quiz_list_is_not_counted_as_compared(self):
        self.wire.lms[f'{LE}/quizzes/'] = {'Objects': [{'QuizId': 5, 'Name': 'Quiz 3', 'DueDate': '2026-12-10T04:59:00.000Z',
                                                        'Description': {'IsDisplayed': True, 'Text': {'Text': '', 'Html': '<p>Chapters 4-5</p>'}}}],
                                           'Next': None}
        self.task('quiz-3', 'Quiz 3', due='2026-12-08T23:59:00-05:00',
                  identity={'platform': 'brightspace', 'course_id': '900001', 'task_id': 'quiz-5'})
        item = self.item(self.run_areas('quizzes'), COURSE.id + '-quiz-5', 'quizzes')
        self.assertEqual(item['fields']['due_at']['after'], '2026-12-09T23:59:00-05:00')
        self.assertEqual(item['fields']['requirements']['after'], 'Chapters 4-5')
        self.wire.lms[f'{LE}/quizzes/'] = Reply(403, b'')
        page = RenderedPageReader(ORIGIN, lambda url, area: PageCapture(url, rows=(
            PageRow('', ('Quiz', 'Attempts'), header=True),
            PageRow('', ('Quiz 3', '0 / 1'), (PageLink('Quiz 3', ORIGIN + '/d2l/lms/quizzing/user/quiz_summary.d2l?qi=5&ou=900001'),)),
        )))
        row = self.row(self.run_areas('quizzes', page=page), 'quizzes')
        self.assertEqual((row['status'], row['counts']['not_compared'], row['vanished']), ('needs_action', 1, []))

    def test_changed_announcement_hands_over_both_plain_texts_until_acknowledged(self):
        with tempfile.TemporaryDirectory() as folder_name:
            root = Path(folder_name)
            self.wire.lms[f'{LE}/news/'] = [{'Id': 8, 'Title': 'Room change', 'StartDate': '2026-11-20T15:00:00.000Z',
                                             'Body': {'Text': '', 'Html': '<p>Exam in room 101.</p><p style="display:none">x</p>'}}]
            courses = Courses(BASE, 'fictional', self.wire)
            with Snapshots.open(root) as store:
                collect(self.config, ('announcements',), self.lms, courses, read_at=NOW, snapshots=store)
            self.wire.lms[f'{LE}/news/'][0]['Body'] = {'Text': '', 'Html': '<p>Exam in <strong>room 214</strong>.</p>'}
            with Snapshots.open(root) as store:
                # The fake service checks every write's observed_at against NOW.
                report = collect(self.config, ('announcements',), self.lms, Courses(BASE, 'fictional', self.wire),
                                 read_at=NOW, snapshots=store)
            pending = [entry for entry in report['to_read'] if entry['action'] == 'changed']
            self.assertEqual(len(report['to_read']), 1)
            entry = report['to_read'][0]
            self.assertEqual((entry['title'], entry['time'], entry['record_id'], entry['first_seen']),
                             ('Room change', '2026-11-20T15:00:00.000Z', COURSE.id + '-announcement-8', NOW))
            self.assertEqual(pending, [entry])
            current = json.loads(Path(entry['snapshot']['current']).read_text())
            previous = json.loads(Path(entry['snapshot']['previous']).read_text())
            self.assertEqual((previous['text'], current['text']), ('Exam in room 101.', 'Exam in **room 214**.'))
            self.assertNotIn('<', json.dumps(report))
            with patch.dict(os.environ, {'DSH_HOME': folder_name}), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(main(['--snapshots', folder_name, '--ack', entry['key']]), 0)
            with Snapshots.open(root) as store:
                self.assertEqual(store.pending(), [])

    def test_report_names_channels_and_its_course_fields_match_the_schema(self):
        with tempfile.TemporaryDirectory() as folder_name:
            path = Path(folder_name) / 'c.json'
            entry = {'id': COURSE.id, 'org_unit_id': 900001,
                     'channels': [{'platform': 'slack', 'name': '#hci', 'url': 'https://example.slack.com/archives/C1'}]}
            path.write_text(json.dumps({'brightspace_origin': 'https://brightspace.nyu.edu',
                                        'courses_base_url': 'https://api.lishuyu.app/courses', 'courses': {'demo': entry}}))
            self.config = Config(ORIGIN, BASE, load_config(str(path)).courses)
            path.write_text(json.dumps({'brightspace_origin': 'https://brightspace.nyu.edu',
                                        'courses_base_url': 'https://api.lishuyu.app/courses',
                                        'courses': {'demo': {**entry, 'channels': [{'platform': 'irc', 'name': 'x', 'url': 'https://x'}]}}}))
            with self.assertRaisesRegex(ReadError, 'channel'):
                load_config(str(path))
        self.folders(folder(21, 'Lab'))
        report = self.run_areas('assignments')
        self.assertEqual(report['channels']['demo'][0]['platform'], 'slack')
        schema = json.loads((Path(__file__).parent.parent / 'report.schema.json').read_text())
        self.assertLessEqual(set(report), set(schema['properties']))
        self.assertLessEqual(set(schema['required']), set(report))
        course = schema['$defs']['course']
        self.assertLessEqual(set(self.row(report)), set(course['properties']))
        self.assertLessEqual(set(course['required']), set(self.row(report)))
        item_schema = schema['$defs']['item']
        for item in self.row(report)['items']:
            self.assertLessEqual(set(item), set(item_schema['properties']))


    def test_counts_name_items_once_and_separate_backfills_from_real_changes(self):
        identity = {'platform': 'brightspace', 'course_id': '900001', 'task_id': '21'}
        self.task('lab', 'Lab', due='2026-12-04T23:59:00-05:00', identity=identity)
        lab = folder(21, 'Lab') | {'Availability': {'StartDate': '2026-11-01T04:00:00.000Z', 'EndDate': None}}
        self.folders(lab, folder(22, 'Essay', '2026-12-10T04:59:00.000Z'))
        self.task('essay', 'Essay', due='2026-12-08T23:59:00-05:00', identity=identity | {'task_id': '22'})
        report = self.run_areas('assignments')
        counts = report['counts']
        self.assertEqual(self.item(report, KEY.format(21))['outcome'], 'backfill')
        self.assertTrue(self.item(report, KEY.format(21))['fields']['opens_at']['backfill'])
        self.assertEqual(self.item(report, KEY.format(22))['outcome'], 'changed')
        self.assertEqual((counts['platform_items'], counts['compared'], counts['changed'], counts['backfill']), (2, 2, 1, 1))
        self.assertEqual((counts['fields_changed'], counts['fields_backfilled']), (1, 1))
        self.assertEqual(sum(counts[key] for key in ('unchanged', 'changed', 'backfill', 'link', 'create', 'ambiguous', 'not_compared')),
                         counts['platform_items'])
        # The platform moves the start the record never held: now a real change, not a backfill.
        self.folders(lab | {'Availability': {'StartDate': '2026-11-03T04:00:00.000Z', 'EndDate': None}})
        item = self.item(self.run_areas('assignments', at=LATER), KEY.format(21))
        self.assertEqual(item['outcome'], 'changed')
        self.assertNotIn('backfill', item['fields']['opens_at'])
        text = human_summary(report)
        self.assertIn('Items are counted once each, by outcome; fields are counted separately.', text)
        self.assertIn('Fields: 1 real changes (on the platform, or a date or status the record has wrong), 1 backfills', text)

    def test_record_wording_the_platform_never_changed_is_a_backfill_and_a_platform_rewrite_is_a_change(self):
        identity = {'platform': 'brightspace', 'course_id': '900001', 'task_id': '21'}
        self.task('lab', 'Homework 2', due='2026-12-04T23:59:00-05:00', identity=identity,
                  requirements='Agent summary: submit the report.')
        self.folders(folder(21, 'Homework Assignment 2', html='<p>Submit the report as a PDF.</p>'))
        item = self.item(self.run_areas('assignments'), KEY.format(21))
        self.assertEqual(item['outcome'], 'backfill')
        self.assertTrue(item['fields']['requirements']['backfill'] and item['fields']['title']['backfill'])
        self.folders(folder(21, 'Homework Assignment 2', html='<p>Submit the report as a Word file.</p>'))
        item = self.item(self.run_areas('assignments', at=LATER), KEY.format(21))
        self.assertEqual(item['outcome'], 'changed')
        self.assertNotIn('backfill', item['fields']['requirements'])
        self.assertIn('Word', item['platform_changes']['requirements']['excerpt']['after'])

    def test_record_instructions_the_platform_never_showed_stay_and_a_platform_removal_is_a_change(self):
        identity = {'platform': 'brightspace', 'course_id': '900001', 'task_id': '21'}
        self.task('lab', 'Homework 2', due='2026-12-04T23:59:00-05:00', identity=identity,
                  requirements='Watch the lesson video and reflect on it (from the content page).')
        self.folders(folder(21, 'Homework 2'))
        item = self.item(self.run_areas('assignments'), KEY.format(21))
        self.assertEqual(item['outcome'], 'unchanged')
        self.assertNotIn('fields', item)
        self.folders(folder(21, 'Homework 2', html='<p>Reflect in 500 words.</p>'))
        self.run_areas('assignments', at=LATER)
        self.folders(folder(21, 'Homework 2'))
        item = self.item(self.run_areas('assignments', at='2026-12-06T12:00:00+00:00'), KEY.format(21))
        self.assertEqual(item['outcome'], 'changed')
        self.assertEqual(item['fields']['requirements']['kind'], 'removed')
        self.assertNotIn('backfill', item['fields']['requirements'])

    def test_digest_lists_what_to_act_on_with_records_values_passages_and_reasons(self):
        identity = {'platform': 'brightspace', 'course_id': '900001', 'task_id': '21'}
        long_text = 'Intro. ' * 200
        self.task('lab', 'Lab', due='2026-12-04T23:59:00-05:00', identity=identity,
                  requirements=long_text + 'Submit a two-page report.')
        self.folders(folder(21, 'Lab', '2026-12-09T04:59:00.000Z', html=f'<p>{long_text}Submit a four-page report.</p>'),
                     folder(41, 'Essay'))
        self.task('essay-a', 'Essay')
        self.task('essay-b', 'essay')
        with tempfile.TemporaryDirectory() as folder_name, patch.dict(os.environ, {'DSH_HOME': folder_name}):
            report = self.run_areas('assignments')
            text = human_summary(report)
        self.assertIn('Status: assignments needs_action', text)
        self.assertIn('[changed] Lab · assignment 21 · record lab v3', text)
        self.assertIn('due_at: 2026-12-04T23:59:00-05:00 → 2026-12-08T23:59:00-05:00', text)
        self.assertIn('two-page', text)
        self.assertIn('four-page', text)
        self.assertLess(text.count('Intro.'), 60)
        self.assertIn('[ambiguous] Essay', text)
        self.assertIn('candidate essay-a v3', text)

    def test_cli_prints_the_digest_and_writes_it_beside_the_report(self):
        with tempfile.TemporaryDirectory() as folder_name:
            home = Path(folder_name)
            (home / 'c.json').write_text(json.dumps({'brightspace_origin': 'https://brightspace.nyu.edu',
                                                     'courses_base_url': 'https://api.lishuyu.app/courses',
                                                     'courses': {'demo': {'id': COURSE.id, 'org_unit_id': 900001}}}))
            out = io.StringIO()
            self.folders(folder(21, 'Lab'))
            report = self.run_areas('assignments')
            with patch.dict(os.environ, {'DSH_HOME': folder_name, 'BS_COOKIE': 'd2lSessionVal=x', 'COURSES_PAT': 'p'}), \
                    patch('courses_collector.cli.collect', return_value=report), contextlib.redirect_stdout(out):
                code = main(['--config', str(home / 'c.json'), '--report', str(home / 'r.json'), '--dry-run'])
            self.assertEqual(code, 0)
            digest_file = home / 'r.digest.txt'
            self.assertTrue(out.getvalue().startswith('Courses collector digest, DRY RUN'))
            self.assertEqual(digest_file.read_text().strip(), out.getvalue().strip())
            self.assertEqual(digest_file.stat().st_mode & 0o777, 0o600)
            self.assertNotIn('d2lSessionVal', out.getvalue())

    def test_a_forum_closed_to_the_account_costs_only_that_forum(self):
        self.wire.lms[f'{LE}/discussions/forums/'] = [{'ForumId': 7, 'Name': 'Introductions'}, {'ForumId': 8, 'Name': 'Q&A'}]
        self.wire.lms[f'{LE}/discussions/forums/7/topics/'] = Reply(403, b'')
        self.wire.lms[f'{LE}/discussions/forums/8/topics/'] = [{'ForumId': 8, 'TopicId': 80, 'Name': 'Week 1'}]
        report = self.run_areas('discussions')
        row = self.row(report, 'discussions')
        self.assertEqual(row['status'], 'needs_action')
        self.assertEqual([item['title'] for item in row['uncompared']], ['Introductions'])
        self.assertIn('HTTP 403', row['uncompared'][0]['reason'])
        self.assertEqual(row['count'], 3)
        self.assertEqual(report['counts']['not_read'], 1)
        self.assertIn('[not read] Introductions', human_summary(report))


class TextTests(unittest.TestCase):
    def test_extraction_drops_hidden_and_markup_and_keeps_meaning(self):
        html = ('<style>p{color:red}</style><h2>Deliverables</h2><ol><li>Report</li><li>Video</li></ol>'
                '<p aria-hidden="true">hidden</p><p style="opacity:0">gone</p><div style="height:0;overflow:hidden">clip</div>'
                '<table><tr><td>Part</td><td>Points</td></tr></table><a href="javascript:alert(1)">bad</a>')
        self.assertEqual(plain_text(html), '## Deliverables\n1. Report\n2. Video\nPart | Points\nbad')
        self.assertEqual(normalize_text('A  b\n<p>c</p>'), normalize_text('A b c'))
        self.assertNotEqual(normalize_text('Due Friday'), normalize_text('Due Monday'))


if __name__ == '__main__':
    unittest.main()
