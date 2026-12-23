import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import { createUnpublishedSession, MemorySessionDataService, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session/types'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { TOOL_ABORTED } from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { unsupportedModel, provideWorkingDirectoryFixture, unsupportedInbox } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import type { JobEvent, JobId } from '@deepseek-ai/dsh-jobs'
import * as ToolTasks from '@deepseek-ai/dsh-tool-jobs'
import { SandboxPreparationError } from '@deepseek-ai/dsh-sandbox'
import { ShellExecutor } from '@deepseek-ai/dsh-shell'
import type { ShellExecRequest, ShellExecSpec, ShellExecution, ShellProcess } from '@deepseek-ai/dsh-shell'
import { renderPwshPromoted } from '../src/render.ts'
import * as ToolPwsh from '@deepseek-ai/dsh-tool-pwsh'
import * as BashEnvPlugin from '@deepseek-ai/dsh-shell-env'
import { limitPromotedRuntime, processSources, ringDelta } from '../src/background.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const testToolSignal = new AbortController().signal

/** ASCII-only scripted stream: readFrom offsets are byte-exact string indexes. */
function scriptedReader(state: { text: string }) {
  return {
    readFrom(fromByte: number) {
      return { text: state.text.slice(fromByte), nextOffset: state.text.length, lossy: false }
    },
  }
}

/** A running fake background handle over scripted non-consuming observed streams. */
function observableProcess(streams: { stdout: { text: string }; stderr: { text: string } } = { stdout: { text: '' }, stderr: { text: '' } }) {
  let resolveDone: () => void = () => {}
  const done = new Promise<void>((resolve) => { resolveDone = resolve })
  const proc: ShellProcess = {
    status: 'running',
    exitCode: null,
    signal: null,
    done,
    readOutput: () => ({ delta: '', lossy: false }),
    kill: () => false,
    observed: { stdout: scriptedReader(streams.stdout), stderr: scriptedReader(streams.stderr) },
  }
  return {
    proc,
    finish() {
      proc.status = 'completed'
      proc.exitCode = 0
      resolveDone()
    },
  }
}

class FakePwsh extends ShellExecutor {
  /** Scripts every `none` execution: a background start, or a foreground call registered as a job. */
  backgroundHandler: (spec: ShellExecSpec) => ShellProcess | ShellExecution = () => { throw new Error('unscripted start') }
  /** Scripts the deadline-killed foreground path (`kill`), which no job wraps. */
  foregroundHandler: (spec: ShellExecSpec) => ShellExecution = () => { throw new Error('foreground is not exercised here') }

  override resolve(request: ShellExecRequest): ShellExecSpec {
    return {
      command: request.command,
      workdir: request.workdir ?? process.cwd(),
      timeoutMs: request.timeoutMs ?? 60_000,
      onExpiry: request.onExpiry ?? 'kill',
      stdoutMaxBytes: request.stdoutMaxBytes ?? 64_000,
      ...request.signal ? { signal: request.signal } : {},
      ...request.dshEnv !== undefined ? { dshEnv: request.dshEnv } : {},
      sandboxPolicy: request.sandboxPolicy,
    }
  }

  override async execute(spec: ShellExecSpec): Promise<ShellExecution> {
    if (spec.onExpiry !== 'none') return this.foregroundHandler(spec)
    // Augment the scripted handle in place: the scenarios mutate the original
    // object (finish()), so a spread copy would freeze its lifecycle.
    const proc = this.backgroundHandler(spec)
    return 'result' in proc ? proc : Object.assign(proc, {
      result: () => Promise.reject(new Error('foreground projection unused')),
    })
  }
}

async function setup(config: ToolPwsh.Config = {}) {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(LocalJobRegistry, { pumpPollMs: 5 })
  await ctx.plugin(ToolTasks)
  await ctx.plugin(BashEnvPlugin)
  await ctx.plugin(FakePwsh)
  const tool = await ctx.plugin(ToolPwsh, config)
  return { ctx, pwsh: ctx.shell as FakePwsh, tool }
}

let callCounter = 0
function call(ctx: Context, args: Record<string, unknown>) {
  return executeToolFixture(ctx, {
    signal: testToolSignal,
    callId: brandString<ToolCallId>(`pwsh-background-${++callCounter}`),
    name: 'pwsh',
    arguments: args,
  })
}

async function until<T>(read: () => T | undefined, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = read()
    if (value !== undefined) return value
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('condition not reached before timeout')
}

describe('background pwsh output', () => {
  it('streams observed channels into the job ring and settles with the mapped outcome', async () => {
    const { ctx, pwsh } = await setup()
    const stdout = { text: '' }
    const stderr = { text: '' }
    const scripted = observableProcess({ stdout, stderr })
    pwsh.backgroundHandler = () => scripted.proc

    await call(ctx, { command: 'Get-Progress', description: 'test command', run_in_background: true })
    const jobs = ctx.jobs
    const job = jobs.list()[0]
    expect(job).toBeDefined()
    expect(job!.kind).toBe('pwsh')
    expect(job!.output).toEqual({ total: 0, earliest: 0 })

    stdout.text = 'progress-line\n'
    stderr.text = 'warn-line\n'
    await until(() => {
      const chunks = jobs.readAt(job!.id, 0).chunks
      return chunks.some(chunk => chunk.text.includes('progress-line'))
        && chunks.some(chunk => chunk.text.includes('warn-line'))
        ? true
        : undefined
    })
    const chunks = jobs.readAt(job!.id, 0).chunks
    expect(chunks.find(chunk => chunk.text.includes('progress-line'))?.channel).toBe('stdout')
    expect(chunks.find(chunk => chunk.text.includes('warn-line'))?.channel).toBe('stderr')

    scripted.finish()
    await until(() => jobs.get(job!.id).status === 'completed' ? true : undefined)
    expect(jobs.get(job!.id).detail).toBe('exit code: 0')
  })

  it('omits job description when a background pwsh call omits description', async () => {
    const { ctx, pwsh } = await setup()
    const scripted = observableProcess({ stdout: { text: 'ok\n' }, stderr: { text: '' } })
    pwsh.backgroundHandler = () => scripted.proc

    await call(ctx, { command: 'Write-Output ok', run_in_background: true })
    const job = ctx.jobs.list()[0]
    expect(job).toBeDefined()
    expect(job?.label).toBe('Write-Output ok')
    expect(job?.description).toBeUndefined()
    scripted.finish()
    await until(() => ctx.jobs.get(job!.id).status === 'completed' ? true : undefined)
  })

  it('a failing reader warns once and never fakes a terminal state onto the running job', async () => {
    const { ctx, pwsh } = await setup()
    const warn = vi.fn()
    ctx.logger.warn = warn as never
    let resolveDone: () => void = () => {}
    const done = new Promise<void>((resolve) => { resolveDone = resolve })
    const proc: ShellProcess = {
      status: 'running',
      exitCode: null,
      signal: null,
      done,
      readOutput: () => ({ delta: '', lossy: false }),
      kill: () => false,
      observed: {
        stdout: { readFrom() { throw new Error('reader boom') } },
        stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      },
    }
    pwsh.backgroundHandler = () => proc
    await call(ctx, { command: 'Get-Broken', description: 'test command', run_in_background: true })
    const jobs = ctx.jobs
    const job = jobs.list()[0]
    await until(() => warn.mock.calls.some(args => String(args[0]).includes('output source for')) ? true : undefined)
    // The reader already failed; the job must wait for real settlement rather
    // than freezing a fake terminal state onto the running process.
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(jobs.get(job!.id).status).toBe('running')
    expect(warn).toHaveBeenCalledTimes(1)
    proc.status = 'completed'
    proc.exitCode = 0
    resolveDone()
    await until(() => jobs.get(job!.id).status !== 'running' ? true : undefined)
    expect(jobs.get(job!.id)).toMatchObject({ status: 'completed', detail: 'exit code: 0', exitCode: 0 })
  })

  it('a silent process settles with an empty ring', async () => {
    const { ctx, pwsh } = await setup()
    const scripted = observableProcess()
    pwsh.backgroundHandler = () => scripted.proc

    await call(ctx, { command: 'Start-Job', description: 'test command', run_in_background: true })
    const jobs = ctx.jobs
    const job = jobs.list()[0]
    expect(jobs.readAt(job!.id, 0).chunks).toEqual([])

    scripted.finish()
    await until(() => jobs.get(job!.id).status === 'completed' ? true : undefined)
    expect(jobs.get(job!.id).output).toEqual({ total: 0, earliest: 0 })
  })
})

describe('owned background output (pwsh)', () => {
  it('keeps an owned background run under the owning session', async () => {
    const { ctx, pwsh } = await setup()
    const ownerId = brandString<SessionId>('pwsh-background-owner')
    const owner: Agent = {
      id: ownerId,
      options: {},
      session: await createUnpublishedSession(ctx, {
        id: ownerId, header: { version: SESSION_FORMAT_VERSION, id: ownerId, createdAt: 0, cwd: process.cwd(), isSeeded: false },
      }),
      model: unsupportedModel(),
      inbox: unsupportedInbox(),
      status: 'idle',
      ctx,
      send: () => {},
      followup: () => {},
      wake: () => {},
      steer: () => {},
      inject: () => {},
      cancel: () => {},
      runMaintenance: task => task(new AbortController().signal),
      whenIdle: () => Promise.resolve(),
    }
    registerTestAgent(ctx, owner)
    const scripted = observableProcess()
    pwsh.backgroundHandler = () => scripted.proc
    await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('pwsh-background-owned'),
      name: 'pwsh',
      arguments: { command: 'Get-Slow', description: 'test command', run_in_background: true },
      agent: owner,
    })
    const owned = ctx.jobs
    const job = owned.list(owner.id)[0]
    expect(job).toBeDefined()
    expect(job!.owner).toBe(owner.id)
    expect(() => ctx.jobs.readAt(job!.id, 0)).toThrow(/belongs to another session/)
    expect(owned.readAt(job!.id, 0, owner.id).chunks).toEqual([])
    scripted.finish()
    await until(() => owned.get(job!.id, owner.id).status === 'completed' ? true : undefined)
  })
})

