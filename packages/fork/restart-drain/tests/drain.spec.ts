/** Real agent-loop turns through the restart drain: holds, commits, releases, expiry, and the resume after a restart. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { triggerOf } from '@deepseek-ai/dsh-turn-taint/origin'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { bench, eventsOf, prompt, run, type Bench, type BenchOptions } from './bench.ts'

let root: string
let pool: MemoryMediaPool
const running: Bench[] = []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-rd-'))
  pool = new MemoryMediaPool()
})

afterEach(async () => {
  for (const process of running.splice(0).toReversed()) await process.stop()
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

/** Start a process over this test's shared media. */
async function start(options: Omit<BenchOptions, 'root' | 'pool'> = {}): Promise<Bench> {
  const process = await bench({ root, pool, config: { resumeDelayMs: 0, resumeRetryMs: 0, settleMs: 2_000 }, ...options })
  running.push(process)
  return process
}

/** Stop a process, as the restart does. */
async function restart(process: Bench): Promise<void> {
  running.splice(running.indexOf(process), 1)
  await process.stop()
}

/** A tool that returns when the test opens its gate. */
function gatedTool(process: Bench, name = 'probe'): { entered: Promise<void>; open: () => void } {
  const entered = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  process.ctx.tools.register(defineContentToolFixture({
    name,
    description: 'waits for the test',
    parameters: {},
    async execute() {
      entered.resolve(undefined)
      await gate.promise
      return [{ type: 'text', text: `${name} done` }]
    },
  }))
  return { entered: entered.promise, open: () => { gate.resolve(undefined) } }
}

/** Wait until the drain reports `id` in `state`. */
async function until(process: Bench, id: string, state: string): Promise<void> {
  await vi.waitFor(() => {
    const status = process.drain.status({ runId: run('run-1') })
    expect(status.sessions.find(session => session.sessionId === id)?.state).toBe(state)
  })
}

const turnEnds = (events: readonly SessionEvent[]) => events.flatMap(event => (event.type === 'turn/end' ? [event.data.reason] : []))

/** Every tool call has its result, and the last turn added no assistant output after its last tool result. */
function cleanBoundary(events: readonly SessionEvent[]): void {
  const calls = events.flatMap(event => (event.type === 'tool/call' ? [event.data.callId] : []))
  const results = new Set(events.flatMap(event => (event.type === 'tool/result' ? [event.data.message.toolCallId] : [])))
  expect(calls.filter(id => !results.has(id))).toEqual([])
  const lastResult = events.findLastIndex(event => event.type === 'tool/result')
  expect(events.slice(lastResult + 1).filter(event => event.type === 'assistant/message' || event.type === 'assistant/attempt')).toEqual([])
}

/** Park `agent` before step 2 of its turn: one tool step, then the drain begins while the tool runs. */
async function parkMidTurn(process: Bench, agent: Agent): Promise<void> {
  const tool = gatedTool(process)
  agent.followup(prompt('use the probe'))
  await tool.entered
  await process.drain.begin({ runId: run('run-1') })
  await until(process, agent.id, 'busy')
  tool.open()
  await until(process, agent.id, 'parked')
}

