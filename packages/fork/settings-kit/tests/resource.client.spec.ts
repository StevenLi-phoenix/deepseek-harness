/** The resource loader: reads, actions, and the request helper. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActionFailure, ResourceLoader, createResourceStore, failureOf, isBusy, requestJson } from '../src/client.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('ResourceLoader.refresh', () => {
  it('publishes an answer with its time and shares one request between concurrent refreshes', async () => {
    const store = createResourceStore<number>()
    const read = vi.fn(() => Promise.resolve(7))
    const loader = new ResourceLoader('test', store, read, () => 42)
    const pending = Promise.all([loader.refresh(), loader.refresh()])
    expect(store.getSnapshot().refreshing).toBe(true)
    await pending
    expect(read).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot()).toMatchObject({ data: 7, checkedAt: 42, stale: false, refreshing: false })
    await loader.refresh()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('keeps the last data through failures, marks it stale, and warns once per outage', async () => {
    const store = createResourceStore<number>()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const answers: (number | Error)[] = [1, new Error('offline'), new Error('offline'), 2, new Error('again')]
    const loader = new ResourceLoader('test', store, () => {
      const answer = answers.shift()!
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
    })
    await loader.refresh()
    await loader.refresh()
    expect(store.getSnapshot()).toMatchObject({ data: 1, stale: true })
    await loader.refresh()
    expect(warn).toHaveBeenCalledTimes(1)
    await loader.refresh()
    expect(store.getSnapshot()).toMatchObject({ data: 2, stale: false })
    await loader.refresh()
    expect(warn).toHaveBeenCalledTimes(2)
  })
})

describe('ResourceLoader.act', () => {
  it('shows the optimistic patch and the busy mark at once, then takes the Host\'s answer', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const store = createResourceStore<{ rows: string[] }>()
    store.update((draft) => { draft.data = { rows: ['a', 'b'] } })
    const loader = new ResourceLoader('test', store, () => Promise.resolve({ rows: [] }))
    let answer: (value: { rows: string[] }) => void = () => {}
    const accepted = loader.act('delete:a', () => new Promise((resolve) => { answer = resolve }), data => ({ rows: data.rows.filter(row => row !== 'a') }))
    expect(store.getSnapshot()).toMatchObject({ data: { rows: ['b'] }, busy: { 'delete:a': true }, notice: null })
    answer({ rows: ['b', 'c'] })
    expect(await accepted).toBe(true)
    expect(store.getSnapshot()).toMatchObject({ data: { rows: ['b', 'c'] }, busy: {}, stale: false })
  })

  it('puts the previous data back and says why when the Host refuses', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = createResourceStore<{ rows: string[] }>()
    store.update((draft) => { draft.data = { rows: ['a'] } })
    const loader = new ResourceLoader('test', store, () => Promise.resolve({ rows: [] }))
    const accepted = await loader.act('delete:a', () => Promise.reject(new ActionFailure('config_owned', 'x')), () => ({ rows: [] }))
    expect(accepted).toBe(false)
    expect(store.getSnapshot()).toMatchObject({ data: { rows: ['a'] }, busy: {}, notice: { kind: 'error', code: 'config_owned', detail: 'x' } })
    loader.dismiss()
    expect(store.getSnapshot().notice).toBeNull()
  })

  it('reports an unexpected failure as a network failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = createResourceStore<number>()
    const loader = new ResourceLoader('test', store, () => Promise.resolve(1))
    expect(await loader.act('x', () => Promise.reject(new TypeError('boom')))).toBe(false)
    expect(store.getSnapshot().notice).toMatchObject({ code: 'network' })
  })

  it('logs the action and its outcome, never the body', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const store = createResourceStore<number>()
    const loader = new ResourceLoader('[event-console] subscriptions', store, () => Promise.resolve(1), () => 5)
    await loader.act('pause:subscription:octo', () => Promise.resolve(2))
    expect(info).toHaveBeenCalledWith('[event-console] subscriptions pause:subscription:octo ok (0 ms)')
  })

  it('does not start an action again while one with the same key is in flight', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const store = createResourceStore<number>()
    const loader = new ResourceLoader('test', store, () => Promise.resolve(1))
    let answer: (value: number) => void = () => {}
    const send = vi.fn(() => new Promise<number>((resolve) => { answer = resolve }))
    const first = loader.act('save', send)
    expect(isBusy(store.getSnapshot())).toBe(true)
    expect(await loader.act('save', send)).toBe(false)
    expect(send).toHaveBeenCalledTimes(1)
    answer(3)
    expect(await first).toBe(true)
    expect(isBusy(store.getSnapshot())).toBe(false)
    expect(await loader.act('save', () => Promise.resolve(4))).toBe(true)
  })

  it('stamps a read that lands during an action without replacing the action\'s data', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const store = createResourceStore<number>()
    store.update((draft) => { draft.data = 1 })
    const loader = new ResourceLoader('test', store, () => Promise.resolve(9), () => 7)
    let answer: (value: number) => void = () => {}
    const accepted = loader.act('save', () => new Promise((resolve) => { answer = resolve }), () => 2)
    await loader.refresh()
    expect(store.getSnapshot()).toMatchObject({ data: 2, checkedAt: 7, stale: false })
    answer(3)
    await accepted
    expect(store.getSnapshot().data).toBe(3)
  })
})

describe('requestJson', () => {
  it('sends a body as JSON with the sign-in cookie and no caching', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ ok: true })))
    vi.stubGlobal('fetch', fetchMock)
    expect(await requestJson('api/x', { body: { a: 1 } })).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledWith('api/x', {
      credentials: 'same-origin', cache: 'no-store', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}',
    })
    await requestJson('api/y')
    expect(fetchMock).toHaveBeenLastCalledWith('api/y', { credentials: 'same-origin', cache: 'no-store' })
  })

  it('turns a refusal into its code and a transport failure into network', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ error: 'not_found', detail: 'schedule' }, { status: 404 })))
    await expect(requestJson('api/x')).rejects.toMatchObject({ code: 'not_found', detail: 'schedule' })
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('<html>', { status: 502 })))
    await expect(requestJson('api/x')).rejects.toMatchObject({ code: 'internal_error' })
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))
    await expect(requestJson('api/x')).rejects.toMatchObject({ code: 'network' })
    expect(await failureOf(Response.json({ error: 'duplicate_id' }, { status: 409 }))).toMatchObject({ code: 'duplicate_id' })
  })
})
