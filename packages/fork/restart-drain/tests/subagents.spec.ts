/**
 * Subagents through a restart with the real subagent runtime: a parked child is suspended (its parent hears nothing),
 * the next start continues it under its tree root, and its result reaches its parent as a background child's does.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { bench, eventsOf, prompt, run, type Bench, type BenchOptions } from './bench.ts'

let root: string
let pool: MemoryMediaPool
const running: Bench[] = []
const signal = new AbortController().signal

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-rds-'))
  pool = new MemoryMediaPool()
})

afterEach(async () => {
  for (const process of running.splice(0).toReversed()) await process.stop()
  await rm(root, { recursive: true, force: true })
})

/** Start a process with the subagent runtime over this test's shared media. */
async function start(options: Omit<BenchOptions, 'root' | 'pool'> = {}): Promise<Bench> {
  const process = await bench({ root, pool, subagents: true, config: { resumeDelayMs: 0, resumeRetryMs: 0, settleMs: 5_000 }, ...options })
  running.push(process)
  return process
}

/** Stop a process, as the restart does. */
async function restart(process: Bench): Promise<void> {
  running.splice(running.indexOf(process), 1)
  await process.stop()
}

/** The text of a model request, to tell which Session sent it. */
const textOf = (options: GenerateOptions): string => JSON.stringify(options.messages)

/**
 * One script entry that answers whichever Session asks: the first rule whose marker the request contains wins, so
 * concurrent Sessions get their own answers in any order.
 */
const answer = (rules: ReadonlyArray<readonly [string, StreamChunk[]]>) => (options: GenerateOptions): StreamChunk[] => {
  const text = textOf(options)
  const rule = rules.find(([marker]) => text.includes(marker))
  if (rule === undefined) throw new Error(`no scripted answer for ${text.slice(0, 200)}`)
  return rule[1]
}

/** Wait for a condition across Sessions that run concurrently. */
const eventually = (check: () => unknown): Promise<unknown> => vi.waitFor(check, { timeout: 15_000 })

/** A tool that returns when the test opens its gate; `register` adds it to a Host. */
function gatedTool(name: string): { entered: Promise<void>; open: () => void; register: (ctx: Context) => void } {
  const entered = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  const register = (ctx: Context): void => { ctx.tools.register(defineContentToolFixture({
    name,
    description: 'waits for the test',
    parameters: {},
    async execute() {
      entered.resolve(undefined)
      await gate.promise
      return [{ type: 'text', text: `${name} done` }]
    },
  })) }
  return { entered: entered.promise, open: () => { gate.resolve(undefined) }, register }
}

/** Start one background child of `parent` through the spawn provider. */
async function dispatch(process: Bench, parent: Agent, task: string): Promise<SessionId> {
  const started = await process.ctx.subagents.startActivation({
    provider: 'spawn', label: 'child', delivery: 'parent', signal, parent, prompt: [{ type: 'text', text: task }],
  })
  return started.childId
}

/** Wait until the drain reports `id` in `state`. */
async function until(process: Bench, runId: string, id: string, state: string): Promise<void> {
  await eventually(() => {
    expect(process.drain.status({ runId: run(runId) }).sessions.find(session => session.sessionId === id)?.state).toBe(state)
  })
}

/** The settlement notices a Session's log ever queued, as their text. */
async function notices(agent: Agent): Promise<string[]> {
  return (await eventsOf(agent)).flatMap((event: SessionEvent) => (event.type === 'agent/inbox/spliced'
    ? event.data.inserted.filter(message => message.source.kind === 'subagent-settled').map(message => JSON.stringify(message.content))
    : []))
}

/** Read a Session's log from storage in a process where it is not loaded. */
async function storedEvents(process: Bench, id: SessionId): Promise<readonly SessionEvent[]> {
  using observation = await process.ctx.sessionQuery.observeSession(id)
  return observation.events
}

