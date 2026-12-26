/** A suspended child reports no settlement to its parent until a later message continues it. */

import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SubagentRuntime from '../src/index.ts'
import type { SubagentResult, SubagentRun } from '../src/types.ts'
import { mountLocalActivations } from './local-activation.ts'
import { subagentManager } from './manager-internals.ts'
import { TestSessionQuery } from './test-session-query.ts'

const CAUSE = { kind: 'hook', reason: 'test-suspend' } as const
const signal = new AbortController().signal
const logs: string[] = []

afterEach(() => { logs.length = 0 })

/** Boot a tree root over Sessions on disk with the spawn provider, the scripted model, and cold restoration. */
async function boot(script: ConstructorParameters<typeof MockAdapter>[0]): Promise<{ ctx: Context; parent: Agent; adapter: MockAdapter }> {
  const ctx = new Context()
  ctx.logger.exporter({ levels: { default: 3 }, export: (line) => { logs.push(`${line.type} ${String(line.args[0])}`) } })
  await mountLocalActivations(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(TestSessionQuery)
  if (ctx.get('sessionProjections') === undefined) await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(Spawn, { providerName: 'spawn' })
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const parent = await (await ctx.agents.create({ sessionId: brandString<SessionId>('parent'), agentOptions: { provider: 'mock', model: 'mock' } })).agent
  return { ctx, parent, adapter }
}

/** Start one background child whose first model request hangs until its turn is cancelled. */
async function hangingChild(ctx: Context, parent: Agent, adapter: MockAdapter): Promise<SessionId> {
  const started = await ctx.subagents.startActivation({
    provider: 'spawn', label: 'long task', delivery: 'parent', signal, parent, prompt: [{ type: 'text', text: 'do the long task' }],
  })
  await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
  return started.childId
}

/** The settlement notices the parent's log ever queued. */
async function notices(parent: Agent): Promise<UserMessage[]> {
  return (await parent.session.readEvents()).flatMap(event => (event.type === 'agent/inbox/spliced'
    ? event.data.inserted.filter(message => message.source.kind === 'subagent-settled')
    : []))
}

it('withholds the settlement of a suspended child, and a later message continues it with its result going to the parent', async () => {
  const { ctx, parent, adapter } = await boot(['hang', textResponse('CHILD_RESULT'), textResponse('parent read it')])
  const childId = await hangingChild(ctx, parent, adapter)

  expect(ctx.subagents.suspend(childId, CAUSE)).toBe(true)
  await vi.waitFor(() => { expect(ctx.agents.get(childId)).toBeUndefined() })
  expect(await notices(parent)).toEqual([])
  expect(parent.status).toBe('idle')
  expect(adapter.requests).toHaveLength(1)
  expect(logs).toContain(`info subagent "${childId}" was suspended; its parent gets no settlement notice for this epoch`)

  const rpcId = brandString<SessionRequestId>('untrusted:test:continue')
  await ctx.subagents.deliverPrompt(childId, [], { delivery: 'steer', source: { kind: 'retry', rpcId }, signal })
  await vi.waitFor(() => { expect(adapter.requests).toHaveLength(3) })
  await parent.whenIdle()
  // The continued child's request carries its earlier history and the empty continuation, nothing in words.
  expect(adapter.requests[1]!.messages.at(-1)).toMatchObject({ role: 'user', content: [], source: { kind: 'retry', rpcId } })
  const notice = adapter.requests[2]!.messages.find(message => message.source?.kind === 'subagent-settled')
  const texts = notice?.content.flatMap(block => (block.type === 'text' ? [block.text] : [])) ?? []
  expect(texts.some(text => text.includes('finished'))).toBe(true)
  expect(texts).toContain('CHILD_RESULT')
  expect(JSON.stringify(adapter.requests[2]!.messages)).not.toContain('stopped before it finished')
})

it('ends the suspension when a resident child accepts a message, and keeps it through teardown otherwise', async () => {
  const { ctx, parent, adapter } = await boot(['hang', 'hang', textResponse('second result'), textResponse('parent read it')])
  const childId = await hangingChild(ctx, parent, adapter)
  // Input queued behind the running turn keeps the child resident after the suspension.
  await ctx.subagents.deliverPrompt(childId, [{ type: 'text', text: 'queued follow-up' }], { delivery: 'queue', source: { kind: 'user' }, signal })
  expect(ctx.subagents.suspend(childId, CAUSE)).toBe(true)
  const child = ctx.agents.get(childId)!
  await child.whenIdle()
  expect(child.inbox.nextTurn).toHaveLength(1)

  // A message to the resident child ends the suspension: the epoch that runs it reports to the parent.
  await ctx.subagents.deliverPrompt(childId, [], { delivery: 'steer', source: { kind: 'user' }, signal })
  await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
  expect(ctx.subagents.suspend(childId, CAUSE)).toBe(true)
  await child.whenIdle()
  // Suspended again while its queued follow-up waits: manager teardown reports nothing to the parent.
  await subagentManager(ctx).drain()
  expect(await notices(parent)).toEqual([])
  expect(adapter.requests).toHaveLength(2)
})

it('refuses an absent, external, or closing target and changes nothing', async () => {
  const { ctx, parent, adapter } = await boot(['hang'])
  expect(ctx.subagents.suspend(brandString<SessionId>('absent-child'), CAUSE)).toBe(false)

  const result = Promise.withResolvers<SubagentResult>()
  const run: SubagentRun = { id: brandString<SessionId>('external-task'), result: result.promise, dispose: () => Promise.resolve() }
  ctx.subagents.registerProvider({
    name: 'external', inheritsParentContext: false, start: () => Promise.resolve(run),
    capabilities: { agentOptions: false, agentPreset: false, depthLimit: false },
  })
  const external = await ctx.subagents.startActivation({
    provider: 'external', label: 'external', delivery: 'caller', signal, parent, prompt: [{ type: 'text', text: 'work' }],
  })
  expect(ctx.subagents.suspend(run.id, CAUSE)).toBe(false)
  result.resolve({ output: [], stopReason: 'completed' })
  await external.result

  const started = await ctx.subagents.startActivation({
    provider: 'spawn', label: 'long task', delivery: 'parent', signal, parent, prompt: [{ type: 'text', text: 'do the long task' }],
  })
  await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
  const disposal = started.dispose()
  expect(ctx.subagents.suspend(started.childId, CAUSE)).toBe(false)
  await disposal
  expect(await notices(parent)).toHaveLength(1)
})

it('answers false without an activation manager', () => {
  const ctx = new Context()
  const runtime = Object.create(SubagentRuntime.prototype) as SubagentRuntime
  Reflect.set(runtime, 'ctx', ctx)
  expect(runtime.suspend(brandString<SessionId>('child'), CAUSE)).toBe(false)
})
