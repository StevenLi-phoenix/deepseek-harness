"""Synthetic learner dashboards and an injected transport for the Gradescope reader."""
from __future__ import annotations

import unittest
from urllib.parse import urlsplit

from courses_collector.collector import collect
from courses_collector.config import Config
from courses_collector.gradescope import Gradescope, dashboard_reading, parse_dashboard
from courses_collector.model import Course, ReadError
from courses_collector.store import Courses
from courses_collector.transport import Brightspace, Reply

from test_collector import BASE, NOW, ORIGIN, FakeWire

GS = 4242
COURSE = Course('demo', 'example-term-demo', 900001, gradescope_course_id=GS)
PROGRAMMING = f'https://www.gradescope.com/courses/{GS}/assignments/31/submissions/901'

DASHBOARD = f'''<!doctype html><html><body><main>
<table class="table" id="assignments-student-table" role="grid">
<thead><tr role="row"><th>Name</th><th>Status</th><th>Released</th><th>Due</th></tr></thead>
<tbody>
<tr role="row" class="odd">
  <th class="table--primaryLink" role="rowheader" scope="row"><a href="/courses/{GS}/assignments/31/submissions/901">HW1 - Programming</a></th>
  <td class="submissionStatus"><div class="submissionStatus--score">96.0 / 100.0</div></td>
  <td><time class="submissionTimeChart--releaseDate" datetime="2026-09-10 10:00:00 -0400">Sep 10</time>
      <time class="submissionTimeChart--dueDate" datetime="2026-09-27 22:00:00 -0400">Sep 27</time>
      <time class="submissionTimeChart--dueDate" datetime="2026-09-29 22:00:00 -0400">Late Due Date: Sep 29</time></td>
</tr>
<tr role="row">
  <th class="table--primaryLink" role="rowheader" scope="row"><button class="js-submitAssignment btn" data-assignment-id="32" type="button">HW5 &amp; notes</button></th>
  <td class="submissionStatus"><div class="submissionStatus--text">No Submission</div></td>
  <td><time class="submissionTimeChart--dueDate" datetime="2026-12-07 23:00:00 -0500">Dec 7</time></td>
</tr>
<tr role="row">
  <th scope="row"><a href="/courses/{GS}/assignments/33">Written quiz</a></th>
  <td class="submissionStatus"><div class="submissionStatus--text">Submitted</div></td>
  <td></td>
</tr>
<tr role="row">
  <th scope="row"><a href="https://elsewhere.example/courses/{GS}/assignments/34">Closed survey</a></th>
  <td class="submissionStatus"><div class="submissionStatus--text">No Submission</div></td>
  <td><table><tr><th>nested</th></tr></table></td>
</tr>
</tbody></table>
<template><tr role="row"><th>dropzone preview</th></tr></template>
</main></body></html>'''


class Page:
    def __init__(self, body=DASHBOARD, status=200, content_type='text/html'):
        self.reply = Reply(status, body.encode(), content_type)
        self.requests = []

    def __call__(self, request, _limit):
        self.requests.append(request)
        url = urlsplit(request.full_url)
        assert (url.scheme, url.hostname, url.path) == ('https', 'www.gradescope.com', f'/courses/{GS}')
        assert request.get_header('Cookie') == 'signed_token=fictional'
        assert not request.get_header('Authorization')
        return self.reply


class ParserTests(unittest.TestCase):
    def test_rows_identity_status_and_due_dates(self):
        rows = parse_dashboard(DASHBOARD, GS)
        self.assertEqual([row.title for row in rows],
                         ['HW1 - Programming', 'HW5 & notes', 'Written quiz', 'Closed survey'])
        reading = dashboard_reading(rows, GS)
        tasks = {task.platform_id: task for task in reading.tasks}
        self.assertEqual(sorted(tasks), ['31', '32', '33'])
        self.assertEqual((tasks['31'].submission_status, tasks['31'].due_at),
                         ('submitted', '2026-09-27T22:00:00-04:00'))
        self.assertEqual((tasks['32'].submission_status, tasks['32'].due_at),
                         ('not_submitted', '2026-12-07T23:00:00-05:00'))
        self.assertEqual((tasks['33'].submission_status, tasks['33'].due_known), ('submitted', False))
        self.assertEqual(tasks['31'].url, f'https://www.gradescope.com/courses/{GS}/assignments/31')
        # A link to another origin is never identity.
        self.assertEqual(reading.skips, [{'id': 'gradescope-row-4', 'reason': 'no_id:Closed survey'}])
        self.assertEqual((reading.source, reading.count), ('page', 3))

    def test_sign_in_instructor_and_missing_table_fail_closed(self):
        cases = (
            ('<form action="/login"><input type="password" name="session[password]"></form>', 'requires sign-in'),
            ('<div data-react-class="AssignmentsTable" data-react-props="{}"></div>', 'instructor view'),
            ('<main><p>Welcome</p></main>', 'learner assignments table not found'),
        )
        for body, reason in cases:
            with self.subTest(reason=reason), self.assertRaisesRegex(ReadError, reason):
                parse_dashboard(body, GS)

    def test_unidentified_or_malformed_rows_are_not_evidence(self):
        only_text = DASHBOARD.split('<tbody>')[0] + '<tbody><tr><th>Closed</th><td>No Submission</td></tr></tbody></table>'
        with self.assertRaisesRegex(ReadError, 'no verified Gradescope assignment rows'):
            dashboard_reading(parse_dashboard(only_text, GS), GS)
        bad_due = DASHBOARD.replace('2026-12-07 23:00:00 -0500', 'next week')
        with self.assertRaisesRegex(ReadError, 'invalid Gradescope due date'):
            dashboard_reading(parse_dashboard(bad_due, GS), GS)


