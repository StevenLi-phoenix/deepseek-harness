/**
 * Automatic GIFs of each DSH Session's browser work, made by the host with no
 * tool call: every browser action a Session takes that `headless_browser_gif`
 * would frame adds a frame of the page it acted on, with the same marks that
 * tool's export draws (rings, drag arrows, action labels).
 * A Session's frames form one segment, written out as a GIF when its turn
 * ends, when it took no action for {@link GIF_IDLE_MS}, when the segment holds
 * {@link MAX_GIF_FRAMES} frames (the next action starts another), and when the
 * plugin closes.
 *
 * Frames go to disk as they are taken, so memory holds no frame between
 * actions, and one GIF renders at a time. A segment the service stopped before
 * writing is rendered on the next start; only a frame being written when the
 * process died is lost.
 *
 * On disk under the GIF directory: `<id>.gif` and `<id>.json` (its Session,
 * start, end, frames, and bytes) for each written segment, where the id starts
 * with the Session id; `<id>.frames/` holds a segment being recorded.
 *
 * @module @deepseek-ai/dsh-headless-browser/session-gifs
 */

import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { RetainedRecording, RetainedRecordings } from './audit.ts'
import { firstLine } from './error.ts'
import { GIF_QUALITY, MAX_GIF_FRAMES, renderGif, type FramePage, type GifAction, type GifFrame, type GifMarks } from './gif.ts'

/** How long a Session may take no browser action before its segment is written out, in milliseconds. */
export const GIF_IDLE_MS = 5 * 60_000

/** JPEG quality of a frame on disk. */
const FRAME_QUALITY = 70

/** The marks an automatic GIF draws: those `headless_browser_gif` draws by default. */
const MARKS: GifMarks = { clickIndicators: true, dragPaths: true, actionLabels: true, progressBar: true, watermark: true }

/** What wrote a segment out. */
export type GifEnd = 'turn' | 'idle' | 'full' | 'close' | 'restart'

/** One written GIF. */
export interface SessionGif {
  readonly id: string
  /** The DSH Session whose actions it shows. */
  readonly owner: string
  readonly startedAt: number
  readonly endedAt: number
  readonly frames: number
  /** The GIF file's bytes. */
  readonly bytes: number
  readonly end: GifEnd
}

/** A segment being recorded. */
interface Segment {
  readonly id: string
  readonly owner: string
  readonly startedAt: number
  frames: number
  timer: NodeJS.Timeout | undefined
}

/** What the automatic GIFs are built from. */
export interface SessionGifsOptions {
  readonly dir: string
  readonly log: Pick<Context['logger'], 'info' | 'warn'>
  /** Called after a GIF is written, so the retention can run. */
  readonly onWritten?: () => void
  readonly now?: () => number
  /** Renders the frames; {@link renderGif} by default. */
  readonly render?: (frames: readonly [GifFrame, ...GifFrame[]], marks: GifMarks, quality: number) => Promise<Buffer>
}

/** The id of a written GIF, as routes accept it. */
const GIF_ID = /^[A-Za-z0-9_-]{1,160}$/u

/**
 * The part of a Session id a file name may carry.
 * @param owner - the Session id.
 * @returns it with every character outside `[A-Za-z0-9_-]` replaced by `_`, at most 100 characters.
 */
function safeOwner(owner: string): string {
  return owner.replace(/[^A-Za-z0-9_-]/gu, '_').slice(0, 100)
}

/**
 * Whether a parsed value is a written GIF's facts.
 * @param value - the parsed file.
 * @returns true when it has every field.
 */
function isGif(value: unknown): value is SessionGif {
  if (typeof value !== 'object' || value === null) return false
  const fields = value as Record<string, unknown>
  return typeof fields['id'] === 'string' && typeof fields['owner'] === 'string' && typeof fields['endedAt'] === 'number'
    && typeof fields['startedAt'] === 'number' && typeof fields['bytes'] === 'number' && typeof fields['frames'] === 'number'
}

/** Each Session's automatic GIF, on disk. */
export class SessionGifs implements RetainedRecordings {
  readonly #dir: string
  readonly #log: Pick<Context['logger'], 'info' | 'warn'>
  readonly #onWritten: () => void
  readonly #now: () => number
  readonly #render: NonNullable<SessionGifsOptions['render']>
  readonly #segments = new Map<string, Segment>()
  /** Each Session's frame writes, in order. */
  readonly #chains = new Map<string, Promise<void>>()
  /** Segments of this run, which a recovery leaves alone. */
  readonly #mine = new Set<string>()
  #renders: Promise<void> = Promise.resolve()
  #closed = false