describe('foreground commands as jobs (pwsh)', () => {
  /** A scriptable running execution whose observed stdout already holds `partial`. */
  function runningExecution(partial: string) {
    let resolveDone: () => void = () => {}
    let killed = false
    const proc: ShellExecution = {
      status: 'running',
      exitCode: null,
      signal: null,
      done: new Promise<void>((resolve) => { resolveDone = resolve }),
      readOutput: () => ({ delta: '', lossy: false }),
      observed: { stdout: scriptedReader({ text: partial }), stderr: scriptedReader({ text: '' }) },
      kill: () => {
        if (proc.status !== 'running') return false
        killed = true
        proc.status = 'killed'
        proc.signal = 'SIGTERM'
        resolveDone()
        return true
      },
      result: () => proc.done.then(() => ({
        exitCode: proc.exitCode,
        signal: proc.signal,
        timedOut: false,
        aborted: killed,
        timeoutMs: 250,
        stdout: { text: partial, truncated: false },
        stderr: { text: '', truncated: false },
      })),
    }
    const finish = (): void => {
      if (proc.status !== 'running') return
      proc.status = 'completed'
      proc.exitCode = 0
      resolveDone()
    }
    return { proc, finish, killed: () => killed }
  }

  it('keeps a timed-out command running as its job, handing over the output so far', async () => {
    const { ctx, pwsh } = await setup()
    const scripted = runningExecution('early-output\n')
    pwsh.backgroundHandler = () => scripted.proc

    const pending = call(ctx, { command: 'Get-Slow', description: 'test command', timeoutMs: 250 })
    const initial = await until(() => ctx.jobs.list()[0])
    expect(initial.attached).toBe(true)
    const result = await pending
    const body = (result.content[0] as { text: string }).text
    expect(body).toContain('early-output')
    const jobId = ctx.jobs.list()[0]?.id
    expect(jobId).toBe(initial.id)
    expect(jobId).toMatch(/^pwsh-[0-9a-f]{16}$/)
    expect(body).toContain(`moved to background job ${jobId}; it will be stopped after another 3600000ms]`)
    expect(body.endsWith('stopped after another 3600000ms]')).toBe(true)

    const jobs = ctx.jobs
    const job = jobs.list()[0]
    expect(job).toMatchObject({ id: jobId, kind: 'pwsh', status: 'running', description: 'test command' })
    expect(job?.attached).toBeUndefined()
    // The hand-over was one consuming read: the next read repeats nothing.
    expect(jobs.read(job!.id).chunks).toEqual([])
    scripted.finish()
    await until(() => jobs.get(job!.id).status === 'completed' ? true : undefined)
  })

  it('a command that finishes within the wait returns the foreground result and leaves no job behind', async () => {
    const { ctx, pwsh } = await setup()
    const scripted = runningExecution('done\n')
    pwsh.backgroundHandler = () => {
      queueMicrotask(() => { scripted.finish() })
      return scripted.proc
    }
    const seen: string[] = []
    ctx.jobs.events.subscribe({ owners: 'all' }, (event) => { seen.push(event.type === 'settled' ? `settled:${String(event.awaited)}` : event.type) })
    const result = await call(ctx, { command: 'Get-Quick', description: 'test command', timeoutMs: 5_000 })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected a foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', exitCode: 0, stdout: { text: 'done\n' } })
    expect((result.content[0] as { text: string }).text).toBe('done\n')
    expect(ctx.jobs.list()).toEqual([])
    expect(seen.filter(type => type !== 'output')).toEqual(['registered', 'settled:true', 'removed'])
  })

  it('a foreground command stopped from outside the call reports the reason instead of failing', async () => {
    const { ctx, pwsh } = await setup()
    const scripted = runningExecution('')
    pwsh.backgroundHandler = () => scripted.proc
    const pending = call(ctx, { command: 'Get-Slow', description: 'test command', timeoutMs: 5_000 })
    const job = await until(() => ctx.jobs.list()[0])
    expect(ctx.jobs.kill(job.id, undefined, 'cancelled by the user')).toBe('requested')
    const result = await pending
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected a foreground result')
    expect(scripted.killed()).toBe(true)
    expect(result.value).toMatchObject({ kind: 'foreground', signal: 'SIGTERM', stopped: 'cancelled by the user' })
    expect((result.content[0] as { text: string }).text).toBe('(no output)\n[stopped: cancelled by the user]\n[killed by signal: SIGTERM]')
    expect(ctx.jobs.list()).toEqual([])
  })

  it('a command whose start fails reports the failure as an error result and leaves no job behind', async () => {
    const { ctx, pwsh } = await setup()
    pwsh.backgroundHandler = () => { throw Object.assign(new Error('spawn pwsh EACCES'), { code: 'EACCES' }) }
    const result = await call(ctx, { command: 'Get-Missing', description: 'test command' })
    expect(result).toMatchObject({
      isError: true,
      error: { info: { name: 'SubprocessError', code: 'SUBPROCESS_SPAWN_FAILED' } },
    })
    expect((result.content[0] as { text: string }).text).toBe('Error: cannot start "pwsh": spawn pwsh EACCES')
    expect(ctx.jobs.list()).toEqual([])
  })

  it('a spawn that fails after the process published reports a coded failure', async () => {
    const { ctx, pwsh } = await setup()
    pwsh.backgroundHandler = () => {
      const started = observableProcess()
      started.finish()
      return Object.assign(started.proc, {
        result: () => Promise.reject(Object.assign(new Error('spawn pwsh ENOENT'), { code: 'ENOENT' })),
      })
    }
    const result = await call(ctx, { command: 'Get-ChildItem', description: 'test command' })
    expect(result).toMatchObject({
      isError: true,
      error: { info: { name: 'SubprocessError', code: 'SUBPROCESS_SPAWN_NOT_FOUND' } },
    })
    expect(ctx.jobs.list()).toEqual([])
  })

  it('a job stopped from outside before its process published reports the stop', async () => {
    const { ctx, pwsh } = await setup()
    vi.spyOn(pwsh, 'execute').mockImplementation(spec => new Promise((_resolve, reject) => {
      spec.signal?.addEventListener('abort', () => { reject(new Error('preparation stopped')) }, { once: true })
    }))
    const pending = call(ctx, { command: 'Get-ChildItem', description: 'test command' })
    await vi.waitFor(() => { expect(ctx.jobs.list()).toHaveLength(1) })
    ctx.jobs.kill(ctx.jobs.list()[0]!.id, undefined, 'cancelled by the user')
    const result = await pending
    expect(result.isError).toBe(true)
    expect((result.content[0] as { text: string }).text).toBe('Error: preparation stopped; cancelled by the user')
    expect(ctx.jobs.list()).toEqual([])
  })

  it('a Windows ACL preparation failure keeps its name and code through the job path', async () => {
    const { ctx, pwsh } = await setup()
    const cause = new Error('SetNamedSecurityInfoW failed (Win32 5): C:\\ws')
    pwsh.backgroundHandler = () => {
      throw new SandboxPreparationError('sandbox-local: windows-acl workspace grant failed', 'SANDBOX_PREPARATION_FAILED', { cause })
    }
    const result = await call(ctx, { command: 'Get-ChildItem', description: 'test command' })
    expect(result).toMatchObject({
      isError: true,
      error: { info: { name: 'SandboxPreparationError', code: 'SANDBOX_PREPARATION_FAILED' } },
    })
    expect(ctx.jobs.list()).toEqual([])
  })

  it('cancelling the call kills its job and reports the structured abort', async () => {
    const { ctx, pwsh } = await setup()
    const scripted = runningExecution('')
    pwsh.backgroundHandler = () => scripted.proc
    const controller = new AbortController()
    const pending = executeToolFixture(ctx, {
      signal: controller.signal,
      callId: brandString<ToolCallId>('pwsh-call-aborted'),
      name: 'pwsh',
      arguments: { command: 'Get-Slow', description: 'test command', timeoutMs: 5_000 },
    })
    await until(() => ctx.jobs.list()[0])
    controller.abort()
    const result = await pending
    expect(result.isError).toBe(true)
    expect(result.error).toMatchObject({ message: 'tool call aborted', info: { name: 'AbortError', code: TOOL_ABORTED } })
    expect(scripted.killed()).toBe(true)
    // The kill is this call's own: the settlement was awaited and the record left.
    expect(ctx.jobs.list()).toEqual([])
  })

  it('leaves the job listed when its process outlives the abort wait, so a later settlement still notifies', async () => {
    const { ctx, pwsh } = await setup()
    const scripted = runningExecution('')
    // Acknowledge the kill without settling; the test settles it afterwards.
    scripted.proc.kill = () => true
    pwsh.backgroundHandler = () => scripted.proc
    const controller = new AbortController()
    const pending = executeToolFixture(ctx, {
      signal: controller.signal,
      callId: brandString<ToolCallId>('pwsh-call-aborted-slow-kill'),
      name: 'pwsh',
      arguments: { command: 'Get-Slow', description: 'test command', timeoutMs: 100 },
    })
    const job = await until(() => ctx.jobs.list()[0])
    expect(job.attached).toBe(true)
    const detached: string[] = []
    ctx.jobs.events.subscribe({ owners: 'all' }, (event) => {
      if (event.type === 'detached') detached.push(event.job.id)
    })
    controller.abort()
    const result = await pending
    expect(result.isError).toBe(true)
    const lingering = ctx.jobs.get(job.id)
    expect(lingering.status).toBe('stopping')
    expect(lingering.attached).toBeUndefined()
    expect(detached).toEqual([job.id])
    const listed = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('pwsh-call-aborted-slow-kill-list'),
      name: 'job_list',
      arguments: {},
    })
    expect(listed.isError).toBe(false)
    expect((listed.content[0] as { text: string }).text).toContain(job.id)
    scripted.finish()
    await until(() => ctx.jobs.get(job.id).status === 'completed' ? true : undefined)
  })

  it('a wait that expires before the process spawned ends as the preparation timeout, not a hand-over', async () => {
    const { ctx, pwsh } = await setup()
    pwsh.backgroundHandler = () => { throw new Error('unreachable: preparation never finishes') }
    vi.spyOn(pwsh, 'execute').mockImplementation(spec => new Promise((_resolve, reject) => {
      spec.signal?.addEventListener('abort', () => { reject(new Error('fixture preparation aborted')) }, { once: true })
    }))
    const result = await call(ctx, { command: 'Get-Slow', description: 'test command', timeoutMs: 250 })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected a foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', exitCode: null, signal: null, timedOut: true, aborted: false, timeoutMs: 250 })
    expect((result.content[0] as { text: string }).text).toBe('(no output)\n[timed out after 250ms]\n[exit code: null]')
    expect(ctx.jobs.list()).toEqual([])
  })

  it('registers the job under the calling agent and stops it through the registry kill', async () => {
    const { ctx, pwsh } = await setup()
    const ownerId = brandString<SessionId>('pwsh-promote-owner')
    const owner: Agent = {
      id: ownerId,
      options: {},
      session: await createUnpublishedSession(ctx, {
        id: ownerId, header: { version: SESSION_FORMAT_VERSION, id: ownerId, createdAt: 0, cwd: process.cwd(), isSeeded: false },
      }),
      model: unsupportedModel(),
      inbox: unsupportedInbox(),
      status: 'idle',
      ctx,
      send: () => {},
      followup: () => {},
      wake: () => {},
      steer: () => {},
      inject: () => {},
      cancel: () => {},
      runMaintenance: task => task(new AbortController().signal),
      whenIdle: () => Promise.resolve(),
    }
    registerTestAgent(ctx, owner)
    const scripted = runningExecution('')
    pwsh.backgroundHandler = () => scripted.proc

    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('pwsh-observe-promote-owned'),
      name: 'pwsh',
      arguments: { command: 'Get-Slow', description: 'test command', timeoutMs: 250 },
      agent: owner,
    })
    expect((result.content[0] as { text: string }).text).toContain('moved to background job')
    const owned = ctx.jobs
    const job = owned.list(owner.id)[0]
    expect(job).toBeDefined()
    expect(job!.owner).toBe(owner.id)

    expect(owned.kill(job!.id, owner.id, 'test cleanup')).toBe('requested')
    await until(() => scripted.killed() ? true : undefined)
    const settled = await until(() => {
      const view = owned.get(job!.id, owner.id)
      return view.status === 'killed' ? view : undefined
    })
    expect(settled.detail).toBe('signal: SIGTERM; test cleanup')
  })

  it('runs under the deadline kill when no job controller serves the owner', async () => {
    // The same composition minus dsh-tool-jobs: the registry exists, so the
    // job-backed variant is registered, but admission refuses at the start
    // and the call runs under the executor's deadline instead.
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(LocalJobRegistry)
    await ctx.plugin(BashEnvPlugin)
    await ctx.plugin(FakePwsh)
    await ctx.plugin(ToolPwsh)
    const pwsh = ctx.shell as FakePwsh
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const specs: ShellExecSpec[] = []
    pwsh.foregroundHandler = (spec) => {
      specs.push(spec)
      const scripted = runningExecution('')
      return Object.assign(scripted.proc, {
        result: () => Promise.resolve({
          exitCode: 1,
          signal: null,
          timedOut: true,
          aborted: false,
          timeoutMs: 250,
          stdout: { text: '', truncated: false },
          stderr: { text: '', truncated: false },
        }),
      })
    }

    const result = await call(ctx, { command: 'Get-Slow', description: 'test command', timeoutMs: 250 })
    const body = (result.content[0] as { text: string }).text
    expect(body).toContain('[timed out after 250ms]')
    expect(body).not.toContain('moved to background job')
    expect(specs[0]?.onExpiry).toBe('kill')
    expect(warn.mock.calls.map(args => String(args[0])).join('\n')).toContain('job registration refused')
    expect(ctx.jobs.list()).toEqual([])
  })

  it('keeps the kill deadline and the plain timeout parameter when keeping timed-out commands is off', async () => {
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(LocalJobRegistry)
    await ctx.plugin(ToolTasks)
    await ctx.plugin(BashEnvPlugin)
    await ctx.plugin(FakePwsh)
    await ctx.plugin(ToolPwsh, { promoteOnTimeout: false })
    const pwsh = ctx.shell as FakePwsh
    const specs: ShellExecSpec[] = []
    pwsh.foregroundHandler = (spec) => {
      specs.push(spec)
      const scripted = runningExecution('')
      return Object.assign(scripted.proc, {
        result: () => Promise.resolve({
          exitCode: 1,
          signal: null,
          timedOut: true,
          aborted: false,
          timeoutMs: 250,
          stdout: { text: '', truncated: false },
          stderr: { text: '', truncated: false },
        }),
      })
    }
    const result = await call(ctx, { command: 'Get-Slow', description: 'test command', timeoutMs: 250 })
    expect((result.content[0] as { text: string }).text).toContain('[timed out after 250ms]')
    expect(specs[0]?.onExpiry).toBe('kill')
    expect(ctx.jobs.list()).toEqual([])
    const parameters = JSON.stringify(ctx.tools.get('pwsh')?.parameters)
    expect(parameters).not.toContain('moves to the background')
    expect(parameters).toContain('run_in_background')
  })

  it('advertises the hand-over semantics in the timeout parameter', async () => {
    const { ctx } = await setup()
    const tool = ctx.tools.get('pwsh')
    expect(JSON.stringify(tool?.parameters)).toContain('moves to the background as a job instead of being killed')
  })
})

