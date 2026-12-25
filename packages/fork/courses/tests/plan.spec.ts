import { describe, expect, it } from 'vitest'
import { type SyncHealth, type TaskSummary } from '../src/index.ts'
import { currentStep, lateWindowEnd, outlook, OUTLOOK_ROWS, planReminders, planSyncNotice, renderReminders, renderSyncFailing, renderSyncRecovered, reminderKey, upcoming } from '../src/plan.ts'
import { failureReason, parseHealth, parseTasks, shortCourse } from '../src/records.ts'
import { inWindow, span, stamp } from '../src/time.ts'

const ZONE = 'America/New_York'
const H = 3_600_000
/** 2026-11-02 12:00 EST. */
const NOW = Date.parse('2026-11-02T12:00:00-05:00')
const RULES = { beforeHours: [72, 24, 6, 2], lateBeforeHours: [24, 6, 2] }

function task(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: 'fall-x-hw1', version: 3, title: 'Homework 1', courseId: 'fall-x', course: 'Example Course', parentId: null, parentTitle: null,
    partsDone: null, partsTotal: null, dueAt: NOW + 5 * H, lateAt: null, closesAt: null, certainty: 'confirmed', progress: 'not_started',
    percent: null, submission: 'not_submitted', submissionVerified: true, remainingWork: null, checkedAt: NOW - 24 * H, links: [],
    ...overrides,
  }
}

const OK: SyncHealth = { status: 'ok', latestRunAt: NOW - H, lastCleanAt: NOW - H, failedRuns: 0, lastSyncedAt: NOW - H, failedSinceSynced: 0, latestRunId: 'run-1' }

