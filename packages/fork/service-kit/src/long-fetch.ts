/** One HTTP request that may wait longer for its answer than Node's `fetch` allows. */

import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

/** What a long request sends: the part of `RequestInit` this module supports. */
export interface LongFetchInit {
  readonly method: 'GET' | 'POST'
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string
  /** The only deadline there is; the request waits until it aborts. */
  readonly signal: AbortSignal
}

/** The plain global fetch, captured before a test can replace it. */
const plainFetch = globalThis.fetch

/**
 * Send one request to a service of the owner's that may take many minutes to answer, such as bili-svc, whose
 * actions wait for a shared sender slot.
 *
 * Node's `fetch` gives up 300 s after sending when no response headers came (undici `headersTimeout`), whatever the
 * caller's signal allows: 47 Bilibili actions in ten days were recorded as "outcome unknown" that way although
 * bili-svc carried them out. Its limit can only be changed through a dispatcher, and the installed undici's dispatcher is refused by
 * the `fetch` of Node 24. `node:http` has no such limit. The connection is new and direct, so neither a kept-alive
 * socket the server just closed nor a proxy can fail an action that was never sent; redirects are not followed, and
 * nothing is sent twice.
 * @param url - an `http:` or `https:` URL.
 * @param init - method, headers, body, and the signal that ends the wait.
 * @returns the whole answer.
 * @throws the connection's error, or an `AbortError` once `init.signal` aborted.
 */
export async function longFetch(url: string, init: LongFetchInit): Promise<Response> {
  // Tests replace the global fetch to stand in for the service; production never takes this branch.
  if (process.env['NODE_ENV'] === 'test' && globalThis.fetch !== plainFetch) return await globalThis.fetch(url, init)
  const target = new URL(url)
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest
  return await new Promise<Response>((resolve, reject) => {
    const request = send(target, { method: init.method, headers: init.headers, signal: init.signal, agent: false }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      response.on('error', reject)
      response.on('end', () => {
        const type = response.headers['content-type']
        resolve(new Response(chunks.length === 0 ? null : Buffer.concat(chunks), {
          /* v8 ignore next -- a parsed response always has a status. */
          status: response.statusCode ?? 502,
          ...type === undefined ? {} : { headers: { 'content-type': type } },
        }))
      })
    })
    request.on('error', reject)
    request.end(init.body)
  })
}
