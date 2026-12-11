/** Real Loader composition: a test-only cordis.yml mounts the plugin through its shipped exports beside a real agent loop. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as ownerSignatureModule from '../src/index.ts'
import { OWNER_KEY, fixture } from './support.ts'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

describe('owner-signature through the real Loader', () => {
  it('reads its row\'s allowedSigners, tells the model the rule, and answers a verify call; a config change applies on reload', { timeout: 60_000 }, async () => {
    expect('default' in ownerSignatureModule).toBe(false)
    root = await mkdtemp(join(tmpdir(), 'dsh-owner-signature-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      '- name: fixture-agents',
      '- id: owner-signature',
      "  name: '@deepseek-ai/dsh-owner-signature'",
      '  config:',
      '    allowedSigners:',
      `      - ${OWNER_KEY}`,
      '',
    ].join('\n'))
    const adapter = new MockAdapter([
      toolCallResponse('call-1', 'owner_signature_verify', { text: fixture('owner.txt') }),
      textResponse('verified'),
      toolCallResponse('call-2', 'owner_signature_verify', { text: fixture('owner.txt') }),
      textResponse('not verified'),
    ])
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
    const modules = new Map<string, unknown>([['fixture-agents', agents], ['@deepseek-ai/dsh-owner-signature', ownerSignatureModule]])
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

    const { agent } = await host!.get('agents')!.create({ sessionId: SessionId('web-chat'), agentOptions: { provider: 'mock', model: 'mock' } })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'is this from the owner?' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const first = JSON.stringify(adapter.requests[0]!.messages)
    expect(first).toContain('Whose words count as the owner')
    expect(JSON.stringify(adapter.requests[1]!.messages)).toContain('\\"class\\":\\"owner\\"')

    // Settings saves rewrite the row and reload the plugin: with another namespace the same envelope no longer verifies.
    const entry = [...context.loader.entries()].find(item => item.options.name === '@deepseek-ai/dsh-owner-signature')!
    await context.loader.update(entry.id, { config: { allowedSigners: [OWNER_KEY], namespaces: ['other-namespace'] } })
    await context.loader.await()
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'and now?' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(JSON.stringify(adapter.requests[3]!.messages)).toContain('\\"reason\\":\\"namespace\\"')
  })
})
