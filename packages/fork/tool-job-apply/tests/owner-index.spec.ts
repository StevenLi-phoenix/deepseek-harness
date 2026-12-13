import { describe, expect, it, vi } from 'vitest'
import { IssueItems } from '../src/operations.ts'
import { indexLine, insertLine, lineDue, OwnerIndex, tickLine } from '../src/owner-index.ts'

const NOW = Date.UTC(2026, 11, 7, 12, 0)
const BODY = [
  '这页只列**必须你本人做**的事。', '',
  '## 有截止时间（按截止从近到远）', '',
  '- [ ] **12/8（周二）12:20 ET** · Red Bull 测评 · 约 35 分钟 · [入口](https://a.example) · #594',
  '- [ ] **12/26** · CodeHS 视频 · 约 15 分钟 · #339',
  '- [ ] **2027-02-14** · OpenSesame 视频 · 约 1 小时 · #659', '',
  '## 无截止', '',
  '- [ ] **无截止** · Allison 测评 · 时长未知 · #756', '',
  '## 回答一句即可', '',
  '- [ ] **#561 Ahold**：原题 …',
].join('\n')
const entry = { number: 900, task: 'Pangram 本人作答', deadline: '2026-12-20 23:59 ET', minutes: 10, entryUrl: 'https://jobs.example/apply', sourceMailUrl: undefined }

describe('owner to-do index lines', () => {
  it('writes a line in the index format, with what is missing left out or marked unknown', () => {
    expect(indexLine(entry)).toBe('- [ ] **2026-12-20 23:59 ET** · Pangram 本人作答 · 约 10 分钟 · [入口](https://jobs.example/apply) · #900')
    expect(indexLine({ ...entry, deadline: undefined, minutes: undefined, entryUrl: undefined, sourceMailUrl: 'https://mail.example/t', task: 'a\nb' }))
      .toBe('- [ ] **无截止** · a b · 时长未知 · [原邮件](https://mail.example/t) · #900')
  })

  it('reads the deadline a line starts with, placing a month/day in the coming year', () => {
    expect(lineDue('- [ ] **2027-02-14** · x', NOW)).toBe(Date.UTC(2027, 1, 14, 23, 59))
    expect(lineDue('- [ ] **12/8（周二）12:20 ET** · x', NOW)).toBe(Date.UTC(2026, 11, 8, 12, 20))
    expect(lineDue('- [x] **1/5** · x', NOW)).toBe(Date.UTC(2027, 0, 5, 23, 59))
    expect(lineDue('- [ ] **无截止** · x', NOW)).toBeUndefined()
    expect(lineDue('plain text', NOW)).toBeUndefined()
  })

  it('inserts a dated line before the first later deadline, an undated one at the end of its section, else at the end', () => {
    const dated = insertLine(BODY, indexLine(entry), NOW).split('\n')
    expect(dated[dated.indexOf(indexLine(entry)) + 1]).toContain('#339')
    expect(dated[dated.indexOf(indexLine(entry)) - 1]).toContain('#594')
    const last = insertLine(BODY, indexLine({ ...entry, deadline: '2027-03-01 ET' }), NOW).split('\n')
    expect(last.indexOf(indexLine({ ...entry, deadline: '2027-03-01 ET' }))).toBe(last.findIndex(line => line.includes('#659')) + 1)
    const undated = insertLine(BODY, indexLine({ ...entry, deadline: undefined }), NOW).split('\n')
    expect(undated[undated.findIndex(line => line.includes('#756')) + 1]).toContain('#900')
    expect(insertLine('no sections\n\n', '- [ ] **无截止** · x · #1', NOW)).toBe('no sections\n- [ ] **无截止** · x · #1\n')
    // The last section runs to the end of the body; an item with no readable date counts as latest.
    expect(insertLine('## 无截止\n- [ ] **无截止** · a · #2', '- [ ] **无截止** · x · #1', NOW)).toBe('## 无截止\n- [ ] **无截止** · a · #2\n- [ ] **无截止** · x · #1')
    expect(insertLine('## 有截止\n- [ ] **待定** · a · #2', '- [ ] **2026-12-09** · x · #1', NOW)).toBe('## 有截止\n- [ ] **2026-12-09** · x · #1\n- [ ] **待定** · a · #2')
  })

  it('ticks only the open line of the issue and notes its outcome, shortened', () => {
    const ticked = tickLine(`${BODY}\n- [ ] **无截止** · other · #7560`, 756, `Assessment taken. ${'x'.repeat(100)}`)
    expect(ticked).toContain(`- [x] **无截止** · Allison 测评 · 时长未知 · #756 · 结局：Assessment taken. ${'x'.repeat(61)}…`)
    expect(ticked).toContain('- [ ] **无截止** · other · #7560')
    expect(tickLine(BODY, 1, 'x')).toBe(BODY)
  })
})

