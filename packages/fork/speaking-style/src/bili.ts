/**
 * bili-svc's read API over HTTP (`GET /v1/status`, `/v1/comments`, `/v1/comments/{rpid}/thread`), with a token that
 * has the `read` scope. Only reads: this file names no write or reply endpoint. Answers are third-party text and
 * are validated field by field; a comment missing a field is dropped.
 */

import type { BiliComment, BiliReader } from './collect.ts'

/** How the reader reaches bili-svc. */
export interface BiliHttp {
  readonly baseUrl: string
  readonly token: string
  readonly timeoutMs: number
  readonly fetch: typeof fetch
}

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? value as Record<string, unknown> : {})
const int = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) ? value : undefined)

/** Bilibili's captcha request on comments: risk control, not a word about one comment. */
const COMMENT_CAPTCHA = 12015

/**
 * Whether a refused thread read is about that thread alone. The comment service's own codes (12000-12999, such as
 * 12006 没有该评论 for a deleted comment, or closed comments) and -404 are, and so is a comment bili-svc no longer
 * stores: a deleted comment used to end every daily run. A sign-in, risk-control or rate-limit code, and bili-svc's
 * own failures, are about every request and must stop the run; skipping those would hide a dead session.
 * @param status - HTTP status.
 * @param body - bili-svc's error body.
 * @returns the reason in a few words, or undefined when the failure is not about this thread.
 */
function goneReason(status: number, body: Record<string, unknown>): string | undefined {
  if (status === 404 && body['error'] === 'unknown_comment') return 'bili-svc no longer stores the comment'
  if (status !== 502 || body['error'] !== 'bilibili_error') return undefined
  const code = int(body['code'])
  if (code === undefined || code === COMMENT_CAPTCHA || (code !== -404 && (code < 12_000 || code > 12_999))) return undefined
  return `code ${String(code)}${typeof body['message'] === 'string' ? ` ${body['message'].slice(0, 80)}` : ''}`
}

/**
 * One comment from an answer: bili-svc wraps the text under `untrusted`.
 * @param value - one element of `comments`, `replies`, or `root`.
 * @returns the comment, or undefined when a field is missing.
 */
export function parseComment(value: unknown): BiliComment | undefined {
  const fields = record(value)
  const rpid = int(fields['rpid'])
  const mid = int(fields['mid'])
  const ctime = int(fields['ctime'])
  const text = record(fields['untrusted'])['text']
  if (rpid === undefined || mid === undefined || ctime === undefined || typeof text !== 'string') return undefined
  const gate = fields['gate']
  return {
    rpid, mid, ctime, text,
    root: int(fields['root']) ?? 0,
    parent: int(fields['parent']) ?? 0,
    ...typeof gate === 'boolean' ? { gate } : {},
  }
}

/**
 * The reader.
 * @param http - address, token, deadline, and fetch.
 * @returns the reader.
 */
export function createBiliReader(http: BiliHttp): BiliReader {
  const ask = async (path: string, signal?: AbortSignal): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> => {
    const timeout = AbortSignal.timeout(http.timeoutMs)
    const response = await http.fetch(`${http.baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${http.token}` },
      signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
    })
    const { ok, status } = response
    return { ok, status, body: record(ok ? await response.json() : await response.json().catch(() => undefined)) }
  }
  const failed = (path: string, status: number, body: Record<string, unknown>): Error => {
    const code = int(body['code'])
    const coded = code === undefined ? '' : `, code ${String(code)}`
    const said = typeof body['error'] === 'string' ? ` (${body['error'].slice(0, 60)}${coded})` : ''
    return /* plain-error: the collector reports the message of any failure alike */ new Error(`bili-svc answered HTTP ${String(status)} for ${path}${said}`)
  }
  const get = async (path: string, query: string, signal?: AbortSignal): Promise<Record<string, unknown>> => {
    const { ok, status, body } = await ask(`${path}${query}`, signal)
    if (!ok) throw failed(path, status, body)
    return body
  }
  const comments = (value: unknown): BiliComment[] => (Array.isArray(value) ? value.flatMap(item => parseComment(item) ?? []) : [])
  return {
    async accounts(signal) {
      const body = await get('/v1/status', '', signal)
      const list = Array.isArray(body['accounts']) ? body['accounts'] : []
      return list.flatMap((item: unknown) => {
        const fields = record(item)
        return typeof fields['id'] === 'string' ? [{ id: fields['id'], mid: int(fields['mid']) ?? null }] : []
      })
    },
    async comments(limit, signal) {
      return comments((await get('/v1/comments', `?unreplied=0&limit=${String(limit)}`, signal))['comments'])
    },
    async thread(rpid, signal) {
      const path = `/v1/comments/${String(rpid)}/thread`
      const { ok, status, body } = await ask(path, signal)
      if (!ok) {
        const gone = goneReason(status, body)
        if (gone === undefined) throw failed(path, status, body)
        return { gone }
      }
      return { root: parseComment(body['root']) ?? null, replies: comments(body['replies']) }
    },
  }
}
