/**
 * `POST <path>`: the owner's own services push events into the fork event bus.
 * Each source has its own bearer token in the credential store; the matching
 * token, never the body, decides the source, and kinds must stay inside it, so
 * a leaked token cannot impersonate GitHub or another service.
 *
 * @module @deepseek-ai/dsh-event-ingest
 */

import { timingSafeEqual, createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { BusEventInput, IngestSink } from '@deepseek-ai/dsh-event-bus'
import z from '@deepseek-ai/schemastery'
import { eventFrom, InvalidEvent } from './event.ts'

export { InvalidEvent } from './event.ts'

/** Plugin name. */
export const name = 'event-ingest'

/** Host services the route needs. */
export const inject = ['webServer', 'credentials', 'eventBus']

/** One service allowed to push. */
export interface IngestSource {
  /** Source id on the bus, e.g. `kaorou`; event kinds must start with `<id>.`. */
  id: string
  /** Credential reference of this source's bearer token. */
  tokenEnv: string
  /**
   * Name of a Host service (an {@link IngestSink}) that takes this source's events instead of the
   * bus, e.g. `presence`. Such events are never published, so no subscription can match them.
   */
  sink?: string
}

/** Route, sources, and body ceiling. */
export interface Config {
  /** Route path; must start with `/hooks/` and not end with `/`. */
  path: string
  /** More paths that answer exactly like {@link Config.path}, e.g. an older path callers still post to; same rules as `path`. */
  aliases: string[]
  /** Services allowed to push, each with its own bearer token; with none configured every request gets 503. */
  sources: IngestSource[]
  /** Largest accepted request body, in bytes. */
  maxBodyBytes: number
}

/** Schemastery validation for {@link Config}: every field may be left out of the input. */
export const Config: z<Partial<Config>, Config> = z.object({
  path: z.string().default('/hooks/events'),
  aliases: z.array(z.string()).default([]),
  sources: z.array(z.object({
    id: z.string().required(),
    tokenEnv: z.string().role('credential-ref').required(),
    sink: z.string(),
  })).default([]),
  maxBodyBytes: z.natural().min(1024).default(65_536),
})

const SOURCE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/u
const SINK_NAME = /^[a-z][A-Za-z0-9]{0,40}$/u
const RESERVED = new Set(['github', 'schedule'])

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

function reply(response: ServerResponse, status: number, body: Record<string, unknown>): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(body))
}

async function readBody(request: IncomingMessage, maxBytes: number): Promise<string> {
  const declared = Number(request.headers['content-length'])
  if (Number.isFinite(declared) && declared > maxBytes) {
    request.resume()
    throw new HttpError(413, 'body too large')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const raw of request) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as string)
    size += chunk.byteLength
    if (size > maxBytes) {
      request.resume()
      throw new HttpError(413, 'body too large')
    }
    chunks.push(chunk)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))
  } catch {
    throw new HttpError(400, 'body is not UTF-8')
  }
}

/**
 * What of a caller's own headers is repeated: an address, and the program name that starts the user agent. Whoever reaches
 * the port writes these without a token, and the notice puts them in front of a model, so free text in them is dropped.
 */
const CALLER_PARTS = [['x-forwarded-for', /^[0-9a-f.:]{2,45}/iu], ['user-agent', /^[\w.-]{1,30}(?:\/[\w.-]{1,20})?/u]] as const

/** Who sent a request, as far as it says so itself: the proxy's forwarded address and the user agent's program. */
function callerOf(request: IncomingMessage): string {
  const parts = CALLER_PARTS.flatMap(([header, shape]) => shape.exec(String(request.headers[header] ?? ''))?.[0] ?? [])
  return parts.length === 0 ? 'an unnamed caller' : parts.join(' ')
}

/** Refusal lines logged a minute for each source, and for all callers without a known token together. */
const REFUSALS_LOGGED_A_MINUTE = 10
/** Longest reason in a refusal line or notice; a body's own field names are part of one. */
const MAX_REASON_CHARS = 200