it('suspends a parked background child without telling its idle parent, and continues it after each restart until its result reaches the parent', async () => {
  // The 2026-12-12 deploy: the job lead's turn had ended, and its workers were parked mid-turn.
  const tool = gatedTool('probe')
  const first = await start({ script: [toolCallResponse('c1', 'probe', {})], prepare: tool.register })
  const lead = await first.create('lead-a')
  const worker = await dispatch(first, lead, 'apply to the posting')
  await tool.entered
  await first.drain.begin({ runId: run('run-1') })
  tool.open()
  await until(first, 'run-1', worker, 'parked')
  const committed = await first.drain.commit({ runId: run('run-1') })
  expect(committed).toMatchObject({ busy: [], parked: [{ sessionId: worker, kind: 'subagent', parentSessionId: 'lead-a', rootSessionId: 'lead-a', state: 'pending' }] })
  await eventually(() => { expect(first.ctx.agents.get(worker)).toBeUndefined() })
  expect(await notices(lead)).toEqual([])
  expect(lead.status).toBe('idle')
  expect(first.logs.some(line => line.startsWith(`info restart-drain: recorded ${worker} (subagent) and suspended it before step 2 of turn 1`))).toBe(true)
  // The lead messages its suspended worker after the commit: the worker parks before its first request and is suspended again.
  await first.ctx.subagents.sendMessage(lead, worker, [{ type: 'text', text: 'also check the deadline' }], { signal })
  await eventually(() => { expect(first.logs.filter(line => line.startsWith(`info restart-drain: ${worker} parked`))).toHaveLength(2) })
  await first.ctx.agents.get(worker)!.whenIdle()
  expect(await notices(lead)).toEqual([])
  expect(first.adapter.requests).toHaveLength(1)
  await restart(first)

  // The continued worker parks again in a second deploy before it finishes.
  const again = gatedTool('probe')
  const second = await start({ script: [toolCallResponse('c2', 'probe', {})], prepare: again.register })
  await again.entered
  expect((await second.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ sessionId: worker, state: 'resumed' }])
  const resumed = second.adapter.requests[0]!
  const tail = resumed.messages.slice(resumed.messages.findLastIndex(message => message.role === 'tool'))
  // Agent disposal at the exit cancels the queue, so the lead's message queued after the commit is not delivered
  // (README, Known Limitations).
  expect(tail.map(message => [message.role, message.content.length])).toEqual([['tool', 1], ['user', 0]])
  expect(second.logs.some(line => line.startsWith(`info restart-drain: continued subagent ${worker} from turn 1 step 2's boundary under its tree root lead-a`))).toBe(true)
  await second.drain.begin({ runId: run('run-2') })
  again.open()
  await until(second, 'run-2', worker, 'parked')
  await second.drain.commit({ runId: run('run-2') })
  await eventually(() => { expect(second.ctx.agents.get(worker)).toBeUndefined() })
  expect(await notices(second.ctx.agents.get('lead-a' as SessionId)!)).toEqual([])
  await restart(second)

  const third = await start({ script: [answer([['apply to the posting', textResponse('APPLIED')]]), textResponse('lead read it')] })
  await eventually(() => { expect(third.adapter.requests).toHaveLength(2) })
  const leadAgain = third.ctx.agents.get('lead-a' as SessionId)!
  await leadAgain.whenIdle()
  expect((await third.drain.outcome({ runId: run('run-2') })).entries).toMatchObject([{ sessionId: worker, state: 'resumed' }])
  const delivered = await notices(leadAgain)
  expect(delivered).toHaveLength(1)
  expect(delivered[0]).toContain('finished')
  expect(delivered[0]).toContain('APPLIED')
  expect(textOf(third.adapter.requests[1]!)).not.toContain('stopped before it finished')
  // The worker ran each step once: one request per process.
  expect((await storedEvents(third, worker)).filter(event => event.type === 'step/start')).toHaveLength(3)
})