describe('holding turns', () => {
  it('holds a running turn at its next step boundary: no model request until the release', async () => {
    const process = await start({ script: [toolCallResponse('c1', 'probe', {}), textResponse('done')] })
    const agent = await process.create('root-a')
    await parkMidTurn(process, agent)
    expect(process.adapter.requests).toHaveLength(1)
    const status = process.drain.status({ runId: run('run-1') })
    expect(status).toMatchObject({ quiesced: true, committed: false, sessions: [{ sessionId: 'root-a', state: 'parked', kind: 'root', parentSessionId: null, preset: null }] })
    expect(process.logs).toContain('info restart-drain: root-a parked before turn 1 step 2\'s model request')
    expect(process.logs.filter(line => line.includes('quiesced'))).toHaveLength(1)
    process.drain.status({ runId: run('run-1') })
    expect(process.logs.filter(line => line.includes('quiesced'))).toHaveLength(1)
    expect(await process.drain.release({ runId: run('run-1') })).toEqual({ released: true, resuming: 0 })
    await agent.whenIdle()
    expect(process.adapter.requests).toHaveLength(2)
    expect(turnEnds(await eventsOf(agent))).toEqual([{ kind: 'completed' }])
  })

  it('holds a new turn before its first request', async () => {
    const process = await start({ script: [textResponse('hi')] })
    const agent = await process.create('root-a')
    expect(await process.drain.begin({ runId: run('run-1') })).toMatchObject({ quiesced: true, sessions: [] })
    agent.followup(prompt('hello'))
    await until(process, 'root-a', 'parked')
    expect(process.adapter.requests).toHaveLength(0)
    await process.drain.release({ runId: run('run-1') })
    await agent.whenIdle()
    expect(process.adapter.requests).toHaveLength(1)
  })

  it('reports a turn whose model request is in flight as busy, and lets a cancel end a held turn', async () => {
    const process = await start({ script: ['hang'] })
    const busy = await process.create('busy-a')
    busy.followup(prompt('think'))
    await vi.waitFor(() => { expect(process.adapter.requests).toHaveLength(1) })
    const held = await process.create('held-b')
    await process.drain.begin({ runId: run('run-1') })
    held.followup(prompt('wait'))
    await until(process, 'held-b', 'parked')
    expect(process.drain.status({ runId: run('run-1') })).toMatchObject({ quiesced: false })
    expect(process.drain.status({ runId: run('run-1') }).sessions.find(session => session.sessionId === 'busy-a')?.state).toBe('busy')
    held.cancel({ kind: 'user' })
    await held.whenIdle()
    expect(turnEnds(await eventsOf(held))).toEqual([{ kind: 'aborted', reason: { kind: 'user' } }])
    expect(process.drain.status({ runId: run('run-1') }).sessions.map(session => session.sessionId)).toEqual(['busy-a'])
    busy.cancel({ kind: 'user' })
    await busy.whenIdle()
  })

  it('releases itself when its time runs out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const process = await start({ script: [textResponse('hi')], config: { ttlMs: 60_000 } })
    const agent = await process.create('root-a')
    await process.drain.begin({ runId: run('run-1') })
    agent.followup(prompt('hello'))
    await until(process, 'root-a', 'parked')
    await vi.advanceTimersByTimeAsync(60_000)
    await agent.whenIdle()
    expect(process.adapter.requests).toHaveLength(1)
    expect(process.logs).toContain('warn restart-drain: drain of run run-1 expired after 60000 ms without a restart or release; releasing it')
    expect(() => process.drain.status({ runId: run('run-1') })).toThrow(expect.objectContaining({ code: 'restart-drain/not-draining' }))
  })
})

describe('runs', () => {
  it('validates run ids and refuses a run without a drain', async () => {
    const process = await start()
    await expect(process.drain.begin({ runId: run('bad id') })).rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(() => process.drain.status({ runId: run('run-1') })).toThrow(expect.objectContaining({ code: 'restart-drain/not-draining' }))
    await expect(process.drain.commit({ runId: run('run-1') })).rejects.toMatchObject({ code: 'restart-drain/not-draining' })
    expect(await process.drain.release({ runId: run('run-1') })).toEqual({ released: false, resuming: 0 })
    await process.drain.begin({ runId: run('run-1') })
    expect(await process.drain.release({ runId: run('run-2') })).toEqual({ released: false, resuming: 0 })
    expect(await process.drain.outcome({ runId: run('run-9') })).toEqual({ runId: 'run-9', settled: true, entries: [] })
  })

  it('returns the same drain for a repeated begin, and ends it when another run begins', async () => {
    const process = await start({ script: [textResponse('hi')] })
    const agent = await process.create('root-a')
    const first = await process.drain.begin({ runId: run('run-1') })
    expect(await process.drain.begin({ runId: run('run-1') })).toEqual(first)
    agent.followup(prompt('hello'))
    await until(process, 'root-a', 'parked')
    await process.drain.begin({ runId: run('run-2') })
    // The new drain holds the turn's next boundary afresh; the first run's hold is gone.
    await agent.whenIdle()
    expect(process.adapter.requests).toHaveLength(1)
    expect(process.logs).toContain('info restart-drain: drain of run run-1 released (run run-2 begins a new drain)')
    expect(() => process.drain.status({ runId: run('run-1') })).toThrow(expect.objectContaining({ code: 'restart-drain/not-draining' }))
  })
})

