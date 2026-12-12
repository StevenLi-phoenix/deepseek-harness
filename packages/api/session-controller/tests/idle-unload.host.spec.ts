/**
 * Idle unloading: the controller keeps the handles of the Agents it loads and unloads the idle ones, so the logs of
 * Sessions nobody uses leave memory, while it leaves alone what is running, queued, a loaded child's ancestor, pursuing
 * an armed goal, resuming, or recent.
 */
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { agentPresetProjectionDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SESSION_FORMAT_VERSION, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { ApiSessionAgentController } from '../src/agent.ts'
import { createSessionTestController, installSessionReadTestServices, mountTestPersistence } from './test-remote.ts'

const roots: Context[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function harness(): Promise<{ ctx: Context; agents: ApiSessionAgentController }> {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await mountTestPersistence(ctx)
  await installSessionReadTestServices(ctx)
  await ctx.sessionProjections.register(agentPresetProjectionDefinition)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    saveSelection: () => Promise.resolve(),
  } as never)
  const agents = new ApiSessionAgentController(ctx)
  agents.initialize()
  return { ctx, agents }
}

function header(id: string, parentSession?: string): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION,
    id: brandString<SessionId>(id),
    createdAt: 1,
    isSeeded: false,
    cwd: '/workspace',
    ...(parentSession === undefined ? {} : { parentSession: brandString<SessionId>(parentSession) }),
  }
}

function observationOf(meta: SessionHeader): SessionObservation {
  return {
    source: 'prepared',
    header: meta,
    events: [],
    cursor: -1,
    projections: { asOfSeq: -1, values: {} },
    retain: vi.fn(),
    [Symbol.dispose]: vi.fn(),
  } as unknown as SessionObservation
}

interface Loaded {
  readonly agent: Agent & { status: 'idle' | 'running'; inbox: { nextTurn: unknown[]; nextStep: unknown[] } }
  readonly dispose: Mock<() => Promise<void>>
}

/** Resume `id` through the controller onto a live Session with one event at time 0, registered like the loop would. */
async function load(ctx: Context, agents: ApiSessionAgentController, meta: SessionHeader, empty = false): Promise<Loaded> {
  const session = await createLiveSession(ctx, { id: meta.id, meta })
  if (!empty) session.append('turn/start', { turn: 1 })
  const agent = { id: meta.id, session, status: 'idle', ctx, inbox: { nextTurn: [], nextStep: [] } } as unknown as Loaded['agent']
  let unregister = (): void => {}
  const dispose = vi.fn<() => Promise<void>>(() => { unregister(); return Promise.resolve() })
  // The loop's resume publishes the Agent before it hands back the handle.
  vi.spyOn(ctx.agents, 'resume').mockImplementationOnce(async () => {
    unregister = ctx.agents.enter(agent)
    await ctx.agents.announce(agent, 'resume')
    return { agent, dispose }
  })
  await expect(agents.resolveObservedAgent(observationOf(meta))).resolves.toEqual({ agent })
  return { agent, dispose }
}

const HOUR = 3_600_000

