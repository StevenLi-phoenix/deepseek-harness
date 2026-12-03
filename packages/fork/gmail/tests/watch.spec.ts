import type { BusEventInput, PublishOutcome } from '@deepseek-ai/dsh-event-bus'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SearchOptions, SearchResult, ThreadSummary } from '../src/index.ts'
import { assertWatches, MailWatcher, MAX_SEEN_PER_WATCH, type MailWatch } from '../src/watch.ts'
import { connect, disposeAll, mount, rejection, START } from './fixture.ts'

const MINUTE = 60_000

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
})

afterEach(async () => {
  await disposeAll()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function watchOf(overrides: Partial<MailWatch> = {}): MailWatch {
  return { id: 'nyu', account: 'nyu', query: 'in:inbox', everyMinutes: 5, ignoreSubjects: [], ignoreSenders: [], maxPages: 3, ...overrides }
}

function thread(id: string, overrides: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id, subject: `Subject ${id}`, from: 'Ada <Ada@Example.com>', date: 1000, snippet: `snippet ${id}`, messages: 1, unread: true, labels: [], ...overrides,
  }
}

function page(threads: ThreadSummary[], nextPageToken: string | null = null): SearchResult {
  return { threads, nextPageToken, estimate: threads.length }
}

/** A watcher over scripted search answers: each call takes the next answer, or the last one again. */
function harness(watches: MailWatch[], answers: Array<SearchResult | Error | Promise<SearchResult>>, pageSize = 20) {
  const searches: Array<{ account: string; query: string; options: SearchOptions }> = []
  const events: BusEventInput[] = []
  const logs: string[] = []
  const state = { publish: async (_event: BusEventInput): Promise<PublishOutcome> => 'accepted' }
  let call = 0
  const watcher = new MailWatcher({
    search: async (account, query, options) => {
      searches.push({ account, query, options })
      const answer = answers[Math.min(call++, answers.length - 1)]
      if (answer instanceof Error) throw answer
      return await answer as SearchResult
    },
    publish: async (event) => {
      const outcome = await state.publish(event)
      events.push(event)
      return outcome
    },
    pageSize,
    schedule: {
      timeout: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs)
        return () => { clearTimeout(timer) }
      },
      interval: (callback, delayMs) => {
        const timer = setInterval(callback, delayMs)
        return () => { clearInterval(timer) }
      },
    },
    logger: {
      debug: (message) => { logs.push(`debug ${message}`) },
      info: (message) => { logs.push(`info ${message}`) },
      warn: (message) => { logs.push(`warn ${message}`) },
    },
  }, watches)
  return { watcher, searches, events, logs, state }
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