describe('commit', () => {
  it('records a parked turn and ends it at the step boundary, keeping queued input', async () => {
    const process = await start({ script: [toolCallResponse('c1', 'probe', {})] })
    const agent = await process.create('root-a')
    await parkMidTurn(process, agent)
    agent.followup(prompt('later'))
    const result = await process.drain.commit({ runId: run('run-1') })
    expect(result).toEqual({
      runId: 'run-1',
      parked: [{ sessionId: 'root-a', kind: 'root', parentSessionId: null, rootSessionId: null, preset: null, state: 'pending', error: null }],
      busy: [],
    })
    await agent.whenIdle()
    const events = await eventsOf(agent)
    expect(turnEnds(events)).toEqual([{ kind: 'aborted', reason: { kind: 'hook', reason: 'restart-drain' } }])
    cleanBoundary(events)
    expect(agent.inbox.nextTurn.map(message => message.content)).toEqual([[{ type: 'text', text: 'later' }]])
    expect(process.adapter.requests).toHaveLength(1)
    expect(await process.drain.commit({ runId: run('run-1') })).toEqual(result)
  })

  it('returns a turn\'s claimed input to the queue when it parked before its first request', async () => {
    const process = await start()
    const agent = await process.create('root-a')
    await process.drain.begin({ runId: run('run-1') })
    agent.followup(prompt('first'))
    await until(process, 'root-a', 'parked')
    await process.drain.commit({ runId: run('run-1') })
    await agent.whenIdle()
    expect(agent.inbox.nextTurn.map(message => message.content)).toEqual([[{ type: 'text', text: 'first' }]])
    expect(process.adapter.requests).toHaveLength(0)
  })

  it('records and ends a turn that reaches a boundary after the commit, once per run', async () => {
    const process = await start()
    const agent = await process.create('root-a')
    await process.drain.begin({ runId: run('run-1') })
    expect((await process.drain.commit({ runId: run('run-1') })).parked).toEqual([])
    agent.followup(prompt('first'))
    await vi.waitFor(async () => { expect((await process.drain.outcome({ runId: run('run-1') })).entries).toHaveLength(1) })
    await agent.whenIdle()
    agent.followup(prompt('second'))
    await vi.waitFor(() => { expect(process.logs.filter(line => line.startsWith('info restart-drain: root-a parked'))).toHaveLength(2) })
    await agent.whenIdle()
    expect(turnEnds(await eventsOf(agent))).toHaveLength(2)
    expect(agent.inbox.nextTurn).toHaveLength(2)
    expect(process.logs.filter(line => line.startsWith('info restart-drain: recorded root-a'))).toHaveLength(1)
  })

  it('reports Sessions still busy when the commit settles', async () => {
    const process = await start({ script: ['hang'], config: { settleMs: 0 } })
    const busy = await process.create('busy-a')
    busy.followup(prompt('think'))
    await vi.waitFor(() => { expect(process.adapter.requests).toHaveLength(1) })
    await process.drain.begin({ runId: run('run-1') })
    expect(await process.drain.commit({ runId: run('run-1') })).toMatchObject({ parked: [], busy: [{ sessionId: 'busy-a', state: 'busy' }] })
    busy.cancel({ kind: 'user' })
    await busy.whenIdle()
  })

  it('does not end a turn that went on before its record was written', async () => {
    const process = await start({ script: [textResponse('hi')] })
    const agent = await process.create('root-a')
    await process.drain.begin({ runId: run('run-1') })
    agent.followup(prompt('hello'))
    await until(process, 'root-a', 'parked')
    const commit = process.drain.commit({ runId: run('run-1') })
    const release = process.drain.release({ runId: run('run-1') })
    expect(await commit).toMatchObject({ parked: [{ sessionId: 'root-a', state: 'superseded' }] })
    expect(await release).toEqual({ released: true, resuming: 0 })
    await agent.whenIdle()
    expect(process.adapter.requests).toHaveLength(1)
    expect((await process.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ sessionId: 'root-a', state: 'superseded' }])
  })

  it('does not end a held turn the owner cancelled before its record was written', async () => {
    const held: { agent?: Agent } = {}
    const process = await start({
      onLog: (line) => { if (line.startsWith('info restart-drain: root-a parked')) held.agent?.cancel({ kind: 'user' }) },
    })
    const agent = await process.create('root-a')
    held.agent = agent
    await process.drain.begin({ runId: run('run-1') })
    await process.drain.commit({ runId: run('run-1') })
    agent.followup(prompt('hello'))
    await vi.waitFor(async () => { expect((await process.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ state: 'superseded' }]) })
    await agent.whenIdle()
    expect(turnEnds(await eventsOf(agent))).toEqual([{ kind: 'aborted', reason: { kind: 'user' } }])
  })

  it('keeps a committed drain\'s held turn from its model request when the process stops, and leaves its record pending', async () => {
    const stopping: { process?: Bench; done?: Promise<void> } = {}
    const first = await start({
      script: [textResponse('earlier'), textResponse('cut by the exit')],
      onLog: (line) => { if (line.startsWith('info restart-drain: root-a parked') && stopping.process !== undefined) stopping.done = restart(stopping.process) },
    })
    const agent = await first.create('root-a')
    agent.followup(prompt('earlier'))
    await agent.whenIdle()
    await first.drain.begin({ runId: run('run-1') })
    await first.drain.commit({ runId: run('run-1') })
    stopping.process = first
    agent.followup(prompt('hello'))
    await vi.waitFor(() => { expect(stopping.done).toBeDefined() })
    await stopping.done
    expect(first.adapter.requests).toHaveLength(1)
    expect(first.logs).toContain('info restart-drain: the plugin stops; committed drain of run run-1 ended its held turns at their boundary')
    console.log('FILES', JSON.stringify(await (await import('node:fs/promises')).readdir(root, { recursive: true })))
    console.log('FIRSTLOG', first.logs.slice(-15).join('\n'))

    const second = await start({ script: [textResponse('finished')] })
    await vi.waitFor(async () => { expect((await second.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ sessionId: 'root-a', state: 'resumed' }]) })
    await second.ctx.agents.get('root-a' as never)!.whenIdle()
    expect(second.adapter.requests).toHaveLength(1)
  })

  it('ends an already recorded Session again only while it still holds', async () => {
    const held: { agent?: Agent } = {}
    const process = await start({
      onLog: (line) => { if (line.startsWith('info restart-drain: root-a parked')) held.agent?.cancel({ kind: 'user' }, { keepInbox: true }) },
    })
    const target = await process.create('root-a')
    await process.drain.begin({ runId: run('run-1') })
    await process.drain.commit({ runId: run('run-1') })
    target.followup(prompt('first'))
    await vi.waitFor(async () => { expect((await process.drain.outcome({ runId: run('run-1') })).entries).toHaveLength(1) })
    await target.whenIdle()
    held.agent = target
    target.followup(prompt('second'))
    await vi.waitFor(() => { expect(process.logs.filter(line => line.startsWith('info restart-drain: root-a parked'))).toHaveLength(2) })
    await target.whenIdle()
    expect(turnEnds(await eventsOf(target)).at(-1)).toEqual({ kind: 'aborted', reason: { kind: 'user' } })
  })
})

