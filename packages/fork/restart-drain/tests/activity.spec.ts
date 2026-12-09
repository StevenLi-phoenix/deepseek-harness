/** The step tracker and the drain classification of running Sessions. */

import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import { classify, converging, StepTracker, wireState, type RunningSession, type StepPhase } from '../src/activity.ts'

const event = (type: string, data: object = {}): SessionEvent => ({ type, seq: 0, time: 0, data } as never)
const call = (id: string): ToolCallId => brandString<ToolCallId>(id)

describe('StepTracker', () => {
  it('follows a step from its request through its tool calls to its end', () => {
    const tracker = new StepTracker()
    const id = SessionId('s')
    expect(tracker.phaseOf(id)).toBeUndefined()
    // A tool event of a Session whose turn opened unseen leaves it unknown.
    tracker.observe(id, event('tool/call', { callId: call('c0'), name: 'shell' }))
    expect(tracker.phaseOf(id)).toBeUndefined()
    tracker.observe(id, event('turn/start'))
    expect(tracker.phaseOf(id)).toEqual({ kind: 'between' })
    tracker.observe(id, event('step/start'))
    expect(tracker.phaseOf(id)).toEqual({ kind: 'requesting' })
    tracker.observe(id, event('assistant/message'))
    tracker.observe(id, event('tool/call', { callId: call('c1'), name: 'shell' }))
    tracker.observe(id, event('tool/call', { callId: call('c2'), name: 'subagent' }))
    tracker.observe(id, event('tool/result', { message: { toolCallId: call('c1') } }))
    tracker.observe(id, event('user/message'))
    expect(tracker.phaseOf(id)).toEqual({ kind: 'tools', open: new Map([[call('c2'), 'subagent']]) })
    tracker.observe(id, event('step/end'))
    expect(tracker.phaseOf(id)).toEqual({ kind: 'between' })
    tracker.observe(id, event('turn/end'))
    expect(tracker.phaseOf(id)).toBeUndefined()
  })
})

describe('classify', () => {
  const delegation = new Set(['subagent'])
  const tools = (...names: string[]): StepPhase => ({ kind: 'tools', open: new Map(names.map((name, index) => [call(`c${String(index)}`), name])) })
  const session = (id: string, phase: StepPhase | undefined, options: { parked?: boolean; parent?: string } = {}): RunningSession => ({
    id: SessionId(id),
    parked: options.parked ?? false,
    parentId: options.parent === undefined ? undefined : SessionId(options.parent),
    phase,
  })

  it('reads each Session on its own', () => {
    const result = classify([
      session('parked', { kind: 'between' }, { parked: true }),
      session('unknown', undefined),
      session('requesting', { kind: 'requesting' }),
      session('between', { kind: 'between' }),
      session('returned', tools()),
      session('shell', tools('shell', 'subagent')),
      session('alone', tools('subagent')),
    ], delegation)
    expect(Object.fromEntries(result)).toEqual({
      parked: 'parked', unknown: 'busy', requesting: 'busy', between: 'stepping', returned: 'stepping', shell: 'busy', alone: 'delegating',
    })
  })

  it('counts a delegating Session as waiting only while every running child holds still', () => {
    const result = classify([
      session('top', tools('subagent')),
      session('middle', tools('subagent'), { parent: 'top' }),
      session('leaf', { kind: 'between' }, { parked: true, parent: 'middle' }),
      session('other', tools('subagent')),
      session('busy-child', { kind: 'requesting' }, { parent: 'other' }),
      session('orphan', { kind: 'requesting' }, { parent: 'gone' }),
    ], delegation)
    expect(Object.fromEntries(result)).toMatchObject({ top: 'waiting', middle: 'waiting', leaf: 'parked', other: 'delegating', 'busy-child': 'busy', orphan: 'busy' })
  })

  it('maps activities to the wire and to what a commit waits for', () => {
    expect(['parked', 'waiting', 'delegating', 'stepping', 'busy'].map(activity => wireState(activity as never))).toEqual(['parked', 'waiting', 'busy', 'busy', 'busy'])
    expect(['parked', 'waiting', 'delegating', 'stepping', 'busy'].map(activity => converging(activity as never))).toEqual([true, true, true, true, false])
  })
})