class ClientTests(unittest.TestCase):
    def test_redirect_and_unauthorized_mean_sign_in(self):
        for status in (302, 401):
            with self.subTest(status=status), self.assertRaisesRegex(ReadError, 'requires sign-in'):
                Gradescope('signed_token=fictional', Page('', status)).course_page(GS)

    def test_non_html_and_http_errors_fail(self):
        with self.assertRaisesRegex(ReadError, 'not HTML'):
            Gradescope('signed_token=fictional', Page('{}', content_type='application/json')).course_page(GS)
        with self.assertRaisesRegex(ReadError, 'HTTP 500'):
            Gradescope('signed_token=fictional', Page('', 500)).course_page(GS)

    def test_invalid_cookie_is_rejected_before_any_request(self):
        page = Page()
        with self.assertRaisesRegex(ReadError, 'invalid runtime credential'):
            Gradescope('bad\ncookie', page)
        self.assertFalse(page.requests)


class CollectTests(unittest.TestCase):
    def setUp(self):
        self.wire = FakeWire()
        self.config = Config(ORIGIN, BASE, (COURSE,))
        self.lms = Brightspace(ORIGIN, '1.67', 'd2lSessionVal=fictional', self.wire)

    def run_gradescope(self, client):
        report = collect(self.config, ('gradescope',), self.lms, Courses(BASE, 'fictional', self.wire, dry_run=True),
                         gradescope=client, read_at=NOW)
        return report, report['areas']['gradescope']['courses']['demo']

    def add_task(self, key, links=(), identity=None, **fields):
        self.wire.rows[key] = {'id': key, 'kind': 'task', 'version': 2, 'data': {
            'course_id': COURSE.id, 'title': key, 'due_at': None, 'submission_status': 'unknown',
            'submission_verified': False, 'source_links': [{'url': url, 'kind': 'submission'} for url in links],
            **({'platform_identity': identity} if identity else {}), **fields}}

    def test_link_and_identity_matches_are_compared_and_an_unknown_item_is_to_create(self):
        self.add_task('hw1-programming', [PROGRAMMING], due_at='2026-09-27T22:00:00-04:00')
        self.add_task('hw5', identity={'platform': 'Gradescope', 'course_id': str(GS), 'task_id': '32'})
        # The course page link names no assignment, so it is not identity.
        self.add_task('hw-course-link', [f'https://www.gradescope.com/courses/{GS}'])
        page = Page()
        report, row = self.run_gradescope(Gradescope('signed_token=fictional', page))
        self.assertTrue(report['ok'])
        self.assertEqual(len(page.requests), 1)
        changes = {item['record']['id']: item['fields'] for item in row['items'] if item.get('record')}
        self.assertEqual(changes['hw1-programming']['submission_status'],
                         {'before': 'unknown', 'after': 'submitted', 'kind': 'changed'})
        self.assertEqual(changes['hw5']['due_at']['after'], '2026-12-07T23:00:00-05:00')
        self.assertEqual(changes['hw5']['submission_status']['after'], 'not_submitted')
        created = [item for item in row['items'] if item['outcome'] == 'create']
        self.assertEqual([item['key'] for item in created], [f'{COURSE.id}-gradescope-33'])
        self.assertEqual(created[0]['evidence']['title'], created[0]['title'])
        self.assertFalse(self.wire.operations('save_material'))

    def test_missing_cookie_and_expired_session_are_hard_failures(self):
        report, row = self.run_gradescope(None)
        self.assertEqual((report['ok'], row['status']), (False, 'failed'))
        self.assertIn('GS_COOKIE', row['reason'])
        report, row = self.run_gradescope(Gradescope('signed_token=fictional', Page('', 302)))
        self.assertEqual((row['status'], row['http_status']), ('failed', 302))
        self.assertIn('requires sign-in', row['reason'])


if __name__ == '__main__':
    unittest.main()
