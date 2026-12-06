/**
 * Producer-owned message sources remain readable without their producer in released V4 and current readers:
 * IM attribution, and the headless browser's teach recording notice.
 */
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService, replaySessionFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId, SessionLogOffset, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import { SessionFormatEventCollector, type SessionFormatEvent } from '@deepseek-ai/dsh-session-format'
import { releasedV4SessionFormatCodec as released, restoreReleasedV4Artifact } from '@deepseek-ai/dsh-session-format-v3-to-v4'
import { sessionFormatCatalog } from '@deepseek-ai/dsh-session-format-catalog'

const header = { version: 4, id: SessionId('im-reader'), createdAt: 1, isSeeded: false, delegationDepth: 0 } satisfies SessionHeader

function messages(source: Record<string, string> | undefined): SessionFormatEvent[] {
  return [
    { kind: 'user' },
    ...(source === undefined ? [] : [source]),
  ].map((source, index) => ({ type: 'user/message', seq: index, time: index + 1, surfaceOp: 'append',
    data: { id: `message-${index}`, role: 'user', source, content: [{ type: 'text', text: `input-${index}` }] } }))
}

/** A fresh Memory-backed provider owned by the calling test. */
async function memoryFixtureContext(): Promise<Context> {
  const fixtureCtx = new Context()
  onTestFinished(() => fixtureCtx.fiber.dispose())
  await fixtureCtx.plugin(MemorySessionDataService)
  return fixtureCtx
}

describe('producer message source persistence compatibility', () => {
  it.each([
    ['no producer source', undefined],
    ['IM', { kind: 'im', form: 'relay' }],
    ['a teach recording notice', { kind: 'headless-browser-recording', form: 'notice', summary: 'Teach recording rec_1' }],
  ])('preserves historical input and optional producer attribution (%s)', async (_name, source) => {
    const replayCtx = await memoryFixtureContext()
    const events = messages(source)
    const physical = released.encodeHeader(header, 0)
    const collector = new SessionFormatEventCollector()
    const decoder = released.createDecoder(physical, 'strict')
    const current = sessionFormatCatalog.createRestore(physical, { recovery: 'strict', validation: 'current' })
    for (const event of events) {
      const row = released.encodeEvent(event)
      decoder.decodeRow(row, collector)
      current.decodeRow(row)
    }
    decoder.finish(collector)
    const oldRead = restoreReleasedV4Artifact({ header, events: collector.values, inheritedEventCount: 0 }, new Set(['user/message']))
    const newRead = current.finish()
    expect(oldRead.events).toEqual(events)
    expect(newRead.events).toEqual(events)
    for (const read of [oldRead, newRead]) {
      const session = replaySessionFixture(replayCtx, { id: header.id, events: read.events as SessionEvent[], header,
        inheritedEventCount: SessionLogOffset(0), eventState: 'detached' })
      expect(session.deriveMessages()).toEqual(events.map(event => event['data']))
    }
  })
})
