/**
 * Claude in Chrome's code mode, `execute_code`, as DSH runs it: in PTC mode the
 * model writes one program against `tools.headless_browser_*`, and a real Node
 * PTC process runs it, so a multi-step browser flow (open, read the
 * accessibility tree, click by ref, read the page) takes one round trip. The
 * production AgentLoop drives a scripted model; every browser step is a logged
 * sub-dispatch of `run_code`. Skips when Playwright cannot resolve a Chromium
 * binary for this machine.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { chromium } from 'playwright-core'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { LlmAdapter, createUserMessage, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import NodePtcRuntime from '@deepseek-ai/dsh-ptc-runtime-node'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionId } from '@deepseek-ai/dsh-session'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import type { Config } from '../src/config.ts'
import * as headlessBrowser from '../src/index.ts'

const AVAILABLE = existsSync(chromium.executablePath())

const PAGE = `<!doctype html><title>Details</title>
<button type="button" onclick="document.getElementById('out').textContent='shown'">Show details</button>
<p id="out">hidden</p>`

/** The program the model sends: four browser steps, one round trip. */
const PROGRAM = (url: string): string => [
  `const opened = await tools.headless_browser_open({ url: ${JSON.stringify(url)} })`,
  'const page = await tools.headless_browser_read_page({ tab: opened.tab, filter: "interactive" })',
  'const ref = /button "Show details" \\[(ref_\\d+)\\]/.exec(page.tree.content)[1]',
  'const click = await tools.headless_browser_click({ tab: opened.tab, axId: ref })',
  'const out = await tools.headless_browser_javascript({ tab: opened.tab, code: "document.getElementById(\'out\').textContent" })',
  'console.log(`${click.clicked} -> ${out.result.content}`)',
].join('\n')

/** A model that sends the program once, then answers in text. */
class ScriptedModel extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  constructor(readonly url: string) { super() }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text'] })
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    if (this.requests.length === 1) {
      const call = { type: 'tool-call' as const, id: 'browser-program' as ToolCallId, name: 'run_code',
        arguments: JSON.stringify({ code: PROGRAM(this.url), description: 'Show the details in the browser' }) }
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: call }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'The details are shown.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

it.skipIf(!AVAILABLE)('runs a multi-step browser program through run_code in a real Node PTC process, one round trip', async () => {
  const server: Server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end(PAGE)
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('the fixture server has no port')
  const root = mkdtempSync(join(tmpdir(), 'dsh-browser-ptc-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally {
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      rmSync(root, { recursive: true, force: true })
    }
  })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true, tools: { mode: 'ptc' } })
  await ctx.plugin(Subprocess)
  await ctx.plugin(Sandbox)
  await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access', workspaceRoot: root })
  await ctx.plugin(NodePtcRuntime, { graceMs: 50 })
  const config: Config = {
    profileDir: join(root, 'profile'), headless: true, stealth: false, sensitiveActions: true,
    viewportWidth: 800, viewportHeight: 600, jpegQuality: 50, snapshotDir: join(root, 'snapshots'),
    keepalivePath: join(root, 'keepalive.json'), keepaliveEscalateAfter: 3, downloadDir: join(root, 'downloads'),
    maxDownloadMB: 256, downloadRetainDays: 7, downloadPdfs: true, credentialsPath: join(root, 'credentials.json'),
    uploadDirs: [join(root, 'uploads')], maxUploadMB: 25, auditDir: join(root, 'audits'), recordingsDir: join(root, 'recordings'),
  }
  const priorHome = process.env['DSH_HOME']
  process.env['DSH_HOME'] = root
  try {
    await ctx.plugin(headlessBrowser, config)
  } finally {
    if (priorHome === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = priorHome
  }
  const harness = await mountAgentLoopTestHarness(ctx)
  const model = new ScriptedModel(`http://127.0.0.1:${String(address.port)}/`)
  ctx.llm.registerAdapter(['browser-ptc-fixture'], model)
  const agent = await harness.create('browser-ptc' as SessionId, { provider: 'browser-ptc-fixture', model: 'scripted' }, { cwd: root })
  const idle: PromiseWithResolvers<void> = Promise.withResolvers()
  const stop = ctx.on('agent/status', ({ agent: changed, status }) => {
    if (changed === agent && status === 'idle') idle.resolve()
  })
  onTestFinished(() => { stop() })
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Show the details.' }] }))
  await idle.promise

  // The model sees one transport tool, and the browser tools only as the program's SDK.
  expect(model.requests[0]?.tools?.map(tool => tool.name)).toEqual(['run_code'])
  expect(model.requests).toHaveLength(2)
  const result = agent.session.deriveMessages().find(message => message.role === 'tool' && message.toolCallId === 'browser-program')
  if (result?.role !== 'tool') throw new Error('the run_code result was not recorded')
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.content.filter(block => block.type === 'text').map(block => block.text).join('\n')).toMatch(/ref_\d+ -> shown/u)
  const dispatches = agent.session.snapshotEvents().filter(event => event.type === 'tool/ptc-dispatch')
  expect(dispatches.map(event => [event.data.name, event.data.isError])).toEqual([
    ['headless_browser_open', false],
    ['headless_browser_read_page', false],
    ['headless_browser_click', false],
    ['headless_browser_javascript', false],
  ])
}, 120_000)
