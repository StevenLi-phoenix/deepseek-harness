import { Context } from '@deepseek-ai/cordis'
import type { BusEventInput } from '@deepseek-ai/dsh-event-bus'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import GithubSensor from '../src/index.ts'
import type { sensorDomain } from '../src/storage.ts'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { FakeGitHub, commit, release, thread } from './fake-github.ts'
import { COMMITS, NOTIFICATIONS, REL, TAGS, baseConfig, disposeAll, harness } from './harness.ts'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-21T00:00:00.000Z'))
})

afterEach(async () => {
  await disposeAll()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('GithubSensor repository streams', () => {
  it('baselines existing releases on the first poll and publishes only new ones later', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, [release(1)])
    const { published } = await harness(gh)
    expect(gh.requestsTo(REL)).toHaveLength(1)
    expect(published).toEqual([])

    gh.set(REL, [release(2), release(1)])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(published.map(event => event.key)).toEqual(['octo/repo:release:2'])
  })

  it('revalidates with If-None-Match and publishes nothing on 304', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, [release(1)])
    const { published } = await harness(gh)
    await vi.advanceTimersByTimeAsync(60_000)
    const [first, second] = gh.requestsTo(REL)
    expect(second).toMatchObject({ status: 304, headers: { 'if-none-match': first!.headers['if-none-match'] ?? '"v1"' } })
    expect(second!.headers['if-none-match']).toBe('"v1"')
    expect(published).toEqual([])
  })

  it('publishes new commits and tags oldest first, in configured stream order', async () => {
    const gh = new FakeGitHub()
    gh.set(COMMITS, [commit('c1', 'one')])
    gh.set(TAGS, [{ name: 'v1', commit: { sha: 'c1' } }])
    const { published } = await harness(gh, { config: { repos: [{ repo: 'octo/repo', watch: ['commits', 'tags'], branch: 'main' }] } })
    gh.set(COMMITS, [commit('c3', 'three'), commit('c2', 'two'), commit('c1', 'one')])
    gh.set(TAGS, [{ name: 'v2', commit: { sha: 'c3' } }, { name: 'v1', commit: { sha: 'c1' } }])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(published.map(event => event.key)).toEqual(['octo/repo:commit:c2', 'octo/repo:commit:c3', 'octo/repo:tag:v2'])
  })

  it('skips draft releases', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, [])
    const { published } = await harness(gh)
    gh.set(REL, [release(2, { draft: true }), release(3)])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(published.map(event => event.key)).toEqual(['octo/repo:release:3'])
  })

  it('sends the API headers and the repository token', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, [])
    await harness(gh)
    expect(gh.requests[0]!.headers).toMatchObject({
      'accept': 'application/vnd.github+json',
      'authorization': 'Bearer repo-token',
      'user-agent': 'dsh-github-sensor',
      'x-github-api-version': '2022-11-28',
    })
  })

  it('polls without authorization when no repository token is configured', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, [])
    await harness(gh, { tokens: {} })
    expect(gh.requests[0]!.headers).not.toHaveProperty('authorization')
  })

  it('keeps polling other repositories when one fails', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, [])
    const { published } = await harness(gh, { config: { repos: [{ repo: 'gone/repo', watch: ['releases'] }, { repo: 'octo/repo', watch: ['releases'] }] } })
    gh.set(REL, [release(1)])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gh.requestsTo('/repos/gone/repo/releases?per_page=20').map(request => request.status)).toEqual([404, 404])
    expect(published.map(event => event.key)).toEqual(['octo/repo:release:1'])
  })

  it('ignores a response body that is not the expected list', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, { unexpected: true })
    const { published } = await harness(gh)
    gh.set(REL, [release(1)])
    await vi.advanceTimersByTimeAsync(60_000)
    // The malformed first response never initialized the cursor, so this poll is the baseline.
    expect(published).toEqual([])
  })

  it('keeps cursors across restarts', async () => {
    const gh = new FakeGitHub()
    const pool = new MemoryMediaPool()
    gh.set(REL, [release(1)])
    const first = await harness(gh, { pool })
    await first.ctx.fiber.dispose()

    gh.set(REL, [release(2), release(1)])
    const second = await harness(gh, { pool })
    expect(second.published.map(event => event.key)).toEqual(['octo/repo:release:2'])
  })

  it('remembers only a bounded number of seen ids per stream', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, Array.from({ length: 5 }, (_, index) => release(index + 1)))
    const { ctx } = await harness(gh, { config: { perPage: 20, maxSeenPerStream: 3 } })
    expect(ctx.githubSensor.cursor('repo:octo/repo:releases')?.seen).toHaveLength(3)
  })
})