describe('reminder steps', () => {
  it('picks the smallest checkpoint already crossed, keyed by phase, task, deadline, and checkpoint', () => {
    const step = currentStep(task({ dueAt: NOW + 5 * H }), NOW, RULES)
    expect(step).toEqual({ key: reminderKey('due', 'fall-x-hw1', NOW + 5 * H, 6), phase: 'due', checkpoint: 6, deadline: NOW + 5 * H })
    expect(step?.key).toBe(`due|fall-x-hw1|${new Date(NOW + 5 * H).toISOString()}|6`)
    expect(currentStep(task({ dueAt: NOW + 100 * H }), NOW, RULES)).toBeUndefined()
    expect(currentStep(task({ dueAt: NOW + 72 * H }), NOW, RULES)?.checkpoint).toBe(72)
  })

  it('skips submitted, completed, and undated tasks', () => {
    expect(currentStep(task({ submission: 'submitted' }), NOW, RULES)).toBeUndefined()
    expect(currentStep(task({ progress: 'completed' }), NOW, RULES)).toBeUndefined()
    expect(currentStep(task({ dueAt: null }), NOW, RULES)).toBeUndefined()
  })

  it('counts a task without a due date down to when the platform closes it, at the checkpoints of an on-time deadline', () => {
    const quiz = task({ id: 'quiz', title: 'Quiz 4', dueAt: null, closesAt: NOW + 20 * H, certainty: 'unknown' })
    expect(currentStep(quiz, NOW, RULES)).toEqual({ key: reminderKey('due', 'quiz', NOW + 20 * H, 24), phase: 'due', checkpoint: 24, deadline: NOW + 20 * H })
    expect(currentStep(quiz, NOW - 60 * H, RULES)).toBeUndefined()
    expect(currentStep(quiz, NOW + 21 * H, RULES)).toBeUndefined()
    expect(currentStep({ ...quiz, submission: 'submitted' }, NOW, RULES)).toBeUndefined()
    expect(currentStep({ ...quiz, lateAt: NOW + 5 * H }, NOW, RULES)).toMatchObject({ phase: 'due', checkpoint: 6, deadline: NOW + 5 * H })
    expect(upcoming([quiz], NOW, RULES, 5)).toMatchObject([{ phase: 'due', deadline: NOW + 20 * H, nextAt: NOW + 14 * H }])
    expect(outlook([quiz], new Set(), NOW).map(row => row.task.id)).toEqual(['quiz'])
    const context = { now: NOW, timeZone: ZONE, urgentWithinHours: 2, health: OK, staleHours: 24 }
    const note = renderReminders(planReminders([quiz], NOW, RULES, () => false), context)
    expect(note.title).toBe('⏰ 课程 DDL 提醒：1 项快到截止')
    expect(note.body).toContain(`• Example Course · Quiz 4 — ${stamp(NOW + 20 * H, ZONE)} 截止（平台没写截止日期，这是关闭时间），还剩 20 小时`)
  })

  it('reports a missed deadline at once while the late window is open, then at the late checkpoints before its end', () => {
    const missed = task({ dueAt: NOW - 13 * H, lateAt: NOW + 34 * H })
    expect(currentStep(missed, NOW, RULES)).toMatchObject({ phase: 'late', checkpoint: 'open', deadline: NOW + 34 * H })
    expect(currentStep(missed, NOW + 11 * H, RULES)).toMatchObject({ phase: 'late', checkpoint: 24 })
    expect(currentStep(missed, NOW + 33 * H, RULES)).toMatchObject({ phase: 'late', checkpoint: 2 })
    expect(currentStep(missed, NOW + 35 * H, RULES)).toBeUndefined()
  })

  it('uses the earlier of late_at and closes_at that is still ahead as the end of the late window', () => {
    expect(lateWindowEnd(task({ lateAt: NOW + 2 * H, closesAt: NOW + 9 * H }), NOW)).toBe(NOW + 2 * H)
    expect(lateWindowEnd(task({ lateAt: NOW - 2 * H, closesAt: NOW + 9 * H }), NOW)).toBe(NOW + 9 * H)
    expect(lateWindowEnd(task({ lateAt: NOW - 2 * H }), NOW)).toBeNull()
  })

  it('plans only keys that were not sent, late ones first', () => {
    const tasks = [task({ id: 'a', dueAt: NOW + 20 * H }), task({ id: 'b', dueAt: NOW - H, lateAt: NOW + 30 * H }), task({ id: 'c', dueAt: NOW + 3 * H })]
    const sent = new Set([reminderKey('due', 'c', NOW + 3 * H, 6)])
    expect(planReminders(tasks, NOW, RULES, key => sent.has(key)).map(reminder => reminder.task.id)).toEqual(['b', 'a'])
  })

  it('reminds of submitted work the owner reopened, before the deadline, in the late window, and in the outlook', () => {
    const reopened = task({ submission: 'submitted', submissionVerified: true, progress: 'reopened' })
    expect(currentStep(reopened, NOW, RULES)).toMatchObject({ phase: 'due', checkpoint: 6 })
    expect(currentStep({ ...reopened, dueAt: NOW - H, lateAt: NOW + 5 * H }, NOW, RULES)).toMatchObject({ phase: 'late', checkpoint: 6 })
    expect(upcoming([reopened], NOW, RULES, 5)).toHaveLength(1)
    expect(outlook([reopened], new Set(), NOW)).toHaveLength(1)
    expect(currentStep({ ...reopened, progress: 'in_progress' }, NOW, RULES)).toBeUndefined()
  })

  it('starts over when the deadline moves', () => {
    const before = currentStep(task({ dueAt: NOW + 5 * H }), NOW, RULES)
    const moved = currentStep(task({ dueAt: NOW + 5.5 * H }), NOW, RULES)
    expect(before?.key).not.toBe(moved?.key)
  })
})

