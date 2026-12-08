/**
 * Teach recordings over a fake browser and a fake transcription API: what a
 * start installs, how captured acts become behavior events with the DSH tool
 * call that reproduces each, tab changes, frames, narration segments, the
 * transcript status, the bundle on disk, and running a transcript again.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it } from 'vitest'
import type { TabInfo } from '../src/input.ts'
import { commandOf, STOP_SETTLE_MS, TEACH_BINDING, TEACH_CAPTURE, TeachRecorder, teachSource, type RecordingSummary, type StoppedRecording, type TeachBrowser, type TeachTrace } from '../src/teach.ts'
import type { CapturedAct } from '../src/teach-capture.ts'
import type { TranscribeDeps } from '../src/transcribe.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const tab = (id: string, url: string, active = false, loading = false): TabInfo => ({ id, url, title: '', loading, active })
const JPEG = await sharp({ create: { width: 640, height: 400, channels: 3, background: '#336699' } }).jpeg().toBuffer()

function setup(options: { readonly transcription?: 'none' | 'ok' | 'fail-second'; readonly handoff?: (session: string, summary: RecordingSummary) => boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-teach-'))
  roots.push(dir)
  let now = 1_000_000
  let tabs = [tab('t1', 'https://shop.example.com/', true), tab('t2', 'about:blank')]
  let onChange: (() => void) | undefined
  const listeners = new Map<string, (payload: string) => void>()
  const failing = new Set<string>()
  let frameFails = false
  const infos: unknown[][] = []
  const warnings: unknown[][] = []
  const posts: string[] = []
  const browser: TeachBrowser = {
    tabsState: () => tabs,
    onTabsChange: (listener) => { onChange = listener; return () => { onChange = undefined } },
    teachTab: async (id, listener) => {
      if (failing.has(id)) throw new Error('the tab closed')
      listeners.set(id, listener)
    },
    frame: async () => {
      if (frameFails) throw new Error('the page crashed')
      return JPEG
    },
  }
  let calls = 0
  const deps: TranscribeDeps = {
    fetch: async (url) => {
      posts.push(url instanceof Request ? url.url : url.toString())
      calls += 1
      if (options.transcription === 'fail-second' && calls === 2) return new Response('{"error":"bad key"}', { status: 401 })
      return Response.json({ segments: [{ start: 0.2, end: 1.5, text: ` utterance ${String(calls)}` }, { start: 0.2, end: 1, text: `aside ${String(calls)}` }] })
    },
    sleep: async (ms) => {
      sleeps.push(ms)
      const hook = onSleep
      onSleep = undefined
      await hook?.()
    },
  }
  const sleeps: number[] = []
  let onSleep: (() => Promise<void> | void) | undefined
  const make = (): TeachRecorder => new TeachRecorder({
    dir,
    browser,
    log: { info: (...args: unknown[]) => { infos.push(args) }, warn: (...args: unknown[]) => { warnings.push(args) } },
    transcription: () => options.transcription === undefined || options.transcription === 'none'
      ? 'no transcription key: set OPENAI_API_KEY for the browser plugin'
      : { baseUrl: 'https://api.example.com/v1', model: 'whisper-1', apiKey: 'k' },
    deps,
    now: () => now,
    ...options.handoff === undefined ? {} : { handoff: options.handoff },
  })
  return {
    dir,
    infos,
    warnings,
    posts,
    recorder: make(),
    make,
    at: (time: number) => { now = time },
    send: (id: string, message: object | string) => { listeners.get(id)?.(typeof message === 'string' ? message : JSON.stringify(message)) },
    setTabs: (next: TabInfo[]) => { tabs = next; onChange?.() },
    failTab: (id: string) => { failing.add(id) },
    failFrames: () => { frameFails = true },
    sleeps,
    /** Run once inside the next sleep, as the page would act while a stop waits. */
    duringSleep: (hook: () => Promise<void> | void) => { onSleep = hook },
    listening: () => onChange !== undefined,
  }
}

const act = (fields: Partial<CapturedAct> & Pick<CapturedAct, 'action' | 't'>): CapturedAct => ({ kind: 'act', url: 'https://shop.example.com/', vw: 1280, vh: 800, ...fields })

