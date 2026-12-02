/**
 * The Host routes the take-over page drives a teach recording through: start,
 * stop, its status, and the narration's audio segments. A recording captures
 * what the owner does in their signed-in browser and what they say, so every
 * route answers the owner principal alone.
 *
 * @module @deepseek-ai/dsh-headless-browser/teach-routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WebServer } from '@deepseek-ai/dsh-host-webserver'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { TEACH_PATH } from './paths.ts'
import type { TeachRecorder } from './teach.ts'
import { MAX_AUDIO_BYTES } from './transcribe.ts'

/** What the routes drive. */
export interface TeachRoutesDeps {
  readonly recorder: Pick<TeachRecorder, 'start' | 'stop' | 'audio' | 'recording'>
}

/**
 * Answer with JSON.
 * @param response - the response.
 * @param status - the HTTP status.
 * @param body - the JSON body.
 */
function answer(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

/**
 * Read a request body up to a size.
 * @param request - the request.
 * @param max - the most bytes taken.
 * @returns the body, or nothing when it was larger.
 */
async function bodyOf(request: IncomingMessage, max: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk as Uint8Array)
    size += bytes.length
    if (size > max) return undefined
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

/**
 * Register the teach recording routes.
 * @param server - the deployment's Web server, which applies its own admission.
 * @param deps - the recorder.
 * @returns the disposer that removes every route.
 */
export function mountTeachRoutes(server: WebServer, deps: TeachRoutesDeps): () => void {
  const { recorder } = deps
  type Run = (request: IncomingMessage, response: ServerResponse) => Promise<void> | void
  const route = (name: string, run: Run): () => void => server.register({
    kind: 'exact',
    path: `${TEACH_PATH}/${name}`,
    auth: 'required',
    handler: async (request: IncomingMessage, response: ServerResponse, peer?: PeerScope) => {
      if (peer?.principal.kind !== 'owner') {
        answer(response, 403, { error: 'only the owner records a teach session' })
        return
      }
      if (name !== 'status' && request.method !== 'POST') {
        answer(response, 405, { error: `${name} takes POST` })
        return
      }
      await run(request, response)
    },
  })
  const removers = [
    route('status', (_request, response) => { answer(response, 200, { recording: recorder.recording ?? null }) }),
    route('start', async (_request, response) => {
      const started = await recorder.start()
      if (typeof started === 'string') answer(response, 409, { error: started })
      else answer(response, 200, started)
    }),
    route('stop', async (_request, response) => {
      const stopped = await recorder.stop()
      if (typeof stopped === 'string') answer(response, 409, { error: stopped })
      else answer(response, 200, stopped)
    }),
    route('audio', async (request, response) => {
      const query = new URL(String(request.url), 'http://teach.invalid').searchParams
      // A missing parameter reads as no number, not as 0.
      const index = Number(query.get('index') ?? Number.NaN)
      const startedAt = Number(query.get('t') ?? Number.NaN)
      if (!Number.isInteger(index) || index < 0 || index > 999 || !Number.isFinite(startedAt)) {
        answer(response, 400, { error: 'audio takes index (0 to 999) and t (when the segment began, in epoch milliseconds)' })
        return
      }
      const audio = await bodyOf(request, MAX_AUDIO_BYTES)
      if (audio === undefined) {
        answer(response, 413, { error: 'an audio segment holds at most 25 MB' })
        return
      }
      const refused = await recorder.audio(index, startedAt, audio)
      if (refused === undefined) answer(response, 200, { saved: index, bytes: audio.length })
      else answer(response, 409, { error: refused })
    }),
  ]
  return () => { for (const remove of removers) remove() }
}