describe('GithubSensor notifications', () => {
  it('polls with If-Modified-Since, honors X-Poll-Interval, and publishes new threads', async () => {
    const gh = new FakeGitHub()
    const headers = { 'x-poll-interval': '120' }
    gh.set(NOTIFICATIONS, [thread('1', '2026-10-21T00:00:00Z')], { headers })
    const { ctx, published } = await harness(gh, {
      config: { notifications: true, repos: [] },
      tokens: { GITHUB_SENSOR_NOTIFICATIONS_TOKEN: 'notif-token' },
    })
    expect(gh.requestsTo(NOTIFICATIONS)).toHaveLength(1)
    expect(gh.requests[0]!.headers['authorization']).toBe('Bearer notif-token')

    gh.set(NOTIFICATIONS, [thread('2', '2026-10-21T00:01:00Z'), thread('1', '2026-10-21T00:00:00Z')], { headers })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gh.requestsTo(NOTIFICATIONS)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(60_000)
    const requests = gh.requestsTo(NOTIFICATIONS)
    expect(requests).toHaveLength(2)
    expect(requests[1]!.headers['if-modified-since']).toBeDefined()
    expect(published.map(event => event.key)).toEqual(['notification:2:2026-10-21T00:01:00Z'])
    expect(ctx.githubSensor.pollStatus('notifications')).toEqual({ at: Date.now(), ok: true })
    expect(ctx.githubSensor.pollStatus('repo:gone/repo:releases')).toBeUndefined()
  })

  it('skips notifications without a notifications token', async () => {
    const gh = new FakeGitHub()
    gh.set(NOTIFICATIONS, [])
    await harness(gh, { config: { notifications: true, repos: [] } })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(gh.requestsTo(NOTIFICATIONS)).toHaveLength(0)
  })
})

describe('GithubSensor scheduling', () => {
  it('backs off until the rate-limit reset after a 403 with no remaining quota', async () => {
    const gh = new FakeGitHub()
    const reset = String(Date.parse('2026-10-21T00:05:00Z') / 1000)
    gh.set(REL, { message: 'API rate limit exceeded' }, { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset } })
    await harness(gh)
    expect(gh.requestsTo(REL)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(240_000)
    expect(gh.requestsTo(REL)).toHaveLength(1)
    gh.set(REL, [release(1)])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gh.requestsTo(REL)).toHaveLength(2)
  })

  it('backs off for retry-after on a secondary rate limit', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, { message: 'secondary rate limit' }, { status: 429, headers: { 'retry-after': '150' } })
    await harness(gh)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(gh.requestsTo(REL)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gh.requestsTo(REL)).toHaveLength(2)
  })

  it('does not start a tick while the previous one is still running', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, [])
    let release_: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release_ = resolve })
    const slow = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      await gate
      return gh.fetch(input, init)
    }
    const { ctx } = await harness(gh)
    vi.stubGlobal('fetch', slow)
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.advanceTimersByTimeAsync(60_000)
    release_?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(gh.requestsTo(REL)).toHaveLength(2)
    expect(ctx.githubSensor.cursor('repo:octo/repo:releases')?.initialized).toBe(true)
  })

  it('rejects malformed repository names at load', () => {
    expect(() => new GithubSensor(new Context(), Object.assign({}, baseConfig, { repos: [{ repo: 'not-a-repo', watch: ['releases'] }] }))).toThrow('owner/name')
  })
})