describe('the tool call that reproduces an act', () => {
  it('maps each act to the DSH tool and input that repeat it', () => {
    const anchor = { selector: '#card', tag: 'input', attrs: {}, path: [] }
    expect([
      act({ t: 0, action: 'left_click', x: 1, y: 2, modifiers: 'ctrl' }),
      act({ t: 0, action: 'right_click', x: 1, y: 2 }),
      act({ t: 0, action: 'double_click', x: 1, y: 2 }),
      act({ t: 0, action: 'triple_click', x: 1, y: 2 }),
      act({ t: 0, action: 'hover', x: 1, y: 2 }),
      act({ t: 0, action: 'left_click_drag', fromX: 1, fromY: 2, x: 3, y: 4 }),
      act({ t: 0, action: 'key', text: 'ctrl+a' }),
      act({ t: 0, action: 'scroll', x: 5, y: 6, deltaX: 0, deltaY: 300 }),
      act({ t: 0, action: 'type', anchor, text: '4242' }),
      act({ t: 0, action: 'type', anchor, masked: true }),
    ].map(commandOf)).toEqual([
      { tool: 'headless_browser_click', input: { x: 1, y: 2, modifiers: 'ctrl' } },
      { tool: 'headless_browser_click', input: { x: 1, y: 2, button: 'right' } },
      { tool: 'headless_browser_click', input: { x: 1, y: 2, clickCount: 2 } },
      { tool: 'headless_browser_click', input: { x: 1, y: 2, clickCount: 3 } },
      { tool: 'headless_browser_hover', input: { x: 1, y: 2 } },
      { tool: 'headless_browser_drag', input: { x: 1, y: 2, toX: 3, toY: 4 } },
      { tool: 'headless_browser_key', input: { text: 'ctrl+a' } },
      { tool: 'headless_browser_scroll', input: { x: 5, y: 6, deltaX: 0, deltaY: 300 } },
      { tool: 'headless_browser_type', input: { selector: '#card', text: '4242' } },
      { tool: 'headless_browser_credential', input: { action: 'fill', selector: '#card' } },
    ])
  })

  it('fills absent fields of a damaged act with zeros and empty text, and gives text typed nowhere no call', () => {
    const anchor = { selector: '#q', tag: 'input', attrs: {}, path: [] }
    expect(commandOf(act({ t: 0, action: 'left_click_drag' }))).toEqual({ tool: 'headless_browser_drag', input: { x: 0, y: 0, toX: 0, toY: 0 } })
    expect(commandOf(act({ t: 0, action: 'key' }))).toEqual({ tool: 'headless_browser_key', input: { text: '' } })
    expect(commandOf(act({ t: 0, action: 'scroll' }))).toEqual({ tool: 'headless_browser_scroll', input: { x: 0, y: 0, deltaX: 0, deltaY: 0 } })
    expect(commandOf(act({ t: 0, action: 'type', anchor }))).toEqual({ tool: 'headless_browser_type', input: { selector: '#q', text: '' } })
    expect(commandOf(act({ t: 0, action: 'type', text: 'x' }))).toBeUndefined()
  })

  it('starts the capture with its binding and timing', () => {
    expect(teachSource()).toContain(`"binding":"${TEACH_BINDING}"`)
    expect(teachSource()).toContain('"hoverDwellMs":350')
    expect(teachSource()).not.toContain('"lateBinding"')
    expect(teachSource(true)).toContain('"lateBinding":true')
  })
})