/** Compare digests so neither length nor content leaks through timing. */
function sameToken(given: string, expected: string): boolean {
  const digest = (value: string): Buffer => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(given), digest(expected))
}

/**
 * Register the ingest route.
 * @param ctx - Host context with the web server, credentials, and the event bus.
 * @param config - route, sources, and body ceiling.
 */
export function apply(ctx: Context, config: Config): void {
  const { sources, maxBodyBytes } = config
  const paths = [config.path, ...config.aliases]
  for (const [index, entry] of paths.entries()) {
    if (!entry.startsWith('/hooks/') || entry.endsWith('/')) throw new Error(`event-ingest: path must be under /hooks/, got ${entry}`)
    if (paths.indexOf(entry) !== index) throw new Error(`event-ingest: path ${entry} is listed twice`)
  }
  const ids = new Set<string>()
  for (const source of sources) {
    if (source.sink !== undefined && !SINK_NAME.test(source.sink)) throw new Error(`event-ingest: sink ${JSON.stringify(source.sink)} of source ${source.id} must be a service name`)
    if (!SOURCE_ID.test(source.id) || RESERVED.has(source.id) || ids.has(source.id)) {
      throw new Error(`event-ingest: source id ${JSON.stringify(source.id)} must be unique lowercase letters, digits, or hyphens, and not ${[...RESERVED].join(' or ')}`)
    }
    ids.add(source.id)
  }

  /** The source whose configured token equals the bearer token, checking every source. */
  const sourceFor = async (token: string): Promise<string | undefined> => {
    let match: string | undefined
    let configured = false
    for (const source of sources) {
      const credential = await ctx.credentials.resolve(credentialRef(source.tokenEnv))
      if (credential === undefined || credential.value === '') continue
      configured = true
      if (sameToken(token, credential.value)) match = source.id
    }
    if (!configured) throw new HttpError(503, 'no ingest token is configured')
    return match
  }

  /** Hand an event to the service that owns its source; the bus never sees it. */
  const applyToSink = async (sink: string, event: BusEventInput): Promise<string> => {
    const target = (ctx.get as (name: string) => unknown)(sink) as IngestSink | undefined
    if (target === undefined) throw new HttpError(503, `${sink} is not mounted`)
    try {
      return await target.ingest(event)
    } catch (error: unknown) {
      throw new HttpError(400, error instanceof Error ? error.message : 'event refused')
    }
  }

  /** The UTC day each refusal was last noticed on. */
  const noticed = new Map<string, string>()
  /**
   * Say on the bus that a sender's events are not arriving. A sender whose token went out of date only sees a 401 of its
   * own, and one whose event is refused drops it: a watchdog's alerts were lost that way from 2026-12-14 on, with nothing
   * but a log line here. One notice per UTC day for each source and status: remembered here, and by the bus's dedupe after
   * a restart, so a sender that retries every minute is one notice.
   */
  const noticeRefusal = async (source: string | undefined, status: number, message: string, caller: string): Promise<void> => {
    const now = new Date().toISOString()
    const day = now.slice(0, 10)
    const refusal = `event-ingest:${source ?? 'unknown-token'}:${String(status)}`
    if (noticed.get(refusal) === day) return
    noticed.set(refusal, day)
    try {
      const outcome = await ctx.eventBus.publish({
        source: 'host',
        kind: 'host.event-ingest.warn',
        key: `${refusal}:${day}`,
        subject: 'event-ingest',
        title: source === undefined
          ? 'a service pushes events with a token no source owns; none of them arrive'
          : `an event of ${source} was refused and did not arrive (HTTP ${String(status)}: ${message})`,
        text: `First refusal today at ${now}, from ${caller}. `
          + (source === undefined
            ? 'The token the sender holds is not the one in use here: a value in the credential store or the service environment outranks $DSH_HOME/.env, and .env is read only at start. '
            : '')
          + 'Later ones today (UTC) are only in the log ("refused push").',
      })
      ctx.logger.info('refusal notice: %s', outcome)
    } catch (error: unknown) {
      noticed.delete(refusal)
      ctx.logger.warn('refusal notice failed: %s', error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * Log a refusal, at most {@link REFUSALS_LOGGED_A_MINUTE} a minute per source: a request needs no token to be refused, so
   * without a limit anyone who reaches the port could fill the log. The next line logged says how many were left out.
   */
  const logged = new Map<string | undefined, { since: number; lines: number; dropped: number }>()
  const logRefusal = (source: string | undefined, status: number, message: string, caller: string): void => {
    const now = Date.now()
    let window = logged.get(source)
    if (window === undefined || now - window.since >= 60_000) {
      if (window !== undefined && window.dropped > 0) ctx.logger.warn('%d more refused push(es) of %s were not logged', window.dropped, source ?? 'no known source')
      window = { since: now, lines: 0, dropped: 0 }
      logged.set(source, window)
    }
    if (window.lines >= REFUSALS_LOGGED_A_MINUTE) {
      window.dropped += 1
      return
    }
    window.lines += 1
    ctx.logger.warn('refused push of %s from %s: %d %s', source ?? 'no known source', caller, status, message)
  }

  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    let source: string | undefined
    let tokenGiven = false
    try {
      if (request.method !== 'POST') {
        response.setHeader('allow', 'POST')
        throw new HttpError(405, 'method not allowed')
      }
      const authorization = request.headers.authorization ?? ''
      const token = /^Bearer (\S+)$/u.exec(authorization)?.[1]
      if (token === undefined) throw new HttpError(401, 'bearer token required')
      tokenGiven = true
      source = await sourceFor(token)
      if (source === undefined) throw new HttpError(401, 'unknown token')
      if (!/^application\/json\s*(?:;\s*charset=(?:utf-8|"utf-8"))?$/iu.test(request.headers['content-type'] ?? '')) {
        throw new HttpError(415, 'content type must be application/json')
      }
      const raw = await readBody(request, maxBodyBytes)
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new HttpError(400, 'body is not JSON')
      }
      let event
      try {
        event = eventFrom(source, parsed)
      } catch (error: unknown) {
        /* v8 ignore next 2 -- eventFrom throws only InvalidEvent. */
        if (error instanceof InvalidEvent) throw new HttpError(400, error.message)
        /* v8 ignore next -- eventFrom throws only InvalidEvent. */
        throw error
      }
      const sink = sources.find(entry => entry.id === source)?.sink
      const outcome = sink === undefined ? await ctx.eventBus.publish(event) : await applyToSink(sink, event)
      ctx.logger.info('%s %s (%s): %s', source, event.kind, event.key, outcome)
      reply(response, 202, { outcome })
    } catch (error: unknown) {
      if (error instanceof HttpError) {
        const caller = callerOf(request)
        const reason = error.message.replace(/[^\x20-\x7e]/gu, '?').slice(0, MAX_REASON_CHARS)
        logRefusal(source, error.status, reason, caller)
        reply(response, error.status, { error: error.message })
        // A 503 is retried by every sender, and a request without a token is no sender of ours.
        if (tokenGiven && error.status !== 503) await noticeRefusal(source, error.status, reason, caller)
        return
      }
      ctx.logger.warn('ingest failed: %s', error instanceof Error ? error.message : String(error))
      reply(response, 503, { error: 'ingest unavailable' })
    }
  }

  // `auth: 'anonymous'` is deliberate: the web server's default policy is `required`, which admits only a
  // browser session or an API credential, so every service push was refused with 401 before this handler ran
  // (all HTTP sources stopped 2026-11-13). The bearer token below is the admission test, per source and in
  // constant time; the Host/Origin fence still applies because a route's own policy is checked after it.
  for (const entry of paths) ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: entry, auth: 'anonymous', handler }), `event-ingest: ${entry}`)
  ctx.logger.info('serving %s for %d source(s)', paths.join(', '), sources.length)
}