describe('reminder message', () => {
  it('lists late windows first, folds open parts into their parent, and says how to answer', () => {
    const parent = task({ id: 'hw3', title: 'Homework 3', dueAt: NOW - 13 * H, lateAt: NOW + 34 * H })
    const part = (id: string, title: string): TaskSummary => task({ id, title, parentId: 'hw3', parentTitle: 'Homework 3', dueAt: NOW - 13 * H, lateAt: NOW + 34 * H })
    const lab = task({ id: 'lab5', title: 'Lab 2', course: 'Other Course', dueAt: NOW + 5 * H, progress: 'partial', percent: 40 })
    const planned = planReminders([parent, part('hw3-w', 'Written'), part('hw3-p', 'Programming'), lab], NOW, RULES, () => false)
    const note = renderReminders(planned, { now: NOW, timeZone: ZONE, urgentWithinHours: 2, health: OK, staleHours: 24 })
    expect(note.title).toBe('⚠️ 课程 DDL：1 项已过准时截止，迟交窗口还开着；另有 1 项快到截止')
    expect(note.body).toBe([
      '⚠️ 准时截止已过，迟交还来得及：',
      `• Example Course · Homework 3（还没交的部分：Written、Programming） — 准时截止 ${stamp(NOW - 13 * H, ZONE)} 已过，迟交截止 ${stamp(NOW + 34 * H, ZONE)}，还剩 34 小时`,
      '',
      '⏰ 快到截止：',
      `• Other Course · Lab 2 — ${stamp(NOW + 5 * H, ZONE)} 截止，还剩 5 小时，进度：做了一部分 40%`,
      '',
      '做完了在 app 里打勾就行，不用回我。',
    ].join('\n'))
    expect(note.kinds).toEqual(['courses.deadline.late', 'courses.deadline.due'])
    expect(note.urgent).toBe(false)
  })

  it('names the parent of a part reminded alone, marks tentative dates, and is urgent near the deadline', () => {
    const part = task({ id: 'p', title: 'Written', parentId: 'gone', parentTitle: 'Homework 9', dueAt: NOW + 1.5 * H, certainty: 'tentative' })
    const planned = planReminders([part], NOW, RULES, () => false)
    const note = renderReminders(planned, { now: NOW, timeZone: ZONE, urgentWithinHours: 2, health: null, staleHours: 24 })
    expect(note.body).toContain(`• Example Course · Homework 9 · Written — ${stamp(NOW + 1.5 * H, ZONE)} 截止（日期待确认），还剩 1 小时`)
    expect(note.urgent).toBe(true)
    expect(renderReminders(planned, { now: NOW, timeZone: ZONE, urgentWithinHours: 0, health: null, staleHours: 24 }).urgent).toBe(false)
  })

  it('says how old the records may be when the last sync is staleHours old', () => {
    const synced = Date.parse('2026-10-28T18:16:00-04:00')
    const health: SyncHealth = { status: 'failing', latestRunAt: NOW - H, lastCleanAt: synced - 50 * H, failedRuns: 20, lastSyncedAt: synced, failedSinceSynced: 14, latestRunId: 'run-9' }
    const planned = planReminders([task()], NOW, RULES, () => false)
    const note = renderReminders(planned, { now: NOW, timeZone: ZONE, urgentWithinHours: 2, health, staleHours: 24 })
    expect(note.body).toContain('（课程记录可能过时：最近一次同步在 10/28 周三 18:16，之后 14 次同步失败；新作业和提交状态可能没更新。）')
  })

  it('adds no stale line when a degraded or failed run follows a recent sync, however old the last clean run', () => {
    const planned = planReminders([task()], NOW, RULES, () => false)
    for (const status of ['degraded', 'failing']) {
      const health: SyncHealth = { status, latestRunAt: NOW - H, lastCleanAt: NOW - 150 * H, failedRuns: 29, lastSyncedAt: NOW - 7 * H, failedSinceSynced: 1, latestRunId: 'run-9' }
      expect(renderReminders(planned, { now: NOW, timeZone: ZONE, urgentWithinHours: 2, health, staleHours: 24 }).body).not.toContain('可能过时')
    }
  })
})

