/** A restored log keeps one copy of each long string it repeats, as the process that wrote it did. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import v8 from 'node:v8'
import { runInNewContext } from 'node:vm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { meta, oneTurnLog } from '../../session-persistence/tests/contract.ts'
import { freezeEventGraph, SHARED_STRING_MIN_LENGTH } from '../src/freeze.ts'

v8.setFlagsFromString('--expose-gc')
const gc = runInNewContext('gc') as () => void

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

/** @returns used V8 heap bytes after a full collection. */
function heapAfterCollection(): number {
  gc()
  gc()
  return v8.getHeapStatistics().used_heap_size
}

/** @returns `length` printable characters that no other string in the process shares. */
function uniqueText(length: number): string {
  const chars: string[] = []
  let state = 0x9e3779b9
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    chars.push(String.fromCharCode(33 + (state % 90)))
  }
  return chars.join('')
}

/** @returns one turn whose reply text appears three times: the message, the streamed text, and the block end. */
function turnWithReply(text: string): SessionEvent[] {
  return oneTurnLog().map((event) => {
    if (event.type !== 'assistant/message') return event
    const data = event.data
    return {
      ...event,
      data: {
        ...data,
        message: { ...data.message, content: [{ type: 'text', text }] },
        stream: data.stream.map((record) => {
          if (record.type === 'text-chunks') return { ...record, texts: [text] }
          if (record.type === 'chunk' && record.chunk.type === 'block-end') return { ...record, chunk: { ...record.chunk, block: { type: 'text', text } } }
          return record
        }),
      },
    }
  })
}

it('keeps one copy of a long reply text that the stored log repeats', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-jsonl-shared-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root })
  const persistence = ctx.sessionPersistence
  const header = meta('shared-strings')
  const size = 8 * 1024 * 1024
  {
    const handle = await persistence.create(header)
    await handle.append(turnWithReply(uniqueText(size)))
    await handle.close()
  }

  const before = heapAfterCollection()
  const handle = await persistence.open(header.id, 'read')
  const { events } = await handle.read()
  await handle.close()
  const retained = heapAfterCollection() - before

  const reply = events.find(event => event.type === 'assistant/message')
  expect(reply?.type === 'assistant/message' && reply.data.message.content[0]).toMatchObject({ type: 'text' })
  // Three copies (24 MiB) without sharing; one copy and the parsed rest with it.
  expect(retained, `retained ${retained} bytes`).toBeLessThan(2 * size)
}, 60_000)

it('shares long strings in arrays and records, leaves short and already frozen values, and freezes the graph', () => {
  const long = uniqueText(SHARED_STRING_MIN_LENGTH)
  // oneTurnLog's messages are already frozen; the replies' stream records are fresh JSON values, as decoded ones are.
  const events = [...turnWithReply(long), ...turnWithReply(uniqueText(SHARED_STRING_MIN_LENGTH - 1))]
  freezeEventGraph(events)
  const reply = events.find(event => event.type === 'assistant/message')
  if (reply?.type !== 'assistant/message') throw new Error('the fixture has a reply')
  const streamed = reply.data.stream.find(record => record.type === 'text-chunks')
  const ended = reply.data.stream.find(record => record.type === 'chunk' && record.chunk.type === 'block-end')
  expect(reply.data.message.content[0]).toEqual({ type: 'text', text: long })
  expect(streamed?.type === 'text-chunks' && streamed.texts).toEqual([long])
  expect(ended?.type === 'chunk' && ended.chunk).toMatchObject({ block: { text: long } })
  expect(Object.isFrozen(events) && Object.isFrozen(reply) && Object.isFrozen(reply.data.stream) && Object.isFrozen(streamed)).toBe(true)
})
