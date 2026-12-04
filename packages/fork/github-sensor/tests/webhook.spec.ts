import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { releaseEvent } from '../src/github.ts'
import type { FakeGitHub } from './fake-github.ts'
import { deliveryEvents, deliveryOwner, mentionedLogin, mentionEvent } from '../src/webhook.ts'

const repository = { full_name: 'octo/repo', owner: { login: 'octo' }, default_branch: 'main', html_url: 'https://github.com/octo/repo' }
const sender = { login: 'alice' }
const events = (name: string, payload: Record<string, unknown>, deliveryId = 'd-1') =>
  deliveryEvents({ name, payload: { repository, sender, ...payload } }, deliveryId, 2000)

describe('deliveryEvents', () => {
  it('reports a published release with the key polling uses', () => {
    const release = { id: 7, tag_name: 'v1.2.0', name: 'One two', prerelease: false, html_url: 'https://github.com/octo/repo/releases/tag/v1.2.0', author: { login: 'alice' }, body: 'notes', published_at: '2026-10-22T20:00:00Z' }
    expect(events('release', { action: 'published', release })).toEqual([releaseEvent('octo/repo', release, 2000)])
    expect(events('release', { action: 'published', release })[0]!.key).toBe('octo/repo:release:7')
    expect(events('release', { action: 'edited', release })).toEqual([])
    expect(events('release', { action: 'published', release: { id: 'not a release' } })).toEqual([])
  })

  it('reports a created tag and ignores created branches', () => {
    expect(events('create', { ref_type: 'tag', ref: 'v1.2.0' })).toEqual([{
      source: 'github', kind: 'github.tag', key: 'octo/repo:tag:v1.2.0', subject: 'octo/repo', title: 'tag v1.2.0', url: 'https://github.com/octo/repo/tree/v1.2.0',
    }])
    expect(events('create', { ref_type: 'branch', ref: 'feature' })).toEqual([])
  })

  it('reports commits pushed to the default branch only', () => {
    const commits = [
      { id: 'a1b2c3d', message: 'Fix the thing\n\nLonger body', timestamp: '2026-10-22T20:01:00Z', url: 'https://github.com/octo/repo/commit/a1b2c3d', author: { name: 'Alice', username: 'alice' } },
      { id: 'e4f5a6b', message: '', timestamp: 'not a date', url: 'https://github.com/octo/repo/commit/e4f5a6b', author: { name: 'Bob' } },
    ]
    expect(events('push', { ref: 'refs/heads/main', deleted: false, commits })).toEqual([
      { source: 'github', kind: 'github.commit', key: 'octo/repo:commit:a1b2c3d', subject: 'octo/repo', title: 'Fix the thing', url: commits[0]!.url, actor: 'alice', text: 'Fix the thing\n\nLonger body', occurredAt: Date.parse('2026-10-22T20:01:00Z') },
      { source: 'github', kind: 'github.commit', key: 'octo/repo:commit:e4f5a6b', subject: 'octo/repo', title: 'commit e4f5a6b', url: commits[1]!.url, actor: 'Bob' },
    ])
    expect(events('push', { ref: 'refs/heads/main' })).toEqual([])
    expect(events('push', { ref: 'refs/heads/main', commits: [{ id: 'c0ffee1234', message: 'No author', url: 'https://github.com/octo/repo/commit/c0ffee1234' }] }))
      .toEqual([{ source: 'github', kind: 'github.commit', key: 'octo/repo:commit:c0ffee1234', subject: 'octo/repo', title: 'No author', url: 'https://github.com/octo/repo/commit/c0ffee1234', text: 'No author' }])
    expect(events('push', { ref: 'refs/heads/feature', deleted: false, commits })).toEqual([])
    expect(events('push', { ref: 'refs/heads/main', deleted: true, commits: [] })).toEqual([])
  })

  it('reports pull requests, issues, comments, reviews, and finished workflow runs by event and action', () => {
    expect(events('pull_request', { action: 'opened', number: 12, pull_request: { title: 'Add pill', html_url: 'https://github.com/octo/repo/pull/12', body: 'Adds it' } })).toEqual([{
      source: 'github', kind: 'github.pull_request.opened', key: 'octo/repo:pull_request:d-1', subject: 'octo/repo', title: 'PR #12 opened: Add pill', url: 'https://github.com/octo/repo/pull/12', actor: 'alice', text: 'Adds it',
    }])
    expect(events('issues', { action: 'closed', issue: { number: 5, title: 'Bug', html_url: 'https://github.com/octo/repo/issues/5' } })[0])
      .toMatchObject({ kind: 'github.issues.closed', title: 'issue #5 closed: Bug' })
    expect(events('issue_comment', { action: 'created', issue: { number: 5, title: 'Bug', html_url: 'u' }, comment: { body: 'Me too', html_url: 'https://github.com/octo/repo/issues/5#c1' } })[0])
      .toMatchObject({ kind: 'github.issue_comment.created', title: 'comment on #5: Bug', url: 'https://github.com/octo/repo/issues/5#c1', text: 'Me too' })
    expect(events('pull_request_review', { action: 'submitted', review: { state: 'changes_requested', html_url: 'r', body: null }, pull_request: { number: 12, title: 'Add pill', html_url: 'p' } })[0])
      .toMatchObject({ kind: 'github.pull_request_review.submitted', title: 'review changes_requested on PR #12: Add pill', url: 'r' })
    expect(events('workflow_run', { action: 'completed', workflow_run: { name: 'CI', conclusion: 'failure', head_branch: 'main', html_url: 'w' } })[0])
      .toMatchObject({ kind: 'github.workflow_run.completed', title: 'workflow CI failure on main', url: 'w' })
    expect(events('workflow_run', { action: 'requested', workflow_run: { name: 'CI', conclusion: null, head_branch: 'main', html_url: 'w' } })).toEqual([])
  })

  it('falls back to placeholders when a pull request, issue, comment, review, or run payload omits its details', () => {
    expect(events('pull_request', {})[0]).toMatchObject({ kind: 'github.pull_request', title: 'PR #? updated:', url: 'https://github.com/octo/repo' })
    expect(events('pull_request', { action: 'edited', pull_request: { number: 3, title: 'T' } })[0]).toMatchObject({ title: 'PR #3 edited: T' })
    expect(events('issues', {})[0]).toMatchObject({ title: 'issue #? updated:', url: 'https://github.com/octo/repo' })
    expect(events('issue_comment', { action: 'created' })[0]).toMatchObject({ title: 'comment on #?:', url: 'https://github.com/octo/repo' })
    expect(events('issue_comment', { action: 'created', issue: { number: 4, html_url: 'https://github.com/octo/repo/issues/4' } })[0])
      .toMatchObject({ title: 'comment on #4:', url: 'https://github.com/octo/repo/issues/4' })
    expect(events('pull_request_review', { action: 'dismissed' })[0]).toMatchObject({ title: 'review dismissed on PR #?:', url: 'https://github.com/octo/repo' })
    expect(events('pull_request_review', {})[0]).toMatchObject({ title: 'review  on PR #?:' })
    expect(events('pull_request_review_comment', { action: 'created' })[0])
      .toMatchObject({ title: 'review comment on PR #?:', url: 'https://github.com/octo/repo' })
    expect(events('pull_request_review', { action: 'submitted', pull_request: { html_url: 'https://github.com/octo/repo/pull/2' } })[0])
      .toMatchObject({ url: 'https://github.com/octo/repo/pull/2' })
    expect(events('workflow_run', { action: 'completed', workflow_run: { name: null, conclusion: 'success', head_branch: null } })[0])
      .toMatchObject({ title: 'workflow success', url: 'https://github.com/octo/repo' })
    expect(events('workflow_run', { action: 'completed' })).toEqual([])
    expect(events('pull_request', { action: 'opened', number: 'twelve' })[0]).toMatchObject({ title: 'PR #? opened:' })
  })

  it('names other repository events generically and drops app housekeeping and repository-less deliveries', () => {
    expect(events('star', {})[0]).toEqual({ source: 'github', kind: 'github.star', key: 'octo/repo:star:d-1', subject: 'octo/repo', title: 'star', url: 'https://github.com/octo/repo', actor: 'alice' })
    expect(deliveryEvents({ name: 'star', payload: { repository: { full_name: 'octo/repo' }, action: 'created' } }, 'd-4', 2000)[0])
      .toEqual({ source: 'github', kind: 'github.star.created', key: 'octo/repo:star:d-4', subject: 'octo/repo', title: 'star created', url: undefined })
    expect(events('star', { action: 'created' })[0]).toMatchObject({ kind: 'github.star.created', title: 'star created', url: 'https://github.com/octo/repo' })
    expect(events('ping', { zen: 'Keep it logically awesome.' })).toEqual([])
    expect(events('workflow_job', { action: 'queued' })).toEqual([])
    expect(events('check_suite', { action: 'requested' })).toEqual([])
    expect(events('check_suite', { action: 'completed' })[0]).toMatchObject({ kind: 'github.check_suite.completed', title: 'check suite completed' })
    expect(deliveryEvents({ name: 'installation', payload: { action: 'created', sender } }, 'd-2', 2000)).toEqual([])
    expect(deliveryEvents({ name: 'push', payload: { ref: 'refs/heads/main' } }, 'd-3', 2000)).toEqual([])
  })
})

