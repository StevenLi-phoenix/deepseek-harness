/**
 * `headless_browser_recordings` and `headless_browser_retranscribe_recording`:
 * the agent's side of a teach recording, as Claude in Chrome hands an expert's
 * rollout to Claude and offers retranscribe_recording. The owner records on
 * the take-over page; the agent lists the recordings, reads a bundle's
 * `trace.json` and `SCHEMA_v0.md` with its file tools, and can run a failed
 * transcript again. Neither tool acts on a page.
 *
 * @module @deepseek-ai/dsh-headless-browser/teach-tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { TeachRecorder } from './teach.ts'
import { ERROR_SCHEMA, registerTool, renderJson } from './tools.ts'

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
      + ' progress, if any.',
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
