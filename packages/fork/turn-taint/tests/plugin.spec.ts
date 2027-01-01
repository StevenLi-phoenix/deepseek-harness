import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { unsupportedInbox } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import { type Session, SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { memorySession } from './memory-session.ts'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Taint from '../src/index.ts'
import { untrustedRequestId } from '../src/origin.ts'
import { resetsPrivacyGrants } from '../src/privacy-reset.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'schedule': { kind: 'schedule' } & ContextFormed
  }
}

const contexts: Context[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

type Source = Parameters<typeof createUserMessage>[0]['source']
const OWNER: Source = { kind: 'user', rpcId: 'owner-1' } as never
const PEER: Source = { kind: 'user', rpcId: untrustedRequestId('bili') } as never
/** An rrule that fires once. */
const ONCE = 'DTSTART:20261118T120000Z\nRRULE:FREQ=DAILY;COUNT=1'
/** An rrule that keeps firing. */
const WEEKLY = 'DTSTART:20261118T120000Z\nRRULE:FREQ=WEEKLY;BYDAY=MO'

function agentOn(session: Session): Agent {
  return {
    id: session.id, options: {}, session, inbox: unsupportedInbox(), model: { current: () => undefined, select: () => {} }, status: 'running',
    ctx: new Context(),
    send: () => {},
    wake: () => {},
    followup: () => {},
    steer: () => {},
    inject: () => {},
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
}

function turn(inputs: Source[], tools: string[] = [], id = 'chat'): Agent {
  const session = memorySession(SessionId(id))
  session.append('turn/start', { turn: 1 })
  for (const source of inputs) session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'hi' }], source }), { surfaceOp: 'append' })
  for (const name of tools) session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId(`${name}-0`), name, arguments: '{}' })
  return agentOn(session)
}

interface MountOptions {
  /** `none` registers no notifier; `fail` and `fail-text` register one whose send rejects with an Error or a bare string. */
  notifier?: 'none' | 'fail' | 'fail-text'
  /** Live Sessions the plugin may look a parent up in. */
  sessions?: (id: string) => Session | undefined
}

async function mount(config: Partial<Taint.Config> = {}, options: MountOptions = {}) {
  const notices: Array<{ title: string; body?: string }> = []
  const logs: string[] = []
  const ctx = new Context()
  contexts.push(ctx)
  ctx.logger.exporter({ levels: { default: 3 }, export: (message) => { logs.push(`${message.type} ${message.args.map(String).join(' ')}`) } })
  ctx.provide('systemPrompt', { tools: () => () => {} } as never)
  // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A bare string rejection is the case under test.
  const rejectText = (): Promise<void> => Promise.reject('busy')
  if (options.notifier === 'fail-text') ctx.provide('ownerNotifier', { send: (note: { title: string; body?: string }) => { notices.push(note); return rejectText() } } as never)
  else if (options.notifier === 'fail') ctx.provide('ownerNotifier', { send: (note: { title: string; body?: string }) => { notices.push(note); return Promise.reject(new Error('wechat down')) } } as never)
  else if (options.notifier !== 'none') ctx.provide('ownerNotifier', { send: (note: { title: string; body?: string }) => { notices.push(note); return Promise.resolve() } } as never)
  if (options.sessions !== undefined) ctx.provide('sessions', { get: options.sessions } as never)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(AgentRegistry)
  const ran: string[] = []
  for (const toolName of ['cc_send', 'cc_start', 'cc_list_sessions', 'schedule_create', 'watch_create', 'bash']) {
    ctx.tools.register(defineTool({
      name: toolName,
      description: toolName,
      parameters: {},
      output: { schema: { type: 'json' }, render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }] },
      execute() { ran.push(toolName); return Promise.resolve({ ok: true }) },
      presentCall: () => ({ card: 'generic', title: toolName, kind: 'other' }),
    }))
  }
  await ctx.use(Taint, config)
  const call = async (toolName: string, agent: Agent, args: unknown = {}): Promise<string> => {
    const batch = await ctx.tools.execute({ signal: new AbortController().signal, agent, calls: [{ type: 'tool-call', id: ToolCallId(`${toolName}-call`), name: toolName, arguments: JSON.stringify(args) }] })
    const result = batch.results[0]!.result
    return result.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
  }
  const endTurn = (agent: Agent): void => {
    ctx.emit('session/event', agent.session, { type: 'turn/end', seq: agent.session.seq as never, time: 0, data: { turn: 1, reason: { kind: 'completed' } } } as SessionEvent)
  }
  return { ctx, call, ran, notices, logs, endTurn }
}

