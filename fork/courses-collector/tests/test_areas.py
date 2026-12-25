"""Synthetic wire fixtures; this suite never opens a socket or reads runtime state."""
from __future__ import annotations

import unittest
from dataclasses import dataclass, field
from unittest.mock import patch

from courses_collector.areas import MAX_TOC_DESCRIPTION_BYTES, AreaReader, read_area
from courses_collector.assignments import read_course
from courses_collector.model import Course, Material, NeedsUI, ReadError, Reading


COURSE = Course('fixture', 'sample-term-fixture', 123)
ORIGIN = 'https://lms.example.test'
PREFIX = '/d2l/api/le/1.92/123'
AT = '2030-09-14T01:02:03Z'
BODY = '\nFirst line.  \n\n Second line.\n'


@dataclass
class FakeClient:
    replies: dict
    base_url: str = ORIGIN
    le_version: str = '1.92'
    calls: list = field(default_factory=list)

    def _get(self, kind, path):
        self.calls.append((kind, path))
        result = self.replies[path]
        if isinstance(result, Exception):
            raise result
        return result

    def get_json(self, path):
        return self._get('json', path)

    def get_file(self, path):
        return self._get('file', path)


def read(area, routes, page_reader=None):
    client = FakeClient({PREFIX + path: value for path, value in routes.items()})
    return read_area(area, course=COURSE, client=client, page_reader=page_reader, checked_at=AT), client


