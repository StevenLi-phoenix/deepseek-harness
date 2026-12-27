/**
 * `headless_browser_recordings` and `headless_browser_retranscribe_recording`:
 * the agent's side of a teach recording, as Claude in Chrome hands an expert's
 * rollout to Claude and offers retranscribe_recording. The owner records on
 * the take-over page; the agent lists the recordings, reads a bundle's
 * `trace.json` and `SCHEMA_v0.md` with its file tools, and can run a failed
 * transcript again. Neither tool acts on a page. A recording that stops is
 * handed to the session that called a browser tool last, as a notice that
 * starts a turn when the session is idle and joins its next step when it is
 * running, as Claude in Chrome's `recording_complete` channel event reaches
 * the connected session.
 *
 * @module @deepseek-ai/dsh-headless-browser/teach-tools
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { RecordingSummary, TeachRecorder } from './teach.ts'
import { ERROR_SCHEMA, registerTool, renderJson } from './tools.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    /** A teach recording the owner stopped, handed to the session that used the browser last. */
    'headless-browser-recording': { kind: 'headless-browser-recording'; form: 'notice'; summary: string }
  }
}

/**
 * The notice a session receives for a stopped recording.
 * @param summary - the recording.
 * @returns the notice text.
 */
export function recordingNotice(summary: RecordingSummary): string {
  return [
    `The owner just recorded a teach recording in the headless browser: ${summary.id}, starting at ${summary.url0},`
    + ` ${String(summary.acts)} acts and ${String(summary.utterances)} narrated utterances (transcript: ${summary.transcriptStatus}).`,
    `Its trace is ${summary.path}. Read SCHEMA_v0.md beside it first: it is the field reference. trace.json holds four tracks`
    + ' on one clock: behavior (each act with the headless_browser_* call that reproduces it), cursor, images, and cognitive (the narration).',
    'Use the rollout to do what the owner asks, adapting it to sister tasks rather than replaying it.'
    + ' If the owner has not asked for anything yet, say you have the recording and wait.',
  ].join('\n')
}

/**
 * Hand stopped recordings to sessions through the scope's agent registry.
 * @param ctx - the scope whose `agents` service finds the session's agent.
 * @returns the handoff: true when the session's agent is live and took the notice.
 */
export function recordingHandoff(ctx: Context): (session: string, summary: RecordingSummary) => boolean {
  return (session, summary) => {
    const agent = ctx.get('agents')?.get(session as SessionId)
    if (agent === undefined) return false
    const message = createUserMessage({
      source: { kind: 'headless-browser-recording', form: 'notice', summary: `Teach recording ${summary.id}` },
      content: [{ type: 'text', text: recordingNotice(summary) }],
    })
    // An idle session starts a turn on it; a running one reads it at its next step.
    if (agent.status === 'idle') agent.followup(message)
    else agent.inject(message)
    return true
  }
}

/**
 * Note each calling session with the recorder, so a recording that stops reaches the session that used the browser last.
 * @param definition - a browser tool.
 * @param recorder - the recorder that takes the note.
 * @returns the tool, noting its caller before it runs.
 */
export function heardTool<D extends ToolDefinition>(definition: D, recorder: Pick<TeachRecorder, 'heard'>): D {
  return {
    ...definition,
    execute: async (args, exec) => {
      const session = exec.agent?.session.id
      if (session !== undefined) recorder.heard(session)
      return await definition.execute(args, exec)
    },
  }
}

/** What the teach tools use. */
export interface TeachToolDeps {
  readonly recorder: Pick<TeachRecorder, 'list' | 'retranscribe' | 'recording'>
}

/** One recording as the tools report it. */
const RECORDING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    startedAt: { type: 'integer', required: true },
    endedAt: { oneOf: [{ type: 'integer' }, { type: 'null' }], required: true },
    url0: { type: 'string', required: true },
    acts: { type: 'integer', required: true },
    utterances: { type: 'integer', required: true },
    transcriptStatus: { type: 'string', required: true },
    path: { type: 'string', required: true },
  },
} as const

/**
 * Register `headless_browser_recordings` and `headless_browser_retranscribe_recording`.
 * @param ctx - the mounting scope's context.
 * @param deps - the recorder.
 * @param register - optional scoped registration decorator.
 */
export function registerTeachTools(ctx: Context, deps: TeachToolDeps, register = registerTool): void {
  const { recorder } = deps
  register(ctx, defineTool({
    name: 'headless_browser_recordings',
    description: 'List the teach recordings the owner made on the take-over page, newest first, as Claude in Chrome hands an'
      + ' expert rollout over: the owner did a browser task once while narrating it. Each has its trace path; read trace.json'
      + ' and the SCHEMA_v0.md beside it with your file tools. Each act in the trace carries the headless_browser_* call that'
      + ' reproduces it; adapt the task to what you are asked rather than replaying it blindly. recording names the one in'
      + ' progress, if any. A recording the owner stops is handed to the session that used the browser last, so call this'
      + ' when the owner says they will show you a task, and the recording arrives here when they stop.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          recordings: { type: 'array', items: RECORDING_SCHEMA, required: true },
          recording: {
            oneOf: [
              {
                type: 'object',
                additionalProperties: false,
                properties: { id: { type: 'string', required: true }, startedAt: { type: 'integer', required: true }, acts: { type: 'integer', required: true } },
              },
              { type: 'null' },
            ],
            required: true,
          },
        },
      },
      render: renderJson,
    },
    execute: async () => ({ recordings: await recorder.list(), recording: recorder.recording ?? null }),
    presentCall: () => ({ card: 'generic', title: 'List teach recordings', kind: 'read' }),
  }))

  register(ctx, defineTool({
    name: 'headless_browser_retranscribe_recording',
    description: 'Run the narration transcript of a saved teach recording again, as Claude in Chrome\'s retranscribe_recording'
      + ' does: for a recording whose transcriptStatus is not ok (the transcription API failed or had no key). It transcribes'
      + ' the saved audio segments and rewrites the trace\'s narration; on a recording that is already ok it replaces a good'
      + ' transcript with a new one.',
    parameters: {
      recording_id: { type: 'string', required: true, description: 'The recording id, as headless_browser_recordings lists it.' },
    },
    output: { schema: { oneOf: [RECORDING_SCHEMA, ERROR_SCHEMA] }, render: renderJson },
    execute: async (args: { readonly recording_id: string }) => {
      const result = await recorder.retranscribe(args.recording_id)
      return typeof result === 'string' ? { error: result } : result
    },
    presentCall: args => ({ card: 'generic', title: `Transcribe ${args.recording_id} again`, kind: 'execute' }),
  }))
}
