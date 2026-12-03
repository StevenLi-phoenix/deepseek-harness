import { describe, expect, it, vi } from 'vitest'
import { releaseEvent } from '../src/github.ts'
import { deliveryEvents, deliveryOwner, OwnerGate } from '../src/webhook.ts'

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

describe('webhook rule', () => {
  const delivery = (name: string, payload: Record<string, unknown>, deliveryId: string) => ({ kind: 'github', source: 'github-app', deliveryId, receivedAt: 0, event: { name, payload } })

  it('registers one github rule that publishes mapped events and starts no Session', async () => {
    const { vi } = await import('vitest')
    const { FakeGitHub } = await import('./fake-github.ts')
    const { harness } = await import('./harness.ts')
    vi.useFakeTimers()
    try {
      const rules: { id: string; kind: string; run: (delivery: unknown, signal: AbortSignal) => unknown }[] = []
      const disposed = vi.fn()
      const info = vi.fn()
      const h = await harness(new FakeGitHub(), {
        beforeSensor: (ctx) => {
          vi.spyOn(ctx.logger, 'info').mockImplementation(info)
          ctx.provide('webhookRuntime', { register: (rule: (typeof rules)[number]) => { rules.push(rule); return disposed } } as never)
        },
      })
      expect(rules.map(rule => [rule.id, rule.kind])).toEqual([['github-sensor', 'github']])
      const result = await rules[0]!.run({
        kind: 'github', source: 'github-app', deliveryId: 'd-9', receivedAt: 0,
        event: { name: 'create', payload: { ref_type: 'tag', ref: 'v2', repository, sender } },
      }, new AbortController().signal)
      expect(result).toBeNull()
      expect(h.published.map(event => event.key)).toEqual(['octo/repo:tag:v2'])
      expect(info).toHaveBeenCalledWith('github-sensor: webhook create d-9: 1 event(s) (1 accepted)')
      expect(await rules[0]!.run({
        kind: 'github', source: 'github-app', deliveryId: 'd-10', receivedAt: 0, event: { name: 'ping', payload: { repository } },
      }, new AbortController().signal)).toBeNull()
      expect(info).toHaveBeenCalledWith('github-sensor: webhook ping d-10: 0 event(s)')
      expect(h.published).toHaveLength(1)
      await h.ctx.fiber.dispose()
      expect(disposed).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  const mount = async (config: { webhookOwners?: string[] }) => {
    const { FakeGitHub } = await import('./fake-github.ts')
    const { harness } = await import('./harness.ts')
    const rules: { run: (delivery: unknown, signal: AbortSignal) => Promise<unknown> }[] = []
    const warn = vi.fn()
    const h = await harness(new FakeGitHub(), {
      config,
      beforeSensor: (ctx) => {
        vi.spyOn(ctx.logger, 'warn').mockImplementation(warn)
        ctx.provide('webhookRuntime', { register: (rule: (typeof rules)[number]) => { rules.push(rule); return () => {} } } as never)
      },
    })
    const run = (name: string, payload: Record<string, unknown>, id: string) =>
      rules[0]!.run(delivery(name, payload, id), new AbortController().signal)
    return { h, rules, warn, run }
  }

  it('drops deliveries of unlisted owners before the bus and accepts listed ones in any letter case', async () => {
    vi.useFakeTimers()
    try {
      const { h, warn, run } = await mount({ webhookOwners: ['OCTO', 'Other'] })
      const stranger = { repository: { ...repository, full_name: 'evil/repo', owner: { login: 'evil' } }, sender }
      expect(await run('create', { ref_type: 'tag', ref: 'v9', ...stranger }, 'd-1')).toBeNull()
      expect(await run('installation', { action: 'created', installation: { account: { login: 'evil' } }, sender }, 'd-2')).toBeNull()
      expect(h.published).toEqual([])
      expect(warn.mock.calls.map(call => String(call[0])).filter(text => text.includes('webhook dropped'))).toEqual([
        'github-sensor: webhook dropped: create d-1 from unlisted owner evil',
        'github-sensor: webhook dropped: unlisted owner evil installed the App (delivery d-2)',
      ])
      await run('create', { ref_type: 'tag', ref: 'v2', repository, sender }, 'd-3')
      expect(h.published.map(event => event.key)).toEqual(['octo/repo:tag:v2'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses to mount with a webhook runtime and no webhookOwners, and polling alone needs none', async () => {
    vi.useFakeTimers()
    try {
      const { FakeGitHub } = await import('./fake-github.ts')
      const { harness } = await import('./harness.ts')
      const register = vi.fn(() => () => {})
      await expect(harness(new FakeGitHub(), {
        config: { webhookOwners: [] },
        beforeSensor: (ctx) => { ctx.provide('webhookRuntime', { register } as never) },
      })).rejects.toThrow('webhookOwners is empty')
      expect(register).not.toHaveBeenCalled()
      const polling = await harness(new FakeGitHub(), { config: { webhookOwners: [] } })
      expect(polling.sensor).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not register the rule when a webhook runtime appears after the sensor with no webhookOwners', async () => {
    vi.useFakeTimers()
    try {
      const { FakeGitHub } = await import('./fake-github.ts')
      const { harness } = await import('./harness.ts')
      const register = vi.fn(() => () => {})
      const h = await harness(new FakeGitHub(), { config: { webhookOwners: [] } })
      h.ctx.provide('webhookRuntime', { register } as never)
      await vi.advanceTimersByTimeAsync(0)
      expect(register).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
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

describe('OwnerGate', () => {
  const gate = (owners: string[]) => {
    const warn = vi.fn<(message: string) => void>()
    return { warn, gate: new OwnerGate(owners, { warn }) }
  }

  it('admits listed owners in any letter case, and ping, which names none', () => {
    const { gate: g, warn } = gate(['Octo'])
    expect(g.admit({ name: 'push', payload: { repository } }, 'd-1')).toBe(true)
    expect(g.admit({ name: 'push', payload: { repository: { full_name: 'x/y', owner: { login: 'OCTO' } } } }, 'd-2')).toBe(true)
    expect(g.admit({ name: 'ping', payload: { zen: 'x' } }, 'd-3')).toBe(true)
    expect(warn).not.toHaveBeenCalled()
  })

  it('drops an unlisted owner and warns on the first drop, then at each power of ten', () => {
    const { gate: g, warn } = gate(['octo'])
    const stranger = { name: 'issues', payload: { action: 'opened', repository: { full_name: 'evil/r', owner: { login: 'Evil' } } } }
    for (let n = 1; n <= 100; n++) expect(g.admit(stranger, `d-${n}`)).toBe(false)
    expect(warn.mock.calls.map(call => call[0])).toEqual([
      'github-sensor: webhook dropped: issues d-1 from unlisted owner Evil',
      'github-sensor: webhook dropped: issues d-10 from unlisted owner Evil (10 dropped so far)',
      'github-sensor: webhook dropped: issues d-100 from unlisted owner Evil (100 dropped so far)',
    ])
    expect(g.admit({ ...stranger, name: 'push' }, 'd-200')).toBe(false)
    expect(warn).toHaveBeenCalledTimes(4)
  })

  it('judges installation events by the installed account and warns on every unlisted installation', () => {
    const { gate: g, warn } = gate(['octo'])
    const created = (login: string) => ({ name: 'installation', payload: { action: 'created', installation: { account: { login } }, repository } })
    expect(g.admit(created('octo'), 'd-1')).toBe(true)
    expect(g.admit(created('Stranger'), 'd-2')).toBe(false)
    expect(g.admit(created('Stranger'), 'd-3')).toBe(false)
    expect(warn.mock.calls.map(call => call[0])).toEqual([
      'github-sensor: webhook dropped: unlisted owner Stranger installed the App (delivery d-2)',
      'github-sensor: webhook dropped: unlisted owner Stranger installed the App (delivery d-3)',
    ])
    expect(g.admit({ name: 'installation', payload: { action: 'deleted', installation: { account: { login: 'Stranger' } } } }, 'd-4')).toBe(false)
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('drops deliveries that name no owner and logs them', () => {
    const { gate: g, warn } = gate(['octo'])
    expect(g.admit({ name: 'organization', payload: { action: 'member_added' } }, 'd-1')).toBe(false)
    expect(g.admit({ name: 'push', payload: 7 }, 'd-2')).toBe(false)
    expect(warn.mock.calls.map(call => call[0])).toEqual([
      'github-sensor: webhook dropped: organization d-1 from a payload without an owner',
      'github-sensor: webhook dropped: push d-2 from a payload without an owner',
    ])
  })

  it('forgets its counts at the tracking limit and warns again', () => {
    const { gate: g, warn } = gate(['octo'])
    const from = (login: string) => ({ name: 'star', payload: { repository: { full_name: 'x/y', owner: { login } } } })
    for (let n = 0; n < 1000; n++) g.admit(from(`user${n}`), `d-${n}`)
    expect(warn).toHaveBeenCalledTimes(1000)
    g.admit(from('user1000'), 'd-1000')
    expect(warn).toHaveBeenCalledTimes(1001)
    g.admit(from('user0'), 'again')
    expect(warn).toHaveBeenCalledTimes(1002)
    g.admit(from('user0'), 'again')
    expect(warn).toHaveBeenCalledTimes(1002)
  })
})