describe('owner-only tools', () => {
  it('lets a clean owner turn message Claude Code', async () => {
    const { call, ran } = await mount()
    expect(await call('cc_send', turn([OWNER]))).toContain('"ok":true')
    expect(await call('cc_start', turn([OWNER]))).toContain('"ok":true')
    expect(ran).toEqual(['cc_send', 'cc_start'])
  })

  it.each([
    ['a message another Session relayed', [PEER], [], 'peer:bili'],
    ['a reminder', [{ kind: 'schedule' } as never], [], 'scheduled'],
    ['an owner turn that read a web page', [OWNER], ['web_fetch'], 'owner+web_fetch'],
  ] satisfies Array<[string, Source[], string[], string]>)('refuses cc_send and cc_start in a turn started by %s, and says why', async (_label, inputs, tools, label) => {
    const { call, ran } = await mount()
    for (const toolName of ['cc_send', 'cc_start']) {
      const text = await call(toolName, turn(inputs, tools))
      expect(text).toContain(`${toolName} is only available in a turn the owner started alone`)
      expect(text).toContain(label)
    }
    expect(ran).toEqual([])
  })

  it('leaves the read-only tool and a call outside any Agent alone', async () => {
    const { call, ran, ctx } = await mount()
    expect(await call('cc_list_sessions', turn([PEER]))).toContain('"ok":true')
    const batch = await ctx.tools.execute({ signal: new AbortController().signal, calls: [{ type: 'tool-call', id: ToolCallId('x'), name: 'cc_send', arguments: '{}' }] })
    expect(batch.results[0]!.result.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')).toContain('"ok":true')
    expect(ran).toEqual(['cc_list_sessions', 'cc_send'])
  })

  it('only logs what it would refuse when enforcement is off', async () => {
    const { call, ran } = await mount({ enforce: false })
    expect(await call('cc_send', turn([PEER]))).toContain('"ok":true')
    expect(ran).toEqual(['cc_send'])
  })

  it('lets TURN_TAINT_ENFORCE=0 in the environment switch the refusal off', async () => {
    vi.stubEnv('TURN_TAINT_ENFORCE', '0')
    try {
      const { call, ran } = await mount()
      expect(await call('cc_send', turn([PEER]))).toContain('"ok":true')
      expect(ran).toEqual(['cc_send'])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('takes the guarded tools from the configuration', async () => {
    const { call, ran } = await mount({ ownerOnlyTools: ['cc_list_sessions'] })
    expect(await call('cc_list_sessions', turn([PEER]))).toContain('only available')
    expect(await call('cc_send', turn([PEER]))).toContain('"ok":true')
    expect(ran).toEqual(['cc_send'])
  })
})

describe('privacy grant reset', () => {
  it.each([
    ['the bare reset', 'tccutil reset All'],
    ['a reset for one service and bundle', 'tccutil reset SystemPolicyAllFiles com.apple.python3 2>&1 | head -3'],
    ['a reset behind other commands', 'tccutil help 2>&1 | head -20; echo ---; tccutil reset All 2>&1 | head -3'],
    ['a reset by full path under sudo', 'sudo -n /usr/bin/tccutil reset Accessibility'],
  ])('refuses %s in the owner\'s own turn, with enforcement off, and says what to do instead', async (_label, command) => {
    const { call, ran, logs } = await mount({ enforce: false })
    const text = await call('bash', turn([OWNER]), { command })
    expect(text).toContain('resets the machine\'s privacy grants')
    expect(text).toContain('needs-owner')
    expect(ran).toEqual([])
    expect(logs.some(line => line.includes('resets the machine\'s privacy grants') && line.endsWith('bash chat'))).toBe(true)
  })

  it('refuses the reset outside any Agent too', async () => {
    const { ctx, ran } = await mount()
    const batch = await ctx.tools.execute({ signal: new AbortController().signal, calls: [{ type: 'tool-call', id: ToolCallId('x'), name: 'bash', arguments: JSON.stringify({ command: 'tccutil reset All' }) }] })
    expect(batch.results[0]!.result.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')).toContain('It was not run')
    expect(ran).toEqual([])
  })

  it.each([
    ['its help', 'tccutil help 2>&1 | head -20'],
    ['a search for the word', 'grep -rn tccutil fork/deploy; git reset --hard'],
    ['an unrelated reset', 'git reset --soft HEAD~1'],
    ['a command with no text', undefined],
  ])('runs %s', async (_label, command) => {
    const { call, ran } = await mount()
    expect(await call('bash', turn([PEER]), command === undefined ? {} : { command })).toContain('"ok":true')
    expect(ran).toEqual(['bash'])
  })

  it('looks only at tools that run a shell command', () => {
    expect(resetsPrivacyGrants('bash', { command: 'tccutil reset All' })).toBe(true)
    expect(resetsPrivacyGrants('pwsh', { command: 'tccutil reset All' })).toBe(true)
    expect(resetsPrivacyGrants('cc_send', { command: 'tccutil reset All' })).toBe(false)
    expect(resetsPrivacyGrants('bash', null)).toBe(false)
  })
})

describe('audited tools', () => {
  it('allows a reminder or watch from any turn and tells the owner once per turn where it came from', async () => {
    const { call, ran, notices, endTurn } = await mount()
    const agent = turn([PEER])
    expect(await call('schedule_create', agent)).toContain('"ok":true')
    expect(await call('watch_create', agent)).toContain('"ok":true')
    expect(ran).toEqual(['schedule_create', 'watch_create'])
    expect(notices).toEqual([])
    endTurn(agent)
    await vi.waitFor(() => { expect(notices).toHaveLength(1) })
    expect(notices[0]!.title).toBe('一次不是你本人发起的回合（来源：B站猫猫的传话）设置了 2 个之后会自己触发的东西')
    expect(notices[0]).toMatchObject({ safety: true })
    expect(notices[0]!.body).toBe('· 定时提醒（schedule_create）\n· 监控（watch_create）')
    expect(JSON.stringify(notices[0])).not.toMatch(/让我|回复|告诉我/u)
  })

  it('keeps a one-shot reminder to one log line and no notice', async () => {
    const { call, ran, notices, logs, endTurn } = await mount()
    const agent = turn([PEER])
    expect(await call('schedule_create', agent, { rrule: ONCE })).toContain('"ok":true')
    endTurn(agent)
    await new Promise((resolve) => { setTimeout(resolve, 10) })
    expect(ran).toEqual(['schedule_create'])
    expect(notices).toEqual([])
    expect(logs.some(line => line.includes('one-shot') && line.includes('peer:bili') && line.includes('no notice'))).toBe(true)
    expect(logs.filter(line => line.includes('used in a turn'))).toEqual([])
  })

  it('still tells the owner about a schedule that keeps running', async () => {
    const { call, notices, endTurn } = await mount()
    const agent = turn([PEER])
    await call('schedule_create', agent, { rrule: WEEKLY })
    endTurn(agent)
    await vi.waitFor(() => { expect(notices).toHaveLength(1) })
    expect(notices[0]!.title).toContain('设置了 1 个')
    expect(notices[0]!.body).toBe('· 定时提醒（schedule_create）')
  })

  it('does not mistake more than one occurrence for a one-shot', async () => {
    const { call, notices, endTurn } = await mount()
    const agent = turn([PEER])
    await call('schedule_create', agent, { rrule: 'DTSTART:20261118T120000Z\nRRULE:FREQ=DAILY;COUNT=10' })
    endTurn(agent)
    await vi.waitFor(() => { expect(notices).toHaveLength(1) })
    expect(notices[0]!.body).toBe('· 定时提醒（schedule_create）')
  })

  it('counts only the recurring call when a one-shot and a watch share a turn', async () => {
    const { call, notices, logs, endTurn } = await mount()
    const agent = turn([PEER])
    await call('schedule_create', agent, { rrule: ONCE })
    await call('watch_create', agent)
    endTurn(agent)
    await vi.waitFor(() => { expect(notices).toHaveLength(1) })
    expect(notices[0]!.title).toBe('一次不是你本人发起的回合（来源：B站猫猫的传话）设置了 1 个之后会自己触发的东西')
    expect(notices[0]!.body).toBe('· 监控（watch_create）')
    expect(logs.filter(line => line.includes('one-shot'))).toHaveLength(1)
  })

  it('says nothing about the owner\'s own turn, and nothing when notices are off', async () => {
    const owner = await mount()
    const agent = turn([OWNER])
    await owner.call('schedule_create', agent)
    owner.endTurn(agent)
    await new Promise((resolve) => { setTimeout(resolve, 10) })
    expect(owner.notices).toEqual([])
    const quiet = await mount({ notify: false })
    const peer = turn([PEER])
    await quiet.call('watch_create', peer)
    quiet.endTurn(peer)
    await new Promise((resolve) => { setTimeout(resolve, 10) })
    expect(quiet.notices).toEqual([])
  })

  it('sends a notice that lingers too long even if the turn never ends', async () => {
    vi.useFakeTimers()
    const { call, notices } = await mount()
    await call('schedule_create', turn([PEER]))
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 10)
    expect(notices).toHaveLength(1)
  })
})

describe('audit notice delivery', () => {
  it('drops the queued lines without error when no notifier is mounted', async () => {
    const { call, notices, logs, endTurn } = await mount({}, { notifier: 'none' })
    const agent = turn([PEER])
    await call('schedule_create', agent)
    endTurn(agent)
    await new Promise((resolve) => { setTimeout(resolve, 10) })
    expect(notices).toEqual([])
    expect(logs.filter(line => line.includes('told the owner'))).toEqual([])
  })

  it('shows the first six audited calls and counts the rest', async () => {
    const { call, notices, endTurn } = await mount()
    const agent = turn([PEER])
    for (let index = 0; index < 7; index += 1) await call('schedule_create', agent)
    endTurn(agent)
    await vi.waitFor(() => { expect(notices).toHaveLength(1) })
    expect(notices[0]!.title).toContain('设置了 7 个')
    expect(notices[0]!.body!.split('\n')).toEqual([...Array.from({ length: 6 }, () => '· 定时提醒（schedule_create）'), '…另有 1 个'])
  })

  it('names an audited tool outside the built-in list by its own name', async () => {
    const { call, notices, endTurn } = await mount({ auditedTools: ['cc_list_sessions'] })
    const agent = turn([PEER])
    await call('cc_list_sessions', agent)
    endTurn(agent)
    await vi.waitFor(() => { expect(notices).toHaveLength(1) })
    expect(notices[0]!.body).toBe('· cc_list_sessions（cc_list_sessions）')
  })

  it('logs a warning when the notice cannot be sent', async () => {
    const { call, notices, logs, endTurn } = await mount({}, { notifier: 'fail' })
    const agent = turn([PEER])
    await call('watch_create', agent)
    endTurn(agent)
    await vi.waitFor(() => { expect(logs.some(line => line.includes('audit notice for session') && line.endsWith('wechat down'))).toBe(true) })
    expect(notices).toHaveLength(1)
  })

  it('logs a non-Error failure of the notice as text', async () => {
    const { call, logs, endTurn } = await mount({}, { notifier: 'fail-text' })
    const agent = turn([PEER])
    await call('watch_create', agent)
    endTurn(agent)
    await vi.waitFor(() => { expect(logs.some(line => line.startsWith('warn') && line.endsWith('busy'))).toBe(true) })
  })

  it('drops queued notices when the plugin is disposed before the turn ends', async () => {
    vi.useFakeTimers()
    const { call, ctx, notices } = await mount()
    await call('watch_create', turn([PEER]))
    await ctx.fiber.dispose()
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(notices).toEqual([])
  })
})

describe('subagent turns', () => {
  it('looks up the parent Session through the sessions service and refuses when the parent turn was a peer\'s', async () => {
    const parent = turn([PEER], [], 'parent').session
    const child = memorySession(SessionId('child'), { createdAt: 0, origin: 'subagent', parentSession: SessionId('parent') })
    child.append('turn/start', { turn: 1 })
    child.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: OWNER }), { surfaceOp: 'append' })
    const looked: string[] = []
    const { call, ran } = await mount({}, { sessions: (id) => { looked.push(id); return id === 'parent' ? parent : undefined } })
    expect(await call('cc_send', agentOn(child))).toContain('peer:bili')
    expect(looked).toContain('parent')
    expect(ran).toEqual([])
  })
})
