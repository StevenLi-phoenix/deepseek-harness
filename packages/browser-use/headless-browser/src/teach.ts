/**
 * Teach recordings, as Claude in Chrome's imitation-learning recorder makes
 * them: the owner starts one on the take-over page, does a browser task once
 * while narrating it, and stops; the recording is a bundle an agent reads to
 * carry the task out and its sister tasks. Four tracks share one clock
 * (milliseconds since the recording started): `behavior`, each act with the
 * DSH tool call that reproduces it and a durable pointer to its element;
 * `cursor`, the raw pointer trajectory; `images`, 240-pixel-high frames at
 * most once a second; and `cognitive`, the narration, transcribed per audio
 * segment through an OpenAI-compatible API. Tab openings, closings, switches,
 * and navigations come from the tab model.
 *
 * A bundle is `<dir>/<id>/`: `trace.json`, `SCHEMA_v0.md`, `images/`, and
 * `audio/`, whose segments are kept so a failed transcript can be run again.
 * A stopped recording is handed to the session that called a browser tool
 * last, when that session is live.
 *
 * @module @deepseek-ai/dsh-headless-browser/teach
 */

import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type sharpModule from 'sharp'
import type { Context } from '@deepseek-ai/cordis'
import { createLazyRequire } from '@deepseek-ai/dsh-lazy-require'
import { firstLine } from './error.ts'
import type { TabInfo } from './input.ts'
import { startTeachCapture, type CapturedAct, type TeachAnchor, type TeachCaptureOptions, type TeachEffect } from './teach-capture.ts'
import { TEACH_SCHEMA } from './teach-schema.ts'
import { transcribe, utterancesOf, type TranscribeDeps, type TranscribeTarget, type Utterance } from './transcribe.ts'

/** Load sharp for the first frame, so a browser that never records never loads it. */
const requireSharp = createLazyRequire<typeof sharpModule>('sharp', import.meta.url)

/** The isolated world the capture runs in. */
export const TEACH_WORLD = 'dsh-teach'

/** The binding the capture sends through, exposed in that world alone. */
export const TEACH_BINDING = '__dshTeach'

/** How the capture tells acts apart, as Claude in Chrome's recorder does. */
export const TEACH_CAPTURE: TeachCaptureOptions = {
  binding: TEACH_BINDING,
  hoverDwellMs: 350,
  hoverMoveEps: 8,
  dragMinPx: 8,
  cursorSampleMs: 50,
  cursorFlushMs: 700,
  cursorBatch: 40,
  wheelSettleMs: 300,
  effectMs: 700,
}

/**
 * How long a stop waits before it closes the recording: the capture sends an act
 * once the page's reaction to it has settled, and cursor samples in batches, so
 * the owner's last act before the stop lands this long after its input at most.
 */
export const STOP_SETTLE_MS = Math.max(TEACH_CAPTURE.effectMs, TEACH_CAPTURE.cursorFlushMs, TEACH_CAPTURE.wheelSettleMs) + 150

/** Height of a recorded frame, in pixels. */
export const FRAME_HEIGHT = 240

/** Shortest time between two frames, in milliseconds. */
const FRAME_GAP_MS = 1_000

/**
 * The capture script for the isolated world.
 * @param lateBinding - whether the capture starts before its binding exists ({@link TeachCaptureOptions.lateBinding}).
 * @returns the script.
 */
export function teachSource(lateBinding = false): string {
  return `;(${startTeachCapture.toString()})(${JSON.stringify(lateBinding ? { ...TEACH_CAPTURE, lateBinding } : TEACH_CAPTURE)});`
}

/** The DSH tool call that reproduces an act. */
export interface TeachCommand {
  readonly tool: string
  readonly input: Readonly<Record<string, string | number | boolean>>
}

