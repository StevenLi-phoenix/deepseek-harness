/**
 * A loopback stand-in for the live model endpoint of one keyless replay.
 *
 * Replay must never reach a provider, yet a runtime can choose a live route by itself: the SDK server mounts the
 * official DeepSeek adapter when no adapter owns the requested provider, which is what happens when `llm-replay` fails
 * to load or its patch is missing. Pointing the endpoint variables here keeps such a request on this machine, and the
 * non-retryable answer ends the turn at once with the reason.
 * @module
 */

import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

/** Text the runtime receives, and the scenario fails with, when a replay asks for a live model. */
export const LIVE_REQUEST_MESSAGE = 'snapshot replay sent a live model request: llm-replay did not serve this route'

/** One running guard. */
export interface LiveRequestGuard {
  /** Endpoint variables that route every DeepSeek request of the replayed runtime to the guard. */
  readonly env: Readonly<Record<string, string>>
  /**
   * Fail when the runtime sent any request to the guard.
   * @param scenario - scenario name for the error.
   * @param cause - the failure the live request led to, when the scenario already failed.
   * @throws when at least one request arrived.
   */
  assertUnused(scenario: string, cause?: unknown): void
  /** Stop listening and drop open connections. */
  close(): Promise<void>
}

/**
 * Start a guard on an ephemeral loopback port.
 * @returns the listening guard; the caller closes it.
 */
export async function startLiveRequestGuard(): Promise<LiveRequestGuard> {
  const requests: string[] = []
  const server = createServer((request, response) => {
    requests.push(`${String(request.method)} ${String(request.url)}`)
    request.resume()
    response.writeHead(400, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: LIVE_REQUEST_MESSAGE } }))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  return {
    env: { DEEPSEEK_BASE_URL: `${origin}/anthropic`, DEEPSEEK_SEARCH_BASE_URL: `${origin}/anthropic` },
    assertUnused(scenario, cause) {
      if (requests.length === 0) return
      throw new Error(`${scenario}: ${LIVE_REQUEST_MESSAGE} (${requests.join(', ')})`, { cause })
    },
    close: () => new Promise((resolve, reject) => {
      server.close((error) => { if (error === undefined) resolve(); else reject(error) })
      server.closeAllConnections()
    }),
  }
}