describe('outlook after the reminders', () => {
  const named = (id: string, title: string, overrides: Partial<TaskSummary> = {}): TaskSummary => task({ id, title, ...overrides })
  const render = (tasks: TaskSummary[], reminded: TaskSummary[]) => renderReminders(
    planReminders(reminded, NOW, RULES, () => false),
    { now: NOW, timeZone: ZONE, urgentWithinHours: 2, health: null, staleHours: 24, tasks },
  )

  it('lists the other unfinished tasks due within 72 hours after the triggered one, soonest first, late windows marked', () => {
    const trigger = named('trigger', 'Playtest', { course: 'Game Course', dueAt: NOW + 20 * H })
    const tonight = named('tonight', 'Quiz', { course: 'Language Course', dueAt: NOW + 12 * H })
    const missed = named('missed', 'HW3', { course: 'Learning Course', dueAt: NOW - 14 * H, lateAt: NOW + 34 * H })
    const later = named('later', 'Essay', { course: 'Game Course', dueAt: NOW + 70 * H })
    const tooFar = named('far', 'Project', { dueAt: NOW + 73 * H })
    const done = named('done', 'Done', { dueAt: NOW + 5 * H, submission: 'submitted' })
    const closed = named('closed', 'Closed', { dueAt: NOW - 30 * H })
    const undated = named('undated', 'Undated', { dueAt: null })
    const note = render([trigger, tonight, missed, later, tooFar, done, closed, undated], [trigger])
    expect(note.title).toBe('⏰ 课程 DDL 提醒：1 项快到截止')
    const sections = note.body.split('\n\n')
    expect(sections[0]).toContain('Game Course · Playtest')
    expect(sections[0]).not.toContain('Quiz')
    expect(sections[1]).toBe([
      '接下来 72 小时内还有（按截止时间）：',
      `• Language Course · Quiz — ${stamp(NOW + 12 * H, ZONE)} 截止，还剩 12 小时`,
      `⚠️ Learning Course · HW3 — 准时截止 ${stamp(NOW - 14 * H, ZONE)} 已过，迟交截止 ${stamp(NOW + 34 * H, ZONE)}，还剩 34 小时`,
      `• Game Course · Essay — ${stamp(NOW + 70 * H, ZONE)} 截止，还剩 2 天 22 小时`,
    ].join('\n'))
    expect(sections.at(-1)).toBe('做完了在 app 里打勾就行，不用回我。')
  })

  it('shows at most six rows and counts the rest', () => {
    const trigger = named('trigger', 'Trigger', { dueAt: NOW + 20 * H })
    const others = Array.from({ length: 9 }, (_, n) => named(`o${n}`, `Other ${n}`, { dueAt: NOW + (21 + n) * H }))
    const section = render([trigger, ...others], [trigger]).body.split('\n\n')[1]!.split('\n')
    expect(OUTLOOK_ROWS).toBe(6)
    expect(section).toHaveLength(1 + 6 + 1)
    expect(section[1]).toContain('Other 0')
    expect(section[6]).toContain('Other 5')
    expect(section.at(-1)).toBe('另有 3 项')
  })

  it('leaves the outlook out when nothing else is open, and never lists a reminded task or its folded parts again', () => {
    const parent = named('hw', 'Homework', { dueAt: NOW + 20 * H })
    const part = named('hw-w', 'Written', { dueAt: NOW + 20 * H, parentId: 'hw', parentTitle: 'Homework' })
    const note = render([parent, part], [parent, part])
    expect(note.body).not.toContain('接下来')
    const other = named('other', 'Other', { dueAt: NOW + 30 * H })
    const otherPart = named('other-p', 'Part', { dueAt: NOW + 30 * H, parentId: 'other', parentTitle: 'Other' })
    expect(outlook([parent, part, other, otherPart], new Set(['hw', 'hw-w']), NOW).map(row => row.task.id)).toEqual(['other'])
  })

  it('is not counted as reminded: the listed tasks keep their own checkpoints', () => {
    const trigger = named('trigger', 'Trigger', { dueAt: NOW + 20 * H })
    const listed = named('listed', 'Listed', { dueAt: NOW + 30 * H })
    expect(outlook([trigger, listed], new Set(['trigger']), NOW).map(row => row.task.id)).toEqual(['listed'])
    expect(planReminders([listed], NOW + 8 * H, RULES, () => false).map(reminder => reminder.task.id)).toEqual(['listed'])
  })
})

