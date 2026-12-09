/**
 * Real Loader composition: a test-only cordis.yml mounts the plugin through its shipped entry beside a real agent loop,
 * a deploy drains a turn at its step boundary, the process restarts, and the next one continues the turn from there.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import * as restartDrainModule from '../src/index.ts'
import { createSession, mountHost, prompt, run } from './bench.ts'

let root: string | undefined
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0).toReversed()) await context.fiber.dispose()
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** Boot one process from the cordis.yml at `configPath`; the fixture row mounts the Host the plugin needs. */
async function boot(configPath: string, dir: string, pool: MemoryMediaPool, script: NonNullable<Parameters<typeof mountHost>[1]['script']>) {
  let host: Context | undefined
  let mounted: Awaited<ReturnType<typeof mountHost>> | undefined
  const fixture = {
    name: 'fixture-host',
    async apply(ctx: Context) {
      host = ctx
      mounted = await mountHost(ctx, { root: dir, pool, script })
    },
  }
  const modules = new Map<string, unknown>([['fixture-host', fixture], ['@deepseek-ai/dsh-restart-drain', restartDrainModule]])
  const context = new Context()
  contexts.push(context)
  context.baseUrl = pathToFileURL(dir).href + '/'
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
  const ctx = host!
  await vi.waitFor(() => { expect(ctx.get('restartDrain')).toBeDefined() })
  return { context, ctx, drain: ctx.get('restartDrain')!, ...mounted! }
}

describe('restart drain through the real Loader', () => {
  it('stops a turn at its step boundary for a restart and continues it from there in the next process', { timeout: 60_000 }, async () => {
    expect(Object.keys(restartDrainModule).toSorted()).toEqual(['RestartDrainService', 'default'])
    root = await mkdtemp(join(tmpdir(), 'dsh-rd-loader-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      '- name: fixture-host',
      '- id: restart-drain',
      "  name: '@deepseek-ai/dsh-restart-drain'",
      '  config:',
      '    resumeDelayMs: 0',
      '    settleMs: 1000',
      '',
    ].join('\n'))
    const pool = new MemoryMediaPool()

    const first = await boot(configPath, root, pool, [toolCallResponse('c1', 'probe', {})])
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    first.ctx.get('tools')!.register(defineContentToolFixture({
      name: 'probe',
      description: 'waits for the test',
      parameters: {},
      async execute() { entered.resolve(undefined); await gate.promise; return [{ type: 'text', text: 'probed' }] },
    }))
    const agent: Agent = await createSession(first.ctx, 'job-lead', { preset: 'job-lead' })
    agent.followup(prompt('apply to the posting'))
    await entered.promise
    await first.drain.begin({ runId: run('deploy-1') })
    gate.resolve(undefined)
    await vi.waitFor(() => { expect(first.drain.status({ runId: run('deploy-1') }).quiesced).toBe(true) })
    expect(first.adapter.requests).toHaveLength(1)
    expect(await first.drain.commit({ runId: run('deploy-1') })).toMatchObject({ parked: [{ sessionId: 'job-lead', preset: 'job-lead', state: 'pending' }], busy: [] })
    await agent.whenIdle()
    contexts.splice(contexts.indexOf(first.context), 1)
    await first.context.fiber.dispose()

    const second = await boot(configPath, root, pool, [textResponse('applied')])
    await vi.waitFor(async () => { expect(await second.drain.outcome({ runId: run('deploy-1') })).toMatchObject({ settled: true, entries: [{ state: 'resumed' }] }) })
    await second.ctx.get('agents')!.get('job-lead' as SessionId)!.whenIdle()
    expect(second.adapter.requests).toHaveLength(1)
    const texts = second.adapter.requests[0]!.messages.filter(message => message.role !== 'system').flatMap(message => message.content).flatMap(block => (block.type === 'text' ? [block.text] : []))
    expect(texts).toEqual(['apply to the posting', 'probed'])
    expect(second.logs.some(line => line.startsWith('info restart-drain: continued job-lead from turn 1 step 2'))).toBe(true)
  })
})
