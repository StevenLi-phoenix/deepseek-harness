import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { interpolate, type JsExpr } from '@deepseek-ai/cordis-plugin-loader'
import { parse } from 'yaml'
import { forkPatchFiles } from '../../../../scripts/fork-bundle-layers.ts'

/** One loader patch row, as far as these addresses need. */
interface Row {
  id: string
  config?: Record<string, unknown>
  insert?: Row[]
}

const ROOT = join(import.meta.dirname, '../../../..')
// The Include plugin's node for a `!!js` scalar, which the Loader's `interpolate` evaluates.
const JS_TAG = { tag: 'tag:yaml.org,2002:js', resolve: (js: string): JsExpr => ({ __jsExpr: js }) }
const inserted = forkPatchFiles()
  .flatMap(file => parse(readFileSync(join(ROOT, file), 'utf8'), { logLevel: 'error', customTags: [JS_TAG] }) as Row[])
  .flatMap(row => row.insert ?? [])
const config = (id: string): Record<string, unknown> => inserted.find(row => row.id === id)!.config!

/**
 * Evaluate a configured value with the Loader's `interpolate`, in a scope whose `process.env` is `env`.
 * @param expression - the parsed `!!js` value.
 * @param env - the service environment.
 * @returns the configured value.
 */
function evaluate(expression: unknown, env: Record<string, string>): unknown {
  expect(expression).toHaveProperty('__jsExpr')
  const value: unknown = interpolate({ process: { env } }, expression)
  return value
}

const KAOROU_TEXT = 'kaorou, the owner\'s YouTube-to-Bilibili pipeline on this Mac, reported the events below. Its API is'
  + ' http://127.0.0.1:8096 without auth: GET /jobs, /jobs/<id>/detail, /jobs/<id>/logs, /logs?source=daemon&limit=200,'
  + ' and /system. Find the cause with GET requests only; never retry, cancel, or change anything. Answer in Chinese in'
  + ' at most three sentences: what failed, the likely cause, and what the owner should do. Answer NO_REPLY when it has'
  + ' already recovered.'

describe('addresses of the services on the mini, named by the service environment', () => {
  it('keeps the kaorou subscription\'s text unchanged on the mini and names KAOROU_API_URL elsewhere', () => {
    const subscriptions = config('event-bus')['subscriptions'] as Array<{ id: string; session: { instructions: unknown } }>
    const instructions = subscriptions.find(sub => sub.id === 'kaorou')!.session.instructions
    expect(evaluate(instructions, {})).toBe(KAOROU_TEXT)
    expect(evaluate(instructions, { KAOROU_API_URL: '' })).toBe(KAOROU_TEXT)
    const remote = evaluate(instructions, { KAOROU_API_URL: 'https://yt2bili.example.ts.net' }) as string
    expect(remote).toBe(KAOROU_TEXT.replace('http://127.0.0.1:8096', 'https://yt2bili.example.ts.net'))
  })

  it('probes bili-svc at BILI_SVC_URL, the address its clients read, and the AMS intake at AMS_INTAKE_URL', () => {
    const console = config('event-console') as { bili: { url: unknown }; ams: { url: unknown } }
    expect(Object.keys(console)).toEqual(['bili', 'ams'])
    expect([evaluate(console.bili.url, {}), evaluate(console.ams.url, {})]).toEqual(['http://127.0.0.1:8097', 'http://127.0.0.1:18090'])
    const env = { BILI_SVC_URL: 'https://bili.example.ts.net', AMS_INTAKE_URL: 'https://ams-intake.example.ts.net' }
    expect([evaluate(console.bili.url, env), evaluate(console.ams.url, env)]).toEqual([env.BILI_SVC_URL, env.AMS_INTAKE_URL])
  })

  it('transcribes through VOICE_ASR_URL, with transcription still off', () => {
    const asr = (config('voice') as { asr: { enabled: boolean; baseUrl: unknown } }).asr
    expect(asr.enabled).toBe(false)
    expect(evaluate(asr.baseUrl, {})).toBe('http://127.0.0.1:8099')
    expect(evaluate(asr.baseUrl, { VOICE_ASR_URL: 'https://asr.example.ts.net' })).toBe('https://asr.example.ts.net')
  })
})