describe('time labels', () => {
  it('writes New York wall time and the time left', () => {
    expect(stamp(Date.parse('2026-11-02T22:00:00-05:00'), ZONE)).toBe('11/2 周一 22:00')
    expect(span(30 * 60_000)).toBe('不到 1 小时')
    expect(span(47 * H + 59 * 60_000)).toBe('47 小时')
    expect(span(50 * H)).toBe('2 天 2 小时')
    expect(span(72 * H)).toBe('3 天')
    expect(span(-1)).toBe('已过')
  })
})

describe('upcoming list', () => {
  it('shows each open deadline with the next checkpoint, soonest first', () => {
    const rows = upcoming([task({ id: 'far', dueAt: NOW + 100 * H }), task({ id: 'late', dueAt: NOW - H, lateAt: NOW + 3 * H }), task({ id: 'done', submission: 'submitted' })], NOW, RULES, 10)
    expect(rows.map(row => [row.task.id, row.phase, row.deadline, row.nextAt])).toEqual([
      ['late', 'late', NOW + 3 * H, NOW + H],
      ['far', 'due', NOW + 100 * H, NOW + 28 * H],
    ])
  })
})

describe('sync alert', () => {
  const rules = { statuses: ['failing', 'missing'], staleHours: 24, repeatHours: 24 }
  const failing: SyncHealth = { status: 'failing', latestRunAt: NOW - H, lastCleanAt: NOW - 100 * H, failedRuns: 9, lastSyncedAt: NOW - 30 * H, failedSinceSynced: 4, latestRunId: 'run-4' }
  const idle = { active: false, alertedAt: null, cleanAt: null }

  it('alerts once the last sync is staleHours old, then at most every repeatHours', () => {
    expect(planSyncNotice({ ...failing, lastSyncedAt: NOW - 10 * H }, NOW, idle, rules)).toBeNull()
    expect(planSyncNotice(failing, NOW, idle, rules)).toBe('failing')
    expect(planSyncNotice({ ...failing, lastSyncedAt: null }, NOW, idle, rules)).toBe('failing')
    const alerted = { active: true, alertedAt: NOW, cleanAt: failing.lastSyncedAt }
    expect(planSyncNotice(failing, NOW + 23 * H, alerted, rules)).toBeNull()
    expect(planSyncNotice(failing, NOW + 24 * H, alerted, rules)).toBe('failing')
  })

  it('tells the recovery once, on a newer sync, degraded or clean; a status change alone ends nothing', () => {
    const alerted = { active: true, alertedAt: NOW, cleanAt: failing.lastSyncedAt }
    expect(planSyncNotice({ ...failing, status: 'ok', lastSyncedAt: NOW + H }, NOW + 2 * H, alerted, rules)).toBe('recovered')
    expect(planSyncNotice({ ...failing, status: 'degraded', lastSyncedAt: NOW + H }, NOW + 2 * H, alerted, rules)).toBe('recovered')
    expect(planSyncNotice({ ...failing, status: 'degraded' }, NOW + 2 * H, alerted, rules)).toBeNull()
    expect(planSyncNotice({ ...failing, lastSyncedAt: NOW + H }, NOW + 2 * H, { ...alerted, cleanAt: null }, rules)).toBe('recovered')
    expect(planSyncNotice({ ...failing, lastSyncedAt: null }, NOW + 2 * H, { ...alerted, cleanAt: null }, rules)).toBeNull()
    expect(planSyncNotice({ ...failing, status: 'ok' }, NOW, idle, rules)).toBeNull()
    expect(planSyncNotice({ ...failing, status: 'degraded' }, NOW, idle, rules)).toBeNull()
  })

  it('does not contradict itself across a degraded run between failing ones (2026-11-12)', () => {
    const lastClean = Date.parse('2026-11-06T07:55:00-05:00')
    const degradedRun = Date.parse('2026-11-12T11:28:32-05:00')
    const failingRun = Date.parse('2026-11-12T17:58:29-05:00')
    const alerted = { active: true, alertedAt: Date.parse('2026-11-11T09:16:59-05:00'), cleanAt: lastClean }
    const degraded: SyncHealth = { status: 'degraded', latestRunAt: degradedRun, lastCleanAt: lastClean, failedRuns: 28, lastSyncedAt: degradedRun, failedSinceSynced: 0, latestRunId: 'partial' }
    expect(planSyncNotice(degraded, Date.parse('2026-11-12T11:51:04-05:00'), alerted, rules)).toBe('recovered')
    expect(renderSyncRecovered(degraded, ZONE).body).toBe('11/12 周四 11:28 同步成功，课程记录又能更新了。')
    const recovered = { active: false, alertedAt: alerted.alertedAt, cleanAt: degradedRun }
    const blocked: SyncHealth = { ...degraded, status: 'failing', latestRunAt: failingRun, failedRuns: 29, failedSinceSynced: 1, latestRunId: 'iab' }
    expect(planSyncNotice(blocked, Date.parse('2026-11-12T18:21:03-05:00'), recovered, rules)).toBeNull()
    expect(planSyncNotice(blocked, degradedRun + 24 * H, recovered, rules)).toBe('failing')
  })

  it('names the last sync, the failures since, and the reason', () => {
    const note = renderSyncFailing(failing, 'Built-in browser unavailable', NOW, ZONE)
    expect(note.title).toBe('⚠️ 课程同步已经 30 小时没成功了')
    expect(note.body).toBe([
      `最近一次成功同步：${stamp(NOW - 30 * H, ZONE)}。`,
      `之后失败 4 次，最近一次在 ${stamp(NOW - H, ZONE)}。`,
      '原因：Built-in browser unavailable',
      'DDL 提醒照旧按现有记录发，但新作业和提交状态可能没更新。',
    ].join('\n'))
    expect(renderSyncRecovered({ ...failing, lastSyncedAt: NOW }, ZONE)).toEqual({ title: '✅ 课程同步恢复了', body: `${stamp(NOW, ZONE)} 同步成功，课程记录又能更新了。`, kinds: ['courses.sync.recovered'], urgent: false })
  })
})

