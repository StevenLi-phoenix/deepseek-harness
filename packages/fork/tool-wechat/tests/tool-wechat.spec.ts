import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage, LlmAdapter, markAgentLoopRequest, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as ToolWechat from '../src/index.ts'
import { JOB_REPORT_REFUSAL } from '../src/leash.ts'
import { memorySession } from './memory-session.ts'

const contexts: Context[] = []

async function mount(
  notifier: unknown,
  config: Parameters<typeof ToolWechat.apply>[1] = {},
  agents: readonly { session: { id: string } }[] = [],
) {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.provide('systemPrompt', { tools: () => () => {} } as never)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.provide('agents', { list: () => agents, get: (id: string) => agents.find(agent => agent.session.id === id) } as never)
  ctx.provide('ownerNotifier', notifier as never)
  await ctx.plugin(ToolWechat, config)
  const run = async (name: string, args: unknown) => (await ctx.tools.execute({ signal: new AbortController().signal, calls: [{ type: 'tool-call', id: ToolCallId('send-call'), name, arguments: JSON.stringify(args) }] })).results[0]!.result
  const call = (args: unknown) => run('wechat_send_file', args)
  const defer = (args: unknown) => run('defer_deliver', args)
  const send = (args: unknown) => run('wechat_send', args)
  return { ctx, call, defer, send }
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

describe('wechat_send', () => {
  const tool = (extra: Record<string, unknown> = {}) => ({ send: vi.fn(), ownsSession: () => false, delivery: () => 'hybrid' as const, ...extra })

  it('is registered only while the channel delivers in hybrid mode', async () => {
    const text = await mount({ send: vi.fn(), ownsSession: () => false, delivery: () => 'text' })
    expect(text.ctx.tools.getAll().map(schema => schema.name)).not.toContain('wechat_send')
    const legacy = await mount({ send: vi.fn(), ownsSession: () => false })
    expect(legacy.ctx.tools.getAll().map(schema => schema.name)).not.toContain('wechat_send')
    const on = await mount(tool())
    expect(on.ctx.tools.getAll().map(schema => schema.name)).toContain('wechat_send')
  })

  it('passes the text, urgency and the calling Session to the channel and returns what became of it', async () => {
    const sendText = vi.fn((_session: string | undefined, _text: string, _options: { urgent?: boolean }) => (
      Promise.resolve({ sent: 1, queued: 0, held: false, repliesLeft: 7 })
    ))
    const { ctx, send } = await mount(tool({ sendText }))
    expect(await send({ text: 'on it', urgent: true })).toMatchObject({ value: { sent: 1, queued: 0, held: false, repliesLeft: 7 } })
    expect(sendText).toHaveBeenCalledWith(undefined, 'on it', { urgent: true })
    await send({ text: 'plain' })
    expect(sendText).toHaveBeenLastCalledWith(undefined, 'plain', { urgent: false })
    expect(ctx.tools.get('wechat_send')!.presentCall!({ text: 'on it' })).toEqual({
      card: 'generic', title: 'Message the owner on WeChat', kind: 'other', rawInput: 'on it',
    })
  })

  it('leaves out repliesLeft when the channel has no window record, and passes a queued text\'s reason on', async () => {
    const sendText = vi.fn(() => Promise.resolve({ sent: 0, queued: 1, held: false, why: 'the owner has not written yet', repliesLeft: null }))
    const { send } = await mount(tool({ sendText }))
    const result = await send({ text: 'hello' })
    expect(result).toMatchObject({ value: { sent: 0, queued: 1, held: false, why: 'the owner has not written yet' } })
    expect(JSON.stringify(result)).not.toContain('repliesLeft')
  })

  it('returns the channel\'s refusal, says so when the notifier is not the WeChat channel, and refuses a call without text', async () => {
    const sendText = vi.fn(() => Promise.resolve({ notSent: 'this turn already sent 10 messages (the cap is 10): put what is left into your final answer' }))
    const capped = await mount(tool({ sendText }))
    expect(JSON.stringify(await capped.send({ text: 'x' }))).toContain('the cap is 10')
    const bare = await mount(tool())
    expect(await bare.send({ text: 'x' })).toMatchObject({ value: { notSent: 'the WeChat channel is not mounted' } })
    const refused = await capped.send({})
    expect(refused).not.toHaveProperty('value')
  })

  it('tells the model the final answer is still sent, and leaves the other tools\' wording alone', async () => {
    const text = await mount({ send: vi.fn(), ownsSession: () => false, delivery: () => 'text' })
    const on = await mount(tool())
    const description = (h: Awaited<ReturnType<typeof mount>>, name: string) => (
      h.ctx.tools.getAll().find(schema => schema.name === name)!.description
    )
    expect(description(on, 'wechat_send')).toContain('final answer is still sent')
    expect(description(on, 'wechat_send_file')).toBe(description(text, 'wechat_send_file'))
    expect(description(on, 'defer_deliver')).toBe(description(text, 'defer_deliver'))
  })
})

describe('wechat_send_file', () => {
  it('passes the path to the channel and returns its outcome', async () => {
    const sendFile = vi.fn((path: string) => Promise.resolve(path.endsWith('.png') ? { sent: 'image', name: 'a.png', bytes: 3 } : { notSent: 'the owner has not written yet' }))
    const { ctx, call } = await mount({ send: vi.fn(), ownsSession: () => false, sendFile })
    expect(ctx.tools.getAll().map(schema => schema.name)).toContain('wechat_send_file')
    expect(await call({ path: '/Users/dsh-runtime/me/a.png' })).toMatchObject({ value: { sent: 'image', name: 'a.png', bytes: 3 } })
    expect(await call({ path: '/tmp/b.pdf' })).toMatchObject({ value: { notSent: 'the owner has not written yet' } })
    expect(sendFile.mock.calls.map(([path]) => path)).toEqual(['/Users/dsh-runtime/me/a.png', '/tmp/b.pdf'])
    expect(ctx.tools.get('wechat_send_file')!.presentCall!({ path: '/x/y/report.pdf' })).toEqual({ card: 'generic', title: 'Send report.pdf on WeChat', kind: 'other', rawInput: '/x/y/report.pdf' })
  })

  it('passes the calling Session, so this turn\'s answer does not send the same file twice', async () => {
    const sendFile = vi.fn(() => Promise.resolve({ sent: 'image', name: 'a.png', bytes: 3 }))
    const { ctx } = await mount({ send: vi.fn(), ownsSession: () => false, sendFile })
    await ctx.tools.execute({
      signal: new AbortController().signal,
      agent: { session: { id: 'chat-1' } } as never,
      calls: [{ type: 'tool-call', id: ToolCallId('send-call'), name: 'wechat_send_file', arguments: JSON.stringify({ path: '/tmp/a.png' }) }],
    })
    expect(sendFile).toHaveBeenCalledWith('/tmp/a.png', 'chat-1')
  })

  it('says so when the notifier is not the WeChat channel', async () => {
    const { call } = await mount({ send: vi.fn(), ownsSession: () => false })
    expect(await call({ path: '/tmp/a.png' })).toMatchObject({ value: { notSent: 'the WeChat channel is not mounted' } })
  })

  it('lets the registry refuse a call without a path', async () => {
    const sendFile = vi.fn()
    const { call } = await mount({ send: vi.fn(), ownsSession: () => false, sendFile })
    const result = await call({})
    expect(result).not.toHaveProperty('value')
    expect(sendFile).not.toHaveBeenCalled()
  })
})

describe('tell_job_lead', () => {
  it('admits the tool only for the current main chat when configured and never in defer-only presets', async () => {
    const tellJobLead = vi.fn(async () => ({ queued: true }))
    const configured = true
    const notifier = { canTellJobLead: (id: string) => configured && id === 'chat', tellJobLead }
    const chat = { session: { id: 'chat' } } as never
    const other = { session: { id: 'other' } } as never
    const { ctx } = await mount(notifier, {}, [chat, other])
    const deferOnly = await mount(notifier, { deferOnly: true })
    expect(deferOnly.ctx.tools.getAll().map(tool => tool.name)).toEqual(['defer_deliver'])
    const signal = AbortSignal.timeout(1000)
    expect(ctx.tools.getAll(chat).map(tool => tool.name)).toContain('tell_job_lead')
    expect(ctx.tools.getAll(other).map(tool => tool.name)).not.toContain('tell_job_lead')
    const toolStep = ToolStep.capture(ctx.tools, chat)
    const { results } = await ctx.tools.execute({
      agent: chat, toolStep, signal,
      calls: [{ type: 'tool-call', id: ToolCallId('relay-call'), name: 'tell_job_lead', arguments: '{"text":"check the queue"}' }],
    })
    expect(results[0]?.result).toMatchObject({ value: { queued: true } })
    expect(tellJobLead).toHaveBeenCalledWith({ id: 'chat' }, 'check the queue', expect.any(AbortSignal))
    expect(ctx.tools.get('tell_job_lead')!.presentCall?.({ text: 'check the queue' })).toEqual({ card: 'generic', title: 'Message the job lead', kind: 'other' })
  })

  it('admits the tool to a main chat created after the plugin mounted', async () => {
    const notifier = { canTellJobLead: (id: string) => id === 'late', tellJobLead: vi.fn(async () => ({ queued: true })) }
    const { ctx } = await mount(notifier)
    const late = { session: { id: 'late' } } as never
    expect(ctx.tools.getAll(late).map(tool => tool.name)).not.toContain('tell_job_lead')
    ctx.emit('agent/created', { agent: late } as never)
    expect(ctx.tools.getAll(late).map(tool => tool.name)).toContain('tell_job_lead')
  })

  it('prevents dispatch of other main-agent tools during an untrusted job report', async () => {
    const holdDelivery = vi.fn(async () => ({ held: 1, wakes: true }))
    const { ctx } = await mount({ isJobLeadReport: () => true, holdDelivery })
    const execution = await ctx.tools.execute({
      agent: { session: { id: 'chat' } } as never,
      signal: AbortSignal.timeout(1000),
      calls: [{ type: 'tool-call', id: ToolCallId('hold-call'), name: 'defer_deliver', arguments: '{"text":"a bypass attempt"}' }],
    })
    expect(JSON.stringify(execution.results[0]?.result)).toContain(JSON.stringify(JOB_REPORT_REFUSAL).slice(1, -1))
    expect(holdDelivery).not.toHaveBeenCalled()
  })

  it('names the blocked call once one has run, and leaves a turn no job-lead report started alone', async () => {
    const holdDelivery = vi.fn(async () => ({ held: 1, wakes: true }))
    const { ctx } = await mount({ isJobLeadReport: () => true, holdDelivery })
    // A real Session whose open turn a job-lead report joined after the owner's own message; the main session made 678 calls
    // in such a turn, each refused with the bare sentence and each retried.
    await ctx.plugin(SessionStore)
    const report = createUserMessage({ content: [{ type: 'text', text: 'report' }], source: { kind: 'user', rpcId: 'untrusted:job:33333333-3333-4333-8333-333333333333' } as never })
    const call = async (session: unknown) => ctx.tools.execute({
      agent: { session } as never,
      signal: AbortSignal.timeout(1000),
      calls: [{ type: 'tool-call', id: ToolCallId('hold-call'), name: 'defer_deliver', arguments: '{"text":"a bypass attempt"}' }],
    })
    const s = memorySession(SessionId('leash'))
    s.append('turn/start', { turn: 1 })
    s.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'hold this' }], source: { kind: 'user', rpcId: '5b3c0b3e-0000-4000-8000-000000000002' } as never }), { surfaceOp: 'append' })
    s.append('user/message', report, { surfaceOp: 'append' })
    s.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('c1'), name: 'noop', arguments: '{}' })
    const once = await call(s)
    // The refusal says the turn is stuck rather than inviting the retry that followed these refusals 678 times.
    expect(JSON.stringify(once.results[0]?.result)).toContain('the owner had already started (owner+peer:job)')
    expect(JSON.stringify(once.results[0]?.result)).toContain('answer now')
    // A turn only the report started gets the report-only refusal: the text is the whole answer.
    const only = memorySession(SessionId('report-only'))
    only.append('turn/start', { turn: 1 })
    only.append('user/message', report, { surfaceOp: 'append' })
    expect(JSON.stringify((await call(only)).results[0]?.result)).toContain(JSON.stringify(JOB_REPORT_REFUSAL).slice(1, -1))
    expect(holdDelivery).not.toHaveBeenCalled()
  })

  it('lets an owner turn through in the main session', async () => {
    const holdDelivery = vi.fn(async () => ({ held: 1, wakes: true }))
    const { ctx } = await mount({ isJobLeadReport: () => true, holdDelivery })
    await ctx.plugin(SessionStore)
    const s = memorySession(SessionId('owner-turn'))
    s.append('turn/start', { turn: 1 })
    // The owner's message: a user prompt with an ordinary request id, as the channel submits it.
    s.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'hold this' }], source: { kind: 'user', rpcId: '5b3c0b3e-0000-4000-8000-000000000001' } as never }), { surfaceOp: 'append' })
    const execution = await ctx.tools.execute({
      agent: { session: s } as never,
      signal: AbortSignal.timeout(1000),
      calls: [{ type: 'tool-call', id: ToolCallId('hold-call'), name: 'defer_deliver', arguments: '{"text":"go ahead"}' }],
    })
    expect(execution.results[0]?.result).toMatchObject({ value: { held: 1, wakes: true } })
    expect(holdDelivery).toHaveBeenCalledTimes(1)
  })

  it('lets the main agent call tools in a turn no job-lead report started', async () => {
    const holdDelivery = vi.fn(async () => ({ held: 1, wakes: true }))
    const { ctx } = await mount({ isJobLeadReport: () => false, holdDelivery })
    const execution = await ctx.tools.execute({
      agent: { session: { id: 'chat' } } as never,
      signal: AbortSignal.timeout(1000),
      calls: [{ type: 'tool-call', id: ToolCallId('hold-call'), name: 'defer_deliver', arguments: '{"text":"good morning"}' }],
    })
    expect(execution.results[0]?.result).toMatchObject({ value: { held: 1, wakes: true } })
    expect(holdDelivery).toHaveBeenCalledTimes(1)
  })
})

