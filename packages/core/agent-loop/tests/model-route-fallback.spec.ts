/** A Session whose recorded model left the configuration continues on the configured route. */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmError, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { BuiltinLlmFailureCode, LlmModelReasoningInfo, LlmResolvedModelInfo, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { MockAdapter, textResponse } from './mock-adapter.ts'

/** Serves every model except the listed ones, which fail like a pi-ai route that no longer has them. */
class PartialAdapter extends MockAdapter {
  constructor(script: ConstructorParameters<typeof MockAdapter>[0], readonly missing: string[], private readonly code: BuiltinLlmFailureCode = 'UNKNOWN_MODEL',
    reasoning?: LlmModelReasoningInfo) {
    super(script, reasoning)
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    if (this.missing.includes(model)) return Promise.reject(new LlmError(`provider "${provider}" has no configured model "${model}"`, this.code))
    return super.resolveModel(provider, model)
  }
}

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function harness(adapter: MockAdapter, reasoningEffort?: ReasoningEffortId) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: '', personaSuffix: '' } })
  await ctx.plugin(AgentLoop, {})
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await (await ctx.agents.create({
      sessionId: SessionId('route-fallback'),
      agentOptions: {
    provider: 'mock', model: 'mock/current', ...reasoningEffort === undefined ? {} : { reasoningEffort },
  },
    })).agent
  return { ctx, agent }
}

async function send(agent: Agent, text: string) {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await agent.whenIdle()
}

const turnEnds = (agent: Agent) => agent.session.snapshotEvents().filter(event => event.type === 'turn/end').map(event => event.data.reason.kind)

describe('recorded route that left the configuration', () => {
  it('continues on the configured route after the recorded model is removed, and records the switch', async () => {
    const adapter = new PartialAdapter([textResponse('ok'), textResponse('again'), textResponse('still')], [])
    const { agent } = await harness(adapter)
    agent.model.select({ provider: 'mock', model: 'renamed' })
    await send(agent, 'hello')
    adapter.missing.push('renamed')
    await send(agent, 'still there?')
    await send(agent, 'and now?')
    expect(turnEnds(agent)).toEqual(['completed', 'completed', 'completed'])
    expect(adapter.requests.map(request => request.model)).toEqual(['renamed', 'mock/current', 'mock/current'])
    expect(agent.model.current()).toEqual({ provider: 'mock', model: 'mock/current' })
    expect(agent.session.snapshotEvents().filter(event => event.type === 'model/selection').at(-1)?.data)
      .toEqual({ provider: 'mock', model: 'mock/current' })
  })

  it('carries the configured reasoning effort onto the replacement route', async () => {
    const effort = brandString<ReasoningEffortId>('high')
    const adapter = new PartialAdapter([textResponse('ok')], ['renamed'], 'UNKNOWN_MODEL', { efforts: [{ id: effort, name: 'High' }], defaultEffort: effort })
    const { agent } = await harness(adapter, effort)
    agent.model.select({ provider: 'mock', model: 'renamed' })
    await send(agent, 'hello')
    expect(turnEnds(agent)).toEqual(['completed'])
    expect(adapter.requests.map(request => [request.model, request.reasoningEffort])).toEqual([['mock/current', effort]])
    expect(agent.model.current()).toEqual({ provider: 'mock', model: 'mock/current', reasoningEffort: effort })
  })

  it('keeps a recorded route that still resolves', async () => {
    const adapter = new PartialAdapter([textResponse('ok')], ['renamed'])
    const { agent } = await harness(adapter)
    agent.model.select({ provider: 'mock', model: 'chosen' })
    await send(agent, 'hello')
    expect(adapter.requests.map(request => request.model)).toEqual(['chosen'])
    expect(agent.model.current()).toEqual({ provider: 'mock', model: 'chosen' })
  })

  it('leaves other resolution failures to the step', async () => {
    const adapter = new PartialAdapter([textResponse('unused')], ['broken'], 'INVALID_CONFIG')
    const { agent } = await harness(adapter)
    agent.model.select({ provider: 'mock', model: 'broken' })
    await send(agent, 'hello')
    expect(turnEnds(agent)).toEqual(['error'])
    expect(adapter.requests).toEqual([])
    expect(agent.model.current()).toEqual({ provider: 'mock', model: 'broken' })
  })
})
