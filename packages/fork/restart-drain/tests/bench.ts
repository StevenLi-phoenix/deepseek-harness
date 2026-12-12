/** A process for the restart drain tests: a real agent loop on a scripted model, Sessions on disk, and the drain's storage. */

import { format } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import * as SubagentControl from '@deepseek-ai/dsh-tool-subagent-control'
import { vi } from 'vitest'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { TestSessionQuery } from '../../../subagent/subagent/tests/test-session-query.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import RestartDrain, { type Config, type RestartDrainRunId } from '../src/index.ts'

/** What the fake Session controller answers for one Session id; the default loads the stored Session. */
export type Resolve = (
  id: SessionId,
  load: () => Promise<Agent>,
) => Promise<{ agent: Agent } | { error: { code: string; message: string } }>

/** Options of one process. */
export interface BenchOptions {
  /** Directory of the Session logs, shared by the processes of one test. */
  readonly root: string
  /** Storage medium of the drain's records, shared likewise. */
  readonly pool: MemoryMediaPool
  readonly script?: ConstructorParameters<typeof MockAdapter>[0]
  readonly config?: Partial<Config>
  readonly resolve?: Resolve
  /** Called with each log line as it is written. */
  readonly onLog?: (line: string) => void
  /** Mount the subagent runtime, the in-process `spawn` provider, and the `wait_agent` tool, as the event profile does. */
  readonly subagents?: boolean
  /** With `subagents`, leave the session query out, as a composition without it would. */
  readonly withoutSessionQuery?: boolean
  /** Called after the Host is mounted and before the drain mounts and starts its resume, as tools are registered. */
  readonly prepare?: (ctx: Context) => void
}

/** One running process. */
export interface Bench {
  readonly ctx: Context
  readonly adapter: MockAdapter
  readonly logs: string[]
  readonly drain: RestartDrain
  /** Create a Session; `parent` makes it a subagent of that Session, `preset` records the agent preset it runs. */
  create(id: string, options?: { readonly parent?: Agent; readonly preset?: string }): Promise<Agent>
  /** Dispose the process, as a restart does. */
  stop(): Promise<void>
}

/** The model options every Session runs with. */
const MODEL = { provider: 'mock', model: 'mock' }

/**
 * A run id.
 * @param value - its text.
 * @returns the branded id.
 */
export const run = (value: string): RestartDrainRunId => brandString<RestartDrainRunId>(value)

/**
 * An owner prompt.
 * @param text - its text.
 * @returns the message.
 */
export const prompt = (text: string): UserMessage => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

/**
 * Mount everything the drain needs in a Host: the agent loop over Session logs on disk, the scripted model, the drain's
 * storage, and a Session controller that loads stored Sessions.
 * @param ctx - the Host context.
 * @param options - shared media, the model's script, and fakes.
 * @returns the model and the log lines.
 */
export async function mountHost(ctx: Context, options: Omit<BenchOptions, 'config'>): Promise<{ adapter: MockAdapter; logs: string[] }> {
  const logs: string[] = []
  ctx.logger.exporter({
    levels: { default: 3 },
    export: (line) => {
      const text = `${line.type} ${format(...(line.args as unknown[]))}`
      logs.push(text)
      options.onLog?.(text)
    },
  })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root: options.root })
  await ctx.plugin(AgentLoop, { agents: [] })
  const adapter = new MockAdapter(options.script ?? [])
  ctx.effect(() => ctx.get('llm')!.registerAdapter(['mock'], adapter))
  if (options.subagents === true) {
    if (options.withoutSessionQuery !== true) await ctx.plugin(TestSessionQuery)
    if (ctx.get('sessionProjections') === undefined) await ctx.plugin(SessionProjectionRegistry)
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(Spawn, { providerName: 'spawn' })
    await ctx.plugin(SubagentControl, { wait: true })
  }
  await ctx.plugin(Storage)
  await ctx.plugin({
    name: 'fixture-storage-domain',
    inject: ['storage'],
    apply: (child: Context) => {
      const backend = new MemoryStorageBackend(options.pool)
      child.effect(() => child.storage.backend.register('fixture', backend))
      child.effect(() => async () => { await backend.close() })
      const facility = new DomainFacility(child, { backend: 'fixture' })
      child.effect(() => {
        const unmount = child.storage.mount('domain', facility)
        child.provide('storageDomain', facility)
        return async () => { await facility.closeAll(); unmount() }
      })
    },
  })
  const agents = ctx.get('agents')!
  const load = async (id: SessionId): Promise<Agent> => (
    agents.get(id) ?? (await agents.resume({ resumeSessionId: id, agentOptions: MODEL })).agent
  )
  const resolve = options.resolve ?? (async (id: SessionId) => ({ agent: await load(id) }))
  ctx.provide('sessionController', { resolveAgent: (id: SessionId) => resolve(id, () => load(id)) } as never)
  return { adapter, logs }
}

/**
 * Create a Session in a Host.
 * @param ctx - the Host context.
 * @param id - the Session id.
 * @param options - `parent` makes it a subagent of that Session, `preset` records the agent preset it runs.
 * @returns its agent.
 */
export async function createSession(
  ctx: Context,
  id: string,
  options: { readonly parent?: Agent; readonly preset?: string } = {},
): Promise<Agent> {
  const { parent, preset } = options
  return (await ctx.get('agents')!.create({
    sessionId: SessionId(id),
    meta: {
      ...parent === undefined ? {} : { parentSession: parent.id, origin: 'subagent' as const },
      ...preset === undefined ? {} : { agentPreset: preset },
    },
    agentOptions: MODEL,
  })).agent
}

/**
 * Start one process.
 * @param options - shared media, the model's script, settings, and fakes.
 * @returns the process.
 */
export async function bench(options: BenchOptions): Promise<Bench> {
  const ctx = new Context()
  const { adapter, logs } = await mountHost(ctx, options)
  options.prepare?.(ctx)
  await ctx.plugin(RestartDrain, RestartDrain.Config(options.config ?? {}))
  await vi.waitFor(() => { if (ctx.get('restartDrain') === undefined) throw new Error('not mounted') })
  return {
    ctx,
    adapter,
    logs,
    drain: ctx.restartDrain,
    create: (id, createOptions) => createSession(ctx, id, createOptions),
    stop: () => ctx.fiber.dispose(),
  }
}

/**
 * The events of a Session's log.
 * @param agent - the Session's agent.
 * @returns every event, in order.
 */
export async function eventsOf(agent: Agent): Promise<readonly SessionEvent[]> {
  return agent.session.readEvents()
}