describe('recording', () => {
  it('captures every open tab, turns acts and cursor samples into tracks, and takes a frame at most once a second', async () => {
    const bench = setup()
    const started = await bench.recorder.start()
    if (typeof started === 'string') throw new Error(started)
    expect(started.id).toMatch(/^rec_[a-z0-9]+$/u)
    expect(await bench.recorder.start()).toBe(`recording ${started.id} is still running; stop it first`)
    expect(bench.recorder.recording).toEqual({ id: started.id, startedAt: 1_000_000, acts: 0 })
    bench.send('t1', { kind: 'cursor', points: [{ t: 1_000_050, x: 3, y: 4 }] })
    bench.at(1_000_100)
    bench.send('t1', { kind: 'act', t: 1_000_100, action: 'left_click', url: 'https://shop.example.com/', vw: 1280, vh: 800, x: 9, y: 8, anchor: { selector: '#go', tag: 'button', attrs: {}, path: [] }, effect: { added: ['div'] } })
    bench.at(1_000_500)
    bench.send('t1', { kind: 'act', t: 1_000_500, action: 'left_click_drag', url: 'https://shop.example.com/', vw: 1280, vh: 800, fromX: 1, fromY: 1, x: 5, y: 5, tDown: 1_000_400, tUp: 1_000_500, inferred: true })
    bench.at(1_001_200)
    bench.send('t2', { kind: 'act', t: 1_001_200, action: 'left_click', url: 'about:blank', vw: 800, vh: 600, x: 1, y: 1, suppressed: true })
    bench.send('t2', { kind: 'act', t: 1_001_300, action: 'type', url: 'about:blank', vw: 800, vh: 600, anchor: { selector: '#pw', tag: 'input', attrs: {}, path: [] }, masked: true })
    for (const junk of ['{', 'null', JSON.stringify({ kind: 'act' }), JSON.stringify({ kind: 'cursor', points: 'none' })]) bench.send('t1', junk)
    // Text typed where no element could be named has no call to reproduce it.
    bench.send('t2', { kind: 'act', t: 1_001_400, action: 'type', url: 'about:blank', vw: 800, vh: 600, text: 'x' })
    const saved = await bench.recorder.stop()
    if (typeof saved === 'string') throw new Error(saved)
    const trace = JSON.parse(readFileSync(saved.path, 'utf8')) as TeachTrace
    expect(trace.url0).toBe('https://shop.example.com/')
    expect(trace.cursor).toEqual([{ t: 50, x: 3, y: 4 }])
    expect(trace.behavior.map(event => [event.t, event.tab, event.action, event.command?.tool])).toEqual([
      [100, 't1', 'left_click', 'headless_browser_click'],
      [500, 't1', 'left_click_drag', 'headless_browser_drag'],
      [1_200, 't2', 'left_click', 'headless_browser_click'],
      [1_300, 't2', 'type', 'headless_browser_credential'],
      [1_400, 't2', 'type', undefined],
    ])
    expect(trace.behavior[0]).toMatchObject({ anchor: { selector: '#go' }, effect: { added: ['div'] }, vw: 1280 })
    expect(trace.behavior[1]).toMatchObject({ t_down: 400, t_up: 500, inferred: true })
    expect(trace.behavior[2]).toMatchObject({ suppressed: true })
    expect(trace.behavior[3]).toMatchObject({ masked: true })
    expect(trace.images.map(image => [image.t, image.ref, image.w, image.h])).toEqual([[100, 'images/00001.jpg', 384, 240], [1_200, 'images/00002.jpg', 384, 240]])
    expect(existsSync(join(bench.dir, started.id, 'images', '00002.jpg'))).toBe(true)
    expect(readFileSync(join(bench.dir, started.id, 'SCHEMA_v0.md'), 'utf8')).toContain('# Teach recording bundle — schema v0')
    expect(trace.transcript_status).toBe('failed: no audio was captured')
    expect(saved).toMatchObject({ id: started.id, acts: 5, utterances: 0, transcriptStatus: 'failed: no audio was captured', endedAt: 1_001_200 })
    expect(bench.listening()).toBe(false)
    expect(bench.recorder.recording).toBeUndefined()
    bench.send('t1', { kind: 'act', t: 1_002_000, action: 'left_click', url: '', vw: 1, vh: 1 })
    expect(await bench.recorder.stop()).toBe('no recording is running')
  })

  it('keeps the act the page sends while a stop waits for its reaction to settle, and refuses a second stop meanwhile', async () => {
    const bench = setup()
    const started = await bench.recorder.start()
    if (typeof started === 'string') throw new Error(started)
    let second: Promise<unknown> | undefined
    bench.duringSleep(() => {
      second = bench.recorder.stop()
      bench.send('t1', { kind: 'act', t: 1_000_100, action: 'left_click', url: 'https://shop.example.com/', vw: 1280, vh: 800, x: 9, y: 9 })
    })
    const saved = await bench.recorder.stop()
    if (typeof saved === 'string') throw new Error(saved)
    expect(saved.acts).toBe(1)
    expect(bench.sleeps[0]).toBe(STOP_SETTLE_MS)
    expect(STOP_SETTLE_MS).toBeGreaterThan(TEACH_CAPTURE.effectMs)
    expect(await second).toBe(`recording ${started.id} is already stopping`)
  })

  it('hands a stopped recording to the session that called a browser tool last, and names it only when that session took it', async () => {
    const handed: Array<readonly [string, string]> = []
    let live = true
    const bench = setup({ handoff: (session, summary) => { handed.push([session, summary.id]); return live } })
    const record = async (): Promise<{ readonly id: string; readonly saved: StoppedRecording }> => {
      const started = await bench.recorder.start()
      if (typeof started === 'string') throw new Error(started)
      const saved = await bench.recorder.stop()
      if (typeof saved === 'string') throw new Error(saved)
      return { id: started.id, saved }
    }
    // No session has used the browser yet, so there is no one to hand it to.
    expect((await record()).saved).not.toHaveProperty('deliveredTo')
    expect(handed).toEqual([])
    bench.recorder.heard('s1')
    bench.recorder.heard('s2')
    const second = await record()
    expect(second.saved).toMatchObject({ id: second.id, deliveredTo: 's2' })
    expect(handed).toEqual([['s2', second.id]])
    live = false
    const third = await record()
    expect(third.saved).not.toHaveProperty('deliveredTo')
    expect(handed).toEqual([['s2', second.id], ['s2', third.id]])
    expect(bench.infos.filter(args => String(args[0]).startsWith('headless-browser: no live session took'))).toHaveLength(2)
    expect(bench.infos).toContainEqual(['headless-browser: handed teach recording %s to session %s', second.id, 's2'])
  })

  it('notes tabs that open, load another address, become active, and close, and captures each new tab', async () => {
    const bench = setup()
    await bench.recorder.start()
    bench.at(1_000_300)
    bench.setTabs([tab('t1', 'https://shop.example.com/cart', false, true), tab('t2', 'about:blank'), tab('t3', 'https://docs.example.com/', true)])
    await Promise.resolve()
    bench.at(1_000_400)
    bench.setTabs([tab('t1', 'https://shop.example.com/cart', true), tab('t3', 'https://docs.example.com/')])
    await Promise.resolve()
    bench.failTab('t4')
    bench.setTabs([tab('t1', 'https://shop.example.com/cart', true), tab('t3', 'https://docs.example.com/'), tab('t4', 'about:blank')])
    await Promise.resolve()
    await Promise.resolve()
    const saved = await bench.recorder.stop()
    if (typeof saved === 'string') throw new Error(saved)
    const trace = JSON.parse(readFileSync(saved.path, 'utf8')) as TeachTrace
    expect(trace.behavior.map(event => [event.t, event.tab, event.action, event.command])).toEqual([
      [300, 't3', 'tab_opened', { tool: 'headless_browser_open', input: { url: 'https://docs.example.com/', newTab: true } }],
      [300, 't3', 'tab_activated', undefined],
      [400, 't1', 'navigate', { tool: 'headless_browser_open', input: { url: 'https://shop.example.com/cart' } }],
      [400, 't1', 'tab_activated', undefined],
      [400, 't2', 'tab_closed', { tool: 'headless_browser_close', input: { tab: 't2' } }],
      [400, 't4', 'tab_opened', { tool: 'headless_browser_open', input: { url: 'about:blank', newTab: true } }],
    ])
    expect(bench.warnings).toContainEqual(['headless-browser: the teach recording cannot capture tab %s: %s', 't4', 'the tab closed'])
  })

  it('logs a frame it could not take, and starts with no address when no tab is open', async () => {
    const bench = setup()
    bench.setTabs([])
    bench.failFrames()
    await bench.recorder.start()
    bench.setTabs([tab('t9', 'about:blank', true)])
    await Promise.resolve()
    bench.send('t9', { kind: 'act', t: 1_000_000, action: 'key', url: 'about:blank', vw: 1, vh: 1, text: 'Enter' })
    const saved = await bench.recorder.stop()
    if (typeof saved === 'string') throw new Error(saved)
    expect(saved.url0).toBe('')
    expect(bench.warnings).toContainEqual(['headless-browser: a teach recording frame of tab %s failed: %s', 't9', 'the page crashed'])
  })
})

