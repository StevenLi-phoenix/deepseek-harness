/** The listener on a real LlmRuntime, driven by scripted adapter streams. */

import { format } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, markAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { afterEach, describe, expect, it } from 'vitest'
import * as ReasoningLoopGuard from '../src/index.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

/** One finished reasoning block. */
function reasoning(index: number, text: string): StreamChunk[] {
  return [
    { type: 'block-start', index, blockType: 'reasoning' },
    { type: 'reasoning-delta', index, text },
    { type: 'block-end', index, block: { type: 'reasoning', text } },
  ]
}

const empties = (count: number, first = 0): StreamChunk[] => Array.from({ length: count }, (_, i) => reasoning(first + i, i % 2 === 0 ? '' : ' \n')).flat()
const titles = (count: number, first = 0): StreamChunk[] => Array.from({ length: count }, (_, i) => reasoning(first + i, `**Waiting ${i}**`)).flat()

const TEXT = (index: number): StreamChunk[] => [
  { type: 'block-start', index, blockType: 'text' },
  { type: 'text-delta', index, text: 'done' },
  { type: 'block-end', index, block: { type: 'text', text: 'done' } },
]
const TOOL = (index: number): StreamChunk[] => {
  const block: ContentBlock = { type: 'tool-call', id: 'call-1' as never, name: 'wait_agent', arguments: '{}' }
  return [{ type: 'block-start', index, blockType: 'tool-call' }, { type: 'block-end', index, block }]
}
const FINISH_WITH_REPLAY: StreamChunk = { type: 'finish', reason: { kind: 'stop' }, replayState: { response: { kind: 'x' }, blocks: [] } }
const STOP: StreamChunk = { type: 'finish', reason: { kind: 'stop' } }

/** Scripted adapter that records how many chunks it produced and whether its stream was closed early. */
class ScriptedAdapter extends LlmAdapter {
  produced = 0
  closedEarly = false
  constructor(private readonly chunks: StreamChunk[]) { super() }
  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    let completed = false
    try {
      for (const chunk of this.chunks) {
        this.produced += 1
        yield chunk
      }
      completed = true
    } finally {
      this.closedEarly = !completed
    }
  }
}

interface Bench {
  ctx: Context
  plugin: { dispose: () => Promise<unknown> }
  adapter: ScriptedAdapter
  logs: string[]
  run: (options?: Partial<GenerateOptions>, loop?: boolean) => Promise<StreamChunk[]>
}

async function bench(chunks: StreamChunk[], config: Partial<ReasoningLoopGuard.Config> = {}): Promise<Bench> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.use(LlmRuntime)
  const logs: string[] = []
  ctx.logger.exporter({ levels: { default: 3 }, export: (line) => { logs.push(`${line.type} ${format(...(line.args as unknown[]))}`) } })
  const plugin = ctx.use(ReasoningLoopGuard, ReasoningLoopGuard.Config(config))
  await plugin
  const adapter = new ScriptedAdapter(chunks)
  ctx.llm.registerAdapter(['mock'], adapter)
  return {
    ctx, plugin, adapter, logs,
    run: async (options = {}, loop = true) => {
      const request: GenerateOptions = { provider: 'mock', model: 'mock-model', messages: [], ...options }
      const out: StreamChunk[] = []
      for await (const chunk of ctx.llm.stream(loop ? markAgentLoopRequest(request) : request)) out.push(chunk)
      return out
    },
  }
}