  /** @param options - the directory, the logger, and what runs after a write. */
  constructor(options: SessionGifsOptions) {
    this.#dir = options.dir
    this.#log = options.log
    this.#onWritten = options.onWritten ?? (() => {})
    this.#now = options.now ?? Date.now
    this.#render = options.render ?? renderGif
  }

  /** The directory the GIFs are written to. */
  get dir(): string {
    return this.#dir
  }

  /**
   * Add a frame of a page to a Session's segment, starting one when it has none; a full segment is written out first.
   * Frames of one Session are written in the order this is called.
   * @param owner - the Session.
   * @param page - the page the action acted on.
   * @param action - the action, as the frame labels it.
   */
  async capture(owner: string, page: FramePage, action: GifAction): Promise<void> {
    if (this.#closed) return
    const chain = (this.#chains.get(owner) ?? Promise.resolve()).then(async () => {
      const at = this.#now()
      const image = await page.screenshot({ type: 'jpeg', quality: FRAME_QUALITY })
      let segment = this.#segments.get(owner)
      if (segment !== undefined && segment.frames >= MAX_GIF_FRAMES) {
        this.#seal(segment, 'full')
        segment = undefined
      }
      segment ??= await this.#open(owner, at)
      const index = segment.frames
      segment.frames += 1
      const frames = join(this.#dir, `${segment.id}.frames`)
      await writeFile(join(frames, `${String(index).padStart(4, '0')}.jpg`), image)
      await appendFile(join(frames, 'actions.jsonl'), `${JSON.stringify({ index, at, action })}\n`)
      clearTimeout(segment.timer)
      const idle = segment
      // Sealing clears the timer, so one that fires finds its segment still open.
      segment.timer = setTimeout(() => { this.#seal(idle, 'idle') }, GIF_IDLE_MS).unref()
    }).catch((error: unknown) => {
      this.#log.warn('headless-browser: a frame of the automatic GIF of %s was not kept: %s', owner, firstLine(error))
    })
    this.#chains.set(owner, chain)
    await chain
  }

  /**
   * Write out a Session's segment once its frames so far are on disk; nothing when it has none.
   * @param owner - the Session.
   * @param end - what ended it.
   */
  async end(owner: string, end: GifEnd): Promise<void> {
    await this.#chains.get(owner)
    const segment = this.#segments.get(owner)
    if (segment !== undefined) this.#seal(segment, end)
    await this.#renders
  }

  /**
   * Write out every segment and stop taking frames.
   */
  async close(): Promise<void> {
    this.#closed = true
    await Promise.all([...this.#chains.values()])
    for (const segment of [...this.#segments.values()]) this.#seal(segment, 'close')
    await this.#renders
  }

  /**
   * Render the segments an earlier run left unwritten, as GIFs that ended at a restart.
   */
  async recover(): Promise<void> {
    for (const entry of await readdir(this.#dir).catch(() => [])) {
      if (!entry.endsWith('.frames')) continue
      const id = entry.slice(0, -'.frames'.length)
      if (this.#mine.has(id)) continue
      let meta: { owner: string; startedAt: number } | undefined
      try {
        // Written by this class alone, as this type.
        meta = JSON.parse(await readFile(join(this.#dir, entry, 'segment.json'), 'utf8')) as { owner: string; startedAt: number }
      } catch (error: unknown) {
        this.#log.warn('headless-browser: the unwritten automatic GIF %s has no readable facts and is deleted: %s', id, firstLine(error))
      }
      if (meta === undefined) await rm(join(this.#dir, entry), { recursive: true, force: true })
      else this.#queueRender({ id, owner: meta.owner, startedAt: meta.startedAt }, 'restart')
    }
    await this.#renders
  }

  /**
   * The written GIFs, newest first.
   * @returns their facts.
   */
  async list(): Promise<SessionGif[]> {
    const gifs: SessionGif[] = []
    for (const entry of await readdir(this.#dir).catch(() => [])) {
      if (!entry.endsWith('.json')) continue
      try {
        const parsed: unknown = JSON.parse(await readFile(join(this.#dir, entry), 'utf8'))
        if (isGif(parsed)) gifs.push(parsed)
      } catch (error: unknown) {
        this.#log.warn('headless-browser: the automatic GIF file %s cannot be read, so it is left out: %s', entry, firstLine(error))
      }
    }
    return gifs.sort((a, b) => b.startedAt - a.startedAt)
  }

  /**
   * One written GIF's bytes.
   * @param id - its id.
   * @returns the GIF, or nothing when no GIF has that id.
   */
  async read(id: string): Promise<Buffer | undefined> {
    if (!GIF_ID.test(id)) return undefined
    return await readFile(join(this.#dir, `${id}.gif`)).catch(() => undefined)
  }

  /**
   * The written GIFs as the retention counts them.
   * @returns each GIF's end and the bytes of its two files.
   */
  async entries(): Promise<RetainedRecording[]> {
    const listed = await this.list()
    // The facts file holds exactly the facts as JSON.
    return listed.map(gif => ({ id: gif.id, endedAt: gif.endedAt, bytes: gif.bytes + Buffer.byteLength(JSON.stringify(gif)) }))
  }

  /**
   * Delete one written GIF.
   * @param id - its id.
   */
  async remove(id: string): Promise<void> {
    if (!GIF_ID.test(id)) return
    await rm(join(this.#dir, `${id}.gif`), { force: true })
    await rm(join(this.#dir, `${id}.json`), { force: true })
  }

  /**
   * Start a Session's segment on disk.
   * @param owner - the Session.
   * @param at - when its first frame was taken.
   * @returns the segment.
   */
  async #open(owner: string, at: number): Promise<Segment> {
    const id = `${safeOwner(owner)}-${at.toString(36)}${randomBytes(3).toString('hex')}`
    const frames = join(this.#dir, `${id}.frames`)
    this.#mine.add(id)
    await mkdir(frames, { recursive: true })
    await writeFile(join(frames, 'segment.json'), JSON.stringify({ owner, startedAt: at }))
    const segment: Segment = { id, owner, startedAt: at, frames: 0, timer: undefined }
    this.#segments.set(owner, segment)
    return segment
  }

  /**
   * Stop adding to a segment and queue its rendering.
   * @param segment - the segment.
   * @param end - what ended it.
   */
  #seal(segment: Segment, end: GifEnd): void {
    clearTimeout(segment.timer)
    this.#segments.delete(segment.owner)
    this.#queueRender(segment, end)
  }

  /**
   * Render one segment after the renders queued before it, so one GIF's frames are in memory at a time.
   * @param segment - the segment's id, Session, and start.
   * @param end - what ended it.
   */
  #queueRender(segment: Pick<Segment, 'id' | 'owner' | 'startedAt'>, end: GifEnd): void {
    this.#renders = this.#renders.then(async () => {
      try {
        await this.#write(segment, end)
      } catch (error: unknown) {
        // The frames stay on disk, so the next start renders them again.
        this.#log.warn('headless-browser: writing the automatic GIF %s failed: %s', segment.id, firstLine(error))
      }
    })
  }

  /**
   * Render a segment's frames into its GIF and facts, then delete the frames.
   * @param segment - the segment's id, Session, and start.
   * @param end - what ended it.
   */
  async #write(segment: Pick<Segment, 'id' | 'owner' | 'startedAt'>, end: GifEnd): Promise<void> {
    const started = this.#now()
    const framesDir = join(this.#dir, `${segment.id}.frames`)
    const lines = await readFile(join(framesDir, 'actions.jsonl'), 'utf8').catch(() => '')
    const frames: GifFrame[] = []
    for (const line of lines.split('\n')) {
      if (line === '') continue
      let noted: { index: number; at: number; action: GifAction }
      try {
        // Written by this class alone, as this type; a line cut by a crash is left out.
        noted = JSON.parse(line) as typeof noted
      } catch (error: unknown) {
        void error
        continue
      }
      const image = await readFile(join(framesDir, `${String(noted.index).padStart(4, '0')}.jpg`)).catch(() => undefined)
      if (image !== undefined) frames.push({ image, at: noted.at, action: noted.action })
    }
    const [first, ...rest] = frames
    if (first === undefined) {
      await rm(framesDir, { recursive: true, force: true })
      return
    }
    const gif = await this.#render([first, ...rest], MARKS, GIF_QUALITY.default)
    const facts: SessionGif = {
      id: segment.id, owner: segment.owner, startedAt: segment.startedAt, endedAt: Math.max(...frames.map(frame => frame.at)),
      frames: frames.length, bytes: gif.length, end,
    }
    const target = join(this.#dir, `${segment.id}.gif`)
    await writeFile(`${target}.part`, gif)
    await rename(`${target}.part`, target)
    await writeFile(join(this.#dir, `${segment.id}.json`), JSON.stringify(facts))
    await rm(framesDir, { recursive: true, force: true })
    this.#log.info('headless-browser: wrote the automatic GIF %s of %s (%d frames, %d bytes, %d ms, %s)',
      segment.id, segment.owner, frames.length, gif.length, this.#now() - started, end)
    this.#onWritten()
  }
}