describe('renderPwshPromoted', () => {
  it('pins the promoted text with and without pre-promotion output', () => {
    expect(renderPwshPromoted({ jobId: 'pwsh-7', timeoutMs: 120_000, output: '', promotedMaxRuntimeMs: 3_600_000 })).toBe(
      '[still running after 120000ms; moved to background job pwsh-7; it will be stopped after another 3600000ms]',
    )
    expect(renderPwshPromoted({ jobId: 'pwsh-7', timeoutMs: 250, output: 'partial', promotedMaxRuntimeMs: 3_600_000 }))
      .toContain('partial\n[still running after 250ms; moved to background job pwsh-7;')
    expect(renderPwshPromoted({ jobId: 'pwsh-7', timeoutMs: 250, output: 'line\n', promotedMaxRuntimeMs: 3_600_000 }))
      .toContain('line\n[still running after 250ms')
  })
})

describe('ringDelta (pwsh)', () => {
  it('renders stdout chunks in order and every stderr chunk in one trailing section', () => {
    expect(ringDelta([])).toBe('')
    expect(ringDelta([
      { at: 0, text: 'a\n', channel: 'stdout' },
      { at: 2, text: 'warn\n', channel: 'stderr' },
      { at: 7, text: 'b', channel: 'stdout' },
    ])).toBe('a\nb\n[stderr]\nwarn\n')
    expect(ringDelta([{ at: 0, text: 'only\n', channel: 'stderr' }])).toBe('[stderr]\nonly\n')
  })
})