describe('GithubSensor failure handling', () => {
  /** `fetch` that answers the first request to `path` with `reply` and serves the rest from `gh`. */
  function onceThen(gh: FakeGitHub, path: string, reply: () => Promise<Response>): typeof fetch {
    let used = false
    return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      if (!used && `${url.pathname}${url.search}` === path) {
        used = true
        return reply()
      }
      return gh.fetch(input, init)
    }
  }

  function stubOnce(gh: FakeGitHub, path: string, reply: () => Promise<Response>): void {
    vi.stubGlobal('fetch', onceThen(gh, path, reply))
  }

  it('logs and skips network failures, then recovers', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, [release(1)])
    const { ctx, published } = await harness(gh)
    for (const failure of [new Error('ECONNRESET'), 'plain failure']) {
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- exercises non-Error rejections from fetch.
      stubOnce(gh, REL, () => Promise.reject(failure))
      await vi.advanceTimersByTimeAsync(60_000)
    }
    vi.stubGlobal('fetch', gh.fetch)
    gh.set(REL, [release(2), release(1)])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(published.map(event => event.key)).toEqual(['octo/repo:release:2'])
    expect(ctx.githubSensor.cursor('repo:octo/repo:releases')?.initialized).toBe(true)
  })

  it('treats a non-JSON body as malformed', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, [])
    const { ctx } = await harness(gh)
    stubOnce(gh, REL, async () => new Response('<html>', { status: 200 }))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(ctx.githubSensor.cursor('repo:octo/repo:releases')?.etag).toBe('"v1"')
  })

  it('stores no validators when the response carries none', async () => {
    const gh = new FakeGitHub()
    const { ctx } = await harness(gh, { fetch: onceThen(gh, REL, async () => new Response(JSON.stringify([release(1)]), { status: 200 })) })
    expect(ctx.githubSensor.cursor('repo:octo/repo:releases')).toEqual({ seen: ['1'], initialized: true })
  })

  it('retries items whose publish failed on the next poll', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, [])
    const { ctx } = await harness(gh)
    const published: string[] = []
    let failures = 1
    ctx.eventBus.publish = async (event: BusEventInput) => {
      if (failures-- > 0) throw new Error('storage full')
      published.push(event.key)
      return 'accepted'
    }
    gh.set(REL, [release(1)])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(published).toEqual([])
    expect(ctx.githubSensor.cursor('repo:octo/repo:releases')).toMatchObject({ seen: [], initialized: true })
    expect(ctx.githubSensor.cursor('repo:octo/repo:releases')).not.toHaveProperty('etag')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(published).toEqual(['octo/repo:release:1'])
  })

  it('logs a forbidden response that is not a rate limit and keeps polling', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, { message: 'Resource not accessible' }, { status: 403 })
    await harness(gh)
    gh.set(REL, { message: 'quota' }, { status: 403, headers: { 'x-ratelimit-remaining': '0' } })
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gh.requestsTo(REL).map(request => request.status)).toEqual([403, 403, 403])
  })

  it('stops the remaining streams of a tick after a rate limit', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, { message: 'limited' }, { status: 429, headers: { 'retry-after': '600' } })
    gh.set(TAGS, [])
    await harness(gh, { config: { repos: [{ repo: 'octo/repo', watch: ['releases', 'tags'] }] } })
    expect(gh.requestsTo(TAGS)).toHaveLength(0)
  })

  it('stops quietly when disposed during a request', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, [])
    const { ctx } = await harness(gh)
    vi.stubGlobal('fetch', (_input: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => { reject(new Error('aborted', { cause: init.signal?.reason })) })
    }))
    await vi.advanceTimersByTimeAsync(60_000)
    await ctx.fiber.dispose()
    expect(gh.requestsTo(REL)).toHaveLength(1)
  })

  it('logs a tick whose storage write fails and still closes the domain on disposal', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, [release(1)])
    const { ctx, sensor } = await harness(gh)
    const domain = Reflect.get(sensor, 'domain') as Domain<typeof sensorDomain>
    vi.spyOn(domain.table('cursors'), 'put').mockRejectedValue(new Error('disk full'))
    const warnings: string[] = []
    vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { warnings.push(String(message)) })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(warnings).toEqual(['github-sensor: tick failed: disk full'])
    const close = vi.spyOn(domain, 'close')
    await expect(ctx.fiber.dispose()).resolves.toBeUndefined()
    expect(close).toHaveBeenCalledOnce()
  })

  it('polls the default branch when no branch is configured', async () => {
    const gh = new FakeGitHub()
    gh.set('/repos/octo/repo/commits?per_page=20', [commit('c1', 'one')])
    await harness(gh, { config: { repos: [{ repo: 'octo/repo', watch: ['commits'] }] } })
    expect(gh.requestsTo('/repos/octo/repo/commits?per_page=20')).toHaveLength(1)
  })
})