describe('subagents', () => {
  /**
   * A parent whose `subagent` tool runs a child Session to its end, as a foreground delegation does; the drain begins
   * once the child exists, before its first request.
   */
  async function delegation(process: Bench): Promise<{ parent: Agent; child: () => Agent | undefined }> {
    const parent = await process.create('root-a')
    let child: Agent | undefined
    process.ctx.tools.register(defineContentToolFixture({
      name: 'subagent',
      description: 'runs a child',
      parameters: {},
      async execute() {
        child = await process.create('child-b', { parent })
        await process.drain.begin({ runId: run('run-1') })
        child.followup(prompt('child task'))
        await child.whenIdle()
        return [{ type: 'text', text: 'child ended' }]
      },
    }))
    return { parent, child: () => child }
  }

  it('counts a parent waiting on a parked child as quiesced; the commit leaves the child to the parent and records the parent', async () => {
    const process = await start({ script: [toolCallResponse('c1', 'subagent', {})] })
    const { parent, child } = await delegation(process)
    parent.followup(prompt('delegate'))
    await vi.waitFor(() => { expect(child()).toBeDefined() })
    await until(process, 'child-b', 'parked')
    await vi.waitFor(() => { expect(process.drain.status({ runId: run('run-1') }).quiesced).toBe(true) })
    expect(process.drain.status({ runId: run('run-1') }).sessions).toEqual([
      { sessionId: 'root-a', state: 'waiting', kind: 'root', parentSessionId: null, preset: null },
      { sessionId: 'child-b', state: 'parked', kind: 'subagent', parentSessionId: 'root-a', preset: null },
    ])
    const result = await process.drain.commit({ runId: run('run-1') })
    expect(result.busy).toEqual([])
    expect(result.parked).toEqual(expect.arrayContaining([
      { sessionId: 'child-b', kind: 'subagent', parentSessionId: 'root-a', rootSessionId: 'root-a', preset: null, state: 'left-to-parent', error: null },
      { sessionId: 'root-a', kind: 'root', parentSessionId: null, rootSessionId: null, preset: null, state: 'pending', error: null },
    ]))
    await parent.whenIdle()
    cleanBoundary(await eventsOf(parent))
    expect(process.adapter.requests).toHaveLength(1)
  })

  it('reports a parent whose child is busy as busy, and says which Sessions did not reach a boundary when the commit settles', async () => {
    const process = await start({ script: [toolCallResponse('c1', 'subagent', {}), 'hang'], config: { settleMs: 0 } })
    const parent = await process.create('root-a')
    let child: Agent | undefined
    process.ctx.tools.register(defineContentToolFixture({
      name: 'subagent',
      description: 'runs a child',
      parameters: {},
      async execute() {
        child = await process.create('child-b', { parent })
        child.followup(prompt('child task'))
        await child.whenIdle()
        return [{ type: 'text', text: 'child ended' }]
      },
    }))
    parent.followup(prompt('delegate'))
    await vi.waitFor(() => { expect(process.adapter.requests).toHaveLength(2) })
    await process.drain.begin({ runId: run('run-1') })
    expect(process.drain.status({ runId: run('run-1') })).toMatchObject({ quiesced: false, sessions: [{ sessionId: 'root-a', state: 'busy' }, { sessionId: 'child-b', state: 'busy' }] })
    expect((await process.drain.commit({ runId: run('run-1') })).busy).toHaveLength(2)
    expect(process.logs).toContain('warn restart-drain: run run-1: 1 Session(s) did not reach a boundary within 0 ms: root-a delegating')
    child!.cancel({ kind: 'user' })
    await parent.whenIdle()
  })

  it('names the top live ancestor as the tree root, and the parent itself when it is gone', async () => {
    const process = await start()
    const top = await process.create('root-a')
    const middle = await process.create('mid-b', { parent: top })
    const leaf = await process.create('leaf-c', { parent: middle, preset: 'worker' })
    await process.drain.begin({ runId: run('run-1') })
    await process.drain.commit({ runId: run('run-1') })
    leaf.followup(prompt('work'))
    await vi.waitFor(async () => { expect((await process.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ sessionId: 'leaf-c', rootSessionId: 'root-a', preset: 'worker', state: 'left-to-parent' }]) })
    await leaf.whenIdle()
    const orphan = await process.create('orphan-d', { parent: { id: 'gone-x' } as Agent })
    orphan.followup(prompt('work'))
    await vi.waitFor(async () => { expect((await process.drain.outcome({ runId: run('run-1') })).entries).toContainEqual(expect.objectContaining({ sessionId: 'orphan-d', rootSessionId: 'gone-x' })) })
  })
})

