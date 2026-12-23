import { describe, expect, it } from 'vitest'
import { runCleanups } from '../src/index.ts'

/** Run cleanups and return what they threw. */
async function failureOf(run: Promise<void>): Promise<unknown> {
  return run.then(() => undefined, (error: unknown) => error)
}

describe('runCleanups', () => {
  it('runs every cleanup in order and leaves a scenario failure to the caller', async () => {
    const ran: string[] = []
    await runCleanups([async () => { await Promise.resolve(); ran.push('first') }, () => { ran.push('second') }],
      { error: new Error('scenario') })
    expect(ran).toEqual(['first', 'second'])
  })

  it('runs the remaining cleanups after failures and reports each one', async () => {
    const rejected = new Error('close rejected')
    const thrown = new Error('close threw')
    const ran: string[] = []
    const failure = await failureOf(runCleanups([
      () => Promise.reject(rejected), () => { throw thrown }, () => { ran.push('last') },
    ]))
    expect(ran).toEqual(['last'])
    expect(failure).toBeInstanceOf(AggregateError)
    expect(failure).toMatchObject({ message: 'snapshot cleanup failed', errors: [rejected, thrown] })
  })

  it('keeps the scenario failure first when a cleanup also fails', async () => {
    const scenario = new Error('scenario broke')
    const closing = new Error('close rejected')
    const failure = await failureOf(runCleanups([() => Promise.reject(closing)], { error: scenario }))
    expect(failure).toBeInstanceOf(AggregateError)
    expect(failure).toMatchObject({
      message: 'snapshot scenario and cleanup failed: Error: scenario broke', errors: [scenario, closing], cause: scenario,
    })
  })
})
