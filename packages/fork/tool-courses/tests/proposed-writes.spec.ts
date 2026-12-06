import { describe, expect, it } from 'vitest'
import { MAX_COPIED_TEXT, proposedWrite } from '../src/proposed-writes.ts'

const AT = '2026-12-05T14:35:05+00:00'
const PATH = '/data/courses/collector-report.json'
const URL = 'https://brightspace.example/d2l/folder?db=1246197'

describe('the write that resolves a collector report item', () => {
  it('updates a backfill from the record and the platform values, clearing text the platform no longer shows', () => {
    const write = proposedWrite('pt', {
      key: 'nyu-pt-assignment-1246197',
      outcome: 'backfill',
      title: ' Assignment 1 ',
      url: URL,
      record: { id: 'nyu-pt-assignment-1', version: 9 },
      fields: {
        requirements: { before: 'https://brightspace.example/old-link', after: '', kind: 'removed' },
        opens_at: { before: null, after: '2026-10-27T00:01:00-04:00', kind: 'added' },
        closes_at: { before: '2026-11-17T11:00:00-05:00', after: null, kind: 'removed' },
        title: { before: 'Exercise 1', after: 'Individual assignment: Exercise 1', kind: 'changed' },
        submission_status: { before: 'not_submitted', after: 'submitted', kind: 'changed' },
        attachments: { added: [{ name: 'HW 0.pdf', url: 'https://brightspace.example/a/1' }, { name: 'notes.txt' }, { name: '' }, 'x'], removed: [] },
        weight: { before: 1, after: 2 },
        note: 'not an object',
      },
      write: { platform_identity: { platform: 'brightspace', course_id: '625004', task_id: '1246197' } },
    }, AT, PATH)
    expect(write).toEqual({
      step: 'send',
      args: {
        id: 'nyu-pt-assignment-1',
        expected_version: 9,
        url: URL,
        observed: `Collector report of ${AT}: "Assignment 1" as the platform shows it`,
        requirements: 'none',
        opens_at: '2026-10-27T00:01:00-04:00',
        closes_at: 'none',
        title: 'Individual assignment: Exercise 1',
        submission_status: 'submitted',
        submission_url: URL,
        materials: [{ title: 'HW 0.pdf', url: 'https://brightspace.example/a/1' }, { title: 'notes.txt' }],
        platform_identity: { platform: 'brightspace', course_id: '625004', task_id: '1246197' },
      },
      byHand: ['weight: no courses_observe argument writes it'],
    })
  })

  it('names a link\'s check first, points to text too long to copy, and says what no write removes', () => {
    const long = 'x'.repeat(MAX_COPIED_TEXT + 1)
    const write = proposedWrite('dp', {
      key: 'nyu-dp-assignment-1218024',
      outcome: 'link',
      title: 'Feedback form',
      url: URL,
      record: { id: 'nyu-dp-feedback', version: 3 },
      fields: { requirements: { before: 'old', after: long, kind: 'changed' }, attachments: { removed: [{ name: 'old.pdf' }] } },
    }, AT, PATH)
    expect(write).toEqual({
      step: 'read nyu-dp-feedback with courses_get; when it is the same work as this item, send',
      args: { id: 'nyu-dp-feedback', expected_version: 3, url: URL, observed: `Collector report of ${AT}: "Feedback form" as the platform shows it` },
      byHand: [
        `requirements: the platform text is ${long.length} characters; send it from the report's fields.requirements.after (or evidence.requirements) of nyu-dp-assignment-1218024 in ${PATH}`,
        'attachments removed on the platform stay among the saved materials; no write removes them',
      ],
    })
    expect(proposedWrite('dp', { key: 'k', outcome: 'changed', url: URL, title: 't', record: { id: 'r', version: 1 }, fields: 'none' }, AT, PATH)?.args)
      .toEqual({ id: 'r', expected_version: 1, url: URL, observed: `Collector report of ${AT}: "t" as the platform shows it` })
  })

  it('creates a missing item from its evidence after a search, as a quiz when it is one', () => {
    expect(proposedWrite('ml', {
      key: 'nyu-ml-quiz-523309',
      kind: 'quiz',
      outcome: 'create',
      title: 'Late quiz',
      url: URL,
      identity: { platform: 'brightspace', course_id: '627923', task_id: 'quiz-523309' },
      evidence: { title: '10% Off: Late quiz ', due_at: null, opens_at: null, closes_at: '2026-09-10T22:10:00-04:00', requirements: 'Questions are in the PDF.' },
    }, AT, PATH)).toEqual({
      step: 'search with courses_find by a short title word; when no record is this item, send',
      args: {
        expected_version: 0,
        course: 'ml',
        title: '10% Off: Late quiz',
        category: 'quiz',
        url: URL,
        observed: `Collector report of ${AT}: "Late quiz" as the platform shows it`,
        due_at: 'none',
        closes_at: '2026-09-10T22:10:00-04:00',
        requirements: 'Questions are in the PDF.',
        platform_identity: { platform: 'brightspace', course_id: '627923', task_id: 'quiz-523309' },
      },
      byHand: [],
    })
    const bare = proposedWrite('ml', { key: 'k', kind: 'assignment', outcome: 'create', title: 'Lab', url: URL, evidence: 'none' }, AT, PATH)
    expect(bare?.args).toEqual({ expected_version: 0, course: 'ml', title: 'Lab', url: URL, observed: `Collector report of ${AT}: "Lab" as the platform shows it`, due_at: 'none' })
    const long = proposedWrite('ml', { key: 'k', outcome: 'create', title: 'Lab', url: URL, evidence: { due_at: '2026-12-01T23:59:00-05:00', opens_at: '2026-11-01T00:00:00-04:00', requirements: 'y'.repeat(MAX_COPIED_TEXT + 1) } }, AT, PATH)
    expect(long?.args).toMatchObject({ due_at: '2026-12-01T23:59:00-05:00', opens_at: '2026-11-01T00:00:00-04:00' })
    expect(long?.args).not.toHaveProperty('requirements')
    expect(long?.byHand).toHaveLength(1)
    expect(proposedWrite('ml', { key: 'k', outcome: 'create', title: 'Lab', url: URL, evidence: { due_at: '2026-12-01T23:59:00-05:00', requirements: '' } }, AT, PATH)?.args)
      .not.toHaveProperty('requirements')
  })

  it('proposes nothing for an outcome no single write resolves, or an update without a usable record', () => {
    expect(proposedWrite('ml', { key: 'k', outcome: 'ambiguous', record: null }, AT, PATH)).toBeUndefined()
    expect(proposedWrite('ml', { key: 'k', outcome: 'unchanged', record: { id: 'r', version: 1 } }, AT, PATH)).toBeUndefined()
    expect(proposedWrite('ml', { key: 'k', outcome: 'changed', record: null }, AT, PATH)).toBeUndefined()
    expect(proposedWrite('ml', { key: 'k', outcome: 'changed', record: { id: '', version: 1 } }, AT, PATH)).toBeUndefined()
    expect(proposedWrite('ml', { key: 'k', outcome: 'backfill', record: { id: 'r' } }, AT, PATH)).toBeUndefined()
  })
})