/** One act in the behavior track. */
export interface BehaviorEvent {
  /** Milliseconds since the recording started. */
  readonly t: number
  readonly tab: string
  readonly action: CapturedAct['action'] | 'navigate' | 'tab_opened' | 'tab_closed' | 'tab_activated'
  /** Absent on a tab switch, which no tool call makes: a call names its tab. */
  readonly command?: TeachCommand
  readonly url?: string
  readonly vw?: number
  readonly vh?: number
  readonly anchor?: TeachAnchor
  readonly effect?: TeachEffect
  readonly t_down?: number
  readonly t_up?: number
  readonly suppressed?: boolean
  readonly inferred?: boolean
  readonly masked?: boolean
}

/** One audio segment of the narration. */
export interface AudioSegment {
  readonly index: number
  /** When it began, in milliseconds since the recording started. */
  readonly t: number
  readonly file: string
}

/** One frame in the image track. */
export interface TraceImage {
  readonly t: number
  readonly ref: string
  readonly w: number
  readonly h: number
  readonly vw: number
  readonly vh: number
}

/** A recording's trace, `trace.json`. */
export interface TeachTrace {
  readonly schema: 'v0'
  readonly recording_id: string
  readonly started_at: number
  ended_at: number | null
  readonly url0: string
  readonly behavior: BehaviorEvent[]
  readonly cursor: { readonly t: number; readonly x: number; readonly y: number }[]
  readonly images: TraceImage[]
  cognitive: Utterance[]
  transcript_status: string
  transcript_segments: { readonly index: number; readonly t: number; readonly status: string }[]
  readonly audio_segments: AudioSegment[]
}

/** A recording as the list shows it. */
export interface RecordingSummary {
  readonly id: string
  readonly startedAt: number
  readonly endedAt: number | null
  readonly url0: string
  readonly acts: number
  readonly utterances: number
  readonly transcriptStatus: string
  /** The trace file an agent reads. */
  readonly path: string
}

/** The browser operations a recording uses; the session class satisfies them. */
export interface TeachBrowser {
  tabsState(): TabInfo[]
  onTabsChange(listener: () => void): () => void
  /** Install the capture in one tab once per page; batches go to the listener. */
  teachTab(tabId: string, channel: (payload: string) => void): Promise<void>
  /** A JPEG of one tab's viewport. */
  frame(tabId: string): Promise<Buffer>
}

/** What a recorder is built from. */
export interface TeachRecorderOptions {
  readonly dir: string
  readonly browser: TeachBrowser
  readonly log: Pick<Context['logger'], 'info' | 'warn'>
  /** The transcription endpoint, model, and key, or the reason there is none. */
  readonly transcription: () => TranscribeTarget | string
  readonly deps?: TranscribeDeps
  readonly now?: () => number
  /**
   * Hand a stopped recording to a session, as Claude in Chrome's channel hands
   * it to the connected Claude Code session.
   * @returns whether that session is live and received it.
   */
  readonly handoff?: (session: string, summary: RecordingSummary) => boolean
}

/** A stopped recording: its summary, and the session it was handed to, if one received it. */
export interface StoppedRecording extends RecordingSummary {
  readonly deliveredTo?: string
}

/**
 * The DSH tool call that reproduces one act: the same tool input a model would send, so the call replays it.
 * @param act - the act.
 * @returns the call, or nothing for an act no tool reproduces.
 */
