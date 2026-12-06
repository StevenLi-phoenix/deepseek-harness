import { describe, expect, it } from 'vitest'
import { contradictions } from '../src/report-guard.ts'

const AT = '2026-12-05T15:57:08+00:00'
const report = {
  read_at: AT,
  areas: {
    assignments: {
      courses: {
        hci: {
          items: [
            'not an item',
            { key: 'k0', record: null },
            {
              key: 'k1',
              record: { id: 'hci-guide', version: 8 },
              fields: { due_at: { before: '2026-09-29T23:59:00-04:00', after: '2026-09-29T23:59:59-04:00' }, requirements: { before: 'old', after: '' } },
              evidence: { due_at: '2026-09-29T23:59:59-04:00', opens_at: '2026-09-22T00:01:00-04:00', closes_at: null, requirements: 'ignored: fields wins', title: 'Interview  guide', submission_status: 'submitted' },
            },
            { key: 'k2', record: { id: 'no-evidence' } },
          ],
        },
        broken: 'x',
        none: { items: 'x' },
      },
    },
    other: 'x',
  },
}

describe('the write check of a held run', () => {
  it('lets an update through when every field it sends is what the platform shows', () => {
    expect(contradictions({
      id: 'hci-guide',
      due_at: '2026-09-30T03:59:59Z',
      opens_at: '2026-09-22T00:01:00-04:00',
      closes_at: null,
      requirements: null,
      title: ' Interview guide ',
      submission_status: 'submitted',
      date_warning: null,
    }, report)).toEqual([])
  })

  it('names each field that contradicts the platform with the value to send instead', () => {
    expect(contradictions({
      id: 'hci-guide',
      due_at: '2026-09-29T23:59:00-04:00',
      opens_at: null,
      closes_at: '2026-10-03T23:59:00-04:00',
      requirements: 'Our notes',
      title: 'Guide',
      submission_status: 'not_submitted',
    }, report)).toEqual([
      `due_at "2026-09-29T23:59:00-04:00" is not what the platform shows in the collector report of ${AT} ("2026-09-29T23:59:59-04:00"): send that value, or leave due_at out`,
      `opens_at none is not what the platform shows in the collector report of ${AT} ("2026-09-22T00:01:00-04:00"): send that value, or leave opens_at out`,
      `closes_at "2026-10-03T23:59:00-04:00" is not what the platform shows in the collector report of ${AT} (none): send that value, or leave closes_at out`,
      `requirements "Our notes" is not what the platform shows in the collector report of ${AT} (none): send that value, or leave requirements out`,
      `title "Guide" is not what the platform shows in the collector report of ${AT} ("Interview  guide"): send that value, or leave title out`,
      `submission_status "not_submitted" is not what the platform shows in the collector report of ${AT} ("submitted"): send that value, or leave submission_status out`,
    ])
  })

  it('checks nothing for a task the report does not list or shows no evidence of, a create, or something that is not a report', () => {
    expect(contradictions({ id: 'elsewhere', due_at: null }, report)).toEqual([])
    expect(contradictions({ id: 'no-evidence', due_at: null }, report)).toEqual([])
    expect(contradictions({ due_at: null }, report)).toEqual([])
    expect(contradictions({ id: 'hci-guide', due_at: null }, 'not a report')).toEqual([])
    expect(contradictions({ id: 'hci-guide', late_at: null }, report)).toEqual([])
    expect(contradictions({ id: 'hci-guide', due_at: null }, { read_at: AT, areas: 'x' })).toEqual([])
    // Without a listed difference the evidence is the platform value.
    const plain = (fields: unknown) => ({ read_at: AT, areas: { a: { courses: { c: { items: [{ record: { id: 'r' }, fields, evidence: { due_at: null } }] } } } } })
    expect(contradictions({ id: 'r', due_at: null }, plain('x'))).toEqual([])
    expect(contradictions({ id: 'r', due_at: null }, plain({ due_at: { kind: 'changed' } }))).toEqual([])
    expect(contradictions({ id: 'hci-guide', opens_at: null }, { ...report, read_at: 7 })).toEqual([
      'opens_at none is not what the platform shows in the collector report of the newest run ("2026-09-22T00:01:00-04:00"): send that value, or leave opens_at out',
    ])
  })
})
