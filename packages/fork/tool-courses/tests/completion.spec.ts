import { writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createLiveSession, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import GoalService from '@deepseek-ai/dsh-goal'
import type { GoalView } from '@deepseek-ai/dsh-goal'
import type { GoalId } from '@deepseek-ai/dsh-goal/types'
import * as GoalRoundDriver from '@deepseek-ai/dsh-goal-round-driver'
import { createUserMessage, LlmAdapter, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
// Type-only: the `schedule` message source.
import type {} from '@deepseek-ai/dsh-schedule'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { memorySession } from './memory-session.ts'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  acceptOutstanding,
  acceptancesPath,
  deliveredScheduleIds,
  evaluateHeldRun,
  fingerprintOf,
  heldObjective,
  heldReportOf,
  judgeRun,
  openHeldRun,
  outstandingOf,
  readAcceptances,
  readRefusals,
  readSyncRecordedAt,
  noteSyncRecorded,
  syncRecordPath,
  reportReadAt,
  roundCounter,
  recordRefusal,
  refusalsPath,
  MAX_REFUSALS,
} from '../src/completion.ts'
import * as ToolCourses from '../src/index.ts'

const DAILY = 'schedule-a2e7f59e-f899-4e1e-8716-7755ebd72af2'
const SIX_HOURLY = 'schedule-5585e43a-e01e-4310-b43c-959cac73c08c'
const root = await mkdtemp(join(tmpdir(), 'courses-hold-'))
let dir = root
let n = 0

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

beforeEach(async () => {
  n += 1
  dir = join(root, `case-${n}`)
  await mkdir(dir, { recursive: true })
})

/** A collector report with the given items in assignments/ml and the given extras. */
function report(readAt: string, items: readonly unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: 1,
    read_at: readAt,
    dry_run: false,
    areas: {
      assignments: { status: 'checked', count: items.length, courses: { ml: { status: 'checked', reason: null, items } } },
      ...(extra['areas'] as object | undefined),
    },
    to_read: extra['to_read'] ?? [],
  }
}

const CHANGED = {
  key: 'nyu-ml-assignment-1',
  outcome: 'changed',
  title: 'Homework 5',
  record: { id: 'nyu-ml-hw5', version: 3, title: 'Homework 5', due_at: null },
  fields: {
    due_at: { before: '2026-11-29T23:59:00-05:00', after: '2026-12-06T23:59:00-05:00', kind: 'changed' },
    requirements: { before: 'old', after: 'new', kind: 'changed', excerpt: { before: 'o', after: 'n' } },
    attachments: { before: [], after: ['a.pdf'], kind: 'added', added: ['a.pdf'], removed: [] },
    weight: 'not an object',
  },
  platform_changes: { due_at: { before: 'x', after: 'y' } },
}
const UNCHANGED = { key: 'nyu-ml-assignment-2', outcome: 'unchanged', title: 'Homework 4', record: { id: 'nyu-ml-hw4' } }
const CREATE = {
  key: 'nyu-ml-quiz-9',
  url: 'https://brightspace.example/quiz/9',
  outcome: 'ambiguous',
  title: `Quiz ${'very long '.repeat(20)}`,
  record: null,
  candidates: [{ id: 'nyu-ml-quiz-a' }, { id: '' }],
  not_compared: { requirements: 'the quiz page needs a rendered list' },
}

async function writeReport(value: unknown): Promise<void> {
  await writeFile(join(dir, 'collector-report.json'), JSON.stringify(value))
}

/** Write the report before the Session event that triggers it returns, so the next check reads it. */
function writeReportNow(value: unknown): void {
  writeFileSync(join(dir, 'collector-report.json'), JSON.stringify(value))
}

describe('the held run objective and the schedule delivery', () => {
  it('names the report in the objective, and reads it back', () => {
    expect(heldReportOf(heldObjective('daily'))).toBe('daily')
    expect(heldReportOf(heldObjective('assignments'))).toBe('assignments')
    expect(heldReportOf('Ship the release')).toBeUndefined()
    expect(heldObjective('assignments')).toContain('collector-report-assignments.json')
  })

  it('reads the schedule id of a schedule delivery and of nothing else', () => {
    const session = memorySession(brandString<SessionId>(`delivery-${n}`))
    const last = (): SessionEvent => session.snapshotEvents().at(-1)!
    const message = (kind: 'schedule' | 'user', text: string): SessionEvent => {
      session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: kind === 'schedule' ? { kind: 'schedule' } : { kind: 'user' } }), { surfaceOp: 'append' })
      return last()
    }
    expect(deliveredScheduleIds(message('schedule', `reminder\nschedule_id_json: ${JSON.stringify(DAILY)}\n`))).toEqual([DAILY])
    const batch = JSON.stringify([{ schedule_id: SIX_HOURLY, reminder_prompt: 'p' }, { schedule_id: 7 }, 'x', { schedule_id: DAILY }])
    expect(deliveredScheduleIds(message('schedule', `[SCHEDULE REMINDER BATCH]\nreminders_json: ${batch}`))).toEqual([SIX_HOURLY, DAILY])
    expect(deliveredScheduleIds(message('user', `schedule_id_json: ${JSON.stringify(DAILY)}`))).toEqual([])
    expect(deliveredScheduleIds(message('schedule', 'no id here'))).toEqual([])
    expect(deliveredScheduleIds(message('schedule', 'schedule_id_json: {not json'))).toEqual([])
    expect(deliveredScheduleIds(message('schedule', 'schedule_id_json: 7\nreminders_json: {}'))).toEqual([])
    session.append('turn/start', { turn: 1 })
    expect(deliveredScheduleIds(last())).toEqual([])
  })
})

