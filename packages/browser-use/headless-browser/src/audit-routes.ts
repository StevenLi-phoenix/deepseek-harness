/**
 * The Host routes of the audits view: the page, the audit list, one audit with
 * its recorded events, deleting an audit, the automatic GIFs and each GIF's
 * file, and the rrweb player the page replays with. An audit or a GIF holds
 * what the pages showed, so everything but the page itself and the player
 * answers the owner principal alone.
 *
 * @module @deepseek-ai/dsh-headless-browser/audit-routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { WebServer } from '@deepseek-ai/dsh-host-webserver'
import type { AuditLog } from './audit.ts'
import type { SessionGifs } from './session-gifs.ts'
import { AUDIT_PAGE_HTML } from './audit-page.ts'
import { AUDITS_PATH } from './paths.ts'

const NO_STORE = { 'cache-control': 'no-store' } as const

/** What the routes serve. */
export interface AuditRoutesDeps {
  readonly audit: Pick<AuditLog, 'list' | 'read' | 'remove'>
  /** The automatic GIFs, when they are on; without them the GIF list is empty. */
  readonly gifs?: Pick<SessionGifs, 'list' | 'read'>
  /** Reads one file of the rrweb player package; the installed package by default. */
  readonly playerFile?: (name: string) => Promise<string>
}

/**
 * Read one file of the installed rrweb player package.
 * @param name - the file's name in its `dist` directory.
 * @returns the file's text.
 */
async function installedPlayerFile(name: string): Promise<string> {
  const require = createRequire(import.meta.url)
  return await readFile(join(dirname(require.resolve('rrweb-player')), name), 'utf8')
}

/** The answer a signed-in non-owner gets. */
function ownerOnly(): Response {
  return Response.json({ error: 'only the owner reads browser audits' }, { status: 403, headers: NO_STORE })
}

/**
 * Register the audits routes.
 * @param server - the deployment's Web server, which applies its own admission.
 * @param deps - the audit log and the player files.
 * @returns the disposer that removes every route.
 */
export function mountAuditRoutes(server: WebServer, deps: AuditRoutesDeps): () => void {
  const playerFile = deps.playerFile ?? installedPlayerFile
  const assets = new Map<string, Promise<string>>()
  const asset = (name: string, type: string) => async (): Promise<Response> => {
    let text = assets.get(name)
    if (text === undefined) {
      text = playerFile(name)
      assets.set(name, text)
    }
    return new Response(await text, { headers: { 'content-type': type, 'cache-control': 'max-age=3600' } })
  }
  const removers = [
    server.register({
      kind: 'exact',
      path: AUDITS_PATH,
      resource: () => Promise.resolve(new Response(AUDIT_PAGE_HTML, { headers: { ...NO_STORE, 'content-type': 'text/html; charset=utf-8' } })),
    }),
    server.register({ kind: 'exact', path: `${AUDITS_PATH}/player.js`, resource: asset('rrweb-player.umd.min.cjs', 'text/javascript; charset=utf-8') }),
    server.register({ kind: 'exact', path: `${AUDITS_PATH}/player.css`, resource: asset('style.min.css', 'text/css; charset=utf-8') }),
    server.register({
      kind: 'exact',
      path: `${AUDITS_PATH}/list`,
      auth: 'required',
      resource: async (_request, peer) => {
        if (peer?.principal.kind !== 'owner') return ownerOnly()
        return Response.json(await deps.audit.list(), { headers: NO_STORE })
      },
    }),
    server.register({
      kind: 'exact',
      path: `${AUDITS_PATH}/session`,
      auth: 'required',
      resource: async (request, peer) => {
        if (peer?.principal.kind !== 'owner') return ownerOnly()
        const payload = await deps.audit.read(new URL(request.url).searchParams.get('id') ?? '')
        if (payload === undefined) return Response.json({ error: 'no audit has that id' }, { status: 404, headers: NO_STORE })
        return Response.json(payload, { headers: NO_STORE })
      },
    }),
    server.register({
      kind: 'exact',
      path: `${AUDITS_PATH}/gifs`,
      auth: 'required',
      resource: async (_request, peer) => {
        if (peer?.principal.kind !== 'owner') return ownerOnly()
        return Response.json(await deps.gifs?.list() ?? [], { headers: NO_STORE })
      },
    }),
    server.register({
      kind: 'exact',
      path: `${AUDITS_PATH}/gif`,
      auth: 'required',
      resource: async (request, peer) => {
        if (peer?.principal.kind !== 'owner') return ownerOnly()
        const id = new URL(request.url).searchParams.get('id') ?? ''
        const gif = await deps.gifs?.read(id)
        if (gif === undefined) return Response.json({ error: 'no GIF has that id' }, { status: 404, headers: NO_STORE })
        return new Response(Uint8Array.from(gif), {
          headers: { ...NO_STORE, 'content-type': 'image/gif', 'content-disposition': `inline; filename="${id}.gif"` },
        })
      },
    }),
    server.register({
      kind: 'exact',
      path: `${AUDITS_PATH}/delete`,
      auth: 'required',
      handler: async (request: IncomingMessage, response: ServerResponse, peer) => {
        const answer = (status: number, body: object): void => {
          response.writeHead(status, { ...NO_STORE, 'content-type': 'application/json' })
          response.end(JSON.stringify(body))
        }
        if (peer?.principal.kind !== 'owner') {
          answer(403, { error: 'only the owner deletes browser audits' })
          return
        }
        if (request.method !== 'POST') {
          answer(405, { error: 'delete an audit with POST' })
          return
        }
        const id = new URL(String(request.url), 'http://audit.invalid').searchParams.get('id') ?? ''
        const removed = await deps.audit.remove(id)
        answer(removed ? 200 : 404, removed ? { deleted: id } : { error: 'no audit has that id' })
      },
    }),
  ]
  return () => { for (const remove of removers) remove() }
}