describe('wire parsing', () => {
  it('reads task summaries, skipping other kinds, with times as epoch milliseconds', () => {
    const [row] = parseTasks([
      { kind: 'memo', id: 'm' },
      {
        kind: 'task', id: 't', version: 2, title: 'Lab', course_name: 'Example Course — CS-UY 0000 A', due_at: '2026-11-02T23:59:00-05:00',
        late_at: null, deadline_certainty: 'confirmed', progress_status: 'partial', submission_status: 'not_submitted', submission_verified: true,
        last_checked_at: null, updated_at: '2026-11-01T10:00:00Z', source_links: [{ label: 'Page', url: 'https://example.edu/x', kind: 'source' }], extra: 1,
      },
    ])
    expect(row).toMatchObject({ id: 't', course: 'Example Course', dueAt: Date.parse('2026-11-02T23:59:00-05:00'), lateAt: null, checkedAt: Date.parse('2026-11-01T10:00:00Z'), links: [{ label: 'Page', url: 'https://example.edu/x' }] })
    expect(() => parseTasks([{ kind: 'task', id: 't', title: 'no version' }])).toThrow()
  })

  it('reads the sync health and the newest run id', () => {
    expect(parseHealth({ health: { status: 'failing', latest_run_at: '2026-11-01T14:01:58Z', last_clean_run_at: '2026-10-28T22:16:34.979Z', failed_runs_since_clean: 14, last_synced_run_at: '2026-10-31T16:28:32.655Z', failed_runs_since_synced: 3 }, items: [{ id: 'run-x' }] }))
      .toEqual({ status: 'failing', latestRunAt: Date.parse('2026-11-01T14:01:58Z'), lastCleanAt: Date.parse('2026-10-28T22:16:34.979Z'), failedRuns: 14, lastSyncedAt: Date.parse('2026-10-31T16:28:32.655Z'), failedSinceSynced: 3, latestRunId: 'run-x' })
    expect(parseHealth(undefined).status).toBe('missing')
  })

  it('takes a failed entry\'s detail before a not-checked one, without the course prefix, cut to 160 characters', () => {
    const record = { data: { coverage: [
      { area: 'announcements', status: 'not_checked', detail: 'fall-x: Browser is not available.' },
      { area: 'content', status: 'failed', detail: `fall-y: ${'x'.repeat(300)}` },
    ] } }
    const reason = failureReason(record)
    expect(reason?.startsWith('xxx')).toBe(true)
    expect(Array.from(reason ?? '').length).toBe(160)
    expect(failureReason({ data: { coverage: [{ status: 'not_checked', detail: 'fall-x: Browser is not available.' }] } })).toBe('Browser is not available.')
    expect(failureReason({ data: { coverage: [{ status: 'checked' }] } })).toBeNull()
    expect(failureReason(null)).toBeNull()
  })
})