describe('mentionEvent', () => {
  const mention = (name: string, payload: Record<string, unknown>, who = sender) =>
    mentionEvent({ name, payload: { repository, sender: who, ...payload } }, 'd-7', ['dsh-shuangge'], 2000)

  it('matches a whole login, with or without [bot], in any case, and nothing else', () => {
    expect(mentionedLogin('@dsh-shuangge fix merge conflict', ['dsh-shuangge'])).toBe('dsh-shuangge')
    expect(mentionedLogin('cc @DSH-Shuangge[bot] please', ['dsh-shuangge[bot]'])).toBe('dsh-shuangge')
    expect(mentionedLogin('see (@dsh-shuangge)', ['@dsh-shuangge'])).toBe('dsh-shuangge')
    expect(mentionedLogin('@dsh-shuangge-two hi', ['dsh-shuangge'])).toBeUndefined()
    expect(mentionedLogin('mail x@dsh-shuangge.dev', ['dsh-shuangge'])).toBeUndefined()
    expect(mentionedLogin('dsh-shuangge without at', ['dsh-shuangge'])).toBeUndefined()
    expect(mentionedLogin('@anything', ['', ' '])).toBeUndefined()
  })

  it('reports a new PR comment that mentions the bot as github.mention with the comment link', () => {
    expect(mention('issue_comment', {
      action: 'created',
      issue: { number: 341, title: 'feat: minigames', html_url: 'https://github.com/octo/repo/pull/341', pull_request: { url: 'x' } },
      comment: { body: '@dsh-shuangge fix merge conflict', html_url: 'https://github.com/octo/repo/pull/341#c9' },
    })).toEqual({
      source: 'github', kind: 'github.mention', key: 'octo/repo:mention:d-7', subject: 'octo/repo',
      title: '@dsh-shuangge on PR #341: feat: minigames', url: 'https://github.com/octo/repo/pull/341#c9', actor: 'alice', text: '@dsh-shuangge fix merge conflict',
    })
  })

  it('reads issues, opened PRs, reviews, and review comments, naming the file of a review comment', () => {
    expect(mention('issue_comment', { action: 'created', issue: { number: 2, title: 'Bug' }, comment: { body: 'hey @dsh-shuangge' } })?.title).toBe('@dsh-shuangge on issue #2: Bug')
    expect(mention('issues', { action: 'opened', issue: { number: 3, title: 'T', body: '@dsh-shuangge do it', html_url: 'i' } })).toMatchObject({ title: '@dsh-shuangge on issue #3: T', url: 'i' })
    expect(mention('pull_request', { action: 'opened', number: 4, pull_request: { number: 4, title: 'P', body: '@dsh-shuangge review', html_url: 'p' } })?.title).toBe('@dsh-shuangge on PR #4: P')
    expect(mention('pull_request_review', { action: 'submitted', review: { state: 'commented', body: '@dsh-shuangge address these', html_url: 'r' }, pull_request: { number: 5, title: 'P' } })).toMatchObject({ title: '@dsh-shuangge on PR #5: P', url: 'r' })
    expect(mention('pull_request_review_comment', { action: 'created', comment: { body: '@dsh-shuangge rename', html_url: 'c', path: 'src/a.gd' }, pull_request: { number: 6, title: 'P' } })).toMatchObject({ title: '@dsh-shuangge on PR #6: P (src/a.gd)', url: 'c' })
  })

  it('falls back to the payload number, then to ?, and to an empty link and no actor when the payload names none', () => {
    const bare = (payload: Record<string, unknown>) =>
      mentionEvent({ name: 'issues', payload: { repository: { full_name: 'octo/repo' }, action: 'opened', ...payload } }, 'd-8',
        ['dsh-shuangge'], 2000)
    expect(bare({ number: 9, issue: { body: '@dsh-shuangge do it' } })).toEqual({
      source: 'github', kind: 'github.mention', key: 'octo/repo:mention:d-8', subject: 'octo/repo',
      title: '@dsh-shuangge on issue #9', url: '', text: '@dsh-shuangge do it',
    })
    expect(bare({ issue: { body: '@dsh-shuangge do it' } })?.title).toBe('@dsh-shuangge on issue #?')
    expect(bare({ issue: 'not an issue' })).toBeUndefined()
  })

  it('drops a payload that is not an object before the detail schema reads it', () => {
    expect(mentionEvent({ name: 'issue_comment', payload: null }, 'd', ['dsh-shuangge'], 2000)).toBeUndefined()
    expect(mentionEvent({ name: 'issue_comment', payload: 'not a payload' }, 'd', ['dsh-shuangge'], 2000)).toBeUndefined()
  })

  it('drops a delivery whose detail fields do not fit the schema', () => {
    expect(mention('issues', { action: 'opened', issue: { number: 2 }, review: 'not a review' })).toBeUndefined()
  })

  it('reads a pull request review and a review comment body', () => {
    expect(mention('pull_request_review', { action: 'submitted', review: { body: '@dsh-shuangge address these' }, pull_request: { number: 5, title: 'P' } })?.text)
      .toBe('@dsh-shuangge address these')
    expect(mention('pull_request_review_comment', { action: 'created', comment: { body: '@dsh-shuangge rename' }, pull_request: { number: 6, title: 'P' } })?.text)
      .toBe('@dsh-shuangge rename')
  })

  it('leaves the mention title and link to whatever the payload names', () => {
    const withoutSender = (payload: Record<string, unknown>) =>
      mentionEvent({ name: 'issue_comment', payload: { repository, ...payload } }, 'd-8', ['dsh-shuangge'], 2000)
    expect(withoutSender({ action: 'created', comment: { body: '@dsh-shuangge look', html_url: 'c' } })).toEqual({
      source: 'github', kind: 'github.mention', key: 'octo/repo:mention:d-8', subject: 'octo/repo',
      title: '@dsh-shuangge on issue #?', url: 'c', text: '@dsh-shuangge look',
    })
    expect(mentionEvent({ name: 'issue_comment', payload: { repository: { full_name: 'octo/repo' }, action: 'created', comment: { body: '@dsh-shuangge look' } } }, 'd-9', ['dsh-shuangge'], 2000))
      .toMatchObject({ title: '@dsh-shuangge on issue #?', url: '' })
    expect(mention('issue_comment', { action: 'created', issue: { number: 8, html_url: 'https://github.com/octo/repo/issues/8' }, comment: { body: '@dsh-shuangge look' } }))
      .toMatchObject({ title: '@dsh-shuangge on issue #8', url: 'https://github.com/octo/repo/issues/8' })
    expect(mention('pull_request_review', { action: 'submitted', review: { body: '@dsh-shuangge check' }, pull_request: { html_url: 'https://github.com/octo/repo/pull/9' } }))
      .toMatchObject({ title: '@dsh-shuangge on PR #?', url: 'https://github.com/octo/repo/pull/9' })
    expect(mention('pull_request_review_comment', { action: 'created', comment: { body: '@dsh-shuangge rename' }, pull_request: { number: 6, title: 'P' } }))
      .toMatchObject({ title: '@dsh-shuangge on PR #6: P', url: 'https://github.com/octo/repo' })
    expect(mention('issue_comment', { action: 'created', issue: { number: 3, title: 'T', pull_request: {}, html_url: 'https://github.com/octo/repo/pull/3' }, comment: { body: '@dsh-shuangge look' } }))
      .toMatchObject({ title: '@dsh-shuangge on PR #3: T', url: 'https://github.com/octo/repo/pull/3' })
  })

  it('drops a comment delivery with no repository to key the event on', () => {
    expect(mentionEvent({ name: 'issue_comment', payload: { action: 'created', comment: { body: '@dsh-shuangge' } } }, 'd', ['dsh-shuangge'], 2000)).toBeUndefined()
  })

  it('ignores edits, deletions, bodies without the mention, empty login lists, and malformed payloads', () => {
    expect(mention('issue_comment', { action: 'edited', issue: { number: 2 }, comment: { body: '@dsh-shuangge' } })).toBeUndefined()
    expect(mention('issue_comment', { action: 'created', issue: { number: 2 }, comment: { body: 'thanks' } })).toBeUndefined()
    expect(mention('issue_comment', { action: 'created', issue: { number: 2 }, comment: { body: null } })).toBeUndefined()
    expect(mention('push', { action: 'created', comment: { body: '@dsh-shuangge' } })).toBeUndefined()
    expect(mentionEvent({ name: 'issue_comment', payload: { repository, sender, action: 'created', comment: { body: '@dsh-shuangge' } } }, 'd', [], 2000)).toBeUndefined()
    expect(mentionEvent({ name: 'issue_comment', payload: { action: 'created', comment: { body: '@dsh-shuangge' } } }, 'd', ['dsh-shuangge'], 2000)).toBeUndefined()
  })

  it('maps a review comment delivery with its body', () => {
    expect(events('pull_request_review_comment', { action: 'created', comment: { body: 'nit', html_url: 'c' }, pull_request: { number: 6, title: 'P' } })[0])
      .toMatchObject({ kind: 'github.pull_request_review_comment.created', title: 'review comment on PR #6: P', url: 'c', text: 'nit' })
  })

  it('falls back from a comment link to the review, the item, then the repository, and leaves out a missing number or title', () => {
    expect(events('pull_request', {})[0]).toMatchObject({ title: 'PR #? updated:' })
    expect(events('issues', {})[0]).toMatchObject({ title: 'issue #? updated:' })
    expect(events('issue_comment', { action: 'created' })[0]).toMatchObject({ title: 'comment on #?:' })
    expect(events('pull_request_review_comment', { action: 'created' })[0]).toMatchObject({ title: 'review comment on PR #?:' })
    expect(events('pull_request_review', { action: 'submitted' })[0]).toMatchObject({ title: 'review submitted on PR #?:' })
    expect(events('issue_comment', { action: 'created', issue: { number: 4, html_url: 'https://github.com/octo/repo/issues/4' } })[0])
      .toMatchObject({ title: 'comment on #4:', url: 'https://github.com/octo/repo/issues/4' })
    expect(events('pull_request_review_comment', { action: 'created', comment: { body: 'nit' }, pull_request: { number: 6, title: 'P', html_url: 'https://github.com/octo/repo/pull/6' } })[0])
      .toMatchObject({ title: 'review comment on PR #6: P', url: 'https://github.com/octo/repo/pull/6' })
    expect(events('pull_request_review', { action: 'submitted', pull_request: { number: 6, title: 'P', html_url: 'https://github.com/octo/repo/pull/6' } })[0])
      .toMatchObject({ title: 'review submitted on PR #6: P', url: 'https://github.com/octo/repo/pull/6' })
    expect(events('pull_request', { action: 'opened', pull_request: { html_url: 'https://github.com/octo/repo/pull/1' } })[0])
      .toMatchObject({ title: 'PR #? opened:', url: 'https://github.com/octo/repo/pull/1' })
    expect(events('issues', { action: 'opened', issue: { number: 2 } })[0])
      .toMatchObject({ title: 'issue #2 opened:', url: 'https://github.com/octo/repo' })
  })
})

