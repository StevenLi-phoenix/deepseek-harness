/**
 * The teach recording tools over a fake recorder: the list with the
 * recording in progress, a transcript run again, and the result fields the
 * model reads.
 */

import { Context } from '@deepseek-ai/cordis'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool, validateJsonSchemaValue, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import type { RecordingSummary } from '../src/teach.ts'
import { heardTool, recordingHandoff, recordingNotice, registerTeachTools, type TeachToolDeps } from '../src/teach-tools.ts'

const EXEC: ToolRunContext = {
  callId: 'teach-tools-call' as ToolRunContext['callId'],
  rootCallId: 'teach-tools-call' as ToolRunContext['rootCallId'],
  name: 'teach-tools',
  arguments: {},
  token: Symbol('teach-tools') as ToolRunContext['token'],
  signal: new AbortController().signal,
  deferContext() {},
  concludeTurn() {},
}

const SAVED: RecordingSummary = {
  id: 'rec_1', startedAt: 1, endedAt: 9, url0: 'https://shop.example.com/', acts: 4, utterances: 2, transcriptStatus: 'ok', path: '/data/rec_1/trace.json',
}

function setup(live?: { id: string; startedAt: number; acts: number }) {
  const recorder: TeachToolDeps['recorder'] = {
    list: async () => [SAVED],
    retranscribe: async id => id === 'rec_1' ? { ...SAVED, transcriptStatus: 'ok' } : `no recording has id ${id}`,
    recording: live,
  }
  const definitions = new Map<string, ToolDefinition>()
  const ctx = new Context()
  ctx.provide('tools', {
    register(definition: ToolDefinition) {
      definitions.set(definition.name, definition)
      return () => { definitions.delete(definition.name) }
    },
  })
  registerTeachTools(ctx, { recorder })
  return {
    definitions,
    async call(name: string, args: object): Promise<unknown> {
      const definition = definitions.get(name)
      if (definition === undefined) throw new Error(`no tool named ${name}`)
      const value = await definition.execute(args, EXEC)
      expect(validateJsonSchemaValue(definition.output.schema, JSON.parse(JSON.stringify(value)))).toEqual([])
      return value
    },
  }
}

describe('the teach recording tools', () => {
  it('lists the saved recordings and the one in progress', async () => {
    expect(await setup().call('headless_browser_recordings', {})).toEqual({ recordings: [SAVED], recording: null })
    expect(await setup({ id: 'rec_2', startedAt: 5, acts: 1 }).call('headless_browser_recordings', {}))
      .toEqual({ recordings: [SAVED], recording: { id: 'rec_2', startedAt: 5, acts: 1 } })
  })

  it('runs a transcript again, and answers an unknown recording with an error', async () => {
    const bench = setup()
    expect(await bench.call('headless_browser_retranscribe_recording', { recording_id: 'rec_1' })).toEqual(SAVED)
    expect(await bench.call('headless_browser_retranscribe_recording', { recording_id: 'rec_9' })).toEqual({ error: 'no recording has id rec_9' })
  })

  it('presents each call by what it does', () => {
    const { definitions } = setup()
    expect(definitions.get('headless_browser_recordings')?.presentCall?.({})).toEqual({ card: 'generic', title: 'List teach recordings', kind: 'read' })
    expect(definitions.get('headless_browser_retranscribe_recording')?.presentCall?.({ recording_id: 'rec_1' }))
      .toEqual({ card: 'generic', title: 'Transcribe rec_1 again', kind: 'execute' })
  })
})

describe('handing a stopped recording to a session', () => {
  it('tells the session where the trace is, what it holds, and to wait when nothing was asked yet', () => {
    const notice = recordingNotice(SAVED)
    expect(notice).toContain('rec_1, starting at https://shop.example.com/, 4 acts and 2 narrated utterances (transcript: ok)')
    expect(notice).toContain('Its trace is /data/rec_1/trace.json. Read SCHEMA_v0.md beside it first')
    expect(notice).toContain('say you have the recording and wait')
  })

  it('starts a turn in an idle session, joins the next step of a running one, and reaches no session without a live agent', () => {
    const ctx = new Context()
    const handoff = recordingHandoff(ctx)
    expect(handoff('s1', SAVED)).toBe(false)
    const followup = vi.fn<(message: UserMessage) => void>()
    const inject = vi.fn<(message: UserMessage) => void>()
    const agents = new Map([['s1', { status: 'idle', followup, inject }], ['s2', { status: 'running', followup, inject }]])
    ctx.provide('agents', { get: (id: string) => agents.get(id) } as never)
    expect(handoff('s0', SAVED)).toBe(false)
    expect(handoff('s1', SAVED)).toBe(true)
    expect(followup).toHaveBeenCalledTimes(1)
    expect(followup.mock.calls[0]?.[0]).toMatchObject({
      source: { kind: 'headless-browser-recording', form: 'notice', summary: 'Teach recording rec_1' },
      content: [{ type: 'text', text: recordingNotice(SAVED) }],
    })
    expect(handoff('s2', SAVED)).toBe(true)
    expect(inject).toHaveBeenCalledTimes(1)
    expect(followup).toHaveBeenCalledTimes(1)
  })

  it('notes the calling session before a browser tool runs, and no session for a call without one', async () => {
    const heard: string[] = []
    const tool = heardTool(defineTool({
      name: 'headless_browser_probe',
      description: 'Probe.',
      parameters: {},
      output: { schema: { type: 'object', additionalProperties: false, properties: { ran: { type: 'boolean', required: true } } }, render: () => [] },
      execute: async () => ({ ran: heard.length > 0 }),
    }), { heard: (session) => { heard.push(session) } })
    expect(await tool.execute({}, EXEC)).toEqual({ ran: false })
    expect(await tool.execute({}, { ...EXEC, agent: { session: { id: 's7' } } } as never)).toEqual({ ran: true })
    expect(heard).toEqual(['s7'])
  })
})