describe('narration', () => {
  it('keeps each audio segment and transcribes it onto the recording clock', async () => {
    const bench = setup({ transcription: 'ok' })
    expect(await bench.recorder.audio(0, 1, Buffer.from('a'))).toBe('no recording is running')
    const started = await bench.recorder.start()
    if (typeof started === 'string') throw new Error(started)
    expect(await bench.recorder.audio(0, 999_000, Buffer.from('first'))).toBeUndefined()
    expect(await bench.recorder.audio(1, 1_600_000, Buffer.from('second'))).toBeUndefined()
    const saved = await bench.recorder.stop()
    if (typeof saved === 'string') throw new Error(saved)
    const trace = JSON.parse(readFileSync(saved.path, 'utf8')) as TeachTrace
    expect(trace.audio_segments).toEqual([{ index: 0, t: -1_000, file: 'audio/000.webm' }, { index: 1, t: 600_000, file: 'audio/001.webm' }])
    // The first segment began before the recording: speech before its zero is dropped or starts at zero.
    expect(trace.cognitive).toEqual([
      { t: 0, end: 500, text: 'utterance 1' }, { t: 600_200, end: 601_000, text: 'aside 2' }, { t: 600_200, end: 601_500, text: 'utterance 2' },
    ])
    expect(trace.transcript_status).toBe('ok')
    expect(trace.transcript_segments).toEqual([{ index: 0, t: -1_000, status: 'ok' }, { index: 1, t: 600_000, status: 'ok' }])
    expect(readFileSync(join(bench.dir, started.id, 'audio', '001.webm'), 'utf8')).toBe('second')
    expect(bench.posts).toEqual(['https://api.example.com/v1/audio/transcriptions', 'https://api.example.com/v1/audio/transcriptions'])
  })

  it('reports a partial transcript and a transcript without a key, and runs it again on request', async () => {
    const partial = setup({ transcription: 'fail-second' })
    await partial.recorder.start()
    await partial.recorder.audio(0, 1_000_000, Buffer.from('a'))
    await partial.recorder.audio(1, 1_000_100, Buffer.from('b'))
    const saved = await partial.recorder.stop()
    expect(saved).toMatchObject({ transcriptStatus: 'partial: 1 of 2 audio segments failed — the transcription API key is invalid', utterances: 2 })
    const keyless = setup()
    await keyless.recorder.start()
    await keyless.recorder.audio(0, 1_000_000, Buffer.from('a'))
    const unheard = await keyless.recorder.stop()
    if (typeof unheard === 'string') throw new Error(unheard)
    expect(unheard.transcriptStatus).toBe('failed: no transcription key: set OPENAI_API_KEY for the browser plugin')
    expect(await keyless.recorder.retranscribe('rec_missing')).toBe('no recording has id rec_missing')
    expect(await keyless.recorder.retranscribe(unheard.id)).toMatchObject({ transcriptStatus: unheard.transcriptStatus })
    expect(keyless.infos).toContainEqual(['headless-browser: transcribed teach recording %s again: %s', unheard.id, unheard.transcriptStatus])
  })
})