describe('reminder message variants', () => {
  const NO_HEALTH = { now: NOW, timeZone: ZONE, urgentWithinHours: 2, health: null, staleHours: 24 }

  it('reads a late-only message without a due section or a due count, with the course left out when it has none', () => {
    const planned = planReminders([task({ course: '', title: 'Quiz', dueAt: NOW - H, lateAt: NOW + 10 * H })], NOW, RULES, () => false)
    const note = renderReminders(planned, NO_HEALTH)
    expect(note.title).toBe('⚠️ 课程 DDL：1 项已过准时截止，迟交窗口还开着')
    expect(note.kinds).toEqual(['courses.deadline.late'])
    expect(note.body).not.toContain('⏰ 快到截止')
    expect(note.body).toContain(`• Quiz — 准时截止 ${stamp(NOW - H, ZONE)} 已过`)
  })

  it('shows the progress label without a percentage when none is recorded', () => {
    const planned = planReminders([task({ progress: 'in_progress', percent: null })], NOW, RULES, () => false)
    expect(renderReminders(planned, NO_HEALTH).body).toContain('，进度：进行中\n')
  })

  it('falls back to the deadline for the on-time time of an undated late reminder handed in directly', () => {
    const reminder = { key: 'k', phase: 'late' as const, checkpoint: 'open' as const, deadline: NOW + 5 * H, task: task({ dueAt: null }) }
    expect(renderReminders([reminder], NO_HEALTH).body).toContain(`准时截止 ${stamp(NOW + 5 * H, ZONE)} 已过，迟交截止 ${stamp(NOW + 5 * H, ZONE)}`)
  })

  it('says there was never a sync, without a failure count when none failed', () => {
    const health: SyncHealth = { status: 'missing', latestRunAt: null, lastCleanAt: null, failedRuns: 0, lastSyncedAt: null, failedSinceSynced: 0, latestRunId: null }
    const note = renderReminders(planReminders([task()], NOW, RULES, () => false), { ...NO_HEALTH, health })
    expect(note.body).toContain('（课程记录可能过时：还没有过成功的同步；新作业和提交状态可能没更新。）')
  })
})

describe('upcoming list without a late window', () => {
  it('leaves out an overdue task whose late window is over', () => {
    const rows = upcoming([task({ id: 'over', dueAt: NOW - H }), task({ id: 'next', dueAt: NOW + H })], NOW, RULES, 10)
    expect(rows.map(row => row.task.id)).toEqual(['next'])
  })
})