it('wakes a parent waiting in wait_agent so it is recorded too, and continues a nested child after its parent', async () => {
  const middleTool = gatedTool('probe')
  const leafTool = gatedTool('probe-leaf')
  const first = await start({
    prepare: (ctx) => { middleTool.register(ctx); leafTool.register(ctx) },
    script: [
      answer([['middle task', toolCallResponse('m1', 'probe', {})]]),
      answer([['leaf task', toolCallResponse('l1', 'probe-leaf', {})], ['middle task', toolCallResponse('m2', 'wait_agent', { timeout_ms: 3_600_000 })]]),
      answer([['leaf task', toolCallResponse('l1', 'probe-leaf', {})], ['middle task', toolCallResponse('m2', 'wait_agent', { timeout_ms: 3_600_000 })]]),
    ],
  })
  const lead = await first.create('lead-a')
  const middle = await dispatch(first, lead, 'middle task')
  await middleTool.entered
  const leaf = await dispatch(first, first.ctx.agents.get(middle)!, 'leaf task')
  middleTool.open()
  await leafTool.entered
  await eventually(() => { expect(first.adapter.requests).toHaveLength(3) })
  await first.drain.begin({ runId: run('run-1') })
  await until(first, 'run-1', middle, 'busy')
  leafTool.open()
  await until(first, 'run-1', leaf, 'parked')
  await until(first, 'run-1', middle, 'waiting')
  const committed = await first.drain.commit({ runId: run('run-1') })
  expect(committed.busy).toEqual([])
  expect(committed.parked).toEqual(expect.arrayContaining([
    expect.objectContaining({ sessionId: leaf, parentSessionId: middle, rootSessionId: 'lead-a', state: 'pending' }),
    expect.objectContaining({ sessionId: middle, parentSessionId: 'lead-a', rootSessionId: 'lead-a', state: 'pending' }),
  ]))
  expect(first.logs.some(line => line.startsWith(`info restart-drain: ${middle} waits in wait_agent; sent it an empty message`))).toBe(true)
  await first.ctx.agents.get(middle)!.whenIdle()
  expect(await notices(lead)).toEqual([])
  await restart(first)

  const second = await start({
    script: [
      answer([['leaf task', textResponse('LEAF RESULT')], ['middle task', toolCallResponse('m3', 'wait_agent', { timeout_ms: 3_600_000 })]]),
      answer([['leaf task', textResponse('LEAF RESULT')], ['middle task', toolCallResponse('m3', 'wait_agent', { timeout_ms: 3_600_000 })]]),
      answer([['LEAF RESULT', textResponse('MIDDLE RESULT')]]),
      textResponse('lead read it'),
    ],
  })
  await eventually(() => { expect(second.adapter.requests).toHaveLength(4) })
  const leadAgain = second.ctx.agents.get('lead-a' as SessionId)!
  await leadAgain.whenIdle()
  const outcome = await second.drain.outcome({ runId: run('run-1') })
  expect(outcome).toMatchObject({ settled: true })
  expect(outcome.entries.map(entry => entry.state)).toEqual(['resumed', 'resumed'])
  // The middle child was continued before the leaf, so the leaf's result reached it.
  expect(second.logs.findIndex(line => line.includes(`continued subagent ${middle}`))).toBeLessThan(second.logs.findIndex(line => line.includes(`continued subagent ${leaf}`)))
  expect(textOf(second.adapter.requests[2]!)).toContain('LEAF RESULT')
  const delivered = await notices(leadAgain)
  expect(delivered).toHaveLength(1)
  expect(delivered[0]).toContain('MIDDLE RESULT')
})

