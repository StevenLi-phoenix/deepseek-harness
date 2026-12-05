/** Turns a ring result into the `call_owner` tool output. */

import type { RingResult, TranscriptLine } from '@deepseek-ai/dsh-voice-call'

/** What the tool returns. */
export type CallOwnerOutput =
  | { outcome: 'completed' | 'declined' | 'missed' | 'failed' | 'cancelled'; detail?: string; durationS: number; transcript: Array<Pick<TranscriptLine, 'role' | 'text'>>; omittedLines?: number }
  | { refused: string }

/**
 * The tool output of a ring result.
 * @param result - what `ctx.voiceCall.ring` returned.
 * @param maxLines - transcript lines kept, newest last.
 * @returns the output the agent reads.
 */
export function callOutput(result: RingResult, maxLines: number): CallOwnerOutput {
  if (result.status === 'refused') return { refused: result.reason }
  const { call, detail, transcript } = result
  const durationS = call.answeredAt === null || call.endedAt === null ? 0 : Math.round((call.endedAt - call.answeredAt) / 1000)
  const kept = transcript.slice(-maxLines).map(line => ({ role: line.role, text: line.text }))
  return {
    outcome: call.outcome ?? 'failed',
    ...detail === null ? {} : { detail },
    durationS,
    transcript: kept,
    ...transcript.length > kept.length ? { omittedLines: transcript.length - kept.length } : {},
  }
}
