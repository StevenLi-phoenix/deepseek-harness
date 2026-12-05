/**
 * The audits routes through the deployment's own Web server: the page and the
 * player for any admitted peer, the audits themselves, their deletion, and the
 * automatic GIFs for the owner alone.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import HttpServer, { type WebAuthRequest } from '@deepseek-ai/dsh-host-webserver'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type { AuditPayload, AuditSummary } from '../src/audit.ts'
import { mountAuditRoutes } from '../src/audit-routes.ts'
import { AUDITS_PATH } from '../src/paths.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    readonly testGuest: { readonly kind: 'test-guest' }
  }
}

const SUMMARY: AuditSummary = { id: 'a1', owner: 'browser', startedAt: 1, lastActivityAt: 2, actions: 1, segments: 1, journey: ['shop.example.com'] }
const PAYLOAD: AuditPayload = {
  session: { id: 'a1', owner: 'browser', run: 'r', startedAt: 1, lastActivityAt: 2, actions: [] },
  segments: [],
  streams: {},
}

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

const GIF = { id: 'browser-abc', owner: 'browser', startedAt: 1, endedAt: 2, frames: 2, bytes: 6, end: 'turn' as const }

async function boot(options: { readonly gifs?: boolean } = { gifs: true }) {
  const ctx = new Context()
  ctx.plugin(HttpServer, HttpServer.Config({ host: '127.0.0.1', port: 0 }))
  const owner = peerOf(ctx, 'audit-owner', { kind: 'owner' })
  const guest = peerOf(ctx, 'audit-guest', { kind: 'test-guest' })
  ctx.on('webserver/authorize', (request) => {
    const admitted = headerOf(request.headers, 'x-test-peer')
    if (admitted === 'owner') return { kind: 'allow', peer: owner }
    if (admitted === 'guest') return { kind: 'allow', peer: guest }
    return { kind: 'deny', status: 401 }
  })
  await new Promise<void>((resolve) => { ctx.inject(['webServer'], () => { resolve() }) })
  const removed: string[] = []
  const reads: string[] = []
  const remove = mountAuditRoutes(ctx.webServer, {
    audit: {
      list: async () => [SUMMARY],
      read: async id => id === 'a1' ? PAYLOAD : undefined,
      remove: async (id) => { removed.push(id); return id === 'a1' },
    },
    playerFile: async (name) => { reads.push(name); return `/* ${name} */` },
    ...options.gifs === true ? {
      gifs: { list: async () => [GIF], read: async (id: string) => id === GIF.id ? Buffer.from('GIF89a') : undefined },
    } : {},
  })
  const port = ctx.webServer.port
  if (port === undefined) throw new Error('the test Web server did not bind a port')
  closers.push(async () => {
    remove()
    await ctx.fiber.dispose()
  })
  const base = `http://127.0.0.1:${String(port)}${AUDITS_PATH}`
  const as = (peer: string) => ({ headers: { 'x-test-peer': peer } })
  return { base, as, removed, reads }
}

describe('the audits routes', () => {
  it('serves the page and the player to an admitted peer, reading each player file once', async () => {
    const { base, as, reads } = await boot()
    const page = await fetch(base, as('guest'))
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('审计回放')
    const script = await fetch(`${base}/player.js`, as('guest'))
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(await script.text()).toBe('/* rrweb-player.umd.min.cjs */')
    await fetch(`${base}/player.js`, as('guest'))
    expect(await (await fetch(`${base}/player.css`, as('guest'))).text()).toBe('/* style.min.css */')
    expect(reads).toEqual(['rrweb-player.umd.min.cjs', 'style.min.css'])
  })

  it('lists and reads audits for the owner alone', async () => {
    const { base, as } = await boot()
    expect(await (await fetch(`${base}/list`, as('owner'))).json()).toEqual([SUMMARY])
    expect(await (await fetch(`${base}/session?id=a1`, as('owner'))).json()).toEqual(PAYLOAD)
    expect((await fetch(`${base}/session?id=zz`, as('owner'))).status).toBe(404)
    expect((await fetch(`${base}/session`, as('owner'))).status).toBe(404)
    for (const path of ['list', 'session?id=a1']) {
      const refused = await fetch(`${base}/${path}`, as('guest'))
      expect(refused.status).toBe(403)
      expect(await refused.json()).toEqual({ error: 'only the owner reads browser audits' })
    }
    expect((await fetch(`${base}/list`)).status).toBe(401)
  })

  it('lists the automatic GIFs and serves each for the owner alone, and lists none when they are off', async () => {
    const { base, as } = await boot()
    expect(await (await fetch(`${base}/gifs`, as('owner'))).json()).toEqual([GIF])
    const gif = await fetch(`${base}/gif?id=${GIF.id}`, as('owner'))
    expect(gif.headers.get('content-type')).toBe('image/gif')
    expect(gif.headers.get('content-disposition')).toBe(`inline; filename="${GIF.id}.gif"`)
    expect(await gif.text()).toBe('GIF89a')
    expect((await fetch(`${base}/gif?id=zz`, as('owner'))).status).toBe(404)
    expect((await fetch(`${base}/gif`, as('owner'))).status).toBe(404)
    for (const path of ['gifs', `gif?id=${GIF.id}`]) expect((await fetch(`${base}/${path}`, as('guest'))).status).toBe(403)
    const off = await boot({})
    expect(await (await fetch(`${off.base}/gifs`, off.as('owner'))).json()).toEqual([])
    expect((await fetch(`${off.base}/gif?id=${GIF.id}`, off.as('owner'))).status).toBe(404)
  })

  it('deletes an audit for the owner with POST alone', async () => {
    const { base, as, removed } = await boot()
    const deleted = await fetch(`${base}/delete?id=a1`, { method: 'POST', ...as('owner') })
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toEqual({ deleted: 'a1' })
    expect((await fetch(`${base}/delete?id=zz`, { method: 'POST', ...as('owner') })).status).toBe(404)
    expect((await fetch(`${base}/delete`, { method: 'POST', ...as('owner') })).status).toBe(404)
    expect((await fetch(`${base}/delete?id=a1`, as('owner'))).status).toBe(405)
    const refused = await fetch(`${base}/delete?id=a1`, { method: 'POST', ...as('guest') })
    expect(refused.status).toBe(403)
    expect(removed).toEqual(['a1', 'zz', ''])
  })
})
