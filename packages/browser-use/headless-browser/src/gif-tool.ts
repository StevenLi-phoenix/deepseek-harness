/**
 * `headless_browser_gif` records the browser's actions as an animated GIF, as
 * Claude in Chrome's gif_creator does ({@link GifRecorder}), and
 * {@link recordedTool} makes each browser action add its frame while a
 * recording runs: after the action succeeds, a frame of the page it acted on,
 * labelled with what it did. The label names the action and its target, and
 * the typed text only when the plugin's `recordTypedText` is on.
 * {@link autoGifTool} adds the same frames to each Session's automatic GIF
 * ({@link SessionGifs}).
 *
 * @module @deepseek-ai/dsh-headless-browser/gif-tool
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { BROWSER_OWNER } from './audit.ts'
import { firstLine } from './error.ts'
import { GIF_QUALITY, MAX_GIF_FRAMES, renderGif, type FramePage, type GifAction, type GifRecorder } from './gif.ts'
import type { SessionGifs } from './session-gifs.ts'
import type { ActionOutcome, UploadPayload, ViewportPoint } from './session.ts'
import type { TakeoverState } from './takeover.ts'
import { BLOCKED_SCHEMA, ERROR_SCHEMA, guarded, isFailure, outcomeFields, registerTool, renderJson } from './tools.ts'

/** The browser operations the recording calls; the session class satisfies them. */
export interface GifBrowser {
  page(tabId?: string): Promise<FramePage>
  dropFile(at: ViewportPoint, file: UploadPayload, tabId?: string): Promise<ActionOutcome>
}

/** What the recording tool and the recorded actions use. */
export interface GifToolDeps {
  readonly browser: GifBrowser
  readonly takeover: TakeoverState
  readonly recorder: GifRecorder
  /** Where an export saves the GIF: the snapshot directory. */
  readonly snapshotDir: string
  readonly log: Pick<Context['logger'], 'info' | 'warn'>
  /** Label a typed action with the text it typed. */
  readonly typed?: boolean
  /** Where the automatic GIFs are written, when they are on; the tool's description tells the agent. */
  readonly autoDir?: string
}

/** Arguments of a recorded action, as its tool received them. */
type ActionArgs = Readonly<Record<string, unknown>>

/**
 * Whether a call's arguments are an object, as every tool's are once its schema admitted them.
 * @param args - the arguments.
 * @returns true for an object.
 */
function isArgs(args: unknown): args is ActionArgs {
  return typeof args === 'object' && args !== null
}

/**
 * A string argument.
 * @param args - the arguments.
 * @param key - the argument's name.
 * @returns its value when it is a string.
 */
function text(args: ActionArgs, key: string): string | undefined {
  const value = args[key]
  return typeof value === 'string' ? value : undefined
}

/**
 * A point the arguments name by two coordinates.
 * @param args - the arguments.
 * @param xKey - the name of the x coordinate.
 * @param yKey - the name of the y coordinate.
 * @returns the point when both are numbers.
 */
function pointOf(args: ActionArgs, xKey: string, yKey: string): ViewportPoint | undefined {
  const x = args[xKey]
  const y = args[yKey]
  return typeof x === 'number' && typeof y === 'number' ? { x, y } : undefined
}

/**
 * Name the target of an action that takes a selector, a ref, or a point.
 * @param args - the arguments.
 * @param verb - what the action does.
 * @returns the action, with its point when it named one.
 */
function targeted(args: ActionArgs, verb: string): GifAction {
  const point = pointOf(args, 'x', 'y')
  const named = text(args, 'selector') ?? text(args, 'axId')
  const target = named ?? (point === undefined ? 'the page' : `(${String(point.x)}, ${String(point.y)})`)
  return { label: `${verb} ${target}`, ...point === undefined || named !== undefined ? {} : { point } }
}