describe('what a collector report leaves to the agent', () => {
  it('lists every item that is not unchanged, vanished and unread records, stuck courses, and changes to read', () => {
    const read = outstandingOf(report('2026-12-05T11:13:50+00:00', [CHANGED, UNCHANGED, CREATE, 'not an item'], {
      areas: {
        discussions: {
          status: 'needs_action',
          courses: {
            dp: { status: 'needs_action', reason: '1 platform items not fully compared', uncompared: [{ key: 'dp-topic-4', title: 'Forum', url: 'u', reason: 'topics answer 403' }] },
            hci: { status: 'needs_action', reason: null },
            pt: 'not a course',
          },
        },
        gradescope: { status: 'failed', courses: { ml: { status: 'failed', reason: 'no gradescope session', vanished: [{ key: 'gs-1', kind: 'gradescope', record: { id: 'nyu-ml-gs-hw1', title: 'HW1' } }, { key: 'gs-2' }] } } },
        content: { status: 'needs_ui', courses: { ml: { status: 'needs_ui', reason: 'the content list needs a capture' } } },
        quizzes: 'not an area',
        grades: { status: 'checked' },
      },
      to_read: [
        { key: 'ann-1', area: 'announcements', course: 'ml', kind: 'announcement', action: 'new', title: 'HW5 extended' },
        { key: 'grade-2', area: 'grades', course: 'ml', kind: 'grade', changed: ['score', 3], title: 'HW4' },
        { key: 'file-3', area: 'materials', course: 'ml', kind: 'file', title: 'slides.pdf' },
      ],
    }))
    expect(read.readAt).toBe('2026-12-05T11:13:50+00:00')
    expect(read.entries.map(entry => [entry.key, entry.kind])).toEqual([
      ['nyu-ml-assignment-1', 'changed'],
      ['nyu-ml-quiz-9', 'ambiguous'],
      ['not_read:dp-topic-4', 'not_read'],
      ['needs_action:discussions/hci', 'needs_action'],
      ['vanished:nyu-ml-gs-hw1', 'vanished'],
      ['vanished:gs-2', 'vanished'],
      ['failed:gradescope/ml', 'failed'],
      ['needs_ui:content/ml', 'needs_ui'],
      ['to_read:ann-1', 'to_read'],
      ['to_read:grade-2', 'to_read'],
      ['to_read:file-3', 'to_read'],
    ])
    const lines = read.entries.map(entry => entry.line)
    expect(lines[0]).toBe('changed · assignments/ml · "Homework 5" · record nyu-ml-hw5: due_at: 2026-11-29T23:59:00-05:00 → 2026-12-06T23:59:00-05:00; '
      + 'requirements (text differs); attachments (+1 −0); weight; platform changed due_at')
    expect(lines[1]).toMatch(/^ambiguous · assignments\/ml · "Quiz very long .*…": /u)
    expect(lines[1]).toMatch(/: requirements not compared \(the quiz page needs a rendered list\); candidates nyu-ml-quiz-a$/u)
    expect(lines[3]).toBe('needs_action · discussions/hci: no reason given')
    expect(lines[9]).toBe('to read · grades/ml · grade changed score,  · "HW4" (ack key grade-2)')
    expect(lines[10]).toBe('to read · materials/ml · file  · "slides.pdf" (ack key file-3)')
  })

  it('renders values that are not text, and refuses a file that is not a report', () => {
    const read = outstandingOf(report('2026-12-05T00:00:00Z', [
      { key: 'k', outcome: 'backfill', title: 'T', fields: { points: { before: undefined, after: 10 }, links: { before: ['a'], after: null }, attachments: { added: ['b.pdf'] } } },
      { key: 'new', outcome: 'create', title: 'New quiz' },
    ]))
    expect(read.entries[0]!.line).toBe('backfill · assignments/ml · "T": points: none → 10; links: ["a"] → null; attachments (+1 −0)')
    expect(read.entries[1]!.line).toBe('create · assignments/ml · "New quiz"')
    expect(outstandingOf({ ...report('2026-12-05T00:00:00Z', []), dry_run: true }).dryRun).toBe(true)
    expect(() => outstandingOf([])).toThrow('not a collector report')
    expect(() => outstandingOf({ read_at: 'x' })).toThrow('not a collector report')
  })
})