it('leaves a child its parent messaged before the resume to that message, and fails a child whose tree root is gone', async () => {
  const tool = gatedTool('probe')
  const first = await start({ script: [toolCallResponse('c1', 'probe', {}), toolCallResponse('c1', 'probe', {})], prepare: tool.register })
  const lead = await first.create('lead-a')
  const other = await first.create('lead-b')
  const worker = await dispatch(first, lead, 'apply to the posting')
  await tool.entered
  const orphan = await dispatch(first, other, 'orphan task')
  await eventually(() => { expect(first.adapter.requests).toHaveLength(2) })
  await first.drain.begin({ runId: run('run-1') })
  tool.open()
  await until(first, 'run-1', worker, 'parked')
  await until(first, 'run-1', orphan, 'parked')
  await first.drain.commit({ runId: run('run-1') })
  await restart(first)

  const second = await start({
    script: [answer([['apply to the posting', textResponse('done after the lead asked')]]), textResponse('lead read it')],
    config: { resumeDelayMs: 0, resumeRetryMs: 0, resumeAttempts: 1 },
    resolve: async (id, load) => {
      if (id === 'lead-b') return { error: { code: 'session/not-found', message: 'gone' } }
      const agent = await load()
      // The lead asks its worker before the drain continues it, and the worker answers.
      const agents = agent.ctx.get('agents')!
      await agent.ctx.get('subagents')!.sendMessage(agent, worker, [{ type: 'text', text: 'status?' }], { signal })
      await eventually(() => { expect(agents.get(worker)).toBeUndefined() })
      return { agent }
    },
  })
  await eventually(async () => { expect((await second.drain.outcome({ runId: run('run-1') })).settled).toBe(true) })
  const entries = (await second.drain.outcome({ runId: run('run-1') })).entries
  expect(entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ sessionId: worker, state: 'superseded' }),
    expect.objectContaining({ sessionId: orphan, state: 'failed', error: 'tree root lead-b: session/not-found' }),
  ]))
  await eventually(() => { expect(second.adapter.requests).toHaveLength(2) })
  await second.ctx.agents.get('lead-a' as SessionId)!.whenIdle()
})

it('records a parked child left-to-parent and cancels it when the subagent runtime does not own it', async () => {
  const process = await start()
  const lead = await process.create('lead-a')
  const child = await process.create('child-b', { parent: lead })
  await process.drain.begin({ runId: run('run-1') })
  await process.drain.commit({ runId: run('run-1') })
  child.followup(prompt('work'))
  await eventually(async () => { expect((await process.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ sessionId: 'child-b', state: 'left-to-parent' }]) })
  await child.whenIdle()
  expect(process.logs.some(line => line.includes('the subagent runtime could not suspend it'))).toBe(true)
  // A later turn of the same child is ended again at its boundary, and its record stays.
  child.followup(prompt('again'))
  await eventually(() => { expect(process.logs.filter(line => line.startsWith('info restart-drain: child-b parked'))).toHaveLength(2) })
  await child.whenIdle()
  const ends = (await eventsOf(child)).flatMap(event => (event.type === 'turn/end' ? [event.data.reason] : []))
  expect(ends).toEqual([{ kind: 'aborted', reason: { kind: 'hook', reason: 'restart-drain' } }, { kind: 'aborted', reason: { kind: 'hook', reason: 'restart-drain' } }])
  expect((await process.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ sessionId: 'child-b', state: 'left-to-parent' }])
})

/** A first process whose lead dispatched one worker, parked and committed mid-turn; it is stopped, as the restart does. */
async function parkedWorker(): Promise<SessionId> {
  const tool = gatedTool('probe')
  const first = await start({ script: [toolCallResponse('c1', 'probe', {})], prepare: tool.register })
  const lead = await first.create('lead-a')
  const worker = await dispatch(first, lead, 'apply to the posting')
  await tool.entered
  await first.drain.begin({ runId: run('run-1') })
  tool.open()
  await until(first, 'run-1', worker, 'parked')
  await first.drain.commit({ runId: run('run-1') })
  await restart(first)
  return worker
}