/** The actions a recording frames, and how each frame names its action. */
const RECORDED = new Map<string, (args: ActionArgs) => GifAction>([
  // A recorded tool validated its arguments before it ran, so its required ones are there.
  ['headless_browser_open', args => ({ label: `Open ${String(args['url'])}` })],
  ['headless_browser_click', args => targeted(args, 'Click')],
  ['headless_browser_type', args => targeted(args, 'Type into')],
  ['headless_browser_key', args => ({ label: `Press ${String(args['text'])}` })],
  ['headless_browser_hover', args => targeted(args, 'Hover over')],
  ['headless_browser_drag', args => ({
    label: 'Drag',
    point: { x: Number(args['x']), y: Number(args['y']) },
    to: { x: Number(args['toX']), y: Number(args['toY']) },
  })],
  ['headless_browser_scroll', args => ({ label: `Scroll ${text(args, 'selector') ?? text(args, 'axId') ?? text(args, 'to') ?? 'the page'}` })],
  ['headless_browser_snapshot', () => ({ label: 'Screenshot' })],
  ['headless_browser_upload', args => targeted(args, 'Upload to')],
  ['headless_browser_upload_image', args => targeted(args, 'Upload a screenshot to')],
  ['headless_browser_javascript', () => ({ label: 'Run JavaScript' })],
  ['headless_browser_resize', args => ({ label: `Resize to ${String(args['width'])}x${String(args['height'])}` })],
])

/**
 * The frame one call of a browser tool adds: its action, its target, and, when asked, the text it typed.
 * @param name - the tool's name.
 * @param args - the call's arguments.
 * @param typed - whether the label carries the typed text.
 * @returns the action, or nothing for a tool whose calls are never framed.
 */
export function frameAction(name: string, args: unknown, typed: boolean): GifAction | undefined {
  const frame = RECORDED.get(name)
  return frame === undefined || !isArgs(args) ? undefined : typedFrame(frame, name, args, typed)
}

/**
 * The frame of one call of a framed tool.
 * @param frame - how the tool names its frame.
 * @param name - the tool's name.
 * @param args - the call's arguments.
 * @param typed - whether the label carries the typed text.
 * @returns the action.
 */
function typedFrame(frame: (args: ActionArgs) => GifAction, name: string, args: ActionArgs, typed: boolean): GifAction {
  const action = frame(args)
  const text = name === 'headless_browser_type' && typed ? args['text'] : undefined
  return typeof text === 'string' ? { ...action, label: action.label.replace(/^Type into /u, `Type ${JSON.stringify(text)} into `) } : action
}

/**
 * What one call of a browser tool did, as a recording frame and an audit label it: the action and its target, and the
 * text it typed only when asked.
 * @param name - the tool's name.
 * @param args - the call's arguments.
 * @param typed - whether the label carries the typed text.
 * @returns the label; the tool's short name for a tool whose calls are never framed.
 */
export function actionLabel(name: string, args: unknown, typed = false): string {
  return frameAction(name, args, typed)?.label ?? name.replace(/^headless_browser_/u, '')
}

/**
 * Make one browser tool add a frame to a running recording after each call that succeeds.
 * @param definition - the tool.
 * @param deps - the recorder, the browser it takes frames from, and the log.
 * @returns the tool, unchanged when its calls are never framed.
 */
export function recordedTool(definition: ToolDefinition, deps: Pick<GifToolDeps, 'browser' | 'recorder' | 'log' | 'typed'>): ToolDefinition {
  const frame = RECORDED.get(definition.name)
  if (frame === undefined) return definition
  return {
    ...definition,
    execute: async (args, exec) => {
      const result = await definition.execute(args, exec)
      if (!deps.recorder.recording || isFailure(result) || !isArgs(args)) return result
      const action = typedFrame(frame, definition.name, args, deps.typed === true)
      const tab = text(args, 'tab')
      try {
        await deps.recorder.capture(await deps.browser.page(tab), action)
      } catch (error: unknown) {
        // A frame is a record of the action, never part of it: the action's own result stands.
        deps.log.warn('headless-browser: recording a frame of %s failed: %s', definition.name, firstLine(error))
      }
      return result
    },
  }
}