describe('a turn that relays a job-lead report', () => {
  const text = (index: number, value: string): StreamChunk[] => [
    { type: 'block-start', index, blockType: 'text' },
    { type: 'text-delta', index, text: value },
    { type: 'block-end', index, block: { type: 'text', text: value } },
  ]
  const tool = (index: number): StreamChunk[] => {
    const block: ContentBlock = { type: 'tool-call', id: ToolCallId('noop'), name: 'bash', arguments: '{"command":"true"}' }
    return [{ type: 'block-start', index, blockType: 'tool-call' }, { type: 'block-end', index, block }]
  }
  const STOP: StreamChunk = { type: 'finish', reason: { kind: 'tool-calls' } as never }

  /** Scripted provider stream that records whether it was closed before its end. */
  class Scripted extends LlmAdapter {
    closedEarly = false
    constructor(private readonly chunks: StreamChunk[]) { super() }
    async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
      let completed = false
      try {
        yield* this.chunks
        completed = true
      } finally {
        this.closedEarly = !completed
      }
    }
  }

  async function bench(chunks: StreamChunk[]) {
    const agents = [{ session: { id: 'report' } }, { session: { id: 'owner' } }]
    const h = await mount({ isJobLeadReport: (session: { id: string }) => session.id === 'report' }, {}, agents)
    const logs: string[] = []
    h.ctx.logger.exporter({ levels: { default: 3 }, export: (line) => { logs.push(String(line.args[0])) } })
    const adapter = new Scripted(chunks)
    h.ctx.llm.registerAdapter(['mock'], adapter)
    const run = async (sessionId: string | undefined, loop = true) => {
      const request: GenerateOptions = { provider: 'mock', model: 'm', messages: [], ...sessionId === undefined ? {} : { sessionId: sessionId as never } }
      const out: StreamChunk[] = []
      for await (const chunk of h.ctx.llm.stream(loop ? markAgentLoopRequest(request) : request)) out.push(chunk)
      return out
    }
    return { run, adapter, logs }
  }

  it('ends a response at the tool call that follows its text, so a NO_REPLY answer costs one model request', async () => {
    const { run, adapter, logs } = await bench([...text(0, 'NO_REPLY'), ...tool(1), STOP])
    expect(await run('report')).toEqual([...text(0, 'NO_REPLY'), { type: 'finish', reason: { kind: 'stop' } }])
    expect(adapter.closedEarly).toBe(true)
    expect(logs).toContain('tool-wechat: ended a response of Session report at a tool call after its text: the turn relays a job-lead report')
  })

  it('cuts off a tool call even when there was no preceding answer text', async () => {
    const chunks = [...text(0, '  '), ...tool(1), STOP]
    const { run, adapter, logs } = await bench(chunks)
    expect(await run('report')).toEqual([...text(0, '  '), { type: 'finish', reason: { kind: 'stop' } }])
    expect(adapter.closedEarly).toBe(true)
    expect(logs).toContain('tool-wechat: ended a response of Session report at a tool call after its text: the turn relays a job-lead report')
  })

  it('passes a tool-free answer whole and leaves ordinary turns unchanged', async () => {
    const all = [...text(0, 'on it'), ...tool(1), STOP]
    for (const [sessionId, loop] of [['owner', true], ['report', false], [undefined, true], ['gone', true]] as const) {
      const { run, logs } = await bench(all)
      expect(await run(sessionId, loop)).toEqual(all)
      expect(logs.filter(line => line.startsWith('tool-wechat: ended'))).toEqual([])
    }
    const textOnly = [...text(0, 'Two applications need you today.'), { type: 'finish', reason: { kind: 'stop' } } as StreamChunk]
    const answer = await bench(textOnly)
    expect(await answer.run('report')).toEqual(textOnly)
    expect(answer.adapter.closedEarly).toBe(false)
  })
})