describe('sync messages without timestamps', () => {
  it('writes a failing alert for a sync that never succeeded, with no last run and no reason', () => {
    const health: SyncHealth = { status: 'missing', latestRunAt: null, lastCleanAt: null, failedRuns: 0, lastSyncedAt: null, failedSinceSynced: 0, latestRunId: null }
    const note = renderSyncFailing(health, null, NOW, ZONE)
    expect(note.title).toBe('⚠️ 课程同步还没有成功过')
    expect(note.body).toBe(['最近一次成功同步：没有记录。', '之后失败 0 次。', 'DDL 提醒照旧按现有记录发，但新作业和提交状态可能没更新。'].join('\n'))
  })

  it('writes the recovery from the latest run when there is no synced run, and without a time when there is neither', () => {
    const health: SyncHealth = { status: 'ok', latestRunAt: NOW, lastCleanAt: null, failedRuns: 0, lastSyncedAt: null, failedSinceSynced: 0, latestRunId: null }
    expect(renderSyncRecovered(health, ZONE).body).toBe(`${stamp(NOW, ZONE)} 同步成功，课程记录又能更新了。`)
    expect(renderSyncRecovered({ ...health, latestRunAt: null }, ZONE).body).toBe('课程记录又能更新了。')
  })
})

describe('daily windows', () => {
  const at = (clock: string): number => Date.parse(`2026-11-02T${clock}:00-05:00`)

  it('holds a window that wraps midnight on both sides of it and releases it in the day', () => {
    const window = { start: '22:00', end: '06:00' }
    expect(inWindow(at('23:30'), window, ZONE)).toBe(true)
    expect(inWindow(at('05:59'), window, ZONE)).toBe(true)
    expect(inWindow(at('06:00'), window, ZONE)).toBe(false)
    expect(inWindow(at('12:00'), window, ZONE)).toBe(false)
  })

  it('holds a same-day window from its start up to, not including, its end', () => {
    const window = { start: '09:00', end: '17:00' }
    const inside = [at('08:59'), at('09:00'), at('16:59'), at('17:00')].map(time => inWindow(time, window, ZONE))
    expect(inside).toEqual([false, true, true, false])
  })
})

describe('wire parsing edge cases', () => {
  it('shortens a course name to the text before the catalogue suffix and tolerates a missing or empty name', () => {
    expect(shortCourse('Intro — CS-UY 1 A')).toBe('Intro')
    expect(shortCourse('Plain')).toBe('Plain')
    expect(shortCourse(' — CS-UY 1 A')).toBe('— CS-UY 1 A')
    expect(shortCourse(null)).toBe('')
    expect(shortCourse(undefined)).toBe('')
  })

  it('fills the defaults of a task row that carries only its required fields', () => {
    const [row] = parseTasks([{ kind: 'task', id: 't', version: 1, title: 'Bare' }])
    expect(row).toEqual({
      id: 't', version: 1, title: 'Bare', courseId: null, course: '', parentId: null, parentTitle: null, partsDone: null, partsTotal: null,
      dueAt: null, lateAt: null, closesAt: null, certainty: 'unknown', progress: 'not_started', percent: null, submission: 'unknown',
      submissionVerified: false, remainingWork: null, checkedAt: null, links: [],
    })
  })

  it('reads a health row without a failure count or run list as zero failures and no run id', () => {
    expect(parseHealth({ health: { status: 'ok' } }))
      .toEqual({ status: 'ok', latestRunAt: null, lastCleanAt: null, failedRuns: 0, lastSyncedAt: null, failedSinceSynced: 0, latestRunId: null })
    expect(parseHealth({ health: { status: 'ok' }, items: [{ id: 7 }] }).latestRunId).toBeNull()
    expect(parseHealth({ health: null }).status).toBe('missing')
  })

  it('gives no reason for a coverage that does not parse, or whose entries carry no detail', () => {
    expect(failureReason({ data: { coverage: [{ status: 5 }] } })).toBeNull()
    expect(failureReason({ data: { coverage: [{ status: 'failed' }, { status: 'not_checked', detail: '' }] } })).toBeNull()
    expect(failureReason({ data: {} })).toBeNull()
    const coverage = [{ status: 'failed' }, { status: 'not_checked' }, { status: 'not_checked', detail: 'x:  two\n lines' }]
    expect(failureReason({ data: { coverage } })).toBe('two lines')
  })
})
