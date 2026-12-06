/**
 * The page-wait loop over scripted checks and a fake clock: when a wait is met, that a timeout is an ordinary outcome,
 * that a thrown check ends it at once, which failures are tried again, and that no check runs after a cancel.
 */

import { describe, expect, it } from 'vitest'
import type { ScriptOutcome } from '../src/javascript.ts'
import { isTransientCheckError, MAX_TRANSIENT_FAILURES, pollPage, selectorCheckScript, type CheckRun, type PollOptions, type WaitUntil } from '../src/wait.ts'

const URL = 'https://chat.example.com/channel'

const value = (text: string, empty = false): ScriptOutcome => ({ kind: 'value', text, empty })

/** A check that answers the scripted steps in turn (the last one repeats), on a clock each pause moves forward. */
function scripted(steps: readonly (ScriptOutcome | Error)[]) {
  let clock = 0
  let checks = 0
  const pauses: number[] = []
  const options: PollOptions = {
    signal: new AbortController().signal,
    now: () => clock,
    sleep: async (ms) => { pauses.push(ms); clock += ms },
    check: async (): Promise<CheckRun> => {
      const step = steps[Math.min(checks, steps.length - 1)]
      checks += 1
      clock += 10
      if (step === undefined) throw new Error('no step')
      if (step instanceof Error) throw step
      return { url: URL, outcome: step }
    },
  }
  return { options, pauses, checks: () => checks }
}

const request = (until: WaitUntil = 'non_empty', timeoutMs = 5_000, intervalMs = 1_000) => ({ until, timeoutMs, intervalMs })

describe('waiting for a page condition', () => {
  it('returns the first non-empty result with the time waited', async () => {
    const run = scripted([value('[]', true), value('0', true), value('["hello"]')])
    expect(await pollPage(request(), run.options)).toEqual({ kind: 'met', url: URL, text: '["hello"]', waitedMs: 2_030 })
    expect(run.checks()).toBe(3)
    expect(run.pauses).toEqual([1_000, 1_000])
  })

  it('with until changed, returns once the result differs from the first one', async () => {
    const run = scripted([value('3 unread'), value('3 unread'), value('4 unread')])
    expect(await pollPage(request('changed'), run.options)).toMatchObject({ kind: 'met', text: '4 unread' })
    expect(run.checks()).toBe(3)
  })

  it('reaches the timeout as an ordinary outcome, with the last result only for a change wait', async () => {
    const empty = scripted([value('null', true)])
    expect(await pollPage(request('non_empty', 2_500), empty.options)).toEqual({ kind: 'timeout', url: URL, waitedMs: 2_510 })
    expect(empty.pauses).toEqual([1_000, 1_000, 470])
    const same = scripted([value('uploading 40%')])
    expect(await pollPage(request('changed', 0), same.options)).toEqual({ kind: 'timeout', url: URL, last: 'uploading 40%', waitedMs: 10 })
    expect(same.checks()).toBe(1)
  })

  it('ends at once on a check that throws or runs past the page\'s script limit', async () => {
    const threw = scripted([value('', true), { kind: 'threw', text: 'TypeError: x is null' }, value('late')])
    expect(await pollPage(request(), threw.options)).toEqual({ kind: 'threw', url: URL, text: 'TypeError: x is null', waitedMs: 1_020 })
    expect(threw.checks()).toBe(2)
    const slow = scripted([{ kind: 'timeout' }, value('late')])
    expect(await pollPage(request(), slow.options)).toEqual({ kind: 'stopped', reason: 'script-timeout', waitedMs: 10 })
    expect(slow.checks()).toBe(1)
    const broken = scripted([new Error('Target page, context or browser has been closed'), value('late')])
    await expect(pollPage(request(), broken.options)).rejects.toThrow('has been closed')
    expect(broken.checks()).toBe(1)
  })

  it(`tries a check that lost its page to a navigation again, ${String(MAX_TRANSIENT_FAILURES)} times in a row`, async () => {
    const replaced = new Error('Execution context was destroyed, most likely because of a navigation')
    const recovers = scripted([replaced, { kind: 'moved' }, replaced, value('', true), replaced, replaced, replaced, value('done')])
    expect(await pollPage(request('non_empty', 60_000), recovers.options)).toMatchObject({ kind: 'met', text: 'done' })
    expect(recovers.checks()).toBe(8)

    const thrown = scripted([replaced])
    await expect(pollPage(request('non_empty', 60_000), thrown.options)).rejects.toThrow(replaced)
    expect(thrown.checks()).toBe(MAX_TRANSIENT_FAILURES + 1)
    const moved = scripted([{ kind: 'moved' }])
    expect(await pollPage(request('non_empty', 60_000), moved.options)).toMatchObject({ kind: 'stopped', reason: 'moved' })
    expect(moved.checks()).toBe(MAX_TRANSIENT_FAILURES + 1)
  })

  it('tries nothing again once the timeout has passed', async () => {
    const replaced = new Error('Cannot find context with specified id')
    const thrown = scripted([replaced])
    await expect(pollPage(request('non_empty', 0), thrown.options)).rejects.toThrow(replaced)
    expect(thrown.checks()).toBe(1)
    const moved = scripted([{ kind: 'moved' }])
    expect(await pollPage(request('non_empty', 0), moved.options)).toEqual({ kind: 'stopped', reason: 'moved', waitedMs: 10 })
  })

  it('starts no check after the call is cancelled, ending a pause between checks at once', async () => {
    const controller = new AbortController()
    let checks = 0
    const waiting = pollPage({ until: 'non_empty', timeoutMs: 60_000, intervalMs: 30_000 }, {
      signal: controller.signal,
      check: async () => {
        checks += 1
        return { url: URL, outcome: value('', true) }
      },
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    const started = Date.now()
    controller.abort()
    await expect(waiting).rejects.toThrow(/abort/iu)
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(checks).toBe(1)
    const cancelled = scripted([value('ready')])
    await expect(pollPage(request(), { ...cancelled.options, signal: AbortSignal.abort() })).rejects.toThrow(/abort/iu)
    expect(cancelled.checks()).toBe(0)
  })
})

describe('the pieces of a page check', () => {
  it('reads a selector as the trimmed text of the elements that show any', () => {
    expect(selectorCheckScript('li[data-id="7"]')).toBe(
      '[...document.querySelectorAll("li[data-id=\\"7\\"]")].map(e=>(e.innerText??e.textContent??\'\').trim()).filter(t=>t!==\'\')',
    )
  })

  it('counts only a lost script context or a replaced page as transient', () => {
    expect(isTransientCheckError(new Error('Execution context was destroyed.'))).toBe(true)
    expect(isTransientCheckError(new Error('Protocol error (Runtime.evaluate): Cannot find context with specified id'))).toBe(true)
    expect(isTransientCheckError(new Error('Inspected target navigated or closed'))).toBe(true)
    expect(isTransientCheckError(new Error('Target closed'))).toBe(false)
    expect(isTransientCheckError('Execution context was destroyed')).toBe(false)
  })
})