describe('reasoning-loop-guard listener', () => {
  it('forwards a normal response byte for byte, replay state included, and logs no cut', async () => {
    const chunks: StreamChunk[] = [...titles(21), ...empties(1, 21), ...TEXT(22), { type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } }, FINISH_WITH_REPLAY]
    const { run, logs, adapter } = await bench(chunks)
    expect(await run()).toEqual(chunks)
    expect(adapter.closedEarly).toBe(false)
    expect(logs.filter(line => line.startsWith('warn'))).toEqual([])
  })

  it('cuts 16 empty reasoning blocks right after the 16th block-end with one stop and no replay state, and closes the provider stream', async () => {
    const chunks = [...titles(3), ...empties(16, 3), ...TEXT(19), FINISH_WITH_REPLAY]
    // Sixteen empties are reached at block 19 (3 titles first); stop there.
    const { run, logs, adapter } = await bench(chunks, { maxReasoningBlocks: 100 })
    const out = await run({ sessionId: 'owner-chat' as never })
    const lastEnd = 3 * 3 + 16 * 3
    expect(out.slice(0, lastEnd)).toEqual(chunks.slice(0, lastEnd))
    expect(out).toHaveLength(lastEnd + 1)
    expect(out.at(-1)).toEqual(STOP)
    expect(out.at(-1)).not.toHaveProperty('replayState')
    expect(adapter.closedEarly).toBe(true)
    expect(adapter.produced).toBe(lastEnd)
    const warns = logs.filter(line => line.startsWith('warn'))
    expect(warns).toHaveLength(1)
    expect(warns[0]).toContain('mock/mock-model')
    expect(warns[0]).toContain('Session owner-chat')
    expect(warns[0]).toContain('19 reasoning blocks (16 empty)')
    expect(warns[0]).toContain('limits 16 empty, 100 total')
  })

  it('cuts 48 non-empty reasoning blocks the same way, and names no Session when the request has none', async () => {
    const chunks = [...titles(60), STOP]
    const { run, logs, adapter } = await bench(chunks)
    const out = await run()
    expect(out).toEqual([...chunks.slice(0, 48 * 3), STOP])
    expect(adapter.closedEarly).toBe(true)
    const warns = logs.filter(line => line.startsWith('warn'))
    expect(warns).toHaveLength(1)
    expect(warns[0]).not.toContain('Session')
    expect(warns[0]).toContain('48 reasoning blocks (0 empty)')
  })

  it('does not cut one block under either limit, and cuts at exactly the limit', async () => {
    const under = [...empties(15), ...TEXT(15), STOP]
    expect(await (await bench(under)).run()).toEqual(under)
    const underTotal = [...titles(47), ...TEXT(47), STOP]
    expect(await (await bench(underTotal)).run()).toEqual(underTotal)
    const exactEmpty = [...empties(16), ...TEXT(16), STOP]
    expect((await (await bench(exactEmpty)).run()).at(-1)).toEqual(STOP)
    expect((await (await bench(exactEmpty)).run())).toHaveLength(16 * 3 + 1)
    const exactTotal = [...titles(48), ...TEXT(48), STOP]
    expect((await (await bench(exactTotal)).run())).toHaveLength(48 * 3 + 1)
  })

  it('honours configured limits', async () => {
    const chunks = [...empties(3), ...TEXT(3), STOP]
    expect(await (await bench(chunks, { maxEmptyReasoningBlocks: 3 })).run()).toEqual([...chunks.slice(0, 9), STOP])
    const loud = [...titles(2), ...TEXT(2), STOP]
    expect(await (await bench(loud, { maxReasoningBlocks: 2 })).run()).toEqual([...loud.slice(0, 6), STOP])
  })

  it.each([['text', TEXT], ['tool-call', TOOL]] as const)('never cuts a response that has started %s, however many empty reasoning blocks follow', async (_label, block) => {
    const chunks = [...titles(5), ...block(5), ...empties(100, 6), ...titles(100, 106), STOP]
    const { run, adapter, logs } = await bench(chunks)
    expect(await run()).toEqual(chunks)
    expect(adapter.closedEarly).toBe(false)
    expect(logs.filter(line => line.startsWith('warn'))).toEqual([])
  })

  it('leaves a request the agent loop did not build untouched', async () => {
    const chunks = [...empties(100), STOP]
    const { run, adapter } = await bench(chunks)
    expect(await run({}, false)).toEqual(chunks)
    expect(adapter.closedEarly).toBe(false)
  })

  it('passes an upstream error finish below the limits unchanged', async () => {
    const failure = { message: 'boom', code: 'TRANSPORT' } as const
    const chunks: StreamChunk[] = [...empties(3), { type: 'finish', reason: { kind: 'error', failure } }]
    expect(await (await bench(chunks)).run()).toEqual(chunks)
  })

  it('releases the provider stream when the consumer stops early', async () => {
    const { ctx, adapter } = await bench([...titles(10), STOP])
    for await (const chunk of ctx.llm.stream(markAgentLoopRequest({ provider: 'mock', model: 'm', messages: [] }))) {
      if (chunk.type === 'block-end') break
    }
    expect(adapter.closedEarly).toBe(true)
  })

  it('rejects limits that are not positive integers at load', () => {
    for (const bad of [0, -1, 1.5]) {
      expect(() => ReasoningLoopGuard.Config({ maxEmptyReasoningBlocks: bad })).toThrow()
      expect(() => ReasoningLoopGuard.Config({ maxReasoningBlocks: bad })).toThrow()
    }
    expect(ReasoningLoopGuard.Config({})).toEqual({ maxEmptyReasoningBlocks: 16, maxReasoningBlocks: 48 })
  })

  it('removes its listener when the plugin fiber is disposed', async () => {
    const chunks = [...empties(20), STOP]
    const { plugin, run } = await bench(chunks)
    expect(await run()).toHaveLength(16 * 3 + 1)
    await plugin.dispose()
    expect(await run()).toEqual(chunks)
  })
})