/** A fake `gh api` for one index issue: reads answer its body and updated_at, a PATCH replaces the body. */
function fakeIndex(body: string, options: { onRead?: (count: number) => void; failPatch?: boolean } = {}) {
  const state = { body, updatedAt: 1, reads: 0, patches: 0 }
  const run = vi.fn(async (_file: string, args: readonly string[]) => {
    if (args[0] === 'api' && args[1] === '-X') {
      if (options.failPatch === true) throw new Error('The fixed gh command did not succeed.')
      state.patches += 1
      state.body = String(args[args.length - 1]).slice('body='.length)
      state.updatedAt += 1
      return '{}'
    }
    if (args[0] === 'api') {
      state.reads += 1
      options.onRead?.(state.reads)
      return JSON.stringify({ body: state.body, updated_at: String(state.updatedAt) })
    }
    return ''
  })
  return { state, run }
}

describe('owner to-do index updates', () => {
  const signal = new AbortController().signal

  it('adds a line once, through the configured issue, and says so', async () => {
    const { state, run } = fakeIndex(BODY)
    const index = new OwnerIndex(run, 'o/r', async () => 752, () => NOW)
    await expect(index.add(entry, signal)).resolves.toBe('#900 was added to the owner’s to-do index (#752).')
    expect(state.body).toContain(indexLine(entry))
    expect(run.mock.calls.find(([, args]) => args[1] === '-X')?.[1].slice(0, 4)).toEqual(['api', '-X', 'PATCH', 'repos/o/r/issues/752'])
    await expect(index.add(entry, signal)).resolves.toMatch(/already was/u)
    expect(state.patches).toBe(1)
  })

  it('reads again and redoes the change when another writer moved updated_at, and checks the write held', async () => {
    // A writer lands between the first read and the check, then once more right after our first write.
    const { state, run } = fakeIndex(BODY, {
      onRead: (count) => {
        if (count === 2) { state.body = `${state.body}\n- [ ] **无截止** · other line · #901`; state.updatedAt += 1 }
        if (count === 5) { state.body = `${BODY}\n- [ ] **无截止** · other line · #901`; state.updatedAt += 1 }
      },
    })
    const index = new OwnerIndex(run, 'o/r', async () => 752, () => NOW)
    await expect(index.add(entry, signal)).resolves.toMatch(/^#900 was added/u)
    expect(state.body).toContain('#901')
    expect(state.body).toContain(indexLine(entry))
    expect(state.patches).toBe(2)
  })

  it('gives up after repeated conflicts, and reports an index it cannot find or write, without throwing', async () => {
    const busy = fakeIndex(BODY, { onRead: () => { busy.state.updatedAt += 1 } })
    await expect(new OwnerIndex(busy.run, 'o/r', async () => 752, () => NOW).settle(756, 'done', signal)).resolves.toMatch(/kept changing under 5 attempts/u)
    await expect(new OwnerIndex(busy.run, 'o/r', async () => undefined).settle(756, 'done', signal)).resolves.toMatch(/index is not set/u)
    await expect(new OwnerIndex(busy.run, 'o/r', async () => { throw new Error('no answers.md') }).add(entry, signal)).resolves.toMatch(/index is not set/u)
    const broken = fakeIndex(BODY, { failPatch: true })
    await expect(new OwnerIndex(broken.run, 'o/r', async () => 752, () => NOW).settle(756, 'done', signal)).resolves.toMatch(/could not be updated/u)
  })

  it('treats an empty index body as empty text', async () => {
    let body: string | null = null
    const run = vi.fn(async (_file: string, args: readonly string[]) => {
      if (args[1] === '-X') { body = String(args.at(-1)).slice('body='.length); return '{}' }
      return JSON.stringify({ body, updated_at: String(body?.length ?? 0) })
    })
    await expect(new OwnerIndex(run, 'o/r', async () => 752, () => NOW).add(entry, signal)).resolves.toMatch(/^#900 was added/u)
    expect(body).toBe(`\n${indexLine(entry)}\n`)
    body = null
    await expect(new OwnerIndex(run, 'o/r', async () => 752, () => NOW).settle(900, 'x', signal)).resolves.toMatch(/already was/u)
    const lost = vi.fn(async (_file: string, args: readonly string[]) => args[1] === '-X' ? '{}' : JSON.stringify({ body: null, updated_at: '1' }))
    await expect(new OwnerIndex(lost, 'o/r', async () => 752, () => NOW).add(entry, signal)).resolves.toMatch(/kept changing/u)
  })

  it('ticks the line when the issue closes, through the default clock', async () => {
    const { state, run } = fakeIndex(BODY)
    await expect(new OwnerIndex(run, 'o/r', async () => 752).settle(594, 'Assessment taken', signal)).resolves.toBe('#594 was ticked in the owner’s to-do index (#752).')
    expect(state.body).toContain('- [x] **12/8（周二）12:20 ET** · Red Bull 测评 · 约 35 分钟 · [入口](https://a.example) · #594 · 结局：Assessment taken')
  })
})

describe('job issues keep the index current', () => {
  const signal = new AbortController().signal

  it('adds an owner issue it creates and ticks an owner issue it closes, but not other kinds', async () => {
    const index = { add: vi.fn(async () => 'added note'), settle: vi.fn(async () => 'ticked note') }
    const issue = { number: 42, state: 'OPEN', title: 'Do it', body: 'x', labels: [{ name: 'owner-action' }] }
    const run = vi.fn(async (_file: string, args: readonly string[]) => {
      if (args[1] === 'list') return '[]'
      if (args[1] === 'view') return JSON.stringify(issue)
      if (args[1] === 'create') return 'https://github.com/StevenLi-phoenix/jobapplication/issues/42\n'
      return ''
    })
    const issues = new IssueItems(run, index as never)
    const created = await issues.create('job-1', 'owner', 'https://jobs.example/role', 'Take the assessment', 'Details', {
      action: 'Take the assessment', deadline: '2026-12-20 ET', expectedMinutes: 30, entryUrl: 'https://jobs.example/test', sourceMailUrl: 'none', ownerReason: 'assessment_or_video',
    }, signal)
    expect(created).toContain('added note')
    expect(index.add).toHaveBeenCalledWith({ number: 42, task: 'Take the assessment', deadline: '2026-12-20 ET', minutes: 30, entryUrl: 'https://jobs.example/test', sourceMailUrl: undefined }, signal)
    await expect(issues.close('job-1', 42, 'completed', 'Taken.', signal)).resolves.toBe('Closed #42 as completed.\nticked note')
    expect(index.settle).toHaveBeenCalledWith(42, 'Taken.', signal)
    await expect(issues.close('job-1', 42, 'not planned', undefined, signal)).resolves.toContain('ticked note')
    expect(index.settle).toHaveBeenLastCalledWith(42, 'closed as not planned', signal)
    issue.labels = [{ name: 'upload' }]
    await expect(issues.close('job-1', 42, 'not planned', undefined, signal)).resolves.not.toContain('ticked note')
    await issues.create('job-1', 'upload', 'https://jobs.example/other', 'Upload', 'Details', {}, signal)
    expect(index.add).toHaveBeenCalledTimes(1)
  })
})