describe('scheduling', () => {
  it('schedules nothing without watches', async () => {
    const { watcher, searches, logs } = harness([], [page([])])
    const stop = watcher.start()
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    stop()
    expect(searches).toEqual([])
    expect(logs).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('polls right after start and then every everyMinutes, asking for pageSize threads', async () => {
    const { watcher, searches, logs } = harness([watchOf({ everyMinutes: 2 })], [page([])], 7)
    const stop = watcher.start()
    expect(searches).toHaveLength(0)
    await settle()
    expect(searches).toEqual([{ account: 'nyu', query: 'in:inbox', options: { max: 7, pageToken: undefined } }])
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    expect(searches).toHaveLength(3)
    expect(logs).toEqual(Array(3).fill('debug gmail: watch nyu: 0 new, 0 ignored, 0 published'))
    stop()
  })

  it('stops polling and publishing when disposed, also for a poll still running', async () => {
    const pending = Promise.withResolvers<SearchResult>()
    const { watcher, searches, events } = harness([watchOf()], [pending.promise])
    const stop = watcher.start()
    await settle()
    expect(searches).toHaveLength(1)
    stop()
    pending.resolve(page([thread('t1')]))
    await settle()
    await vi.advanceTimersByTimeAsync(20 * MINUTE)
    expect(events).toEqual([])
    expect(searches).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('skips a tick while the previous poll of the watch is still running', async () => {
    const pending = Promise.withResolvers<SearchResult>()
    const { watcher, searches } = harness([watchOf({ everyMinutes: 1 })], [pending.promise, page([])])
    const stop = watcher.start()
    await vi.advanceTimersByTimeAsync(3 * MINUTE)
    expect(searches).toHaveLength(1)
    pending.resolve(page([]))
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(searches).toHaveLength(2)
    stop()
  })

  it('polls each watch on its own', async () => {
    const { watcher, searches } = harness([watchOf(), watchOf({ id: 'home', account: 'home', query: 'is:unread' })], [page([])])
    const stop = watcher.start()
    await settle()
    expect(searches.map(call => [call.account, call.query])).toEqual([['nyu', 'in:inbox'], ['home', 'is:unread']])
    stop()
  })
})

describe('publishing', () => {
  it('publishes one event per new thread, oldest first, and nothing for unchanged threads', async () => {
    const { watcher, events, logs } = harness([watchOf()], [page([thread('t2', { date: 2000 }), thread('t1', { date: null })])])
    const stop = watcher.start()
    await settle()
    expect(events).toEqual([
      {
        source: 'gmail', kind: 'gmail.mail.nyu', key: 'nyu:t1:1', subject: 'nyu', title: 'New mail for nyu', actor: 'ada@example.com',
        text: 'Thread t1 · From: Ada <Ada@Example.com> · Subject: Subject t1 · snippet t1', occurredAt: undefined,
      },
      expect.objectContaining({ key: 'nyu:t2:1', occurredAt: 2000 }),
    ])
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(events).toHaveLength(2)
    expect(logs).toEqual([
      'debug gmail: watch nyu: 2 new, 0 ignored, 2 published',
      'debug gmail: watch nyu: 0 new, 0 ignored, 0 published',
    ])
    stop()
  })

  it('publishes a thread again when a message was added, and counts every publish outcome as handled', async () => {
    const { watcher, events, state } = harness([watchOf({ everyMinutes: 1 })], [
      page([thread('t1')]), page([thread('t1', { messages: 2 })]), page([thread('t1', { messages: 2 })]),
    ])
    const outcomes: PublishOutcome[] = ['duplicate', 'suppressed', 'unmatched']
    state.publish = async () => outcomes.shift() ?? 'accepted'
    const stop = watcher.start()
    await settle()
    await vi.advanceTimersByTimeAsync(MINUTE)
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(events.map(event => event.key)).toEqual(['nyu:t1:1', 'nyu:t1:2'])
    stop()
  })

  it('omits the actor when the sender cannot be parsed', async () => {
    const { watcher, events } = harness([watchOf()], [page([thread('t1', { from: 'undisclosed recipients' }), thread('t0', { from: '' })])])
    const stop = watcher.start()
    await settle()
    expect(events).toHaveLength(2)
    expect(events.every(event => event.actor === undefined)).toBe(true)
    stop()
  })

  it('keeps a thread unseen when publish rejects, retries it, and logs the failure once and the recovery once', async () => {
    const { watcher, events, logs, state } = harness([watchOf({ everyMinutes: 1 })], [page([thread('t2'), thread('t1')])])
    let failures = 3
    state.publish = async () => {
      if (failures-- > 0) throw new Error('bus is down')
      return 'accepted'
    }
    const stop = watcher.start()
    await settle()
    await vi.advanceTimersByTimeAsync(MINUTE)
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(events).toEqual([])
    expect(logs).toEqual(['warn gmail: watch nyu: poll failed: bus is down'])
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(events.map(event => event.key)).toEqual(['nyu:t1:1', 'nyu:t2:1'])
    expect(logs).toEqual([
      'warn gmail: watch nyu: poll failed: bus is down',
      'debug gmail: watch nyu: 2 new, 0 ignored, 2 published',
      'info gmail: watch nyu: polling works again',
    ])
    stop()
  })

  it('logs a search failure by message, again when the message changes, and never throws out of the timer', async () => {
    const { watcher, logs } = harness([watchOf({ everyMinutes: 1 })], [
      new Error('needs a new sign-in'), new Error('needs a new sign-in'), new Error('HTTP 500'), page([]),
    ])
    const stop = watcher.start()
    await settle()
    await vi.advanceTimersByTimeAsync(3 * MINUTE)
    expect(logs).toEqual([
      'warn gmail: watch nyu: poll failed: needs a new sign-in',
      'warn gmail: watch nyu: poll failed: HTTP 500',
      'debug gmail: watch nyu: 0 new, 0 ignored, 0 published',
      'info gmail: watch nyu: polling works again',
    ])
    stop()
  })

  it('logs counts only, never mail text, subjects, or addresses', async () => {
    const { watcher, logs } = harness([watchOf({ ignoreSubjects: ['secret'] })], [page([thread('t1', { subject: 'secret plan' }), thread('t2', { subject: 'quarterly numbers' })])])
    const stop = watcher.start()
    await settle()
    expect(logs).toEqual(['debug gmail: watch nyu: 2 new, 1 ignored, 1 published'])
    stop()
  })

  it('remembers at most MAX_SEEN_PER_WATCH identities, dropping the oldest', async () => {
    const threads = Array.from({ length: MAX_SEEN_PER_WATCH + 1 }, (_, index) => thread(`t${MAX_SEEN_PER_WATCH - index}`))
    const { watcher, events } = harness([watchOf({ everyMinutes: 1 })], [page(threads)])
    const stop = watcher.start()
    await settle()
    expect(events).toHaveLength(MAX_SEEN_PER_WATCH + 1)
    expect(events[0]?.key).toBe('nyu:t0:1')
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(events).toHaveLength(MAX_SEEN_PER_WATCH + 2)
    expect(events.at(-1)?.key).toBe('nyu:t0:1')
    stop()
  })
})

describe('ignore rules', () => {
  async function published(overrides: Partial<MailWatch>, threads: ThreadSummary[]): Promise<string[]> {
    const { watcher, events, logs } = harness([watchOf(overrides)], [page(threads)])
    const stop = watcher.start()
    await settle()
    stop()
    expect(logs).toHaveLength(1)
    return events.map(event => event.key.split(':')[1] ?? '')
  }

  it('skips a thread whose subject matches a pattern, case-insensitively', async () => {
    expect(await published({ ignoreSubjects: ['^newsletter', 'WEBINAR'] }, [
      thread('a', { subject: 'Newsletter 12' }), thread('b', { subject: 'Join our Webinar' }), thread('c', { subject: 'Your grade' }),
    ])).toEqual(['c'])
  })

  it('skips a sender by exact address, exact domain, or subdomain, and keeps look-alikes', async () => {
    expect(await published({ ignoreSenders: ['boss@corp.com', 'workday.com'] }, [
      thread('exact', { from: 'Boss <Boss@Corp.com>' }),
      thread('domain', { from: 'noreply@workday.com' }),
      thread('sub', { from: 'HR <hr@mail.eu.workday.com>' }),
      thread('lookalike', { from: 'x@notworkday.com' }),
      thread('other', { from: 'peer@corp.com' }),
      thread('unparsable', { from: 'nobody' }),
    ])).toEqual(['unparsable', 'other', 'lookalike'])
  })

  it('compares sender entries in lower case after trimming', async () => {
    expect(await published({ ignoreSenders: [' WorkDay.com '] }, [thread('a', { from: 'a@workday.com' }), thread('b', { from: 'b@other.com' })])).toEqual(['b'])
  })

  it('marks an ignored thread seen so it is not counted again', async () => {
    const { watcher, logs } = harness([watchOf({ everyMinutes: 1, ignoreSubjects: ['spam'] })], [page([thread('a', { subject: 'spam' })])])
    const stop = watcher.start()
    await settle()
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(logs).toEqual(['debug gmail: watch nyu: 1 new, 1 ignored, 0 published', 'debug gmail: watch nyu: 0 new, 0 ignored, 0 published'])
    stop()
  })
})

describe('paging', () => {
  it('reads the next page while a page holds something new, and stops at one with nothing new', async () => {
    const { watcher, searches, events } = harness([watchOf({ maxPages: 5 })], [
      page([thread('t6'), thread('t5')], 'p2'), page([thread('t4'), thread('t3')], 'p3'), page([thread('t2'), thread('t1')], null),
    ])
    const stop = watcher.start()
    await settle()
    expect(searches.map(call => call.options.pageToken)).toEqual([undefined, 'p2', 'p3'])
    expect(events.map(event => event.key)).toEqual(['nyu:t1:1', 'nyu:t2:1', 'nyu:t3:1', 'nyu:t4:1', 'nyu:t5:1', 'nyu:t6:1'])
    stop()
  })

  it('stops at a page whose threads are all seen, though a next page exists', async () => {
    const { watcher, searches, events } = harness([watchOf({ everyMinutes: 1, maxPages: 5 })], [
      page([thread('t1')]), page([thread('t2'), thread('t1')], 'p2'), page([thread('t1')], 'p3'),
    ])
    const stop = watcher.start()
    await settle()
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(searches.map(call => call.options.pageToken)).toEqual([undefined, undefined, 'p2'])
    expect(events.map(event => event.key)).toEqual(['nyu:t1:1', 'nyu:t2:1'])
    stop()
  })

  it('stops when there is no next page', async () => {
    const { watcher, searches } = harness([watchOf({ maxPages: 5 })], [page([thread('t1')], null)])
    const stop = watcher.start()
    await settle()
    expect(searches).toHaveLength(1)
    stop()
  })

  it('stops after maxPages and publishes a thread listed on two pages once', async () => {
    const { watcher, searches, events } = harness([watchOf({ maxPages: 2 })], [page([thread('t3'), thread('t2')], 'p2'), page([thread('t2'), thread('t1')], 'p3')])
    const stop = watcher.start()
    await settle()
    expect(searches).toHaveLength(2)
    expect(events.map(event => event.key)).toEqual(['nyu:t1:1', 'nyu:t2:1', 'nyu:t3:1'])
    stop()
  })
})

describe('load-time validation', () => {
  it('accepts valid watches and none', () => {
    expect(() => { assertWatches([]) }).not.toThrow()
    expect(() => { assertWatches([watchOf(), watchOf({ id: 'a-1', ignoreSubjects: ['^x+$'], ignoreSenders: ['a.com'] })]) }).not.toThrow()
  })

  it.each([
    ['a bad id', [watchOf({ id: 'Bad_ID' })], 'gmail: watches[0] id "Bad_ID" must hold lower-case letters, digits, and dashes only'],
    ['a duplicate id', [watchOf(), watchOf()], 'gmail: watches[1] id "nyu" is used by an earlier watch'],
    ['an empty account', [watchOf({ account: ' ' })], 'gmail: watches[0] (nyu) account is empty'],
    ['an empty query', [watchOf({ query: '' })], 'gmail: watches[0] (nyu) query is empty'],
    ['an empty sender entry', [watchOf({ ignoreSenders: ['a.com', ' '] })], 'gmail: watches[0] (nyu) ignoreSenders holds an empty entry'],
  ])('rejects %s', (_case, watches, message) => {
    expect(() => { assertWatches(watches) }).toThrow(message)
  })

  it('names the watch and the pattern of an invalid regular expression', () => {
    expect(() => { assertWatches([watchOf(), watchOf({ id: 'home', ignoreSubjects: ['ok', '(unclosed'] })]) })
      .toThrow(/^gmail: watch home ignoreSubjects pattern "\(unclosed" is not a valid regular expression: /u)
  })
})

describe('the service', () => {
  /** A bus that records what it is given. */
  function bus(published: BusEventInput[]) {
    return { publish: async (event: BusEventInput): Promise<PublishOutcome> => { published.push(event); return 'accepted' } }
  }

  const MAIL = {
    id: 't1',
    messages: [{
      id: 'm1', threadId: 't1', snippet: 'hello', internalDate: '5000',
      payload: { headers: [{ name: 'Subject', value: 'Plan' }, { name: 'From', value: 'Ada <ada@example.com>' }] },
    }],
  }

  it('fails to load on an invalid watch', async () => {
    const error = await rejection(mount({ config: { watches: [watchOf({ id: 'BAD' })] } }))
    expect(error.message).toContain('gmail: watches[0] id "BAD"')
  })

  it('runs nothing and logs nothing new without watches', async () => {
    const env = await mount()
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(env.logs.filter(line => /watch/u.test(line))).toEqual([])
  })

  it('warns once while no event bus is mounted and publishes the waiting thread once one is', async () => {
    const env = await mount({ config: { watches: [watchOf({ everyMinutes: 1 })] } })
    await connect(env, 'nyu', 'owner@example.com')
    env.google.mailbox('owner@example.com').threads.set('t1', MAIL)
    await vi.advanceTimersByTimeAsync(3 * MINUTE)
    expect(env.logs.filter(line => /no event bus/u.test(line))).toEqual(['warn gmail: watch nyu: poll failed: no event bus is mounted'])
    const published: BusEventInput[] = []
    env.ctx.provide('eventBus', bus(published) as never)
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(published.map(event => event.key)).toEqual(['nyu:t1:1'])
    expect(env.logs).toContain('info gmail: watch nyu: polling works again')
  })

  it('polls the service search from its start, publishes to the bus, and stops with its fiber', async () => {
    const published: BusEventInput[] = []
    const env = await mount({ eventBus: bus(published), config: { watches: [watchOf({ everyMinutes: 1 })] } })
    expect(env.logs).toContain('info gmail: 1 mail watch(es) (nyu every 1 min)')
    await connect(env, 'nyu', 'owner@example.com')
    env.google.mailbox('owner@example.com').threads.set('t1', MAIL)
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(published).toEqual([{
      source: 'gmail', kind: 'gmail.mail.nyu', key: 'nyu:t1:1', subject: 'nyu', title: 'New mail for nyu', actor: 'ada@example.com',
      text: 'Thread t1 · From: Ada <ada@example.com> · Subject: Plan · hello', occurredAt: 5000,
    }])
    expect(env.logs).toContain('debug gmail: watch nyu: 1 new, 0 ignored, 1 published')
    const polls = env.google.callsTo('GET', '/threads').length
    await env.fiber.dispose()
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(env.google.callsTo('GET', '/threads')).toHaveLength(polls)
  })

  it('treats an event bus that went away after start as a failed poll', async () => {
    const published: BusEventInput[] = []
    const env = await mount({ eventBus: bus(published), config: { watches: [watchOf({ everyMinutes: 1 })] } })
    await connect(env, 'nyu', 'owner@example.com')
    env.google.mailbox('owner@example.com').threads.set('t1', MAIL)
    env.ctx.set('eventBus', undefined)
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(published).toEqual([])
    expect(env.logs).toContain('warn gmail: watch nyu: poll failed: no event bus is mounted')
  })
})