export function commandOf(act: CapturedAct): TeachCommand | undefined {
  const point = { x: act.x ?? 0, y: act.y ?? 0 }
  const held = act.modifiers === undefined ? {} : { modifiers: act.modifiers }
  switch (act.action) {
    case 'left_click':
      return { tool: 'headless_browser_click', input: { ...point, ...held } }
    case 'right_click':
      return { tool: 'headless_browser_click', input: { ...point, button: 'right', ...held } }
    case 'double_click':
      return { tool: 'headless_browser_click', input: { ...point, clickCount: 2, ...held } }
    case 'triple_click':
      return { tool: 'headless_browser_click', input: { ...point, clickCount: 3, ...held } }
    case 'hover':
      return { tool: 'headless_browser_hover', input: point }
    case 'left_click_drag':
      return { tool: 'headless_browser_drag', input: { x: act.fromX ?? 0, y: act.fromY ?? 0, toX: point.x, toY: point.y } }
    case 'key':
      return { tool: 'headless_browser_key', input: { text: act.text ?? '' } }
    case 'scroll':
      return { tool: 'headless_browser_scroll', input: { ...point, deltaX: act.deltaX ?? 0, deltaY: act.deltaY ?? 0 } }
    case 'type': {
      const selector = act.anchor?.selector
      if (selector === undefined) return undefined
      // A password is never recorded; the saved site account fills it on replay.
      if (act.masked === true) return { tool: 'headless_browser_credential', input: { action: 'fill', selector } }
      return { tool: 'headless_browser_type', input: { selector, text: act.text ?? '' } }
    }
  }
}

/**
 * Parse one message from the capture; the isolated world is the only sender, but it still crosses a process boundary.
 * @param payload - the message as sent.
 * @returns the message, or nothing when it is neither an act nor cursor samples.
 */
function parseCapture(payload: string): CapturedAct | { kind: 'cursor'; points: { t: number; x: number; y: number }[] } | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch (error: unknown) {
    void error
    return undefined
  }
  const kind: unknown = Reflect.get(Object(parsed), 'kind')
  // Shaped by the capture script in this package; the act's fields are read as optional values.
  if (kind === 'act' && typeof Reflect.get(Object(parsed), 't') === 'number') return parsed as CapturedAct
  const points: unknown = Reflect.get(Object(parsed), 'points')
  if (kind === 'cursor' && Array.isArray(points)) return { kind, points: points as { t: number; x: number; y: number }[] }
  return undefined
}

/** One live recording. */
interface Live {
  readonly trace: TeachTrace
  stopTabs: () => void
  tabs: TabInfo[]
  /** The address last noted for each tab, so a navigation is noted once it has loaded. */
  readonly urls: Map<string, string>
  lastFrame: number
  frames: Promise<void>
  /** Set once a stop began, so a second stop does not close it twice. */
  stopping: boolean
}

/** The teach recordings on disk and the one being made. */
export class TeachRecorder {
  readonly #dir: string
  readonly #browser: TeachBrowser
  readonly #log: Pick<Context['logger'], 'info' | 'warn'>
  readonly #transcription: () => TranscribeTarget | string
  readonly #deps: TranscribeDeps
  readonly #now: () => number
  readonly #handoff: ((session: string, summary: RecordingSummary) => boolean) | undefined
  #live: Live | undefined
  #heard: string | undefined

  /** @param options - the directory, browser, logger, transcription, and clock. */
  constructor(options: TeachRecorderOptions) {
    this.#dir = options.dir
    this.#browser = options.browser
    this.#log = options.log
    this.#transcription = options.transcription
    this.#deps = options.deps ?? { fetch, sleep: delay }
    this.#now = options.now ?? Date.now
    this.#handoff = options.handoff
  }

  /**
   * Note the session that called a browser tool; the next recording that stops is handed to the latest one.
   * @param session - the calling session's id.
   */
  heard(session: string): void {
    this.#heard = session
  }

  /** The recording being made, if any. */
  get recording(): { readonly id: string; readonly startedAt: number; readonly acts: number } | undefined {
    const live = this.#live
    if (live === undefined) return undefined
    return { id: live.trace.recording_id, startedAt: live.trace.started_at, acts: live.trace.behavior.length }
  }

