/**
 * Recording the browser's actions as an animated GIF, as Claude in Chrome's
 * gif_creator does: while a recording runs, every browser action that
 * succeeds adds a frame of the page it acted on, and an export draws each
 * frame's action on it (an orange ring where a point was clicked, a red arrow
 * along a drag, a label naming the action, a progress bar) and joins the
 * frames into one looping GIF. One recording covers the whole browser, as
 * Claude in Chrome's covers its tab group; frames are kept in memory until the
 * export or a clear.
 *
 * @module @deepseek-ai/dsh-headless-browser/gif
 */

import type sharpModule from 'sharp'
import { createLazyRequire } from '@deepseek-ai/dsh-lazy-require'
import type { ViewportPoint } from './session.ts'

/** Load sharp on the first export, so a browser that never exports never loads it. */
const requireSharp = createLazyRequire<typeof sharpModule>('sharp', import.meta.url)

/** Most frames one recording keeps; later actions are counted and left out. */
export const MAX_GIF_FRAMES = 100

/** Widest frame an export draws, in pixels; a wider page is scaled down to it. */
export const GIF_WIDTH = 800

/** JPEG quality of a kept frame. */
const FRAME_QUALITY = 70

/** Shortest and longest time a frame shows, in milliseconds, and how long the last one holds. */
const FRAME_MS = { min: 500, max: 3_000, last: 2_000 } as const

/** Longest action label drawn, in characters. */
const MAX_LABEL = 80

/** What one frame shows happening. */
export interface GifAction {
  /** A short name for the action, such as `Click #submit`. */
  readonly label: string
  /** The viewport point it acted at, for a ring or the start of a drag. */
  readonly point?: ViewportPoint
  /** Where a drag ended. */
  readonly to?: ViewportPoint
}

/** One kept frame. */
export interface GifFrame {
  /** The page as a JPEG. */
  readonly image: Buffer
  /** When it was taken, in milliseconds since the epoch. */
  readonly at: number
  /** The action that led to it; none for the first and last frames. */
  readonly action?: GifAction
}

/** Which marks an export draws on its frames. */
export interface GifMarks {
  readonly clickIndicators: boolean
  readonly dragPaths: boolean
  readonly actionLabels: boolean
  readonly progressBar: boolean
  /** A small "DeepSeek Harness" mark in the bottom-right corner, as Claude in Chrome's export marks its GIFs. */
  readonly watermark: boolean
}

/** The palette quality Claude in Chrome's export takes: 1 is the finest, 30 the coarsest. */
export const GIF_QUALITY = { min: 1, max: 30, default: 10 } as const

/**
 * How a quality trades detail for size: the palette shrinks from 256 colours at 1 to 16 at 30, and pixels that changed
 * less than the error between frames are kept from the frame before, from 0 at 1 to 32 at 30.
 * @param quality - the quality, from {@link GIF_QUALITY} min to max.
 * @returns the colours and the largest error between frames left unchanged.
 */
export function encodingOf(quality: number): { readonly colours: number; readonly interFrameMaxError: number } {
  const coarseness = (quality - GIF_QUALITY.min) / (GIF_QUALITY.max - GIF_QUALITY.min)
  return { colours: Math.round(256 - coarseness * 240), interFrameMaxError: Math.round(coarseness * 32) }
}

/** What a frame is taken from; a Playwright `Page` satisfies it. */
export interface FramePage {
  screenshot(options: { readonly type: 'jpeg'; readonly quality: number }): Promise<Buffer>
}

/** The browser's one recording. */
export class GifRecorder {
  #recording = false
  #frames: GifFrame[] = []
  #dropped = 0
  readonly #now: () => number

  /** @param now - the clock frames are stamped by. */
  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /** Whether actions add frames now. */
  get recording(): boolean {
    return this.#recording
  }

  /** The frames kept, oldest first. */
  get frames(): readonly GifFrame[] {
    return this.#frames
  }

  /** Actions left out because the recording held {@link MAX_GIF_FRAMES} frames already. */
  get dropped(): number {
    return this.#dropped
  }

  /** Start a new recording, discarding the frames of an earlier one. */
  start(): void {
    this.#recording = true
    this.#frames = []
    this.#dropped = 0
  }

  /** Stop adding frames; the frames stay until an export or a clear. */
  stop(): void {
    this.#recording = false
  }

  /** Stop and discard every frame. */
  clear(): void {
    this.stop()
    this.#frames = []
    this.#dropped = 0
  }