/** What the automatic GIF wrapper uses. */
export interface AutoGifDeps {
  readonly gifs: SessionGifs
  readonly browser: Pick<GifBrowser, 'page'>
  /**
   * Whether a call that names no tab and opens none frames the active tab. A job worker's call never does: the shared
   * browser's active tab may be another Session's.
   */
  readonly activeTab: boolean
  readonly typed: boolean
  readonly log: Pick<Context['logger'], 'warn'>
}

/**
 * Make one browser tool add a frame to its Session's automatic GIF after each call that succeeds. The frame is taken as
 * the call returns, without the call waiting for it.
 * @param definition - the tool.
 * @param deps - the GIFs, the browser, and the log.
 * @returns the tool, unchanged when its calls are never framed.
 */
export function autoGifTool(definition: ToolDefinition, deps: AutoGifDeps): ToolDefinition {
  const frame = RECORDED.get(definition.name)
  if (frame === undefined) return definition
  return {
    ...definition,
    execute: async (args, exec) => {
      const result = await definition.execute(args, exec)
      if (isFailure(result) || !isArgs(args)) return result
      const action = typedFrame(frame, definition.name, args, deps.typed)
      const opened: unknown = Reflect.get(Object(result) as object, 'tab')
      const tab = typeof opened === 'string' ? opened : text(args, 'tab')
      if (tab === undefined && !deps.activeTab) return result
      const owner = exec.agent?.session.id ?? BROWSER_OWNER
      void deps.browser.page(tab).then(async (page) => { await deps.gifs.capture(owner, page, action) }, (error: unknown) => {
        // The action's own result stands; its GIF misses one frame.
        deps.log.warn('headless-browser: framing %s for the automatic GIF failed: %s', definition.name, firstLine(error))
      })
      return result
    },
  }
}

/** Arguments of `headless_browser_gif`. */
interface GifArgs {
  readonly action: 'start_recording' | 'stop_recording' | 'export' | 'clear'
  readonly tab?: string
  readonly filename?: string
  readonly x?: number
  readonly y?: number
  readonly clickIndicators?: boolean
  readonly dragPaths?: boolean
  readonly actionLabels?: boolean
  readonly progressBar?: boolean
  readonly watermark?: boolean
  readonly quality?: number
}

/**
 * Register `headless_browser_gif`.
 * @param ctx - the mounting scope's context.
 * @param deps - the browser, control state, recorder, and snapshot directory.
 * @param register - optional scoped registration decorator.
 */