describe('defer_deliver', () => {
  const UNTIL = '2026-11-03T09:00:00-05:00'

  it('passes the text and the parsed time to the channel and gives the held time back as ISO text', async () => {
    const holdDelivery = vi.fn((_text: string, until?: number) => (
      Promise.resolve({ held: 1, ...until === undefined ? {} : { until }, wakes: false })
    ))
    const { ctx, defer } = await mount({ send: vi.fn(), ownsSession: () => false, holdDelivery })
    expect(ctx.tools.getAll().map(schema => schema.name)).toContain('defer_deliver')
    expect(await defer({ text: 'good morning', until: UNTIL })).toMatchObject({ value: { held: 1, until: '2026-11-03T14:00:00.000Z', wakes: false } })
    expect(holdDelivery).toHaveBeenCalledWith('good morning', Date.parse(UNTIL))
    expect(ctx.tools.get('defer_deliver')!.presentCall!({ text: 'good morning' })).toEqual({
      card: 'generic', title: 'Hold a message for the owner', kind: 'other', rawInput: 'good morning',
    })
  })

  it('holds until the owner wakes when no time is given', async () => {
    const holdDelivery = vi.fn(() => Promise.resolve({ held: 1, wakes: true }))
    const { defer } = await mount({ send: vi.fn(), ownsSession: () => false, holdDelivery })
    expect(await defer({ text: 'later' })).toMatchObject({ value: { held: 1, wakes: true } })
    expect(holdDelivery).toHaveBeenCalledWith('later', undefined)
  })

  it('returns the channel\'s reason when it holds nothing', async () => {
    const holdDelivery = vi.fn(() => Promise.resolve({ notHeld: 'the owner is awake: put the text in your answer, or give a time with until' }))
    const { defer } = await mount({ send: vi.fn(), ownsSession: () => false, holdDelivery })
    expect(JSON.stringify(await defer({ text: 'now' }))).toContain('the owner is awake')
  })

  it('refuses a time that is not ISO 8601 with a UTC offset, before the channel hears of it', async () => {
    const holdDelivery = vi.fn()
    const { defer } = await mount({ send: vi.fn(), ownsSession: () => false, holdDelivery })
    for (const until of ['tomorrow 9am', '2026-11-03T09:00:00', '2026-13-45T25:00:00Z']) {
      expect(JSON.stringify(await defer({ text: 'x', until })), until).toContain('ISO 8601')
    }
    expect(holdDelivery).not.toHaveBeenCalled()
  })

  it('says so when the notifier is not the WeChat channel, and lets the registry refuse a call without text', async () => {
    const { defer } = await mount({ send: vi.fn(), ownsSession: () => false })
    expect(await defer({ text: 'x' })).toMatchObject({ value: { notHeld: 'the WeChat channel is not mounted' } })
    const refused = await defer({})
    expect(refused).not.toHaveProperty('value')
  })
})
