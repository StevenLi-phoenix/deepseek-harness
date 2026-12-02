/**
 * The teach recording routes through the deployment's own Web server: the
 * owner alone starts, stops, reads, and feeds a recording; start and stop take
 * POST; an audio segment needs its index and start and fits in 25 MB.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import HttpServer, { type WebAuthRequest } from '@deepseek-ai/dsh-host-webserver'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { TEACH_PATH } from '../src/paths.ts'
import { mountTeachRoutes, type TeachRoutesDeps } from '../src/teach-routes.ts'
import type { RecordingSummary } from '../src/teach.ts'
import { MAX_AUDIO_BYTES } from '../src/transcribe.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    readonly testGuest: { readonly kind: 'test-guest' }
  }
}

const SAVED: RecordingSummary = { id: 'rec_1', startedAt: 1, endedAt: 2, url0: '', acts: 3, utterances: 0, transcriptStatus: 'ok', path: '/tmp/rec_1/trace.json' }

const closers: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(closers.splice(0).map(close => close())) })

function headerOf(headers: WebAuthRequest['headers'], name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  const value = headers[name]
  return typeof value === 'string' ? value : value?.[0]
}

function peerOf(ctx: Context, id: string, principal: PeerScope['principal']): PeerScope {
  const abort = new AbortController()
  return { id: id as PeerScope['id'], ctx, principal, signal: abort.signal, interactions: 'none', async dispose() { abort.abort() } }
}

async function boot() {
  const ctx = new Context()
  ctx.plugin(HttpServer, HttpServer.Config({ host: '127.0.0.1', port: 0 }))
  const owner = peerOf(ctx, 'teach-owner', { kind: 'owner' })
  const guest = peerOf(ctx, 'teach-guest', { kind: 'test-guest' })
  ctx.on('webserver/authorize', (request) => {
    const admitted = headerOf(request.headers, 'x-test-peer')
    if (admitted === 'owner') return { kind: 'allow', peer: owner }
    if (admitted === 'guest') return { kind: 'allow', peer: guest }
    return { kind: 'deny', status: 401 }
  })
  await new Promise<void>((resolve) => { ctx.inject(['webServer'], () => { resolve() }) })
  let live: { id: string; startedAt: number; acts: number } | undefined
  const audio: [number, number, number][] = []
  const recorder: TeachRoutesDeps['recorder'] = {
    get recording() { return live },
    start: async () => {
      if (live !== undefined) return 'recording rec_1 is still running; stop it first'
      live = { id: 'rec_1', startedAt: 1, acts: 0 }
      return { id: 'rec_1', startedAt: 1 }
    },
    stop: async () => {
      if (live === undefined) return 'no recording is running'
      live = undefined
      return SAVED
    },
    audio: async (index, startedAt, bytes) => {
      if (live === undefined) return 'no recording is running'
      audio.push([index, startedAt, bytes.length])
      return undefined
    },
  }
  const remove = mountTeachRoutes(ctx.webServer, { recorder })
  const port = ctx.webServer.port
  if (port === undefined) throw new Error('the test Web server did not bind a port')
  closers.push(async () => {
    remove()
    await ctx.fiber.dispose()
  })
  const base = `http://127.0.0.1:${String(port)}${TEACH_PATH}`
  const as = (peer: string, init: RequestInit = {}): RequestInit => ({ ...init, headers: { 'x-test-peer': peer } })
  return { base, as, audio }
}

describe('the teach recording routes', () => {
  it('starts, reports, feeds, and stops a recording for the owner', async () => {
    const { base, as, audio } = await boot()
    expect(await (await fetch(`${base}/status`, as('owner'))).json()).toEqual({ recording: null })
    const started = await fetch(`${base}/start`, as('owner', { method: 'POST' }))
    expect(await started.json()).toEqual({ id: 'rec_1', startedAt: 1 })
    expect((await fetch(`${base}/start`, as('owner', { method: 'POST' }))).status).toBe(409)
    expect(await (await fetch(`${base}/status`, as('owner'))).json()).toEqual({ recording: { id: 'rec_1', startedAt: 1, acts: 0 } })
    const saved = await fetch(`${base}/audio?index=0&t=1700000000000`, as('owner', { method: 'POST', body: new Uint8Array([1, 2, 3]) }))
    expect(await saved.json()).toEqual({ saved: 0, bytes: 3 })
    expect(audio).toEqual([[0, 1_700_000_000_000, 3]])
    expect(await (await fetch(`${base}/stop`, as('owner', { method: 'POST' }))).json()).toEqual(SAVED)
    const again = await fetch(`${base}/stop`, as('owner', { method: 'POST' }))
    expect(again.status).toBe(409)
    expect(await again.json()).toEqual({ error: 'no recording is running' })
    expect((await fetch(`${base}/audio?index=1&t=1`, as('owner', { method: 'POST', body: 'x' }))).status).toBe(409)
  })

  it('refuses a peer that is not the owner, a GET where POST is due, a malformed segment, and an oversized one', async () => {
    const { base, as } = await boot()
    const refused = await fetch(`${base}/start`, as('guest', { method: 'POST' }))
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'only the owner records a teach session' })
    expect((await fetch(`${base}/status`)).status).toBe(401)
    const wrong = await fetch(`${base}/stop`, as('owner'))
    expect(wrong.status).toBe(405)
    expect(await wrong.json()).toEqual({ error: 'stop takes POST' })
    for (const query of ['index=x&t=1', 'index=-1&t=1', 'index=1000&t=1', 'index=1&t=soon', 'index=1', 't=1']) {
      expect((await fetch(`${base}/audio?${query}`, as('owner', { method: 'POST', body: 'x' }))).status).toBe(400)
    }
    const big = await fetch(`${base}/audio?index=0&t=1`, as('owner', { method: 'POST', body: new Uint8Array(MAX_AUDIO_BYTES + 1) }))
    expect(big.status).toBe(413)
  })
})