describe('processSources (pwsh)', () => {
  it('reads nothing while the process is not spawned yet', () => {
    const [stdout, stderr] = processSources(() => undefined)
    expect(stdout!.channel).toBe('stdout')
    expect(stderr!.channel).toBe('stderr')
    expect(stdout!.read(0)).toEqual({ text: '', nextOffset: 0, lossy: false })
    expect(stderr!.read(3)).toEqual({ text: '', nextOffset: 3, lossy: false })
  })
})

describe('runtime limit of a command moved to the background', () => {
  /** A process that runs until the test finishes it or, unless `stubborn`, until it is killed. */
  function runningProcess(stubborn = false) {
    let resolveDone: () => void = () => {}
    const settle = (status: 'completed' | 'killed'): void => {
      proc.status = status
      if (status === 'completed') proc.exitCode = 0
      else proc.signal = 'SIGTERM'
      resolveDone()
    }
    const proc: ShellExecution = {
      status: 'running',
      exitCode: null,
      signal: null,
      done: new Promise<void>((resolve) => { resolveDone = resolve }),
      readOutput: () => ({ delta: '', lossy: false }),
      observed: { stdout: scriptedReader({ text: '' }), stderr: scriptedReader({ text: '' }) },
      kill: () => {
        if (!stubborn) settle('killed')
        return true
      },
      result: () => Promise.reject(new Error('foreground projection unused')),
    }
    return { proc, settle }
  }

  type Settled = Extract<JobEvent, { type: 'settled' }>

  /** Compose the tool over a fake process and record every settlement. */
  async function setupLimited(promotedMaxRuntimeMs: number, stubborn = false) {
    const { ctx, tool } = await setup({ promotedMaxRuntimeMs })
    const scripted = runningProcess(stubborn)
    vi.spyOn(ctx.shell, 'execute').mockResolvedValue(scripted.proc)
    const settled: Settled[] = []
    ctx.jobs.events.subscribe({ owners: 'all' }, (event) => { if (event.type === 'settled') settled.push(event) })
    return { ctx, tool, settled, settle: scripted.settle }
  }

  it('stops the command at the limit and notifies its owner with the reason', async () => {
    const { ctx, settled } = await setupLimited(100)
    const ownerId = brandString<SessionId>('pwsh-limit-owner')
    const notices: UserMessage[] = []
    const owner: Agent = {
      id: ownerId,
      options: {},
      session: await createUnpublishedSession(ctx, {
        id: ownerId, header: { version: SESSION_FORMAT_VERSION, id: ownerId, createdAt: 0, cwd: process.cwd(), isSeeded: false },
      }),
      model: unsupportedModel(),
      inbox: unsupportedInbox(),
      status: 'idle',
      ctx,
      send: () => {},
      wake: () => {},
      followup: (message) => { notices.push(message) },
      steer: () => {},
      inject: (message) => { notices.push(message) },
      cancel: () => {},
      runMaintenance: task => task(new AbortController().signal),
      whenIdle: () => Promise.resolve(),
    }
    ctx.agents.enter(owner)
    await ctx.agents.announce(owner, 'startup')
    const result = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: brandString<ToolCallId>('pwsh-limit-owned'),
      name: 'pwsh',
      arguments: { command: 'slow', description: 'test command', timeoutMs: 20 },
      agent: owner,
    })
    const jobId = ctx.jobs.list(ownerId)[0]!.id
    expect(result.content).toEqual([{
      type: 'text',
      text: `[still running after 20ms; moved to background job ${jobId}; it will be stopped after another 100ms]`,
    }])
    if (result.isError) throw new Error('expected a promoted result')
    expect(result.value).toEqual({ kind: 'promoted', cwd: process.cwd(), jobId, timeoutMs: 20, output: '', promotedMaxRuntimeMs: 100 })
    const event = await until(() => settled[0])
    expect(event).toMatchObject({
      cause: 'kill',
      awaited: false,
      job: { id: jobId, status: 'killed', detail: 'signal: SIGTERM; reached the 100ms limit for a command moved to the background' },
    })
    expect(notices).toHaveLength(1)
    expect(JSON.stringify(notices[0]!.content)).toContain('reached the 100ms limit for a command moved to the background')
  })

  it('leaves a command that exits before the limit alone and drops the timer', async () => {
    const { ctx, settled, settle } = await setupLimited(60_000)
    const kill = vi.spyOn(LocalJobRegistry.prototype, 'kill')
    const arm = vi.spyOn(globalThis, 'setTimeout')
    const clear = vi.spyOn(globalThis, 'clearTimeout')
    try {
      await call(ctx, { command: 'slow', description: 'test command', timeoutMs: 20 })
      const armed = arm.mock.calls.findIndex(args => args[1] === 60_000)
      expect(armed).toBeGreaterThanOrEqual(0)
      const timer = arm.mock.results[armed]!.value as NodeJS.Timeout
      expect(timer.hasRef()).toBe(false)
      settle('completed')
      const event = await until(() => settled[0])
      expect(event).toMatchObject({ cause: 'producer', awaited: false, job: { status: 'completed', detail: 'exit code: 0' } })
      expect(clear).toHaveBeenCalledWith(timer)
      expect(kill).not.toHaveBeenCalled()
    } finally {
      kill.mockRestore()
      arm.mockRestore()
      clear.mockRestore()
    }
  })

  it('does not limit a command started with run_in_background', async () => {
    const { ctx, settled, settle } = await setupLimited(20)
    await call(ctx, { command: 'slow', description: 'test command', run_in_background: true })
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(ctx.jobs.list()[0]).toMatchObject({ status: 'running' })
    settle('completed')
    expect(await until(() => settled[0])).toMatchObject({ cause: 'producer', job: { status: 'completed' } })
  })

  it('still stops the command after the tool plugin unloads', async () => {
    const { ctx, tool, settled } = await setupLimited(200)
    await call(ctx, { command: 'slow', description: 'test command', timeoutMs: 20 })
    await tool.dispose()
    expect(ctx.tools.get('pwsh')).toBeUndefined()
    expect(settled).toEqual([])
    expect(await until(() => settled[0])).toMatchObject({ cause: 'kill', awaited: false, job: { status: 'killed' } })
  })

  it('keeps the reason of an earlier kill whose process has not exited yet', async () => {
    const { ctx, settled, settle } = await setupLimited(50, true)
    await call(ctx, { command: 'slow', description: 'test command', timeoutMs: 20 })
    ctx.jobs.kill(ctx.jobs.list()[0]!.id, undefined, 'cancelled by the user')
    await new Promise(resolve => setTimeout(resolve, 150))
    settle('killed')
    expect((await until(() => settled[0])).job.detail).toBe('signal: SIGTERM; cancelled by the user')
  })

  it.each([
    { reason: 'cancelled by the user', shown: 'cancelled by the user', detail: 'signal: SIGTERM; cancelled by the user' },
    { reason: undefined, shown: 'no reason given', detail: 'signal: SIGTERM' },
  ])('promises no limit when the wait expires on a job already stopping ($shown)', async ({ reason, shown, detail }) => {
    const { ctx, settled, settle } = await setupLimited(50, true)
    const pending = call(ctx, { command: 'slow', description: 'test command', timeoutMs: 250 })
    const job = await until(() => ctx.jobs.list()[0])
    ctx.jobs.kill(job.id, undefined, reason)
    const result = await pending
    expect(result.content).toEqual([{
      type: 'text',
      text: `[still running after 250ms; background job ${job.id} is already being stopped: ${shown}]`,
    }])
    if (result.isError) throw new Error('expected a promoted result')
    expect(result.value).toEqual({ kind: 'promoted', cwd: process.cwd(), jobId: job.id, timeoutMs: 250, output: '', stopping: shown })
    settle('killed')
    expect((await until(() => settled[0])).job.detail).toBe(detail)
  })

  it('ignores a job that left the registry and reports a kill that throws', async () => {
    const { ctx } = await setupLimited(50)
    const warn = vi.fn()
    const running = { done: new Promise<void>(() => {}) }
    limitPromotedRuntime(ctx.jobs, { id: brandString<JobId>('pwsh-gone'), owner: undefined, process: running }, 10, { warn })
    const id = ctx.jobs.start({
      kind: 'pwsh',
      label: 'unstoppable',
      run: () => ({ cancel: () => { throw new Error('cancel failed') }, done: new Promise(() => {}) }),
    })
    limitPromotedRuntime(ctx.jobs, { id, owner: undefined, process: running }, 20, { warn })
    await until(() => warn.mock.calls.length > 0 ? true : undefined)
    expect(warn.mock.calls).toEqual([[`pwsh: could not stop job ${id} at its runtime limit: Error: cancel failed`]])
  })

  it('accepts whole milliseconds a timer can hold and defaults to one hour', () => {
    expect(new ToolPwsh.Config({}).promotedMaxRuntimeMs).toBe(3_600_000)
    expect(new ToolPwsh.Config({ promotedMaxRuntimeMs: 2_147_483_647 }).promotedMaxRuntimeMs).toBe(2_147_483_647)
    for (const promotedMaxRuntimeMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648]) {
      expect(() => new ToolPwsh.Config({ promotedMaxRuntimeMs })).toThrow()
    }
  })
})