class AreaTests(unittest.TestCase):
    def test_toc_missing_ids_skip_only_that_row_and_keep_identified_children(self):
        routes = {
            '/content/toc': {'Modules': [{
                'Title': 'Unnamed identity', 'Topics': [
                    {'TopicId': None, 'Title': 'No topic ID', 'ActivityType': 1},
                    {'TopicId': 5, 'Title': 'PDF', 'ActivityType': 1, 'TopicType': 1, 'Url': '/content/fixture.pdf'},
                ], 'Modules': [{'ModuleId': 9, 'Title': 'Nested', 'Modules': [], 'Topics': []}],
            }]},
            '/dropbox/folders/': [], '/news/': [],
        }
        client = FakeClient({PREFIX + path: value for path, value in routes.items()})
        reader = AreaReader(client)
        content = reader.read('content', COURSE, AT)
        materials = reader.read('materials', COURSE, AT)
        self.assertEqual([x.id for x in content.records], [
            f'{COURSE.id}-content-topic-5', f'{COURSE.id}-content-module-9',
        ])
        self.assertTrue(all('parent_platform_id' not in item.metadata for item in content.records))
        self.assertEqual([x.download_path for x in materials.records], [PREFIX + '/content/topics/5/file'])
        self.assertEqual([x['reason'] for x in materials.skips], ['no_id:Unnamed identity', 'no_id:No topic ID'])
        self.assertEqual(content.skips, materials.skips)
        self.assertEqual(client.calls.count(('json', PREFIX + '/content/toc')), 1)

    def test_missing_material_parent_and_attachment_ids_do_not_drop_valid_files(self):
        result, _ = read('materials', {
            '/content/toc': {'Modules': []},
            '/dropbox/folders/': [
                {'Name': 'No folder ID', 'Attachments': [{'FileId': 11, 'FileName': 'No parent path'}]},
                {'Id': 2, 'Attachments': [
                    {'FileName': 'No assignment file ID'},
                    {'FileId': 3, 'FileName': 'Assignment file'},
                ]},
            ],
            '/news/': [
                {'Title': 'No news ID', 'Attachments': [{'FileId': 12, 'FileName': 'No news path'}]},
                {'Id': 4, 'Attachments': [
                    {'FileId': None, 'FileName': 'No news file ID'},
                    {'FileId': 5, 'FileName': 'News file'},
                ]},
            ],
        })
        self.assertEqual([x['reason'] for x in result.skips], [
            'no_id:No folder ID', 'no_id:No assignment file ID', 'no_id:No news ID', 'no_id:No news file ID',
        ])
        self.assertEqual([item.download_path for item in result.records], [
            PREFIX + '/dropbox/folders/2/attachments/3', PREFIX + '/news/4/attachments/5',
        ])

    def test_assignments_and_materials_find_the_same_file_in_one_folder_payload(self):
        # The assignments area listed a handout while the materials area skipped it as `no_id` and never saved it.
        folders = [{'Id': 8, 'Name': 'Homework 1', 'DueDate': None, 'CustomInstructions': {'Text': '', 'Html': ''}, 'IsHidden': False,
                    'Attachments': [{'FileId': 9, 'FileName': 'template.txt', 'Size': 8}], 'LinkAttachments': []}]
        listed = read_course(123, '', lambda path, _: folders if path.endswith('/folders/') else [],
                             attachment_base='/d2l/api/le/1.92')
        result, _ = read('materials', {'/content/toc': {'Modules': []}, '/dropbox/folders/': folders, '/news/': []})
        self.assertEqual(listed['folders'][0]['attachments'][0]['url'], PREFIX + '/dropbox/folders/8/attachments/9')
        self.assertEqual([(item.filename, item.download_path, item.expected_size) for item in result.records],
                         [('template.txt', PREFIX + '/dropbox/folders/8/attachments/9', 8)])
        self.assertEqual(result.skips, [])

    def test_material_missing_id_budget_includes_toc_and_rejects_present_invalid_ids(self):
        routes = {
            '/content/toc': {'Modules': [{'Title': 'No module ID'} for _ in range(18)]},
            '/dropbox/folders/': [{'Name': 'No folder ID'} for _ in range(5)],
            '/news/': [],
        }
        result, _ = read('materials', routes)
        self.assertEqual(len(result.skips), 21)
        self.assertEqual(result.skips[-1]['reason'], 'no_id:3 more items omitted')
        for route, data in (
            ('/dropbox/folders/', [{'Id': 0}]),
            ('/dropbox/folders/', [{'Id': 2, 'Attachments': [{'FileId': False}]}]),
            ('/news/', [{'Id': 'malformed\nvalue'}]),
            ('/news/', [{'Id': 4, 'Attachments': [{'FileId': 'x' * 513}]}]),
        ):
            with self.subTest(route=route, data=data), self.assertRaises(ReadError):
                read('materials', {**routes, route: data})

    def test_toc_missing_id_notices_are_bounded_and_invalid_ids_still_fail(self):
        toc = {'Modules': [{'ModuleId': 10, 'Title': 'Deck', 'Modules': [], 'Topics': [
            {'Title': 'No ID'} for _ in range(65)
        ]}]}
        result, _ = read('content', {'/content/toc': toc})
        self.assertEqual(len(result.skips), 21)
        self.assertEqual(result.skips[-1]['reason'], 'no_id:45 more items omitted')
        for invalid_id in ('control\ncharacter', 'a' * 513, ''):
            with self.subTest(invalid_id=invalid_id), self.assertRaises(ReadError):
                read('content', {'/content/toc': {'Modules': [
                    {'ModuleId': invalid_id, 'Title': 'Invalid'},
                ]}})

    def test_announcement_is_verbatim_and_uses_the_per_course_id(self):
        result, client = read('announcements', {'/news/': [
            {'Id': 31, 'Title': 'Readings', 'Body': {'Text': BODY, 'Html':
                '<p>Read <a href="https://library.example.test/read?id=5">the handout</a>.'
                '<a href="https://library.example.test/?token=secret">Signed</a></p>'},
             'CreatedDate': '2030-09-12T04:00:00Z', 'Attachments': []},
            {'Id': 32, 'Title': 'Draft', 'IsPublished': False},
        ]})
        self.assertEqual(result.count, 1)
        self.assertEqual(result.records[0].text, BODY)
        self.assertEqual(result.records[0].metadata['links'], ['https://library.example.test/read?id=5'])
        self.assertNotIn('token=secret', repr(result))
        self.assertEqual(result.records[0].id, 'sample-term-fixture-announcement-31')
        self.assertEqual(result.records[0].url, ORIGIN + '/d2l/le/news/123/31/view?ou=123')
        self.assertEqual(client.calls, [('json', PREFIX + '/news/')])

    def test_own_grade_only_and_no_instructor_private_comments(self):
        result, client = read('grades', {'/grades/values/myGradeValues/': [
            {'GradeObjectIdentifier': '8', 'GradeObjectName': 'Score', 'DisplayedGrade': ' 0 / 2 ',
             'PointsNumerator': 0, 'Comments': {'Text': BODY}, 'PrivateComments': {'Text': 'private!'}},
        ]})
        grade = result.records[0]
        self.assertEqual(grade.id, 'sample-term-fixture-grade-8')
        self.assertEqual(grade.url, ORIGIN + PREFIX + '/grades/8/values/myGradeValue')
        self.assertEqual(grade.text, BODY)
        self.assertEqual(grade.metadata['displayed_grade'], ' 0 / 2 ')
        self.assertEqual(grade.metadata['points_numerator'], 0)
        self.assertNotIn('private!', repr(grade))
        self.assertEqual(len(client.calls), 1)

    def test_quiz_paginates_without_fetching_attempts_or_exposing_secret_fields(self):
        second = PREFIX + '/quizzes/?bookmark=next%2Bkey'
        result, client = read('quizzes', {
            '/quizzes/': {'Objects': [
                {'QuizId': 1, 'Name': 'One', 'Password': 'secret password', 'DueDate': '2030-09-15T00:00:00Z',
                 'EndDate': '2030-09-15T01:00:00Z',
                 'Description': {'Text': {'Text': BODY}, 'IsDisplayed': True},
                 'Instructions': {'Text': {'Text': 'Hidden'}, 'IsDisplayed': False}},
            ], 'Next': ORIGIN + second},
            '/quizzes/?bookmark=next%2Bkey': {'Objects': [{'QuizId': 2, 'Name': 'Two'}], 'Next': None},
        })
        self.assertEqual(result.count, 2)
        self.assertEqual(client.calls, [('json', PREFIX + '/quizzes/'), ('json', second)])
        quiz = result.records[0]
        self.assertEqual(quiz.metadata['due_at'], '2030-09-15T00:00:00Z')
        self.assertEqual(quiz.metadata['ends_at'], '2030-09-15T01:00:00Z')
        self.assertEqual(quiz.text, BODY)
        self.assertNotIn('secret password', repr(quiz))
        self.assertNotIn('Hidden', repr(quiz))

    def test_quiz_rejects_unsafe_and_repeated_continuations(self):
        for link in ('https://evil.example.test' + PREFIX + '/quizzes/?p=2',
                     PREFIX + '/quizzes/8/attempts/', PREFIX + '/quizzes/'):
            with self.subTest(link=link):
                client = FakeClient({PREFIX + '/quizzes/': {'Objects': [], 'Next': link}})
                with self.assertRaises(ReadError):
                    read_area('quizzes', course=COURSE, client=client, checked_at=AT)
                self.assertEqual(client.calls, [('json', PREFIX + '/quizzes/')])

    def test_discussion_reads_forums_and_topic_prompts_not_posts(self):
        result, client = read('discussions', {
            '/discussions/forums/': [{'ForumId': 1, 'Name': 'Forum', 'Description': {'Text': BODY}}],
            '/discussions/forums/1/topics/': [
                {'ForumId': 1, 'TopicId': 2, 'Name': 'Topic', 'Description': {'Text': BODY}},
                {'ForumId': 1, 'TopicId': 3, 'Name': 'Hidden', 'IsHidden': True},
            ],
        })
        self.assertEqual([r.id for r in result.records], [
            'sample-term-fixture-discussion-forum-1', 'sample-term-fixture-discussion-topic-2'])
        self.assertEqual(result.records[-1].text, BODY)
        self.assertEqual(len(client.calls), 2)

    def test_content_and_materials_share_inventory_without_visiting_topics(self):
        routes = {
            '/content/toc': {'Modules': [{
                'ModuleId': 1, 'Title': 'Module', 'Description': {'Text': BODY}, 'Modules': [], 'Topics': [
                    {'TopicId': 2, 'Title': 'Slides', 'ActivityType': 1, 'TopicType': 1, 'Url': '/content/slides%20A.pdf'},
                    {'TopicId': 3, 'Title': 'Link', 'ActivityType': 2, 'Url': 'https://library.example.test/path?id=7'},
                    {'TopicId': 4, 'Title': 'Quiz', 'ActivityType': 4, 'Url': '/d2l/lms/quizzing/start'},
                    {'TopicId': 5, 'Title': 'Signed', 'ActivityType': 2, 'Url': 'https://library.example.test/path?X-Amz-Signature=secret'},
                ],
            }]},
            '/news/': [{'Id': 6, 'Title': 'Notice', 'Body': {'Text': BODY}, 'Attachments': [
                {'FileId': 7, 'FileName': 'handout.txt', 'FileSize': 7},
            ]}],
            '/news/6/attachments/7': b'handout',
            '/dropbox/folders/': [{'Id': 8, 'Attachments': [{'FileId': 9, 'FileName': 'template.txt', 'Size': 8}]}],
            '/dropbox/folders/8/attachments/9': b'template',
        }
        client = FakeClient({PREFIX + path: value for path, value in routes.items()})
        reader = AreaReader(client)
        content = reader.read('content', COURSE, AT)
        self.assertEqual(content.count, 5)
        self.assertEqual(content.records[0].text, BODY)
        self.assertEqual(content.records[1].metadata['parent_platform_id'], 1)
        self.assertIsNone(content.records[1].text)
        self.assertEqual(content.records[1].url, ORIGIN + PREFIX + '/content/toc#topic-2')
        reader.read('announcements', COURSE, AT)
        materials = reader.read('materials', COURSE, AT)
        self.assertEqual([r.id for r in materials.records], [
            'sample-term-fixture-material-topic-2', 'sample-term-fixture-material-topic-3',
            'sample-term-fixture-assignment-8-attachment-9', 'sample-term-fixture-announcement-6-attachment-7',
        ])
        self.assertEqual(materials.records[0].filename, 'slides A.pdf')
        self.assertEqual(materials.records[0].download_path, PREFIX + '/content/topics/2/file')
        self.assertEqual(materials.records[0].url, ORIGIN + PREFIX + '/content/topics/2/file')
        self.assertEqual(materials.records[1].url, ORIGIN + PREFIX + '/content/toc#link-topic-3')
        self.assertEqual(materials.records[1].metadata['target_url'], 'https://library.example.test/path?id=7')
        urls = [item.url for item in content.records + materials.records]
        self.assertEqual(len(set(urls)), len(urls))
        self.assertEqual(materials.records[2].download_path, PREFIX + '/dropbox/folders/8/attachments/9')
        self.assertEqual(materials.records[2].expected_size, 8)
        self.assertEqual(materials.records[3].download_path, PREFIX + '/news/6/attachments/7')
        self.assertEqual(materials.records[3].expected_size, 7)
        self.assertEqual(client.calls.count(('json', PREFIX + '/content/toc')), 1)
        self.assertEqual(client.calls.count(('json', PREFIX + '/news/')), 1)
        self.assertEqual(len([p for p in client.calls if p[0] == 'file']), 0)
        self.assertNotIn('X-Amz-Signature', repr(content))

    def test_material_type_resolves_only_ambiguous_topics_with_fixed_metadata_gets(self):
        video_ref = 'd2l:brightspace:content:course:video:76cbf04d-342c-4c2f-a626-94ba938030ea/latest'
        topics = [
            {'TopicId': 11, 'Title': 'Native', 'ActivityType': 1, 'TopicType': 1, 'Url': '/content/native.pdf'},
            {'TopicId': 12, 'Title': 'Video', 'ActivityType': 1, 'IsFile': True, 'Url': video_ref},
            {'TopicId': 13, 'Title': 'Typed', 'ActivityType': 1},
            {'TopicId': 14, 'Title': 'Typed reference', 'ActivityType': 1},
            {'TopicId': 15, 'Title': 'Unverified native-looking URL', 'ActivityType': 1, 'Url': '/content/unknown.mp4'},
            {'TopicId': 16, 'Title': 'Unlisted but linked', 'ActivityType': 1,
             'Url': 'https://library.example.test/archive?id=5'},
            {'TopicId': 17, 'Title': 'Generic Type=1 alone is not a file', 'ActivityType': 1},
            {'TopicId': 18, 'Title': 'Video in detail'},
            {'TopicId': 19, 'Title': 'Explicit external link', 'ActivityType': None,
             'TopicTypeIdentifier': 'ExternalLink', 'Url': 'https://library.example.test/external'},
        ]
        routes = {
            '/content/toc': {'Modules': [{'ModuleId': 1, 'Title': 'A', 'Modules': [], 'Topics': topics}]},
            '/content/topics/13': {'Id': 13, 'Type': 1, 'TopicType': 1, 'Url': '/content/typed.pdf'},
            '/content/topics/14': {'Id': '14', 'Type': 1, 'TopicType': 3,
                                   'Url': 'https://library.example.test/item?id=6#anchor'},
            '/content/topics/15': ReadError('forbidden', 403),
            '/content/topics/16': ReadError('missing', 404),
            '/content/topics/17': {'Id': 17, 'Type': 1},
            '/content/topics/18': {'Id': 18, 'Type': 1, 'TopicType': 1, 'Url': video_ref},
            '/dropbox/folders/': [], '/news/': [],
        }
        material, client = read('materials', routes)
        self.assertEqual(client.calls, [('json', PREFIX + path) for path in routes])
        rows = {r.metadata['platform_id']: r for r in material.records}
        self.assertEqual(rows[11].download_path, PREFIX + '/content/topics/11/file')
        self.assertEqual(rows[13].download_path, PREFIX + '/content/topics/13/file')
        self.assertEqual(rows[13].filename, 'typed.pdf')
        for item in (12, 18):
            self.assertIsNone(rows[item].download_path)
            self.assertEqual(rows[item].kind, 'link')
            self.assertEqual(rows[item].metadata['target_reference'], video_ref)
            self.assertTrue(rows[item].url.startswith(ORIGIN + PREFIX + '/content/toc#'))
        self.assertEqual(rows[14].metadata['target_url'], 'https://library.example.test/item?id=6')
        self.assertEqual(rows[16].metadata['target_url'], 'https://library.example.test/archive?id=5')
        self.assertEqual(rows[19].metadata['target_url'], 'https://library.example.test/external')
        for item in (14, 15, 16, 17, 19):
            self.assertIsNone(rows[item].download_path)
        self.assertIn('HTTP 403', rows[15].skip_reason)
        self.assertIn('no verified file type', rows[17].skip_reason)
        directory, client = read('content', routes)
        self.assertEqual(client.calls, [('json', PREFIX + '/content/toc')])
        self.assertEqual(directory.records[2].metadata['target_reference'], video_ref)

    def test_topic_detail_lookup_is_bounded_and_checks_topic_identity(self):
        topics = [{'TopicId': i, 'Title': f'Topic {i}', 'ActivityType': 1} for i in (11, 12)]
        routes = {
            '/content/toc': {'Modules': [{'ModuleId': 1, 'Title': 'A', 'Modules': [], 'Topics': topics}]},
            '/content/topics/11': None, '/dropbox/folders/': [], '/news/': [],
        }
        with patch('courses_collector.areas.MAX_TOPIC_DETAIL_READS', 1):
            reading, client = read('materials', routes)
        self.assertEqual(client.calls, [('json', PREFIX + path) for path in routes])
        self.assertIn('detail missing', reading.records[0].skip_reason)
        self.assertIn('GET limit', reading.records[1].skip_reason)
        for detail in ({'Id': 99, 'TopicType': 1}, {'Id': 11, 'OrgUnitId': 999, 'TopicType': 1}):
            with self.subTest(detail=detail), self.assertRaisesRegex(ReadError, 'does not match'):
                read('materials', {**routes, '/content/topics/11': detail})

    def test_nested_directory_preserves_hierarchy_and_excludes_hidden_subtrees(self):
        result, client = read('content', {
            '/content/toc': {'Modules': [
                {'ModuleId': 10, 'Title': 'Root', 'Topics': [], 'Modules': [
                    {'ModuleId': 11, 'Title': 'Nested', 'Description': {'Html': '<p>Nested only</p>'},
                     'Modules': [], 'Topics': [
                        {'TopicId': 13, 'Title': 'Read', 'ActivityType': 1, 'Description': BODY},
                    ]},
                    {'ModuleId': 12, 'Title': 'Hidden', 'IsHidden': True},
                ]},
            ]},
        })
        self.assertEqual(result.count, 3)
        self.assertEqual(result.records[1].metadata['parent_platform_id'], 10)
        self.assertEqual(result.records[2].metadata['parent_platform_id'], 11)
        self.assertEqual(result.records[1].text, '<p>Nested only</p>')
        self.assertEqual(result.records[1].metadata['body_format'], 'html')
        self.assertEqual(result.records[2].text, BODY)
        self.assertEqual(client.calls, [('json', PREFIX + '/content/toc')])

    def test_toc_description_budget_is_cumulative_utf8_and_exact(self):
        half = 'é' * (MAX_TOC_DESCRIPTION_BYTES // 4)
        module = {'ModuleId': 1, 'Title': 'A', 'Description': half, 'Modules': [], 'Topics': [
            {'TopicId': 2, 'Title': 'B', 'Description': {'Text': half}},
        ]}
        routes = {'/content/toc': {'Modules': [module]}}
        result, client = read('content', routes)
        self.assertEqual([record.text for record in result.records], [half, half])
        self.assertEqual(client.calls, [('json', PREFIX + '/content/toc')])
        module['Topics'][0]['Description']['Text'] += 'x'
        with self.assertRaisesRegex(ReadError, '2 MiB aggregate limit'):
            read('content', routes)

    def test_opaque_inventory_ids_keep_their_raw_types_and_never_make_unsafe_routes(self):
        module = {'ModuleId': 'module/opaque', 'Title': 'A', 'Modules': [], 'Topics': [
            {'TopicId': 2, 'Title': 'Numeric', 'ActivityType': 1, 'TopicType': 1},
            {'TopicId': '02', 'Title': 'Zero padded', 'ActivityType': 1, 'IsFile': True},
            {'TopicId': 'File_A~2.3', 'Title': 'Single segment', 'ActivityType': 1, 'TopicTypeIdentifier': 'File',
             'Url': 'https://foreign.example.test/path/example.txt'},
            {'Identifier': '../topic%2funsafe', 'Title': 'Unsafe segment', 'ActivityType': 1,
             'Url': '/d2l/unapproved'},
        ]}
        routes = {
            '/content/toc': {'Modules': [module]},
            '/dropbox/folders/': [{'Id': 'folder/id', 'Attachments': [{'FileId': 'safe', 'FileName': 'template.txt'}]}],
            '/news/': [{'Id': 8, 'Attachments': [{'FileId': '..', 'FileName': 'notice.txt'}]}],
        }
        result, client = read('materials', routes)
        numeric, padded, single, unsafe, assignment, notice = result.records
        self.assertEqual(numeric.id, COURSE.id + '-material-topic-2')
        self.assertEqual(numeric.metadata['platform_id'], 2)
        self.assertEqual(padded.metadata['platform_id'], '02')
        self.assertNotEqual(padded.id, numeric.id)
        self.assertEqual(single.download_path, PREFIX + '/content/topics/File_A~2.3/file')
        self.assertEqual(single.filename, 'example.txt')
        self.assertEqual(single.metadata['parent_platform_id'], 'module/opaque')
        for skipped in (unsafe, assignment, notice):
            self.assertIsNone(skipped.download_path)
            self.assertIn('safe single download path segment', skipped.skip_reason)
            self.assertRegex(skipped.id, r'^[a-z0-9.-]+$')
        self.assertEqual(unsafe.metadata['platform_id'], '../topic%2funsafe')
        self.assertEqual(assignment.metadata['assignment_platform_id'], 'folder/id')
        self.assertEqual(notice.metadata['platform_id'], '..')
        self.assertEqual(client.calls, [('json', PREFIX + path) for path in routes])
        reread, _ = read('materials', routes)
        self.assertEqual([item.id for item in result.records], [item.id for item in reread.records])
        content, _ = read('content', routes)
        self.assertEqual(content.records[0].metadata['platform_id'], 'module/opaque')
        self.assertNotIn('module/opaque', content.records[0].url)

    def test_invalid_opaque_ids_are_rejected_before_route_construction(self):
        for invalid in ('x' * 257, True, {}, 'x\x00y'):
            with self.subTest(invalid=invalid), self.assertRaises(ReadError):
                read('content', {'/content/toc': {'Modules': [
                    {'ModuleId': invalid, 'Title': 'Blocked', 'Topics': [], 'Modules': []},
                ]}})

    def test_only_unresolved_discussion_403_needs_ui(self):
        path = '/discussions/forums/'
        routes = {path: ReadError('forbidden', 403)}
        failures = [None, lambda *_: Reading(failure=ReadError('unverified page'))]
        for fallback in failures:
            with self.subTest(fallback=fallback), self.assertRaises(NeedsUI) as caught:
                read('discussions', routes, fallback)
            self.assertEqual(caught.exception.http_status, 403)
        verified, _ = read('discussions', routes, lambda *_: Reading(source='page', count=0))
        self.assertEqual((verified.source, verified.fallback_http, verified.count), ('page', 403, 0))
        for status in (401, 404, 429, 500):
            with self.subTest(status=status), self.assertRaises(ReadError) as caught:
                read('discussions', {path: ReadError('not a 403', status)})
            self.assertNotIsInstance(caught.exception, NeedsUI)
            self.assertEqual(caught.exception.http_status, status)

    def test_announcement_attachment_inventory_rejects_invalid_file_size(self):
        with self.assertRaisesRegex(ReadError, 'attachment size'):
            read('materials', {
                '/content/toc': {'Modules': []},
                '/dropbox/folders/': [],
                '/news/': [{'Id': 9, 'Title': 'A', 'Attachments': [
                    {'FileId': 10, 'FileName': 'one.txt', 'FileSize': -10},
                ]}],
                '/news/9/attachments/10': b'one',
            })

    def test_403_only_falls_back_and_reports_page_source(self):
        calls = []
        def page_reader(area, course, checked_at):
            calls.append((area, course, checked_at))
            return Reading(source='page', records=[Material('test', 'Example', ORIGIN, 'grade')], count=1)

        result, _ = read('grades', {'/grades/values/myGradeValues/': ReadError('forbidden', 403)}, page_reader)
        self.assertEqual((result.source, result.fallback_http, result.count), ('page', 403, 1))
        self.assertEqual(calls, [('grades', COURSE, AT)])
        for status in (401, 404, 429, 500):
            with self.subTest(status=status), self.assertRaises(ReadError):
                read('grades', {'/grades/values/myGradeValues/': ReadError('request failed', status)}, page_reader)
        self.assertEqual(len(calls), 1)

    def test_quiz_endpoint_404_can_use_the_verified_student_list(self):
        calls = []
        def page_reader(area, course, checked_at):
            calls.append((area, course, checked_at))
            return Reading(source='page', count=0)

        result, _ = read('quizzes', {'/quizzes/': ReadError('not found', 404)}, page_reader)
        self.assertEqual((result.source, result.fallback_http, result.count), ('page', 404, 0))
        self.assertEqual(calls, [('quizzes', COURSE, AT)])

        def unreadable(*_):
            raise ReadError('list not rendered')

        with self.assertRaises(ReadError) as error:
            read('quizzes', {'/quizzes/': ReadError('not found', 404)}, unreadable)
        self.assertEqual(error.exception.http_status, 404)
        self.assertIn('page fallback', str(error.exception))

    def test_incomplete_fallback_cannot_report_checked(self):
        def broken_page(*_):
            raise ReadError('navigation shell')

        with self.assertRaises(ReadError) as error:
            read('grades', {'/grades/values/myGradeValues/': ReadError('forbidden', 403)}, broken_page)
        self.assertEqual(error.exception.http_status, 403)

    def test_malformed_json_and_conflicting_ids_fail_closed(self):
        for payload in ({'error': 'Access denied'}, [None], [{'Id': '../news', 'Title': 'Unsafe'}],
                        [{'Id': 5, 'Title': 'A', 'Body': {'Text': ''}}, {'Id': 5, 'Title': 'B', 'Body': {'Text': ''}}]):
            with self.subTest(payload=payload), self.assertRaises(ReadError):
                read('announcements', {'/news/': payload})


if __name__ == '__main__':
    unittest.main()