/** Collect one logger level's messages from now on. */
function logged(ctx: Context, level: 'info' | 'warn'): string[] {
  const messages: string[] = []
  vi.spyOn(ctx.logger, level).mockImplementation((message: unknown) => { messages.push(String(message)) })
  return messages
}

describe('GithubSensor renamed repositories', () => {
  const OLD_REL = '/repos/octo/old/releases?per_page=20'
  const BY_ID = '/repositories/7/releases?per_page=20'
  const repository = (fullName: string) => ({ full_name: fullName, private: false, default_branch: 'main' })

  /** GitHub after `octo/old` became `octo/repo`: every path of the old name redirects to the numeric one. */
  function renamedGitHub(): FakeGitHub {
    const gh = new FakeGitHub()
    gh.move(OLD_REL, BY_ID)
    gh.move('/repos/octo/old', '/repositories/7')
    gh.set('/repositories/7', repository('octo/repo'))
    gh.set(BY_ID, [release(1)])
    gh.set(REL, [release(1)])
    return gh
  }

  it('follows the redirect, then polls the current name and keeps the watched subject', async () => {
    const gh = renamedGitHub()
    const { ctx, published } = await harness(gh, { config: { repos: [{ repo: 'octo/old', watch: ['releases'] }] } })
    expect(ctx.githubSensor.pollStatus('repo:octo/old:releases')).toMatchObject({ ok: true })
    expect(ctx.githubSensor.cursor('repo:octo/old:releases')).toMatchObject({ initialized: true, seen: ['1'] })

    const warnings = logged(ctx, 'warn')
    gh.set(REL, [release(2), release(1)])
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gh.requestsTo(OLD_REL)).toHaveLength(1)
    expect(gh.requestsTo('/repos/octo/old')).toHaveLength(1)
    expect(gh.requestsTo(REL).map(request => request.status)).toEqual([200, 304])
    expect(published.map(event => [event.key, event.subject])).toEqual([['octo/old:release:2', 'octo/old']])
    expect(warnings).toEqual([])
  })

  it('names the rename once in the log and follows the next one', async () => {
    const gh = new FakeGitHub()
    gh.set(REL, [release(1)])
    const { ctx } = await harness(gh)
    const warnings = logged(ctx, 'warn')
    const first = '/repos/octo/first/releases?per_page=20'
    gh.move(REL, first)
    gh.set(first, [release(1)])
    gh.set('/repos/octo/repo', repository('octo/first'))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(warnings).toEqual(['github-sensor: octo/repo is now octo/first on GitHub; polling it there. Events of this watch keep the subject octo/repo; name the new repository in the watch to change it'])

    const second = '/repos/octo/second/releases?per_page=20'
    gh.move(first, second)
    gh.set(second, [release(1)])
    gh.set('/repos/octo/repo', repository('octo/second'))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(warnings).toHaveLength(2)
    expect(warnings[1]).toContain('octo/first is now octo/second')
    expect(gh.requestsTo(second).length).toBeGreaterThan(1)
  })

  it('keeps following the redirect while the current name cannot be read', async () => {
    const gh = renamedGitHub()
    gh.set('/repositories/7', { message: 'down' }, { status: 502 })
    const { ctx } = await harness(gh, { config: { repos: [{ repo: 'octo/old', watch: ['releases'] }] } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gh.requestsTo(OLD_REL)).toHaveLength(2)
    expect(ctx.githubSensor.pollStatus('repo:octo/old:releases')).toMatchObject({ ok: true })
  })

  it('does not look for a repository name when notifications are redirected', async () => {
    const gh = new FakeGitHub()
    gh.move(NOTIFICATIONS, '/moved')
    gh.set('/moved', [thread('1', '2026-10-21T00:00:00Z')])
    const { ctx } = await harness(gh, {
      config: { notifications: true, repos: [] },
      tokens: { GITHUB_SENSOR_NOTIFICATIONS_TOKEN: 'notif-token' },
    })
    expect(ctx.githubSensor.pollStatus('notifications')).toMatchObject({ ok: true })
    expect(gh.requests.map(request => request.path)).toEqual([NOTIFICATIONS, '/moved'])
  })
})

