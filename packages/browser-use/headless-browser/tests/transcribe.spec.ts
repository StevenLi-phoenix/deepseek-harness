/**
 * Transcribing narration over a fake HTTP client: the request each segment
 * sends, the timed segments read back, retries on a rate limit or server
 * error, an immediate stop on a permanent failure, utterances on the
 * recording's clock, and where the key comes from.
 */

import { describe, expect, it } from 'vitest'
import { describeFailure, MAX_AUDIO_BYTES, transcribe, transcriptionFrom, utterancesOf, type TranscribeDeps } from '../src/transcribe.ts'

const TARGET = { baseUrl: 'https://api.example.com/v1/', model: 'whisper-1', apiKey: 'test-key' }

function client(answers: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = []
  const slept: number[] = []
  const deps: TranscribeDeps = {
    fetch: async (url, init) => {
      calls.push({ url: url instanceof Request ? url.url : url.toString(), init: init ?? {} })
      const next = answers.shift()
      if (next === undefined) throw new Error('no more answers')
      if (next instanceof Error) throw next
      return next
    },
    sleep: async (ms) => { slept.push(ms) },
  }
  return { deps, calls, slept }
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })

describe('transcribing one segment', () => {
  it('sends the audio with the model and segment timestamps, and reads the timed segments back', async () => {
    const { deps, calls } = client([json({ text: 'hi', segments: [{ start: 0.5, end: 1.25, text: ' Open the cart ' }, { start: 'x' }] })])
    expect(await transcribe(Buffer.from('webm'), '0.webm', TARGET, deps)).toEqual([{ start: 0.5, end: 1.25, text: ' Open the cart ' }])
    expect(calls[0]?.url).toBe('https://api.example.com/v1/audio/transcriptions')
    expect(calls[0]?.init.headers).toEqual({ authorization: 'Bearer test-key' })
    const form = calls[0]?.init.body as FormData
    expect(form.get('model')).toBe('whisper-1')
    expect(form.get('response_format')).toBe('verbose_json')
    expect(form.getAll('timestamp_granularities[]')).toEqual(['segment'])
    expect((form.get('file') as File).name).toBe('0.webm')
  })

  it('reads no segments from a text-only answer', async () => {
    expect(await transcribe(Buffer.from('a'), 'a.webm', TARGET, client([json({ text: 'hi' })]).deps)).toEqual([])
    expect(await transcribe(Buffer.from('a'), 'a.webm', TARGET, client([json(null)]).deps)).toEqual([])
  })

  it('retries a rate limit, a server error, and a network failure, and gives up after three attempts', async () => {
    const recovered = client([new Response('slow down', { status: 429 }), json({ segments: [] })])
    expect(await transcribe(Buffer.from('a'), 'a.webm', TARGET, recovered.deps)).toEqual([])
    expect(recovered.slept).toEqual([1_500])
    const failing = client([new Error('socket hang up'), new Response('', { status: 503 }), new Response('', { status: 502 })])
    await expect(transcribe(Buffer.from('a'), 'a.webm', TARGET, failing.deps)).rejects.toThrow('the transcription API had a server error (502)')
    expect(failing.slept).toEqual([1_500, 3_000])
    const offline = client([new Error('ECONNREFUSED'), new Error('ECONNREFUSED'), new Error('ECONNREFUSED')])
    await expect(transcribe(Buffer.from('a'), 'a.webm', TARGET, offline.deps)).rejects.toThrow('could not reach the transcription API (ECONNREFUSED)')
  })

  it('stops at a permanent failure, and refuses a segment over the size limit before sending it', async () => {
    const denied = client([new Response('{"error":"invalid key"}', { status: 401 })])
    await expect(transcribe(Buffer.from('a'), 'a.webm', TARGET, denied.deps)).rejects.toThrow('the transcription API key is invalid')
    expect(denied.calls).toHaveLength(1)
    const big = client([])
    await expect(transcribe(Buffer.alloc(MAX_AUDIO_BYTES + 1), 'a.webm', TARGET, big.deps)).rejects.toThrow('over the 25 MB')
    expect(big.calls).toHaveLength(0)
  })

  it('names each failure by its cause', () => {
    expect(describeFailure(429, '{"code":"insufficient_quota"}')).toBe('the transcription account has no credits left')
    expect(describeFailure(404, 'model_not_found')).toBe('this key cannot use the transcription model')
    expect(describeFailure(429, '')).toBe('the transcription API rate-limited the request')
    expect(describeFailure(413, '')).toBe('the audio segment was rejected as too large')
    expect(describeFailure(400, '')).toBe('the transcription API returned 400')
    expect(describeFailure(0, '')).toBe('the request to the transcription API failed')
  })
})

describe('utterances and the key', () => {
  it('places speech on the recording clock and drops what came before it', () => {
    expect(utterancesOf([{ start: 0, end: 0.4, text: 'warming' }, { start: 0.5, end: 2, text: ' Click it ' }, { start: 3, end: 4, text: 'done' }], -1_000))
      .toEqual([{ t: 0, end: 1_000, text: 'Click it' }, { t: 2_000, end: 3_000, text: 'done' }])
  })

  it('reads the key from the named variable, and names the variable when it is unset', () => {
    const settings = { baseUrl: 'https://api.example.com/v1', model: 'whisper-1', keyEnv: 'TEST_TRANSCRIBE_KEY' }
    expect(transcriptionFrom(settings, { TEST_TRANSCRIBE_KEY: ' k ' })).toEqual({ baseUrl: settings.baseUrl, model: 'whisper-1', apiKey: 'k' })
    expect(transcriptionFrom(settings, {})).toBe('no transcription key: set TEST_TRANSCRIBE_KEY for the browser plugin')
    expect(transcriptionFrom(settings, { TEST_TRANSCRIBE_KEY: '  ' })).toBe('no transcription key: set TEST_TRANSCRIBE_KEY for the browser plugin')
  })
})