describe('resume', () => {
  it('continues a committed Session after the restart from its step boundary, untrusted and without words, once', async () => {
    const first = await start({ script: [toolCallResponse('c1', 'probe', {})] })
    await parkMidTurn(first, await first.create('root-a'))
    await first.drain.commit({ runId: run('run-1') })
    await restart(first)

    const second = await start({ script: [textResponse('finished')] })
    await vi.waitFor(async () => { expect(await second.drain.outcome({ runId: run('run-1') })).toMatchObject({ settled: true, entries: [{ sessionId: 'root-a', state: 'resumed' }] }) })
    const agent = second.ctx.agents.get('root-a' as never)!
    await agent.whenIdle()
    expect(second.adapter.requests).toHaveLength(1)
    const request = second.adapter.requests[0]!
    // The request ends with the tool step's result: nothing was added in words.
    const tail = request.messages.slice(request.messages.findLastIndex(message => message.role === 'tool'))
    expect(tail.map(message => [message.role, message.content.length])).toEqual([['tool', 1], ['user', 0]])
    const continuation = (await eventsOf(agent)).flatMap(event => (event.type === 'user/message' && event.data.source.kind === 'retry' ? [event.data] : []))
    expect(continuation).toHaveLength(1)
    expect(continuation[0]!.content).toEqual([])
    expect(triggerOf(continuation[0]!.source)).toBe('peer:dsh-upgrade')
    expect(second.logs.some(line => line.startsWith('info restart-drain: continued root-a from turn 1 step 2\'s boundary'))).toBe(true)
    await restart(second)

    const third = await start({ script: [] })
    await vi.waitFor(async () => { expect((await third.drain.outcome({ runId: run('run-1') })).settled).toBe(true) })
    expect(third.adapter.requests).toHaveLength(0)
    expect(third.logs.some(line => line.includes('to continue after the restart'))).toBe(false)
  })

  it('confirms from the log a continuation sent before a crash, instead of sending it again', async () => {
    const first = await start({ script: [toolCallResponse('c1', 'probe', {})] })
    await parkMidTurn(first, await first.create('root-a'))
    await first.drain.commit({ runId: run('run-1') })
    await restart(first)

    const second = await start({
      script: [textResponse('finished')],
      resolve: async (_id, load) => {
        const agent = await load()
        const send = agent.send.bind(agent)
        vi.spyOn(agent, 'send').mockImplementation((message, target, wake) => { send(message, target, wake); throw new Error('crash') })
        return { agent }
      },
    })
    await vi.waitFor(() => { expect(second.logs.some(line => line.includes('background work failed: crash'))).toBe(true) })
    expect((await second.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ state: 'resuming' }])
    await second.ctx.agents.get('root-a' as never)!.whenIdle()
    await restart(second)

    const third = await start({ script: [] })
    await vi.waitFor(async () => { expect((await third.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ state: 'resumed' }]) })
    expect(third.adapter.requests).toHaveLength(0)
    expect(third.logs).toContain('info restart-drain: root-a had already been continued (its log carries the continuation)')
  })

  it('continues the recorded Sessions in this process when the deploy releases a committed drain', async () => {
    const process = await start({ script: [toolCallResponse('c1', 'probe', {}), textResponse('finished')] })
    const agent = await process.create('root-a')
    await parkMidTurn(process, agent)
    await process.drain.commit({ runId: run('run-1') })
    await agent.whenIdle()
    expect(await process.drain.release({ runId: run('run-1') })).toEqual({ released: true, resuming: 1 })
    await vi.waitFor(async () => { expect((await process.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ state: 'resumed' }]) })
    await agent.whenIdle()
    expect(process.adapter.requests).toHaveLength(2)
  })

  it('marks a Session that ran a model step before the resume as superseded', async () => {
    const first = await start({ script: [toolCallResponse('c1', 'probe', {})] })
    await parkMidTurn(first, await first.create('root-a'))
    await first.drain.commit({ runId: run('run-1') })
    await restart(first)
    const second = await start({
      script: [textResponse('answered the owner')],
      resolve: async (_id, load) => {
        const agent = await load()
        agent.followup(prompt('owner asks again'))
        await agent.whenIdle()
        return { agent }
      },
    })
    await vi.waitFor(async () => { expect((await second.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ state: 'superseded' }]) })
    expect(second.adapter.requests).toHaveLength(1)
  })

  it('tries again while the process cannot load the Session, and gives up after the attempts', async () => {
    const first = await start({ script: [toolCallResponse('c1', 'probe', {})] })
    await parkMidTurn(first, await first.create('root-a'))
    await first.drain.commit({ runId: run('run-1') })
    await restart(first)
    const answers = [
      () => { throw new Error('not mounted yet') },
      () => ({ error: { code: 'session/writer-held', message: 'held' } }),
      () => ({ error: { code: 'gateway/internal', message: 'restoring' } }),
    ]
    const second = await start({
      config: { resumeAttempts: 3, resumeRetryMs: 0, resumeDelayMs: 0 },
      resolve: async () => Promise.resolve(answers.shift()!()),
    })
    await vi.waitFor(async () => { expect((await second.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ state: 'failed', error: 'gateway/internal' }]) })
    expect(second.logs.filter(line => line.includes('cannot be loaded yet'))).toHaveLength(2)
    expect(second.logs).toContain('warn restart-drain: could not continue root-a after 3 attempt(s): gateway/internal')
  })

  it('fails a Session the process cannot continue at all, and keeps finished records only for retainMs', async () => {
    const first = await start({ script: [toolCallResponse('c1', 'probe', {})] })
    await parkMidTurn(first, await first.create('root-a'))
    await first.drain.commit({ runId: run('run-1') })
    await restart(first)
    const second = await start({ resolve: async () => Promise.resolve({ error: { code: 'session/not-found', message: 'gone' } }) })
    await vi.waitFor(async () => { expect((await second.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ state: 'failed', error: 'session/not-found' }]) })
    expect(second.logs).toContain('warn restart-drain: root-a cannot be continued: session/not-found')
    await restart(second)
    const third = await start({ config: { retainMs: 1 } })
    await new Promise(resolve => setTimeout(resolve, 5))
    await restart(third)
    const fourth = await start({ config: { retainMs: 1 } })
    expect((await fourth.drain.outcome({ runId: run('run-1') })).entries).toEqual([])
  })

  it('leaves a record alone once a later run has recorded the Session again', async () => {
    const process = await start({
      script: [toolCallResponse('c1', 'probe', {})],
      config: { resumeRetryMs: 50, resumeAttempts: 2 },
      resolve: async () => Promise.resolve({ error: { code: 'gateway/internal', message: 'restoring' } }),
    })
    const agent = await process.create('root-a')
    await parkMidTurn(process, agent)
    await process.drain.commit({ runId: run('run-1') })
    await agent.whenIdle()
    await process.drain.release({ runId: run('run-1') })
    // While run-1's resume waits to try again, run-2 records the Session afresh.
    await process.drain.begin({ runId: run('run-2') })
    await process.drain.commit({ runId: run('run-2') })
    agent.followup(prompt('again'))
    await vi.waitFor(async () => { expect((await process.drain.outcome({ runId: run('run-2') })).entries).toHaveLength(1) })
    await vi.waitFor(() => { expect(process.logs.some(line => line.startsWith('warn restart-drain: could not continue root-a'))).toBe(true) })
    expect(await process.drain.outcome({ runId: run('run-1') })).toEqual({ runId: 'run-1', settled: true, entries: [] })
    expect((await process.drain.outcome({ runId: run('run-2') })).entries).toMatchObject([{ state: 'pending' }])
  })
})