it.each([
  ['without the subagent runtime', { subagents: false }, 'the subagent runtime or the session query is not mounted'],
  ['without the session query', { withoutSessionQuery: true }, 'the subagent runtime or the session query is not mounted'],
] as const)('fails a recorded child after its attempts %s', async (_name, options, reason) => {
  const worker = await parkedWorker()
  const second = await start({ ...options, config: { resumeDelayMs: 0, resumeRetryMs: 0, resumeAttempts: 2 } })
  await eventually(async () => { expect((await second.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ sessionId: worker, state: 'failed', error: reason }]) })
  expect(second.adapter.requests).toHaveLength(0)
})

it('tries again while the tree root cannot be loaded or the child log cannot be read', async () => {
  const worker = await parkedWorker()
  const answers = [
    () => { throw new Error('not mounted yet') },
    () => ({ error: { code: 'session/writer-held', message: 'held' } }),
  ]
  const second = await start({
    config: { resumeDelayMs: 0, resumeRetryMs: 0, resumeAttempts: 4 },
    resolve: async (_id, load) => (answers.length > 0 ? answers.shift()!() : { agent: await load() }),
    prepare: (ctx) => {
      const query = ctx.get('sessionQuery')!
      const observe = query.observeSession.bind(query)
      let failures = 1
      vi.spyOn(query, 'observeSession').mockImplementation(async (id, options) => {
        if (id === worker && failures-- > 0) throw new Error('log unreadable')
        return observe(id, options)
      })
    },
    script: [answer([['apply to the posting', textResponse('APPLIED')]]), textResponse('lead read it')],
  })
  await eventually(async () => { expect((await second.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ sessionId: worker, state: 'resumed' }]) })
  expect(second.logs.filter(line => line.includes(`${worker} cannot be loaded yet`)).map(line => line.replace(/.*\((.*)\).*/u, '$1'))).toEqual(['not mounted yet', 'session/writer-held', 'log unreadable'])
  await eventually(() => { expect(second.adapter.requests).toHaveLength(2) })
  await second.ctx.agents.get('lead-a' as SessionId)!.whenIdle()
})

it('confirms from the child log a continuation sent before a crash, instead of sending it again', async () => {
  const worker = await parkedWorker()
  const second = await start({
    script: [answer([['apply to the posting', textResponse('APPLIED')]]), textResponse('lead read it')],
    prepare: (ctx) => {
      const subagents = ctx.get('subagents')!
      const deliver = subagents.deliverPrompt.bind(subagents)
      vi.spyOn(subagents, 'deliverPrompt').mockImplementation(async (...args) => { await deliver(...args); throw new Error('crash') })
    },
  })
  await eventually(() => { expect(second.adapter.requests).toHaveLength(2) })
  await eventually(() => { expect(second.logs.some(line => line.includes(`${worker} cannot be loaded yet (crash)`))).toBe(true) })
  await eventually(async () => { expect((await second.drain.outcome({ runId: run('run-1') })).entries).toMatchObject([{ sessionId: worker, state: 'resumed' }]) })
  expect(second.logs).toContain(`info restart-drain: ${worker} had already been continued (its log carries the continuation)`)
  expect(second.adapter.requests).toHaveLength(2)
  await second.ctx.agents.get('lead-a' as SessionId)!.whenIdle()
})

it('wakes only a Session whose open calls are all delegation or wait tools', async () => {
  const tool = gatedTool('probe')
  const process = await start({ script: [toolCallResponse('c1', 'probe', {})], prepare: tool.register, config: { settleMs: 50 } })
  const busy = await process.create('busy-a')
  busy.followup(prompt('use the probe'))
  await tool.entered
  await process.drain.begin({ runId: run('run-1') })
  expect((await process.drain.commit({ runId: run('run-1') })).busy).toMatchObject([{ sessionId: 'busy-a', state: 'busy' }])
  expect(process.logs.some(line => line.includes('sent it an empty message'))).toBe(false)
  tool.open()
  await busy.whenIdle()
})