describe('saved recordings', () => {
  it('lists them newest first, leaves out a bundle without a readable trace, and saves one still running at close', async () => {
    const bench = setup()
    expect(await bench.recorder.list()).toEqual([])
    const elsewhere = new TeachRecorder({ dir: join(bench.dir, 'not-yet'), browser: { tabsState: () => [], onTabsChange: () => () => {}, teachTab: async () => {}, frame: async () => JPEG }, log: { info: () => {}, warn: () => {} }, transcription: () => 'none' })
    expect(await elsewhere.list()).toEqual([])
    await bench.recorder.close()
    await bench.recorder.start()
    await bench.recorder.stop()
    bench.at(2_000_000)
    await bench.recorder.start()
    await bench.recorder.close()
    mkdirSync(join(bench.dir, 'rec_broken'))
    writeFileSync(join(bench.dir, 'rec_broken', 'trace.json'), '{')
    const listed = await bench.make().list()
    expect(listed.map(recording => recording.startedAt)).toEqual([2_000_000, 1_000_000])
    expect(listed[0]?.path).toBe(join(bench.dir, listed[0]?.id ?? '', 'trace.json'))
    expect(bench.warnings).toContainEqual(['headless-browser: the teach recording %s has no readable trace: %s', 'rec_broken', expect.any(String)])
  })
})