describe('idle unloading', () => {
  it('unloads an idle Session it loaded once its last event is old enough, and logs it', async () => {
    const { ctx, agents } = await harness()
    const info = vi.spyOn(ctx.logger, 'info').mockImplementation(() => {})
    const idle = await load(ctx, agents, header('idle'))
    const last = idle.agent.session.snapshotEvents().at(-1)?.time ?? 0

    expect(await agents.sweepIdle(HOUR, last + HOUR - 1)).toBe(0)
    expect(idle.dispose).not.toHaveBeenCalled()
    expect(await agents.sweepIdle(HOUR, last + HOUR)).toBe(1)
    expect(idle.dispose).toHaveBeenCalledTimes(1)
    expect(info).toHaveBeenCalledWith(expect.stringContaining('unloaded idle session "idle"'))
    expect(await agents.sweepIdle(HOUR, last + 2 * HOUR)).toBe(0)
    expect(idle.dispose).toHaveBeenCalledTimes(1)
  })

  it('leaves running, queued, goal-armed, resuming and ancestor Sessions alone', async () => {
    const { ctx, agents } = await harness()
    const running = await load(ctx, agents, header('running'))
    running.agent.status = 'running'
    const queued = await load(ctx, agents, header('queued'))
    queued.agent.inbox.nextTurn.push({})
    const stepping = await load(ctx, agents, header('stepping'))
    stepping.agent.inbox.nextStep.push({})
    const armed = await load(ctx, agents, header('armed'))
    const disarmed = await load(ctx, agents, header('disarmed'))
    ctx.provide('goals', {
      get: (agent: Agent) => (agent.id === armed.agent.id ? { activation: 'armed' } : agent.id === disarmed.agent.id ? { activation: 'disarmed' } : undefined),
    } as never)
    const grandparent = await load(ctx, agents, header('grandparent'))
    const parent = await load(ctx, agents, header('parent', 'grandparent'))
    // A loaded grandchild keeps both its loaded ancestors.
    const grandchild = await createLiveSession(ctx, { id: brandString<SessionId>('grandchild'), meta: header('grandchild', 'parent') })
    const child = { id: grandchild.id, session: grandchild, status: 'running', ctx, inbox: { nextTurn: [], nextStep: [] } } as unknown as Agent
    ctx.agents.enter(child)
    await ctx.agents.announce(child, 'resume')

    expect(await agents.sweepIdle(HOUR, Date.now() + 2 * HOUR)).toBe(1)
    expect(disarmed.dispose).toHaveBeenCalledTimes(1)
    for (const kept of [running, queued, stepping, armed, grandparent, parent]) expect(kept.dispose).not.toHaveBeenCalled()
  })

  it('unloads a Session without events alongside the others', async () => {
    const { ctx, agents } = await harness()
    const empty = await load(ctx, agents, header('empty'), true)
    const idle = await load(ctx, agents, header('beside-empty'))
    expect(empty.agent.session.seq).toBe(0)
    expect(await agents.sweepIdle(HOUR, Date.now() + 2 * HOUR)).toBe(2)
    expect(empty.dispose).toHaveBeenCalledTimes(1)
    expect(idle.dispose).toHaveBeenCalledTimes(1)
  })

  it('skips a Session whose resume is in flight', async () => {
    const { ctx, agents } = await harness()
    const idle = await load(ctx, agents, header('resuming'))
    const pending = Promise.withResolvers<{ agent: Agent; dispose: () => Promise<void> }>()
    vi.spyOn(ctx.agents, 'resume').mockReturnValueOnce(pending.promise)
    vi.spyOn(ctx.agents, 'get').mockReturnValueOnce(undefined)
    const resolving = agents.resolveObservedAgent(observationOf(header('resuming')))
    await Promise.resolve()
    vi.spyOn(ctx.agents, 'get').mockImplementation(id => (id === idle.agent.id ? idle.agent : undefined))
    expect(await agents.sweepIdle(HOUR, Date.now() + 2 * HOUR)).toBe(0)
    pending.resolve({ agent: idle.agent, dispose: idle.dispose })
    await resolving
  })

  it('forgets a handle whose Agent another path disposed or replaced, and logs a failed unload', async () => {
    const { ctx, agents } = await harness()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const disposedElsewhere = await load(ctx, agents, header('disposed-elsewhere'))
    await disposedElsewhere.dispose()
    disposedElsewhere.dispose.mockClear()
    const replaced = await load(ctx, agents, header('replaced'))
    const failing = await load(ctx, agents, header('failing'))
    failing.dispose.mockRejectedValueOnce(new Error('teardown broke'))
    const failingString = await load(ctx, agents, header('failing-string'))
    failingString.dispose.mockRejectedValueOnce('teardown broke as text')
    const live = ctx.agents.get.bind(ctx.agents)
    vi.spyOn(ctx.agents, 'get').mockImplementation(id => (id === replaced.agent.id ? undefined : live(id)))

    expect(await agents.sweepIdle(HOUR, Date.now() + 2 * HOUR)).toBe(0)
    expect(disposedElsewhere.dispose).not.toHaveBeenCalled()
    expect(replaced.dispose).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unloading idle session "failing" failed: teardown broke'))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('failed: teardown broke as text'))
  })

  it('joins a sweep already running', async () => {
    const { ctx, agents } = await harness()
    const idle = await load(ctx, agents, header('joined'))
    const gate = Promise.withResolvers<undefined>()
    idle.dispose.mockImplementationOnce(() => gate.promise)
    const first = agents.sweepIdle(HOUR, Date.now() + 2 * HOUR)
    expect(agents.sweepIdle(HOUR, Date.now() + 2 * HOUR)).toBe(first)
    gate.resolve(undefined)
    expect(await first).toBe(1)
  })
})

describe('idle unloading in the Session Controller', () => {
  it('sweeps every minute with the configured idle time, logs a failed sweep, and stops when switched off', async () => {
    vi.useFakeTimers()
    const sweep = vi.spyOn(ApiSessionAgentController.prototype, 'sweepIdle')
      .mockRejectedValueOnce(new Error('sweep broke'))
      .mockRejectedValueOnce('sweep broke as text')
      .mockResolvedValue(0)
    const on = new Context()
    roots.push(on)
    const warn = vi.spyOn(on.logger, 'warn').mockImplementation(() => {})
    await createSessionTestController(on, {
      defaultModelSelection: () => ({ provider: 'test', model: 'test' }), cwd: '/tmp', idleUnloadMinutes: 5,
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sweep).toHaveBeenCalledWith(300_000)
    expect(warn).toHaveBeenCalledWith('session-controller: idle sweep failed: sweep broke')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(warn).toHaveBeenCalledWith('session-controller: idle sweep failed: sweep broke as text')

    sweep.mockClear()
    const off = new Context()
    roots.push(off)
    await createSessionTestController(off, {
      defaultModelSelection: () => ({ provider: 'test', model: 'test' }), cwd: '/tmp', idleUnloadMinutes: 0,
    })
    await on.fiber.dispose()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sweep).not.toHaveBeenCalled()
  })
})