describe('the verdict on a held run', () => {
  const settings = { listChars: 1000, reportsDir: '/data/courses' }
  const goal = { createdAt: Date.parse('2026-12-05T11:00:00Z') }
  const recorded = Date.parse('2026-12-05T11:40:00Z')
  const fresh = outstandingOf(report('2026-12-05T11:13:50+00:00', [CHANGED, UNCHANGED, CREATE]))

  it('asks for a collector run when there is no usable report of this sync', () => {
    expect(judgeRun({ problem: 'ENOENT' }, {}, recorded, goal, 'daily', settings)).toEqual({
      outstanding: true,
      summary: 'no usable collector-report.json: ENOENT',
      continuation: 'The courses check cannot read collector-report.json: ENOENT. Run courses_run_collector so the check can read this sync\'s result.',
    })
    const stale = judgeRun(outstandingOf(report('2026-12-05T10:23:25+00:00', [])), {}, recorded, goal, 'assignments', settings)
    expect(stale).toMatchObject({ outstanding: true, summary: 'the newest collector-report-assignments.json (collector run at 2026-12-05T10:23:25+00:00) is older than this sync, which started at 2026-12-05T11:00:00.000Z' })
    expect(stale.outstanding && stale.continuation).toContain('Run courses_run_collector with report "assignments"')
    expect(judgeRun({ ...fresh, dryRun: true }, {}, recorded, goal, 'daily', settings)).toMatchObject({ outstanding: true, summary: 'the newest collector-report.json is a dry run' })
  })

  it('lists the outstanding entries with what differs, and how to resolve or account for them', () => {
    const verdict = judgeRun(fresh, {}, recorded, goal, 'daily', settings)
    expect(verdict.outstanding).toBe(true)
    if (!verdict.outstanding) throw new Error('expected outstanding work')
    // The summary (the refusal and the final report) names each open entry with what is left in it.
    expect(verdict.summary).toMatch(new RegExp([
      String.raw`^2 outstanding in collector-report\.json \(collector run at 2026-12-05T11:13:50\+00:00\): changed 1, ambiguous 1\. `,
      String.raw`Open: nyu-ml-assignment-1 \(changed · assignments/ml · "Homework 5" · record nyu-ml-hw5: due_at: .*…\); `,
      String.raw`nyu-ml-quiz-9 \(ambiguous · assignments/ml · .*\)$`,
    ].join(''), 'u'))
    expect(verdict.continuation).toContain('- nyu-ml-assignment-1 · changed · assignments/ml · "Homework 5" · record nyu-ml-hw5: due_at: ')
    // The changed entry carries the courses_observe call built from the report; the ambiguous one has none.
    expect(verdict.continuation).toContain('\n  send: courses_observe {"id":"nyu-ml-hw5","expected_version":3,"url":"","observed":"Collector report of 2026-12-05T11:13:50+00:00: \\"Homework 5\\" as the platform shows it","due_at":"2026-12-06T23:59:00-05:00","requirements":"new"}\n- nyu-ml-quiz-9')
    expect(verdict.continuation).toContain('When the round ends, the check runs the collector again itself if you wrote tasks after this report; run courses_run_collector yourself only to see a result within the round.')
    expect(verdict.continuation).toContain('record why with courses_accept_outstanding')
    const byHand = judgeRun({ ...fresh, entries: [{ key: 'k', kind: 'changed', line: 'l', write: { step: 'send', args: { id: 'r' }, byHand: ['weight: no courses_observe argument writes it'] } }] }, {}, recorded, goal, 'daily', settings)
    expect(byHand).toMatchObject({ continuation: expect.stringContaining('- k · l\n  send: courses_observe {"id":"r"}\n  by hand: weight: no courses_observe argument writes it\n') as string })
  })

  it('accepts an entry with a recorded reason only while the entry is unchanged and a write cannot resolve it', () => {
    const quiz = fresh.entries[1]!
    const change = fresh.entries[0]!
    const accepted = {
      [quiz.key]: { reason: 'the quiz list never renders', fingerprint: fingerprintOf(quiz), at: '2026-12-05T11:30:00Z', refused: 'HTTP 400' },
      [change.key]: { reason: 'old reason', fingerprint: 'stale', at: '2026-12-05T11:30:00Z', refused: 'HTTP 400' },
    }
    // An acceptance of an entry a write resolves, with no refused write behind it, does not count.
    expect(judgeRun(fresh, { [change.key]: { reason: 'r', fingerprint: fingerprintOf(change), at: '2026-12-05T11:30:00Z' } }, recorded, goal, 'daily', settings))
      .toMatchObject({ outstanding: true, summary: expect.stringMatching(/Open: nyu-ml-assignment-1 \(.*\); nyu-ml-quiz-9 \(/u) as string })
    // An acceptance an earlier run recorded does not count: each run accounts for its own entries.
    expect(judgeRun({ ...fresh, entries: [quiz] }, { [quiz.key]: { reason: 'the quiz list never renders', fingerprint: fingerprintOf(quiz), at: '2026-12-04T11:30:00Z', refused: 'HTTP 400' } }, recorded, goal, 'daily', settings))
      .toMatchObject({ outstanding: true })
    expect(judgeRun(fresh, accepted, recorded, goal, 'daily', settings)).toEqual(expect.objectContaining({
      outstanding: true,
      summary: expect.stringMatching(new RegExp(String.raw`^1 outstanding in collector-report\.json \(collector run at 2026-12-05T11:13:50\+00:00\): `
        + String.raw`changed 1; 1 accepted\. Open: nyu-ml-assignment-1 \(changed · `, 'u')) as string,
    }))
    const onlyQuiz = { ...fresh, entries: [quiz] }
    expect(judgeRun(onlyQuiz, accepted, recorded, goal, 'daily', settings)).toEqual({
      outstanding: false,
      summary: 'collector-report.json (collector run at 2026-12-05T11:13:50+00:00) lists nothing outstanding; 1 accepted with a reason: nyu-ml-quiz-9 (the quiz list never renders)',
    })
    expect(judgeRun({ ...fresh, entries: [] }, {}, recorded, goal, 'daily', settings)).toEqual({ outstanding: false, summary: 'collector-report.json (collector run at 2026-12-05T11:13:50+00:00) lists nothing outstanding' })
  })

  it('keeps a clean run open until it saved a courses_record_sync after it began', () => {
    const clean = { ...fresh, entries: [] }
    for (const before of [0, Date.parse('2026-12-04T11:40:00Z')]) {
      const verdict = judgeRun(clean, {}, before, goal, 'daily', settings)
      expect(verdict).toMatchObject({
        outstanding: true,
        summary: 'collector-report.json (collector run at 2026-12-05T11:13:50+00:00) lists nothing outstanding, but this sync, which started at 2026-12-05T11:00:00.000Z, saved no courses_record_sync',
      })
      expect(verdict.outstanding && verdict.continuation).toContain('Call courses_record_sync once now, starting from the report\'s record_sync')
    }
    expect(judgeRun(clean, {}, goal.createdAt, goal, 'daily', settings)).toMatchObject({ outstanding: false })
  })

  it('bounds the list and says where the rest is', () => {
    const many = { ...fresh, entries: Array.from({ length: 200 }, (_, index) => ({ key: `item-${index}`, kind: 'backfill', line: `backfill · assignments/ml · "Item ${index}": ${'x'.repeat(40)}` })) }
    const verdict = judgeRun(many, {}, recorded, goal, 'daily', settings)
    if (!verdict.outstanding) throw new Error('expected outstanding work')
    expect(verdict.continuation.length).toBeLessThan(settings.listChars + 1400)
    expect(verdict.continuation).toMatch(/… and \d+ more \(\/data\/courses\/collector-report.json has every item\)/u)
    expect(verdict.summary.length).toBeLessThan(settings.listChars + 300)
    const tiny = judgeRun({ ...fresh, entries: [{ key: 'k', kind: 'changed', line: 'x'.repeat(2000) }] }, {}, recorded, goal, 'daily', settings)
    expect(tiny.outstanding && tiny.continuation).toContain('x'.repeat(2000))
  })
})

describe('the run time of a report file', () => {
  it('reads read_at, and is 0 for a file without one or that cannot be read', async () => {
    const path = join(dir, 'times.json')
    expect(reportReadAt(path)).toBe(0)
    await writeFile(path, JSON.stringify({ read_at: '2026-12-05T16:48:00Z' }))
    expect(reportReadAt(path)).toBe(Date.parse('2026-12-05T16:48:00Z'))
    await writeFile(path, JSON.stringify({ read_at: 'soon' }))
    expect(reportReadAt(path)).toBe(0)
    await writeFile(path, JSON.stringify(['not a report']))
    expect(reportReadAt(path)).toBe(0)
  })
})

describe('the sync record time', () => {
  it('keeps the newest saved time, and is 0 for a missing, broken or foreign file', async () => {
    const path = syncRecordPath(dir)
    expect(path).toBe(join(dir, 'collector-sync-recorded.json'))
    expect(readSyncRecordedAt(path)).toBe(0)
    await noteSyncRecorded(dir, new Date('2026-12-16T12:59:00Z'))
    expect(readSyncRecordedAt(path)).toBe(Date.parse('2026-12-16T12:59:00Z'))
    await writeFile(path, '{"version":1,')
    expect(readSyncRecordedAt(path)).toBe(0)
    await writeFile(path, JSON.stringify({ version: 2, at: '2026-12-16T12:59:00Z' }))
    expect(readSyncRecordedAt(path)).toBe(0)
    await writeFile(path, JSON.stringify({ version: 1, at: 'soon' }))
    expect(readSyncRecordedAt(path)).toBe(0)
  })
})

describe('the round counter', () => {
  it('counts the first report of a run and any that leaves as much open, the same way for one report judged twice', () => {
    const counts = roundCounter()
    expect(counts('g', { readAt: 'a', open: 5 })).toBe(true)
    expect(counts('g', { readAt: 'b', open: 3 })).toBe(false)
    expect(counts('g', { readAt: 'b', open: 3 })).toBe(false)
    expect(counts('g', { readAt: 'c', open: 3 })).toBe(true)
    expect(counts('other', { readAt: 'a', open: 1 })).toBe(true)
  })
})

describe('refused writes', () => {
  it('reads none from a missing or broken file, skips malformed entries, and keeps the newest refusals', async () => {
    const path = refusalsPath(dir)
    expect(readRefusals(path)).toEqual([])
    await writeFile(path, '{"version":1,')
    expect(readRefusals(path)).toEqual([])
    await writeFile(path, JSON.stringify({ version: 1, refusals: [{ error: 'e', at: 'a', urls: ['u', 3] }, { error: 1 }, 'x'] }))
    expect(readRefusals(path)).toEqual([{ urls: ['u'], error: 'e', at: 'a' }])
    await writeFile(path, JSON.stringify([]))
    expect(readRefusals(path)).toEqual([])
    for (let index = 0; index < MAX_REFUSALS + 3; index += 1) await recordRefusal(dir, { id: `task-${index}` }, `HTTP 400 ${'x'.repeat(600)}`, new Date(0))
    const kept = readRefusals(path)
    expect(kept).toHaveLength(MAX_REFUSALS)
    expect(kept[0]).toMatchObject({ record: 'task-3', urls: [] })
    expect(kept[0]!.error).toHaveLength(500)
  })
})

describe('recorded acceptances', () => {
  it('reads none from a missing file, rejects a foreign file, skips malformed entries, and rethrows other read failures', async () => {
    const path = acceptancesPath(dir, 'daily')
    expect(path).toBe(join(dir, 'collector-report.accepted.json'))
    expect(readAcceptances(path)).toEqual({})
    await writeFile(path, JSON.stringify({ version: 2, accepted: {} }))
    expect(() => readAcceptances(path)).toThrow('not an acceptance file of version 1')
    await writeFile(path, JSON.stringify({ version: 1, accepted: { good: { reason: 'r', fingerprint: 'f', at: 'a' }, bad: { reason: 1 } } }))
    expect(readAcceptances(path)).toEqual({ good: { reason: 'r', fingerprint: 'f', at: 'a' } })
    expect(() => readAcceptances(dir)).toThrow()
  })

  it('records reasons for listed entries, refuses unknown keys, empty reasons and writable work, and drops entries the report no longer lists', async () => {
    const unread = { status: 'needs_action', courses: { dp: { status: 'needs_action', uncompared: [{ key: 'dp-topic-4', title: 'Forum', reason: 'topics answer 403' }] } } }
    await writeReport(report('2026-12-05T11:13:50+00:00', [CHANGED, CREATE], { areas: { discussions: unread } }))
    const path = acceptancesPath(dir, 'daily')
    await writeFile(path, JSON.stringify({ version: 1, accepted: { gone: { reason: 'r', fingerprint: 'f', at: 'a' } } }))
    // A refusal from before this report does not count; one after it, of the quiz's page, does.
    await recordRefusal(dir, { url: CREATE.url }, 'HTTP 400 before the report', new Date('2026-12-05T11:00:00Z'))
    await recordRefusal(dir, { id: 'other-task', url: 'https://elsewhere', source_url: CREATE.url }, 'HTTP 400: ZodError', new Date('2026-12-05T11:20:00Z'))
    const answer = await acceptOutstanding({
      items: [
        { key: 'nyu-ml-quiz-9', reason: ' the service refuses the write ' },
        { key: 'not_read:dp-topic-4', reason: 'the forum answers 403' },
        { key: 'nyu-ml-assignment-1', reason: 'too much work' },
        { key: 'nope', reason: 'x' },
        { key: 'nyu-ml-assignment-1', reason: ' ' },
        { reason: 'no key' },
      ],
    }, { reportsDir: dir }, new Date('2026-12-05T12:00:00Z'))
    expect(answer).toEqual({
      accepted: ['nyu-ml-quiz-9', 'not_read:dp-topic-4'],
      not_listed: ['nope', 'nyu-ml-assignment-1', '(empty key)'],
      note: 'These keys are not outstanding in the report, or had no reason; use the keys exactly as the check lists them.',
      write_instead: ['nyu-ml-assignment-1'],
      write_note: 'A write resolves these entries, and the courses service refused none of their writes since this report: write them with courses_observe (a memo first for record text that is not the platform\'s), then run the collector again.',
      still_outstanding: 1,
    })
    const saved = JSON.parse(await readFile(path, 'utf8')) as { accepted: Record<string, { reason: string; at: string; refused?: string }> }
    expect(Object.keys(saved.accepted)).toEqual(['nyu-ml-quiz-9', 'not_read:dp-topic-4'])
    expect(saved.accepted['nyu-ml-quiz-9']).toEqual(expect.objectContaining({ reason: 'the service refuses the write', at: '2026-12-05T12:00:00.000Z', refused: 'HTTP 400: ZodError' }))
    expect(saved.accepted['not_read:dp-topic-4']).not.toHaveProperty('refused')
    expect(readAcceptances(path)['nyu-ml-quiz-9']?.refused).toBe('HTTP 400: ZodError')
    // The key after a kind prefix finds the entry too, and the answer names it by its listed key; a suffix two entries
    // share finds neither.
    const twice = { status: 'checked', courses: { dp: { status: 'checked', uncompared: [{ key: 'dp-topic-4', title: 'Forum', reason: '403' }], vanished: [{ key: 'dp-topic-4', record: { id: '' } }] } } }
    await writeReport(report('2026-12-05T11:13:50+00:00', [CHANGED, CREATE], { areas: { discussions: unread } }))
    expect(await acceptOutstanding({ items: [{ key: 'dp-topic-4', reason: 'the forum answers 403' }] }, { reportsDir: dir }, new Date('2026-12-05T12:00:30Z')))
      .toMatchObject({ accepted: ['not_read:dp-topic-4'] })
    // Counted as the check counts: acceptances from before the run started do not keep an entry closed.
    expect(await acceptOutstanding({ items: [{ key: 'dp-topic-4', reason: 'the forum answers 403' }] }, { reportsDir: dir }, new Date('2026-12-05T12:00:30Z'), Date.parse('2026-12-05T12:00:10Z')))
      .toMatchObject({ accepted: ['not_read:dp-topic-4'], still_outstanding: 2 })
    await writeReport(report('2026-12-05T11:13:50+00:00', [CHANGED, CREATE], { areas: { discussions: twice } }))
    expect(await acceptOutstanding({ items: [{ key: 'dp-topic-4', reason: 'r' }] }, { reportsDir: dir }, new Date('2026-12-05T12:00:40Z')))
      .toMatchObject({ accepted: [], not_listed: ['dp-topic-4'] })
    await writeReport(report('2026-12-05T11:13:50+00:00', [CHANGED, CREATE], { areas: { discussions: unread } }))
    await recordRefusal(dir, { id: 'nyu-ml-hw5' }, 'HTTP 409', new Date('2026-12-05T12:01:00Z'))
    expect(await acceptOutstanding({ report: 'daily', items: [{ key: 'nyu-ml-assignment-1', reason: 'the service answers HTTP 409' }] }, { reportsDir: dir }, new Date())).toEqual({ accepted: ['nyu-ml-assignment-1'], still_outstanding: 0 })
    await expect(acceptOutstanding({ items: [] }, { reportsDir: dir }, new Date())).rejects.toThrow('items takes 1 to 100 entries')
    await expect(acceptOutstanding({ report: 'assignments', items: [{ key: 'k', reason: 'r' }] }, { reportsDir: dir }, new Date())).rejects.toThrow()
  })
})

type ScriptEntry = string | ((options: GenerateOptions) => string | Promise<string>)

/** Scripted model: each request answers the next text. */
class ScriptedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  constructor(private readonly script: ScriptEntry[]) {
    super()
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const entry = this.script.shift()
    if (entry === undefined) throw new Error('ScriptedAdapter: script exhausted')
    const text = typeof entry === 'function' ? await entry(options) : entry
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** Every text the model received in one request. */
function requestText(request: GenerateOptions): string {
  return request.messages.flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text).join('\n')
}

describe('a held courses sync with the goal service and driver', () => {
  const contexts: Context[] = []
  afterEach(async () => {
    await Promise.allSettled(contexts.splice(0).map(context => context.fiber.dispose()))
  })

  async function mount(script: ScriptEntry[], maxRounds: number, collector?: string) {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(GoalService)
    await ctx.plugin(GoalRoundDriver)
    const api = vi.fn(async () => await Promise.resolve({ id: 'saved', version: 1 }))
    ctx.provide('courses', { api: { call: api }, timeZone: 'America/New_York' } as never)
    if (collector !== undefined) {
      const cookies = async () => await Promise.resolve({ toHeader: 'session=1', cookies: [{ value: '1' }] })
      ctx.provide('headlessBrowserJobBridge', { browser: { keepalivePage: vi.fn(), cookies } } as never)
    }
    await ctx.plugin(ToolCourses, {
      collectorDir: collector ?? '/opt/courses-collector',
      reportsDir: dir,
      completion: { schedules: [{ id: DAILY, report: 'daily' }, { id: SIX_HOURLY, report: 'assignments' }], maxRounds, listChars: 4000 },
    } as ToolCourses.Config)
    await ctx.plugin(AgentLoop, {})
    const adapter = new ScriptedAdapter(script)
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await (await ctx.agents.create({ sessionId: brandString<SessionId>(`courses-hold-${n}`), agentOptions: { provider: 'mock', model: 'mock' } })).agent
    // A manual run names one task; a recurring occurrence comes as a batch, here for the six-hour schedule.
    const deliver = (id: string): void => {
      const framing = id === SIX_HOURLY
        ? `[SCHEDULE REMINDER BATCH]\nreminders_json: ${JSON.stringify([{ schedule_id: id, reminder_prompt: 'Run the six-hour check.' }])}`
        : `[SCHEDULE REMINDER]\nschedule_id_json: ${JSON.stringify(id)}`
      agent.followup(createUserMessage({ content: [{ type: 'text', text: framing }], source: { kind: 'schedule' } }))
    }
    const call = async (name: string, args: unknown) => (await agent.ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [{ type: 'tool-call', id: ToolCallId(name), name, arguments: JSON.stringify(args) }] })).results[0]!.result
    const observe = async (args: unknown) => await call('courses_observe', args)
    const save_memo = async (args: unknown) => await call('courses_save_memo', args)
    const accept = async (args: unknown) => (await agent.ctx.tools.execute({ agent, signal: new AbortController().signal, calls: [{ type: 'tool-call', id: ToolCallId('accept'), name: 'courses_accept_outstanding', arguments: JSON.stringify(args) }] })).results[0]!.result
    const record = async () => await call('courses_record_sync', { detail: 'Assignments lists of 7 courses', checked: ['assignments'], url: 'https://brightspace.nyu.edu/d2l/home' })
    return { ctx, adapter, agent, deliver, accept, observe, save_memo, record, api }
  }

  async function goalWhere(ctx: Context, agent: Parameters<Context['goals']['get']>[0], predicate: (goal: GoalView | undefined) => boolean): Promise<GoalView | undefined> {
    await vi.waitFor(() => {
      expect(predicate(ctx.goals.get(agent))).toBe(true)
    }, { timeout: 5000 })
    return ctx.goals.get(agent)
  }

  it('continues the run with the outstanding entries, refuses completion meanwhile, and completes once the rerun is clean', async () => {
    const later = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString()
    let refusal: unknown
    const test = await mount([
      'I ran the collector and read the changes, but have not written them; the sync is incomplete.',
      async () => {
        try {
          test.ctx.goals.complete(test.agent, test.ctx.goals.get(test.agent)!)
        } catch (error: unknown) {
          refusal = error
        }
        await test.record()
        return 'Wrote both records and ran the collector again.'
      },
    ], 4)
    test.ctx.on('session/event', (session, event) => {
      if (session !== test.agent.session || event.type !== 'turn/end') return
      const turns = session.snapshotEvents().filter(candidate => candidate.type === 'turn/end').length
      // The first turn ran the collector and wrote nothing; the round's rerun after its writes is clean.
      writeReportNow(turns === 1 ? report(later(1), [CHANGED, CREATE, UNCHANGED]) : report(later(2), [UNCHANGED]))
    })
    await writeReport(report('2026-12-04T11:00:00Z', [CHANGED]))
    test.deliver(DAILY)

    const final = await goalWhere(test.ctx, test.agent, goal => goal?.phase === 'complete')

    expect(final).toMatchObject({ objective: heldObjective('daily'), roundsStarted: 1, maxGoalRounds: 4 })
    expect(test.adapter.requests).toHaveLength(2)
    const round = requestText(test.adapter.requests[1]!)
    expect(round).toContain('2 outstanding in collector-report.json')
    expect(round).toContain('- nyu-ml-assignment-1 · changed · assignments/ml · "Homework 5" · record nyu-ml-hw5: due_at: 2026-11-29T23:59:00-05:00 → 2026-12-06T23:59:00-05:00')
    expect(round).toContain('- nyu-ml-quiz-9 · ambiguous')
    expect(round).not.toContain('nyu-ml-assignment-2')
    expect(refusal).toMatchObject({ code: 'GOAL_COMPLETION_REFUSED', message: expect.stringMatching(/Open: nyu-ml-assignment-1 \(changed · .*\); nyu-ml-quiz-9 \(ambiguous · /u) as string })
    expect(test.agent.session.snapshotEvents().flatMap(event => event.type === 'goal/change' ? [event.data.operation] : [])).toEqual(['create', 'complete'])
  })

  it('continues a run whose report is clean until it records the sync, and logs a record time it cannot keep', async () => {
    const test = await mount([
      async () => {
        const held = await goalWhere(test.ctx, test.agent, goal => goal?.phase === 'active')
        writeReportNow(report(new Date(Math.max(Date.now(), held!.createdAt)).toISOString(), [UNCHANGED]))
        return 'Nothing changed.'
      },
      async () => {
        await test.record()
        return 'Recorded the run.'
      },
    ], 4)
    await writeReport(report('2026-12-04T11:00:00Z', [UNCHANGED]))
    test.deliver(DAILY)

    const final = await goalWhere(test.ctx, test.agent, goal => goal?.phase === 'complete')
    expect(final?.roundsStarted).toBe(1)
    expect(requestText(test.adapter.requests[1]!)).toContain('but this sync has not recorded itself: no courses_record_sync was saved since it started at')

    const broken = await mount([], 1)
    await rm(syncRecordPath(dir))
    await mkdir(syncRecordPath(dir))
    const warn = vi.spyOn(broken.ctx.logger, 'warn')
    await expect(broken.record()).resolves.toMatchObject({ value: { id: 'saved' } })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not note the saved record_sync'))
  })

  it('ends a run at its round cap with what is still outstanding', async () => {
    const test = await mount(['first turn', 'round one'], 1)
    // The six-hour run is judged by its own report; the daily report beside it lists nothing.
    await writeReport(report(new Date(Date.now() + 60_000).toISOString(), []))
    await writeFile(join(dir, 'collector-report-assignments.json'), JSON.stringify(report(new Date(Date.now() + 60_000).toISOString(), [CHANGED])))
    test.deliver(SIX_HOURLY)

    const final = await goalWhere(test.ctx, test.agent, goal => goal?.phase === 'blocked')

    expect(final?.objective).toBe(heldObjective('assignments'))
    expect(final?.blockedReason?.code).toBe('round-limit')
    expect(final?.blockedReason?.message).toMatch(/^Goal reached its configured limit of 1 rounds\. Outstanding: 1 outstanding in /u)
    expect(final?.blockedReason?.message)
      .toMatch(/collector-report-assignments\.json .*Open: nyu-ml-assignment-1 \(changed · assignments\/ml · "Homework 5" · .*\)$/u)
    expect(test.adapter.requests).toHaveLength(2)
  })

  it('completes in its first turn when that turn leaves nothing outstanding, and counts accepted entries as accounted for', async () => {
    // The run's own turn reads the report, has its write of the quiz refused, and accepts the entry with that refusal.
    const answers: unknown[] = []
    const test = await mount([
      async () => {
        const held = await goalWhere(test.ctx, test.agent, goal => goal?.phase === 'active')
        writeReportNow(report(new Date(Math.max(Date.now(), held!.createdAt)).toISOString(), [CREATE]))
        answers.push(await test.accept({ items: [{ key: 'nyu-ml-quiz-9', reason: 'the quiz list never renders' }] }))
        test.api.mockRejectedValueOnce(new Error('courses save_task_observation failed with HTTP 400'))
        answers.push(await test.observe({ expected_version: 0, url: CREATE.url, observed: 'Quiz page', course: 'ml', title: 'Quiz', due_at: 'none' }))
        answers.push(await test.accept({ items: [{ key: 'nyu-ml-quiz-9', reason: 'the courses service refuses the quiz with HTTP 400' }] }))
        await test.record()
        return 'Synced; the courses service refuses the quiz.'
      },
    ], 4)
    await writeReport(report('2026-12-04T11:00:00Z', [CREATE]))
    test.deliver(DAILY)

    const final = await goalWhere(test.ctx, test.agent, goal => goal?.phase === 'complete')
    expect(final?.roundsStarted).toBe(0)
    expect(test.adapter.requests).toHaveLength(1)
    expect(answers).toEqual([
      expect.objectContaining({ value: expect.objectContaining({ accepted: [], write_instead: ['nyu-ml-quiz-9'] }) as Record<string, string[]> }),
      expect.objectContaining({ value: { error: 'courses save_task_observation failed with HTTP 400' } }),
      expect.objectContaining({ value: { accepted: ['nyu-ml-quiz-9'], still_outstanding: 0 } }),
    ])
  })

  it('replaces a stopped held goal at the next delivery, and leaves a goal it does not own alone', async () => {
    const test = await mount(['first', 'second', 'third', 'fourth'], 1)
    await writeReport(report('2026-12-04T11:00:00Z', [CHANGED]))
    test.deliver(DAILY)
    const blocked = await goalWhere(test.ctx, test.agent, goal => goal?.phase === 'blocked')
    test.deliver(DAILY)
    const next = await goalWhere(test.ctx, test.agent, goal => goal !== undefined && goal.id !== blocked?.id)
    expect(next?.objective).toBe(heldObjective('daily'))
    await goalWhere(test.ctx, test.agent, goal => goal?.phase === 'blocked')
    const operations = test.agent.session.snapshotEvents().flatMap(event => event.type === 'goal/change' ? [event.data.operation] : [])
    expect(operations).toEqual(['create', 'block', 'clear', 'create', 'block'])

    const other = await mount(['own goal turn'], 1)
    const own = other.ctx.goals.create(other.agent, { objective: 'Owner goal', maxGoalRounds: 1 })
    other.ctx.goals.pause(other.agent, own)
    const warn = vi.spyOn(other.ctx.logger, 'warn')
    other.deliver(DAILY)
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('is not held open: another goal is current'))
    })
    expect(other.ctx.goals.get(other.agent)?.objective).toBe('Owner goal')
    // Outside a held run every recorded acceptance counts toward what stays open: under another goal, with no goal,
    // and with no agent.
    await writeReport(report('2026-12-04T11:00:00Z', [CHANGED]))
    await expect(other.accept({ items: [{ key: 'nope', reason: 'r' }] })).resolves.toMatchObject({ value: { still_outstanding: 1 } })
    const bare = await mount([], 1)
    await expect(bare.accept({ items: [{ key: 'nope', reason: 'r' }] })).resolves.toMatchObject({ value: { still_outstanding: 1 } })
    const direct = await other.ctx.tools.execute({ signal: new AbortController().signal, calls: [{ type: 'tool-call', id: ToolCallId('root'), name: 'courses_accept_outstanding', arguments: JSON.stringify({ items: [{ key: 'nope', reason: 'r' }] }) }] })
    expect(direct.results[0]?.result).toMatchObject({ value: { still_outstanding: 1 } })
  })

  it('joins a held run that is still running, and warns when a delivery has no live agent', async () => {
    const test = await mount(['round one'], 1)
    await writeReport(report('2026-12-04T11:00:00Z', [CHANGED]))
    const info = vi.spyOn(test.ctx.logger, 'info')
    const warn = vi.spyOn(test.ctx.logger, 'warn')
    test.ctx.goals.create(test.agent, { objective: heldObjective('daily'), maxGoalRounds: 1 })
    openHeldRun(test.ctx, test.agent, { id: DAILY, report: 'daily' }, { maxRounds: 1 })
    expect(info).toHaveBeenCalledWith(expect.stringContaining('joins the held run'))

    const orphan = await createLiveSession(test.ctx, { id: brandString<SessionId>(`courses-orphan-${n}`) })
    orphan.append('user/message', createUserMessage({ content: [{ type: 'text', text: `schedule_id_json: ${JSON.stringify(DAILY)}` }], source: { kind: 'schedule' } }), { surfaceOp: 'append' })
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not hold schedule'))
    })
    await goalWhere(test.ctx, test.agent, goal => goal?.phase === 'blocked')
  })

  it('keeps only refused task writes, and a refusal it cannot keep costs only a log line', async () => {
    const test = await mount([], 1)
    const warn = vi.spyOn(test.ctx.logger, 'warn')
    test.api.mockRejectedValueOnce(new Error('memo refused'))
    await expect(test.save_memo({ title: 'note' })).resolves.toMatchObject({ value: { error: 'memo refused' } })
    expect(readRefusals(refusalsPath(dir))).toEqual([])
    await mkdir(refusalsPath(dir))
    test.api.mockRejectedValueOnce(new Error('HTTP 400'))
    await expect(test.observe({ id: 'task-1', expected_version: 2, url: 'https://x', observed: 'page', due_at: 'none' })).resolves.toMatchObject({ value: { error: 'HTTP 400' } })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not keep the refusal of save_task_observation'))
  })

  it('answers a task update that contradicts the held run\'s report with the platform values, and sends one that agrees', async () => {
    const item = { ...CHANGED, evidence: { due_at: '2026-12-06T23:59:00-05:00', opens_at: null } }
    const answers: unknown[] = []
    const test = await mount([
      async () => {
        await goalWhere(test.ctx, test.agent, goal => goal?.phase === 'active')
        const page = { id: 'nyu-ml-hw5', expected_version: 3, url: 'https://x', observed: 'page' }
        answers.push(await test.observe({ ...page, due_at: '2026-11-29T23:59', opens_at: 'none' }))
        answers.push(await test.observe({ ...page, due_at: '2026-12-06T23:59', opens_at: 'none' }))
        await rm(join(dir, 'collector-report.json'))
        answers.push(await test.observe({ ...page, due_at: '2026-01-01T00:00' }))
        return 'done'
      },
    ], 1)
    await writeReport(report('2026-12-04T11:00:00Z', [item]))
    const warn = vi.spyOn(test.ctx.logger, 'warn')
    test.deliver(DAILY)
    await vi.waitFor(() => {
      expect(answers).toHaveLength(3)
    })
    expect(answers[0]).toMatchObject({ value: { error: 'Not saved: due_at "2026-11-29T23:59:00-05:00" is not what the platform shows in the collector report '
      + 'of 2026-12-04T11:00:00Z ("2026-12-06T23:59:00-05:00"): send that value, or leave due_at out.' } })
    expect(answers[1]).toMatchObject({ value: { id: 'saved' } })
    expect(answers[2]).toMatchObject({ value: { id: 'saved' } })
    expect(test.api).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the write check could not read collector-report.json'))
    // Outside a held run the check does not apply.
    const bare = await mount([], 1)
    await writeReport(report('2026-12-04T11:00:00Z', [item]))
    await expect(bare.observe({ id: 'nyu-ml-hw5', expected_version: 3, url: 'https://x', observed: 'page', due_at: '2026-11-29T23:59' })).resolves.toMatchObject({ value: { id: 'saved' } })
  })

  it('reruns the collector itself after the round\'s writes, and counts a round toward the cap only when it left as much open', async () => {
    // The launcher copies the report the test prepared into the path the run names, and logs each run.
    const collector = join(dir, 'collector')
    await mkdir(collector, { recursive: true })
    await writeFile(join(collector, 'courses-collector-daily.sh'), '#!/bin/sh\ncp "$(dirname "$0")/next.json" "$2" && echo run >> "$(dirname "$0")/runs.log" && echo digest\n', { mode: 0o755 })
    // Each prepared report is stamped before the round's write, so the write is newer than the report it replaces.
    const prepare = async (entries: unknown[]): Promise<void> => {
      writeFileSync(join(collector, 'next.json'), JSON.stringify(report(new Date().toISOString(), entries)))
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    const second = { ...CHANGED, key: 'nyu-ml-assignment-2', record: { ...CHANGED.record, id: 'nyu-ml-hw6' } }
    const write = async () => await test.observe({ id: 'nyu-ml-hw5', expected_version: 3, url: 'https://x', observed: 'page', title: 'Homework 5' })
    const test = await mount([
      async () => {
        await goalWhere(test.ctx, test.agent, goal => goal?.phase === 'active')
        writeReportNow(report(new Date().toISOString(), [CHANGED, second]))
        await new Promise(resolve => setTimeout(resolve, 5))
        await prepare([CHANGED, second])
        await write()
        await test.save_memo({ title: 'A memo is not a task write' })
        return 'first turn: wrote, did not rerun'
      },
      async () => {
        await prepare([CHANGED])
        await write()
        return 'round one: one more written'
      },
      async () => {
        await prepare([CHANGED])
        await write()
        return 'round two: nothing more resolved'
      },
    ], 1, collector)
    await writeReport(report('2026-12-04T11:00:00Z', [CHANGED]))
    const info = vi.spyOn(test.ctx.logger, 'info')
    test.deliver(DAILY)

    const final = await goalWhere(test.ctx, test.agent, goal => goal?.phase === 'blocked')
    expect(final).toMatchObject({ roundsStarted: 2, maxGoalRounds: 2 })
    expect((await readFile(join(collector, 'runs.log'), 'utf8')).trim().split('\n')).toHaveLength(3)
    const operations = test.agent.session.snapshotEvents().flatMap(event => event.type === 'goal/change' ? [event.data.operation] : [])
    expect(operations).toEqual(['create', 'edit', 'block'])
    const lines = info.mock.calls.map(call => String(call[0]))
    expect(lines).toContainEqual(expect.stringMatching(/^tool-courses: task writes up to .* are newer than collector-report\.json;/u))
    expect(lines).toContainEqual(expect.stringMatching(/^tool-courses: the collector run for goal .* rewrote collector-report\.json$/u))
  })

  it('logs a collector rerun that fails, and judges the run on the report it has', async () => {
    const collector = join(dir, 'broken-collector')
    await mkdir(collector, { recursive: true })
    await writeFile(join(collector, 'courses-collector-daily.sh'), '#!/bin/sh\necho down >&2\nexit 3\n', { mode: 0o755 })
    const test = await mount([
      async () => {
        await goalWhere(test.ctx, test.agent, goal => goal?.phase === 'active')
        writeReportNow(report(new Date().toISOString(), [CHANGED]))
        await new Promise(resolve => setTimeout(resolve, 5))
        await test.observe({ id: 'nyu-ml-hw5', expected_version: 3, url: 'https://x', observed: 'page', title: 'Homework 5' })
        return 'wrote'
      },
    ], 1, collector)
    const warn = vi.spyOn(test.ctx.logger, 'warn')
    test.deliver(DAILY)
    await vi.waitFor(() => {
      const failed = /^tool-courses: the collector run for goal .* failed: The collector exited with 3: down/u
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(failed))
    })
  })

  it('answers a failed acceptance as an error, and names the call', async () => {
    const test = await mount([], 1)
    await expect(test.accept({ items: [{ key: 'k', reason: 'r' }] })).resolves.toMatchObject({ value: { error: expect.stringContaining('collector-report.json') as string } })
    const tool = test.ctx.tools.get('courses_accept_outstanding')
    expect(tool?.presentCall?.({ items: [{ key: 'a', reason: 'b' }, { key: 'c', reason: 'd' }] })).toEqual({ card: 'generic', title: 'Accept 2 outstanding course entries', kind: 'edit' })
  })

  it('judges only goals it owns, and reports a missing report as outstanding work', () => {
    const goal: GoalView = { id: brandString<GoalId>('goal-x'), revision: 1, objective: heldObjective('daily'), phase: 'active', maxGoalRounds: 2, roundsStarted: 0, createdAt: 1, updatedAt: 1, activation: 'armed' }
    expect(evaluateHeldRun(goal, { listChars: 1000, reportsDir: dir })).toMatchObject({ outstanding: true, summary: expect.stringContaining('no usable collector-report.json') as string })
    expect(evaluateHeldRun({ ...goal, objective: 'other' }, { listChars: 1000, reportsDir: dir })).toBeUndefined()
  })

  it('fails loud at load on held schedules without a collector or with a repeated id', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    const completion = { schedules: [{ id: DAILY, report: 'daily' }], maxRounds: 2, listChars: 2000 }
    await expect(ctx.plugin(ToolCourses, { completion } as ToolCourses.Config)).rejects.toThrow('completion.schedules needs collectorDir')
    await expect(ctx.plugin(ToolCourses, { collectorDir: '/opt/c', completion: { ...completion, schedules: [completion.schedules[0], completion.schedules[0]] } } as ToolCourses.Config))
      .rejects.toThrow('completion.schedules repeats a schedule id')
    expect(() => ToolCourses.Config({ completion: { schedules: [{ id: 'daily', report: 'daily' }] } } as ToolCourses.Config)).toThrow()
    const fiber = await ctx.plugin(ToolCourses, { collectorDir: '/opt/c', completion } as ToolCourses.Config)
    expect(ctx.tools.get('courses_accept_outstanding')).toBeDefined()
    await fiber.dispose()
  })
})
