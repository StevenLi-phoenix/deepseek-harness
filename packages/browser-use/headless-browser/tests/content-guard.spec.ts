/** Screened reads and checked writes over `ctx.contentGuard`: what is asked, what comes back, and the refusals. */
import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { guardDeps, guardScreen, guardWriteCheck } from '../src/content-guard.ts'

/** A context whose `contentGuard` is the given value, read on every call. */
function contextWith(holder: { guard: unknown }): Context {
  return { get: (name: string) => (name === 'contentGuard' ? holder.guard : undefined) } as never as Context
}

describe('guardScreen', () => {
  it('returns the screened text and the removed sentences, and fails when the guard refuses or is missing', async () => {
    const screen = vi.fn(async (text: string) => ({ ok: true, text: text.replace(' Planted.', ''), removedSentences: ['Planted.'] }))
    const holder: { guard: unknown } = { guard: { screen } }
    const read = guardScreen(contextWith(holder))
    expect(await read('Duties. Planted.', 'https://jobs.example/1')).toEqual({ text: 'Duties.', removed: ['Planted.'] })
    expect(screen).toHaveBeenCalledWith('Duties. Planted.', { origin: 'https://jobs.example/1' })
    holder.guard = { screen: async () => ({ ok: false, publicReason: 'The page text could not be screened, so it is held back; read it again.' }) }
    await expect(read('x', 'https://jobs.example/1')).rejects.toThrow('could not be screened, so it is held back; read it again.')
    holder.guard = undefined
    await expect(read('x', 'https://jobs.example/1')).rejects.toThrow('the content guard is not running')
  })
})

describe('guardWriteCheck', () => {
  it('asks with the page as origin, passes what the guard passes, and fails when it refuses or is missing', async () => {
    const checkWrite = vi.fn(async () => ({ ok: true }))
    const holder: { guard: unknown } = { guard: { checkWrite } }
    const check = guardWriteCheck(contextWith(holder))
    await check('Careful work.', 'https://jobs.example/apply')
    expect(checkWrite).toHaveBeenCalledWith('Careful work.', { purpose: 'browser_type', origin: 'https://jobs.example/apply' })
    holder.guard = { checkWrite: async () => ({ ok: false, publicReason: 'This text carries out a request a web page made of AI readers.' }) }
    await expect(check('x', 'https://jobs.example/apply')).rejects.toThrow('carries out a request')
    holder.guard = undefined
    await expect(check('x', 'https://jobs.example/apply')).rejects.toThrow('could not be checked, so it was not typed')
  })
})

describe('guardDeps', () => {
  it('adds the screen and the write check only for the switches that are on', () => {
    const ctx = contextWith({ guard: undefined })
    expect(guardDeps(ctx, {})).toEqual({})
    expect(guardDeps(ctx, { screenReads: false, screenWrites: false })).toEqual({})
    expect(Object.keys(guardDeps(ctx, { screenReads: true }))).toEqual(['screen'])
    expect(Object.keys(guardDeps(ctx, { screenWrites: true }))).toEqual(['checkWrite'])
    expect(Object.keys(guardDeps(ctx, { screenReads: true, screenWrites: true }))).toEqual(['screen', 'checkWrite'])
  })
})