describe('webhook rule', () => {
  type Rule = { id: string; kind: string; run: (delivery: unknown, signal: AbortSignal) => Promise<unknown> }
  const delivery = (name: string, payload: Record<string, unknown>, deliveryId: string) => ({ kind: 'github', source: 'github-app', deliveryId, receivedAt: 0, event: { name, payload } })
  const ownedBy = (login: string, extra: Record<string, unknown> = {}) =>
    ({ ref_type: 'tag', ref: 'v1', repository: { ...repository, full_name: `${login}/repo`, owner: { login } }, sender, ...extra })
  const user = (login = 'octo', orgs: [string, string][] = []) => async () => {
    const { FakeGitHub } = await import('./fake-github.ts')
    const { USER, MEMBERSHIPS } = await import('./harness.ts')
    const gh = new FakeGitHub()
    gh.set(USER, { login })
    gh.set(MEMBERSHIPS, orgs.map(([org, role]) => ({ role, state: 'active', organization: { login: org } })))
    return gh
  }

  type MountOptions = { gh?: FakeGitHub; config?: Record<string, unknown>; tokens?: Record<string, string> }
  const mount = async (options: MountOptions = {}) => {
    const { FakeGitHub } = await import('./fake-github.ts')
    const { harness } = await import('./harness.ts')
    const rules: Rule[] = []
    const disposed = vi.fn()
    const logs: string[] = []
    const gh = options.gh ?? await user()()
    const h = await harness(gh instanceof FakeGitHub ? gh : new FakeGitHub(), {
      config: options.config as never,
      ...(options.tokens === undefined ? {} : { tokens: options.tokens }),
      beforeSensor: (ctx) => {
        vi.spyOn(ctx.logger, 'info').mockImplementation((message: unknown) => { logs.push(`I ${String(message)}`) })
        vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { logs.push(`W ${String(message)}`) })
        ctx.provide('webhookRuntime', { register: (rule: Rule) => { rules.push(rule); return disposed } } as never)
      },
    })
    const run = (name: string, payload: Record<string, unknown>, id: string) =>
      rules[0]!.run(delivery(name, payload, id), new AbortController().signal)
    const owners = () => logs.filter(line => line.includes('webhook owners') || line.includes('webhook dropped'))
    return { h, rules, logs, gh, run, disposed, owners }
  }

  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('registers one github rule that publishes mapped events and starts no Session', async () => {
    const { h, rules, logs, run, disposed } = await mount()
    expect(rules.map(rule => [rule.id, rule.kind])).toEqual([['github-sensor', 'github']])
    expect(await run('create', { ref_type: 'tag', ref: 'v2', repository, sender }, 'd-9')).toBeNull()
    expect(h.published.map(event => event.key)).toEqual(['octo/repo:tag:v2'])
    expect(logs).toContain('I github-sensor: webhook create d-9: 1 event(s) (1 accepted)')
    expect(await run('ping', { repository }, 'd-10')).toBeNull()
    expect(logs).toContain('I github-sensor: webhook ping d-10: 0 event(s)')
    expect(h.published).toHaveLength(1)
    await h.ctx.fiber.dispose()
    expect(disposed).toHaveBeenCalled()
  })

  it('admits the token user and the organizations the user administers, in any letter case, and drops the rest before the bus', async () => {
    const { h, run, owners } = await mount({ gh: await user('Octo', [['Admins', 'admin'], ['Members', 'member']])() })
    await run('create', ownedBy('OCTO', { ref: 'user' }), 'd-1')
    await run('create', ownedBy('admins', { ref: 'org' }), 'd-2')
    expect(await run('create', ownedBy('Members', { ref: 'member' }), 'd-3')).toBeNull()
    expect(await run('create', ownedBy('evil', { ref: 'stranger' }), 'd-4')).toBeNull()
    expect(await run('installation', { action: 'created', installation: { account: { login: 'evil' } }, sender }, 'd-5')).toBeNull()
    expect(h.published.map(event => event.key)).toEqual(['OCTO/repo:tag:user', 'admins/repo:tag:org'])
    expect(owners()).toEqual([
      'I github-sensor: webhook owners: Octo and 1 admin organization(s) (0 ms)',
      'W github-sensor: webhook dropped: create d-3 from unlisted owner Members',
      'W github-sensor: webhook dropped: create d-4 from unlisted owner evil',
      'W github-sensor: webhook dropped: unlisted owner evil installed the App (delivery d-5)',
    ])
  })

  it('adds github.mention for the token user and mentionSenders and logs the rest', async () => {
    const { h, run, logs } = await mount({ config: { mentions: ['dsh-shuangge'], mentionSenders: ['Teammate'] } })
    const comment = (login: string) => ({
      action: 'created', repository, sender: { login },
      issue: { number: 341, title: 'T', pull_request: {} }, comment: { body: '@dsh-shuangge fix merge conflict', html_url: 'c' },
    })
    await run('issue_comment', comment('OCTO'), 'd-1')
    await run('issue_comment', comment('teammate'), 'd-2')
    await run('issue_comment', comment('stranger'), 'd-3')
    expect(h.published.map(event => event.kind)).toEqual([
      'github.issue_comment.created', 'github.mention', 'github.issue_comment.created', 'github.mention', 'github.issue_comment.created',
    ])
    expect(logs).toContain('I github-sensor: webhook d-3: mention by stranger ignored (not a mention sender)')
    const { sender: _omitted, ...anonymous } = comment('anyone')
    await run('issue_comment', anonymous, 'd-4')
    expect(logs).toContain('I github-sensor: webhook d-4: mention by (unknown) ignored (not a mention sender)')
  })

  it('publishes no mention events without a mentions list', async () => {
    const { h, run } = await mount()
    await run('issue_comment', { action: 'created', repository, sender: { login: 'octo' }, issue: { number: 1 }, comment: { body: '@dsh-shuangge hi' } }, 'd-1')
    expect(h.published.map(event => event.kind)).toEqual(['github.issue_comment.created'])
  })

  it('drops a mention whose delivery names no sender and logs a delivery that maps to no event', async () => {
    const { h, run, logs } = await mount({ config: { mentions: ['dsh-shuangge'] } })
    await run('issue_comment', { action: 'created', repository, issue: { number: 341, title: 'T', pull_request: {} }, comment: { body: '@dsh-shuangge fix merge conflict', html_url: 'c' } }, 'd-1')
    expect(h.published.map(event => event.kind)).toEqual(['github.issue_comment.created'])
    expect(logs).toContain('I github-sensor: webhook d-1: mention by (unknown) ignored (not a mention sender)')
    const { FakeGitHub } = await import('./fake-github.ts')
    const quiet = await mount({ gh: new FakeGitHub(), config: { mentions: ['dsh-shuangge'] } })
    expect(await quiet.run('ping', { repository }, 'd-2')).toBeNull()
    expect(quiet.logs).toContain('I github-sensor: webhook ping d-2: 0 event(s)')
    expect(quiet.h.published).toEqual([])
  })

  it('admits webhookOwners without asking GitHub', async () => {
    const { FakeGitHub } = await import('./fake-github.ts')
    const gh = new FakeGitHub()
    const { h, run, owners } = await mount({ gh, config: { webhookOwners: ['Extra'] } })
    await run('create', ownedBy('extra'), 'd-1')
    expect(h.published).toHaveLength(1)
    expect(gh.requests.filter(request => request.path.startsWith('/user'))).toEqual([])
    expect(owners()).toEqual([])
  })

  it('drops deliveries while no read has succeeded, loads once one does, and keeps the last set when a later read fails', async () => {
    const { FakeGitHub } = await import('./fake-github.ts')
    const { USER, MEMBERSHIPS } = await import('./harness.ts')
    const gh = new FakeGitHub()
    gh.set(USER, { login: 'octo' }, { status: 403 })
    gh.set(MEMBERSHIPS, [])
    const { h, run, owners } = await mount({ gh })
    await run('create', ownedBy('octo'), 'd-1')
    gh.set(USER, 'not a user')
    await vi.advanceTimersByTimeAsync(60_000)
    await run('create', ownedBy('octo'), 'd-2')
    gh.set(USER, { login: 'octo' })
    await vi.advanceTimersByTimeAsync(60_000)
    await run('create', ownedBy('octo', { ref: 'v3' }), 'd-3')
    gh.set(USER, { login: 'octo' }, { status: 403 })
    await vi.advanceTimersByTimeAsync(3_600_000)
    await run('create', ownedBy('octo', { ref: 'v4' }), 'd-4')
    expect(h.published.map(event => event.key)).toEqual(['octo/repo:tag:v3', 'octo/repo:tag:v4'])
    expect(owners()).toEqual([
      'W github-sensor: webhook owners could not be loaded: GET /user answered HTTP 403; dropping every delivery of other accounts until a load succeeds',
      'W github-sensor: webhook dropped: create d-1 from unlisted owner octo',
      'W github-sensor: webhook owners could not be loaded: GitHub answered with an unexpected body; dropping every delivery of other accounts until a load succeeds',
      'I github-sensor: webhook owners: octo and 0 admin organization(s) (0 ms)',
      'W github-sensor: webhook owners could not be loaded: GET /user answered HTTP 403; keeping the previous set',
    ])
  })

  it('treats a body that is not JSON, or lists no memberships, as a failed read', async () => {
    const { FakeGitHub } = await import('./fake-github.ts')
    const { MEMBERSHIPS } = await import('./harness.ts')
    const gh = await user()()
    gh.set(MEMBERSHIPS, { message: 'not a list' })
    const odd = await mount({ gh })
    await odd.run('create', ownedBy('octo'), 'd-1')
    expect(odd.owners()[0]).toBe('W github-sensor: webhook owners could not be loaded: GitHub answered with an unexpected body; dropping every delivery of other accounts until a load succeeds')
    const { harness } = await import('./harness.ts')
    const rules: Rule[] = []
    const logs: string[] = []
    await harness(new FakeGitHub(), {
      fetch: async () => new Response('<html>', { status: 200 }),
      beforeSensor: (ctx) => {
        vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { logs.push(String(message)) })
        ctx.provide('webhookRuntime', { register: (rule: Rule) => { rules.push(rule); return () => {} } } as never)
      },
    })
    await rules[0]!.run(delivery('create', ownedBy('octo'), 'd-2'), new AbortController().signal)
    expect(logs.some(line => line.includes('webhook owners could not be loaded: GitHub answered with an unexpected body'))).toBe(true)
  })

  it('drops everything while the token is missing', async () => {
    const { h, run, owners } = await mount({ tokens: {} })
    expect(await run('create', ownedBy('octo'), 'd-1')).toBeNull()
    expect(h.published).toEqual([])
    expect(owners()).toContain('W github-sensor: webhook owners could not be loaded: GITHUB_SENSOR_TOKEN is not configured; dropping every delivery of other accounts until a load succeeds')
  })

  it('refuses to mount with a webhook runtime and no timing, and polling alone needs none', async () => {
    const { FakeGitHub } = await import('./fake-github.ts')
    const { harness } = await import('./harness.ts')
    const register = vi.fn(() => () => {})
    await expect(harness(new FakeGitHub(), {
      omit: ['webhookOwnersRefreshMs'],
      beforeSensor: (ctx) => { ctx.provide('webhookRuntime', { register } as never) },
    })).rejects.toThrow('webhookOwnersRefreshMs or webhookOwnersMinRefreshMs is not set')
    expect(register).not.toHaveBeenCalled()
    const polling = await harness(new FakeGitHub(), { omit: ['webhookOwnersRefreshMs', 'webhookOwnersMinRefreshMs'] })
    expect(polling.sensor).toBeDefined()
  })

  it('does not register the rule when a webhook runtime appears after a sensor with no timing', async () => {
    const { FakeGitHub } = await import('./fake-github.ts')
    const { harness } = await import('./harness.ts')
    const register = vi.fn(() => () => {})
    const h = await harness(new FakeGitHub(), { omit: ['webhookOwnersMinRefreshMs'] })
    h.ctx.provide('webhookRuntime', { register } as never)
    await vi.advanceTimersByTimeAsync(0)
    expect(register).not.toHaveBeenCalled()
  })
})

describe('deliveryOwner', () => {
  it('reads the repository owner, or the installed account of an installation event', () => {
    expect(deliveryOwner({ name: 'push', payload: { repository } })).toBe('octo')
    expect(deliveryOwner({ name: 'installation', payload: { installation: { account: { login: 'Stranger' } }, repository } })).toBe('Stranger')
    expect(deliveryOwner({ name: 'installation_repositories', payload: { installation: { account: { login: 'Stranger' } } } })).toBe('Stranger')
    expect(deliveryOwner({ name: 'installation_target', payload: { account: { login: 'Target' } } })).toBe('Target')
    expect(deliveryOwner({ name: 'installation', payload: { installation: { account: null }, repository } })).toBe('octo')
    expect(deliveryOwner({ name: 'installation', payload: {} })).toBeUndefined()
  })

  it('reads no owner from a payload without one or an installation account over a repository', () => {
    expect(deliveryOwner({ name: 'push', payload: { repository: { full_name: 'x/y' } } })).toBeUndefined()
    expect(deliveryOwner({ name: 'push', payload: { installation: { account: { login: 'Stranger' } } } })).toBeUndefined()
    expect(deliveryOwner({ name: 'push', payload: 'not an object' })).toBeUndefined()
  })
})