  /**
   * Start a recording: the capture goes into every open tab, and every tab that opens while it runs.
   * @returns the new recording's id and start, or the reason none started.
   */
  async start(): Promise<{ readonly id: string; readonly startedAt: number } | string> {
    if (this.#live !== undefined) return `recording ${this.#live.trace.recording_id} is still running; stop it first`
    const startedAt = this.#now()
    const id = `rec_${startedAt.toString(36)}${randomBytes(3).toString('hex')}`
    const tabs = this.#browser.tabsState()
    const trace: TeachTrace = {
      schema: 'v0',
      recording_id: id,
      started_at: startedAt,
      ended_at: null,
      url0: tabs.find(tab => tab.active)?.url ?? '',
      behavior: [],
      cursor: [],
      images: [],
      cognitive: [],
      transcript_status: 'failed: the recording is still running',
      transcript_segments: [],
      audio_segments: [],
    }
    await mkdir(join(this.#dir, id, 'images'), { recursive: true })
    await mkdir(join(this.#dir, id, 'audio'), { recursive: true })
    const live: Live = {
      trace,
      tabs,
      urls: new Map(tabs.map(tab => [tab.id, tab.url])),
      lastFrame: 0,
      frames: Promise.resolve(),
      stopping: false,
      stopTabs: this.#browser.onTabsChange(() => { void this.#tabsChanged(live) }),
    }
    this.#live = live
    for (const tab of tabs) await this.#capture(tab.id)
    this.#log.info('headless-browser: started teach recording %s', id)
    return { id, startedAt }
  }

  /**
   * Stop a recording still running, saving it, as the plugin stops.
   */
  async close(): Promise<void> {
    if (this.#live !== undefined) await this.stop()
  }

  /**
   * Keep one audio segment of the narration.
   * @param index - its position, from 0.
   * @param startedAt - when it began, in milliseconds since the epoch.
   * @param audio - its bytes, WebM.
   * @returns the reason it was not kept, or nothing.
   */
  async audio(index: number, startedAt: number, audio: Buffer): Promise<string | undefined> {
    const live = this.#live
    if (live === undefined) return 'no recording is running'
    const file = `audio/${String(index).padStart(3, '0')}.webm`
    await writeFile(join(this.#dir, live.trace.recording_id, file), audio)
    live.trace.audio_segments.push({ index, t: startedAt - live.trace.started_at, file })
    return undefined
  }

  /**
   * Stop the recording, transcribe its narration, write its bundle, and hand
   * it to the session that called a browser tool last.
   * @returns the recording's summary with the session it reached, or the reason there was none to stop.
   */
  async stop(): Promise<StoppedRecording | string> {
    const live = this.#live
    if (live === undefined) return 'no recording is running'
    if (live.stopping) return `recording ${live.trace.recording_id} is already stopping`
    live.stopping = true
    // Acts still waiting for the page's reaction keep arriving until then.
    await this.#deps.sleep(STOP_SETTLE_MS)
    this.#live = undefined
    live.stopTabs()
    await live.frames
    const trace = live.trace
    trace.ended_at = this.#now()
    await this.#transcribe(trace)
    await this.#write(trace)
    this.#log.info('headless-browser: saved teach recording %s with %d acts and %d utterances (%s)',
      trace.recording_id, trace.behavior.length, trace.cognitive.length, trace.transcript_status)
    const summary = this.#summary(trace)
    const to = this.#heard
    if (to === undefined || this.#handoff?.(to, summary) !== true) {
      this.#log.info('headless-browser: no live session took teach recording %s; an agent lists it with headless_browser_recordings', trace.recording_id)
      return summary
    }
    this.#log.info('headless-browser: handed teach recording %s to session %s', trace.recording_id, to)
    return { ...summary, deliveredTo: to }
  }

  /**
   * Transcribe a saved recording's narration again, as after a transcript that failed at stop.
   * @param id - the recording.
   * @returns its summary, or the reason it cannot be transcribed.
   */
  async retranscribe(id: string): Promise<RecordingSummary | string> {
    const trace = (await this.#readAll()).find(candidate => candidate.recording_id === id)
    if (trace === undefined) return `no recording has id ${id}`
    await this.#transcribe(trace)
    await this.#write(trace)
    this.#log.info('headless-browser: transcribed teach recording %s again: %s', id, trace.transcript_status)
    return this.#summary(trace)
  }

  /**
   * The saved recordings, newest first.
   * @returns their summaries.
   */
  async list(): Promise<RecordingSummary[]> {
    return (await this.#readAll()).sort((a, b) => b.started_at - a.started_at).map(trace => this.#summary(trace))
  }

  /**
   * Hear the capture of one tab.
   * @param tab - the tab.
   * @param payload - one message from its capture.
   */
  ingest(tab: string, payload: string): void {
    const live = this.#live
    const message = parseCapture(payload)
    if (live === undefined || message === undefined) return
    const zero = live.trace.started_at
    if (message.kind === 'cursor') {
      live.trace.cursor.push(...message.points.map(point => ({ t: point.t - zero, x: point.x, y: point.y })))
      return
    }
    const command = commandOf(message)
    live.trace.behavior.push({
      t: message.t - zero,
      tab,
      action: message.action,
      ...command === undefined ? {} : { command },
      url: message.url,
      vw: message.vw,
      vh: message.vh,
      ...message.anchor === undefined ? {} : { anchor: message.anchor },
      ...message.effect === undefined ? {} : { effect: message.effect },
      ...message.tDown === undefined ? {} : { t_down: message.tDown - zero },
      ...message.tUp === undefined ? {} : { t_up: message.tUp - zero },
      ...message.suppressed === true ? { suppressed: true } : {},
      ...message.inferred === true ? { inferred: true } : {},
      ...message.masked === true ? { masked: true } : {},
    })
    this.#frame(live, tab, message.vw, message.vh)
  }

  /**
   * Install the capture in one tab; a tab that cannot take it is logged and the recording goes on.
   * @param tab - the tab.
   */
  async #capture(tab: string): Promise<void> {
    try {
      await this.#browser.teachTab(tab, (payload) => { this.ingest(tab, payload) })
    } catch (error: unknown) {
      this.#log.warn('headless-browser: the teach recording cannot capture tab %s: %s', tab, firstLine(error))
    }
  }

  /**
   * Note the tab changes since the last look: openings, closings, switches, and navigations.
   * @param live - the recording.
   */
  async #tabsChanged(live: Live): Promise<void> {
    const before = new Map(live.tabs.map(tab => [tab.id, tab]))
    const after = this.#browser.tabsState()
    live.tabs = after
    const t = this.#now() - live.trace.started_at
    const note = (event: BehaviorEvent): void => { live.trace.behavior.push(event) }
    const opened: string[] = []
    for (const tab of after) {
      const old = before.get(tab.id)
      if (old === undefined) {
        live.urls.set(tab.id, tab.url)
        opened.push(tab.id)
        note({ t, tab: tab.id, action: 'tab_opened', url: tab.url, command: { tool: 'headless_browser_open', input: { url: tab.url, newTab: true } } })
      } else if (!tab.loading && live.urls.get(tab.id) !== tab.url) {
        live.urls.set(tab.id, tab.url)
        note({ t, tab: tab.id, action: 'navigate', url: tab.url, command: { tool: 'headless_browser_open', input: { url: tab.url } } })
      }
      if (tab.active && old?.active !== true) note({ t, tab: tab.id, action: 'tab_activated', url: tab.url })
    }
    for (const tab of before.values()) {
      if (!after.some(open => open.id === tab.id)) note({ t, tab: tab.id, action: 'tab_closed', command: { tool: 'headless_browser_close', input: { tab: tab.id } } })
    }
    // Noted before any capture is awaited, so a change that lands meanwhile is noted after this one.
    for (const id of opened) await this.#capture(id)
  }

  /**
   * Take a frame of the tab an act happened in, at most once a second.
   * @param live - the recording.
   * @param tab - the tab.
   * @param vw - the viewport width the act saw.
   * @param vh - the viewport height the act saw.
   */
  #frame(live: Live, tab: string, vw: number, vh: number): void {
    const now = this.#now()
    if (now - live.lastFrame < FRAME_GAP_MS) return
    live.lastFrame = now
    const index = live.trace.images.length + 1
    const ref = `images/${String(index).padStart(5, '0')}.jpg`
    live.trace.images.push({ t: now - live.trace.started_at, ref, w: 0, h: FRAME_HEIGHT, vw, vh })
    const slot = live.trace.images.length - 1
    live.frames = live.frames.then(async () => {
      const sharp = requireSharp()
      const frame = await this.#browser.frame(tab)
      const image = await sharp(frame).resize({ height: FRAME_HEIGHT }).jpeg({ quality: 70 }).toBuffer({ resolveWithObject: true })
      await writeFile(join(this.#dir, live.trace.recording_id, ref), image.data)
      live.trace.images[slot] = { ...live.trace.images[slot] as TraceImage, w: image.info.width }
    }).catch((error: unknown) => {
      this.#log.warn('headless-browser: a teach recording frame of tab %s failed: %s', tab, firstLine(error))
    })
  }

  /**
   * Transcribe every audio segment of a trace and set its narration and transcript status.
   * @param trace - the trace.
   */
  async #transcribe(trace: TeachTrace): Promise<void> {
    const target = this.#transcription()
    const statuses: TeachTrace['transcript_segments'] = []
    let cognitive: Utterance[] = []
    for (const segment of trace.audio_segments) {
      try {
        if (typeof target === 'string') throw new Error(target)
        const audio = await readFile(join(this.#dir, trace.recording_id, segment.file))
        cognitive = cognitive.concat(utterancesOf(await transcribe(audio, `${String(segment.index)}.webm`, target, this.#deps), segment.t))
        statuses.push({ index: segment.index, t: segment.t, status: 'ok' })
      } catch (error: unknown) {
        statuses.push({ index: segment.index, t: segment.t, status: `failed: ${firstLine(error)}` })
      }
    }
    const failed = statuses.filter(status => status.status !== 'ok')
    const first = failed[0]
    trace.cognitive = cognitive.sort((a, b) => a.t - b.t || a.end - b.end)
    trace.transcript_segments = statuses
    trace.transcript_status = statuses.length === 0 ? 'failed: no audio was captured'
      : first === undefined ? 'ok'
        : failed.length === statuses.length ? first.status
          : `partial: ${String(failed.length)} of ${String(statuses.length)} audio segments failed — ${first.status.replace(/^failed: /u, '')}`
  }

  /**
   * Write a trace and the schema it follows into its bundle.
   * @param trace - the trace.
   */
  async #write(trace: TeachTrace): Promise<void> {
    const bundle = join(this.#dir, trace.recording_id)
    await writeFile(join(bundle, 'trace.json'), JSON.stringify(trace, null, 2))
    await writeFile(join(bundle, 'SCHEMA_v0.md'), TEACH_SCHEMA)
  }

  /**
   * Every saved trace; a bundle without a readable trace is left out.
   * @returns the traces.
   */
  async #readAll(): Promise<TeachTrace[]> {
    const traces: TeachTrace[] = []
    for (const id of await readdir(this.#dir).catch(() => [])) {
      try {
        // Written by this recorder alone, as JSON of the trace type.
        traces.push(JSON.parse(await readFile(join(this.#dir, id, 'trace.json'), 'utf8')) as TeachTrace)
      } catch (error: unknown) {
        this.#log.warn('headless-browser: the teach recording %s has no readable trace: %s', id, firstLine(error))
      }
    }
    return traces
  }

  /**
   * How the list shows a trace.
   * @param trace - the trace.
   * @returns its summary.
   */
  #summary(trace: TeachTrace): RecordingSummary {
    return {
      id: trace.recording_id,
      startedAt: trace.started_at,
      endedAt: trace.ended_at,
      url0: trace.url0,
      acts: trace.behavior.length,
      utterances: trace.cognitive.length,
      transcriptStatus: trace.transcript_status,
      path: join(this.#dir, trace.recording_id, 'trace.json'),
    }
  }
}