  /**
   * Add one frame of a page while recording.
   * @param page - the page the action acted on.
   * @param action - the action, or nothing for a frame of the page alone.
   */
  async capture(page: FramePage, action?: GifAction): Promise<void> {
    if (!this.#recording) return
    if (this.#frames.length >= MAX_GIF_FRAMES) {
      this.#dropped += 1
      return
    }
    const image = await page.screenshot({ type: 'jpeg', quality: FRAME_QUALITY })
    this.#frames.push({ image, at: this.#now(), ...action === undefined ? {} : { action } })
  }
}

/**
 * Escape text for an SVG text node.
 * @param text - the text.
 * @returns the text with `&`, `<`, and `>` escaped.
 */
function escapeXml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/** Where a frame sits in the GIF: its scale and the offsets that centre it. */
export interface FramePlacement {
  readonly scale: number
  readonly left: number
  readonly top: number
}

/**
 * The marks drawn over one frame, as SVG the size of the GIF.
 * @param action - the frame's action, if any.
 * @param index - the frame's position, from 0.
 * @param total - frames in the GIF.
 * @param size - the GIF's width and height.
 * @param placement - how the frame was scaled and placed, to map its points.
 * @param marks - which marks to draw.
 * @returns the SVG document.
 */
export function overlaySvg(
  action: GifAction | undefined,
  index: number,
  total: number,
  size: { readonly width: number; readonly height: number },
  placement: FramePlacement,
  marks: GifMarks,
): string {
  const x = (point: ViewportPoint): string => String(Math.round(point.x * placement.scale + placement.left))
  const y = (point: ViewportPoint): string => String(Math.round(point.y * placement.scale + placement.top))
  const parts: string[] = []
  const point = action?.point
  const to = action?.to
  if (point !== undefined && to === undefined && marks.clickIndicators) {
    parts.push(`<circle cx="${x(point)}" cy="${y(point)}" r="14" fill="#ff8c00" fill-opacity="0.35" stroke="#ff8c00" stroke-width="3"/>`)
  }
  if (point !== undefined && to !== undefined && marks.dragPaths) {
    parts.push('<defs><marker id="head" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto"><path d="M0,0 L10,4 L0,8 z" fill="#e53935"/></marker></defs>',
      `<path d="M ${x(point)} ${y(point)} L ${x(to)} ${y(to)}" stroke="#e53935" stroke-width="4" marker-end="url(#head)"/>`)
  }
  if (action !== undefined && marks.actionLabels) {
    const label = action.label.length > MAX_LABEL ? `${action.label.slice(0, MAX_LABEL - 1)}…` : action.label
    const width = Math.min(size.width - 16, label.length * 8 + 20)
    parts.push(`<rect x="8" y="8" rx="4" width="${String(width)}" height="26" fill="#000" fill-opacity="0.75"/>`,
      `<text x="18" y="26" font-family="system-ui, -apple-system, Segoe UI, sans-serif" font-size="14" fill="#fff">${escapeXml(label)}</text>`)
  }
  if (marks.watermark) {
    parts.push(`<text x="${String(size.width - 10)}" y="${String(size.height - 12)}" text-anchor="end" font-family="system-ui, -apple-system, Segoe UI, sans-serif" font-size="11" fill="#fff" fill-opacity="0.7" stroke="#000" stroke-opacity="0.4" stroke-width="0.5">DeepSeek Harness</text>`)
  }
  if (marks.progressBar) {
    parts.push(`<rect x="0" y="${String(size.height - 5)}" width="${String(Math.round(size.width * (index + 1) / total))}" height="5" fill="#ff8c00"/>`)
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${String(size.width)}" height="${String(size.height)}">${parts.join('')}</svg>`
}

/**
 * How long each frame shows: the time until the next one, held between {@link FRAME_MS} bounds, and a longer hold on
 * the last.
 * @param frames - the frames, oldest first.
 * @returns one delay per frame, in milliseconds.
 */
export function frameDelays(frames: readonly GifFrame[]): number[] {
  return frames.map((frame, index) => {
    const next = frames[index + 1]
    return next === undefined ? FRAME_MS.last : Math.min(FRAME_MS.max, Math.max(FRAME_MS.min, next.at - frame.at))
  })
}

/**
 * Draw the marks on every frame and join the frames into one looping GIF, sized by the first frame and at most
 * {@link GIF_WIDTH} wide; a frame of another size is scaled to fit and centred on black.
 * @param frames - the frames, oldest first; at least one.
 * @param marks - which marks to draw.
 * @param quality - the palette quality, from {@link GIF_QUALITY} min (finest) to max.
 * @returns the GIF.
 */
export async function renderGif(frames: readonly [GifFrame, ...GifFrame[]], marks: GifMarks, quality: number): Promise<Buffer> {
  const sharp = requireSharp()
  const first = await sharp(frames[0].image).metadata()
  const width = Math.min(GIF_WIDTH, first.width)
  const size = { width, height: Math.round(first.height * width / first.width) }
  // One frame at a time, so a long recording holds one decoded frame besides the compressed ones.
  const drawn: Buffer[] = []
  for (const [index, frame] of frames.entries()) {
    const { width: frameWidth, height: frameHeight } = await sharp(frame.image).metadata()
    const scale = Math.min(size.width / frameWidth, size.height / frameHeight)
    const placement = { scale, left: (size.width - frameWidth * scale) / 2, top: (size.height - frameHeight * scale) / 2 }
    const svg = overlaySvg(frame.action, index, frames.length, size, placement, marks)
    drawn.push(await sharp(frame.image)
      .resize(size.width, size.height, { fit: 'contain', background: '#000' })
      .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
      .png()
      .toBuffer())
  }
  // sharp joins two images or more; one frame is a still GIF.
  const [only, ...more] = drawn
  const joined = more.length === 0 ? sharp(only) : sharp(drawn, { join: { animated: true } })
  return await joined.gif({ delay: frameDelays(frames), loop: 0, ...encodingOf(quality) }).toBuffer()
}
