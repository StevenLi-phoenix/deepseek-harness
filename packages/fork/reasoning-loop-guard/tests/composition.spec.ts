/** Real Loader composition: a test-only cordis.yml mounts the guard beside a real agent loop and a reasoning-only model. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it } from 'vitest'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as guardModule from '../src/index.ts'

const emptyReasoning = (index: number): StreamChunk[] => [
  { type: 'block-start', index, blockType: 'reasoning' },
  { type: 'block-end', index, block: { type: 'reasoning', text: '' } },
]

/**
 * First request: 20 empty reasoning blocks (the 16th is the cut), paused after the 5th until `gate` opens,
 * then a stream that never finishes. Later requests answer with text.
 */
class LoopingAdapter extends LlmAdapter {
  requests: GenerateOptions[] = []
  readonly afterFive = Promise.withResolvers<undefined>()
  readonly gate = Promise.withResolvers<undefined>()
  reachedHang = false
  closedEarly = false

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    if (this.requests.length > 1) {
      yield* textResponse('subagent result noted')
      return
    }
    let completed = false
    try {
      for (let index = 0; index < 20; index += 1) {
        if (index === 5) {
          this.afterFive.resolve(undefined)
          await this.gate.promise
        }
        yield* emptyReasoning(index)
      }
      this.reachedHang = true
      await new Promise<void>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      })
      completed = true
    } finally {
      this.closedEarly = !completed
    }
  }
}

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function boot(adapter: LoopingAdapter): Promise<Agent> {
  root = await mkdtemp(join(tmpdir(), 'dsh-rlg-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    '- name: fixture-agents',
    '- id: reasoning-loop-guard',
    "  name: '@deepseek-ai/dsh-reasoning-loop-guard'",
    '',
  ].join('\n'))
  let host: Context | undefined
  const agents = {
    name: 'fixture-agents',
    async apply(ctx: Context) {
      host = ctx
      await mountAgentLoopTestDependencies(ctx)
      await ctx.plugin(AgentLoop, { agents: [] })
      ctx.effect(() => ctx.get('llm')!.registerAdapter(['mock'], adapter))
    },
  }
  const modules = new Map<string, unknown>([['fixture-agents', agents], ['@deepseek-ai/dsh-reasoning-loop-guard', guardModule]])
  context = new Context()
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  Reflect.set(context.loader, 'internal', {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  })
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  expect([...context.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
  const { agent } = await host!.get('agents')!.create({ sessionId: SessionId('looping-chat'), agentOptions: { provider: 'mock', model: 'mock' } })
  return agent
}

const user = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

describe('reasoning-loop-guard through the real Loader', () => {
  it('ends a turn whose only response is empty reasoning: the blocks stay in the log, nothing is retried, and the turn completes at once', { timeout: 20_000 }, async () => {
    expect('default' in guardModule).toBe(false)
    const adapter = new LoopingAdapter()
    adapter.gate.resolve(undefined)
    const agent = await boot(adapter)
    const started = Date.now()
    agent.followup(user('wait for the subagents'))
    await agent.whenIdle()
    expect(Date.now() - started).toBeLessThan(10_000)

    const events = agent.session.snapshotEvents()
    const messages = events.filter(event => event.type === 'assistant/message')
    expect(messages).toHaveLength(1)
    const [message] = messages
    if (message?.type !== 'assistant/message') throw new Error('expected an assistant message')
    expect(message.data.message.content).toHaveLength(16)
    expect(message.data.message.content.every(block => block.type === 'reasoning' && block.text === '')).toBe(true)
    expect(message.data.message.source).not.toHaveProperty('replayState')
    expect(events.filter(event => event.type === 'llm/retry' || event.type === 'llm/retry-started' || event.type === 'assistant/attempt')).toEqual([])
    expect(events.filter(event => event.type === 'turn/end').map(event => event.data.reason)).toEqual([{ kind: 'completed' }])
    expect(adapter.requests).toHaveLength(1)
    expect(adapter.reachedHang).toBe(false)
    expect(adapter.closedEarly).toBe(true)
  })

  it('runs a second step when a next-step input is pending, and its request carries that input', { timeout: 20_000 }, async () => {
    const adapter = new LoopingAdapter()
    const agent = await boot(adapter)
    agent.followup(user('wait for the subagents'))
    await adapter.afterFive.promise
    agent.send(user('subagent finder3 finished: 12 files'), 'next-step', false)
    adapter.gate.resolve(undefined)
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(2)
    expect(JSON.stringify(adapter.requests[1]!.messages)).toContain('subagent finder3 finished: 12 files')
    const events = agent.session.snapshotEvents()
    expect(events.filter(event => event.type === 'assistant/message')).toHaveLength(2)
    expect(events.filter(event => event.type === 'llm/retry')).toEqual([])
    expect(events.filter(event => event.type === 'turn/end').map(event => event.data.reason)).toEqual([{ kind: 'completed' }])
  })
})