export function registerGifTool(ctx: Context, deps: GifToolDeps, register = registerTool): void {
  const recorder = deps.recorder
  register(ctx, defineTool({
    name: 'headless_browser_gif',
    description: 'Record the browser\'s actions as an animated GIF, as Claude in Chrome\'s gif_creator does. start_recording begins a recording with a frame of the page; every browser action that succeeds after it adds a frame of the page it acted on; stop_recording ends it with a last frame; export draws the actions on the frames (rings at clicked points, arrows along drags, labels, a progress bar), saves the GIF, and returns its path, or drops it onto the page at x and y; clear discards the recording. '
      + (deps.typed === true ? 'Labels name each action\'s target and the text it typed.' : 'Labels name each action\'s target, never typed text.')
      + (deps.autoDir === undefined ? '' : ` Without this tool, every Session's browser actions are also saved as GIFs in ${deps.autoDir}: one per turn, or per ${String(MAX_GIF_FRAMES)} actions, named <Session id>-<time>.gif, with a .json beside each naming its Session, start, end, and frames; send one as a file when asked for a GIF of earlier browser work.`),
    parameters: {
      action: { type: 'string', required: true, enum: ['start_recording', 'stop_recording', 'export', 'clear'], description: 'start_recording, stop_recording, export, or clear the recording.' },
      tab: { type: 'string', description: 'Tab whose page start_recording and stop_recording frame; the active tab when omitted.' },
      filename: { type: 'string', description: 'File name an export saves as, ending in .gif; recording-<time>.gif when omitted.' },
      x: { type: 'number', description: 'Viewport x of a drop zone to drop an export onto; give with y.' },
      y: { type: 'number', description: 'Viewport y of that drop zone; give with x.' },
      clickIndicators: { type: 'boolean', description: 'Draw an orange ring where a point was clicked; true when omitted.' },
      dragPaths: { type: 'boolean', description: 'Draw a red arrow along each drag; true when omitted.' },
      actionLabels: { type: 'boolean', description: 'Label each frame with its action; true when omitted.' },
      progressBar: { type: 'boolean', description: 'Draw an orange progress bar along the bottom; true when omitted.' },
      watermark: { type: 'boolean', description: 'Draw a small DeepSeek Harness mark in the bottom-right corner; true when omitted.' },
      quality: {
        type: 'integer',
        description: `Palette quality, ${String(GIF_QUALITY.min)} (finest, largest file) to ${String(GIF_QUALITY.max)} (coarsest); ${String(GIF_QUALITY.default)} when omitted.`,
      },
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              action: { type: 'string', required: true },
              recording: { type: 'boolean', required: true },
              frames: { type: 'integer', required: true },
              dropped: { type: 'integer' },
              path: { type: 'string' },
              bytes: { type: 'integer' },
              to: { type: 'string' },
              url: { type: 'string' },
              note: { type: 'string' },
            },
          },
          BLOCKED_SCHEMA,
          ERROR_SCHEMA,
        ],
      },
      render: renderJson,
    },
    execute: async (args: GifArgs) => {
      if ((args.x === undefined) !== (args.y === undefined)) return { error: 'give both x and y, or neither' }
      const name = args.filename ?? `recording-${new Date().toISOString().replaceAll(':', '-')}.gif`
      if (!/^[^/\\]{1,128}\.gif$/u.test(name)) return { error: 'filename must be a plain file name ending in .gif, without / or \\' }
      const quality = args.quality ?? GIF_QUALITY.default
      if (quality < GIF_QUALITY.min || quality > GIF_QUALITY.max) return { error: `quality takes ${String(GIF_QUALITY.min)} to ${String(GIF_QUALITY.max)}` }
      return await guarded(deps, `${args.action === 'export' ? 'exporting' : 'recording'} the GIF`, async () => {
        const state = (): { action: string; recording: boolean; frames: number; dropped?: number } => ({
          action: args.action, recording: recorder.recording, frames: recorder.frames.length,
          ...recorder.dropped === 0 ? {} : { dropped: recorder.dropped },
        })
        if (args.action === 'clear') {
          recorder.clear()
          return state()
        }
        if (args.action === 'start_recording') {
          recorder.start()
          await recorder.capture(await deps.browser.page(args.tab))
          deps.log.info('headless-browser: started a GIF recording')
          return state()
        }
        if (args.action === 'stop_recording') {
          await recorder.capture(await deps.browser.page(args.tab))
          recorder.stop()
          return state()
        }
        const [first, ...rest] = recorder.frames
        if (first === undefined) return { error: 'nothing is recorded; start a recording, act, and stop it first' }
        const gif = await renderGif([first, ...rest], {
          clickIndicators: args.clickIndicators !== false,
          dragPaths: args.dragPaths !== false,
          actionLabels: args.actionLabels !== false,
          progressBar: args.progressBar !== false,
          watermark: args.watermark !== false,
        }, quality)
        await mkdir(deps.snapshotDir, { recursive: true })
        const path = join(deps.snapshotDir, name)
        await writeFile(path, gif)
        deps.log.info('headless-browser: exported a %d-frame GIF of %d bytes', recorder.frames.length, gif.length)
        const saved = { ...state(), path, bytes: gif.length }
        if (args.x === undefined || args.y === undefined) return saved
        const point = { x: args.x, y: args.y }
        const outcome = await deps.browser.dropFile(point, { name, mimeType: 'image/gif', buffer: gif }, args.tab)
        return { ...saved, to: `point (${String(point.x)}, ${String(point.y)})`, url: outcome.url, ...outcomeFields(outcome.url, outcome) }
      })
    },
    presentCall: args => ({ card: 'generic', title: `${args.action.charAt(0).toUpperCase()}${args.action.slice(1)} the GIF recording`, kind: 'execute' }),
  }))
}