describe('GithubSensor failing streams', () => {
  const GONE = '/repos/gone/repo/releases?per_page=20'
  const gone = { config: { repos: [{ repo: 'gone/repo', watch: ['releases' as const] }] } }

  it('doubles the wait from the third failure in a row up to an hour and logs one line per attempt', async () => {
    const gh = new FakeGitHub()
    const { ctx } = await harness(gh, gone)
    const warnings = logged(ctx, 'warn')
    // After the poll at start: minutes 1 and 2, then 2, 4, 8, 16, 32 and 60 minutes later.
    const pollsByMinute: [minute: number, polls: number][] = [
      [1, 2], [2, 3], [3, 3], [4, 4], [7, 4], [8, 5], [16, 6], [32, 7], [64, 8], [123, 8], [124, 9], [184, 10],
    ]
    for (const [minute, polls] of pollsByMinute) {
      await vi.advanceTimersByTimeAsync(Date.UTC(2026, 9, 21, 0, minute) - Date.now())
      expect([minute, gh.requestsTo(GONE).length]).toEqual([minute, polls])
    }
    expect(warnings).toHaveLength(9)
    expect(warnings[0]).toBe('github-sensor: repo:gone/repo:releases: HTTP 404')
    expect(warnings[1]).toBe('github-sensor: repo:gone/repo:releases: HTTP 404 (3 failures in a row; next try in 120 s)')
    expect(warnings.at(-1)).toContain('next try in 3600 s')
    expect(ctx.githubSensor.pollStatus('repo:gone/repo:releases')).toMatchObject({ ok: false, detail: 'HTTP 404' })
  })

  it('returns to the normal period once a poll works', async () => {
    const gh = new FakeGitHub()
    const { ctx } = await harness(gh, gone)
    await vi.advanceTimersByTimeAsync(120_000)
    const notes = logged(ctx, 'info')
    gh.set(GONE, [release(1)])
    await vi.advanceTimersByTimeAsync(120_000)
    expect(notes).toContain('github-sensor: repo:gone/repo:releases: polling works again after 3 failure(s)')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gh.requestsTo(GONE).map(request => request.status)).toEqual([404, 404, 404, 200, 304])
  })

  it('polls at once when a watch names a stream that was failing', async () => {
    const gh = new FakeGitHub()
    const { ctx } = await harness(gh, gone)
    await vi.advanceTimersByTimeAsync(120_000)
    gh.set(GONE, [release(1)])
    await ctx.githubSensor.watch('mine', { repo: 'gone/repo', watch: ['releases'] })
    await vi.advanceTimersByTimeAsync(0)
    expect(gh.requestsTo(GONE).at(-1)?.status).toBe(200)
  })
})
