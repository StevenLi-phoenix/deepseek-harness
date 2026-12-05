/**
 * Automatic per-Session GIFs over a fake page and a fake renderer in a
 * temporary directory: one segment per Session, frames on disk until written,
 * a turn end, an idle Session, a full segment, closing, recovering what an
 * earlier run left unwritten, and the list, read, and delete the routes and
 * the retention use.
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_GIF_FRAMES, type GifFrame } from '../src/gif.ts'
import { GIF_IDLE_MS, SessionGifs } from '../src/session-gifs.ts'

const roots: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A page whose screenshots are numbered, or that fails. */
function fakePage(fail = false) {
  let shots = 0
  return {
    screenshot: async () => {
      if (fail) throw new Error('page closed')
      shots += 1
      return Buffer.from(`jpeg-${String(shots)}`)
    },
  }
}

function setup(options: { readonly render?: (frames: readonly GifFrame[]) => Promise<Buffer> } = {}) {
  const dir = join(mkdtempSync(join(tmpdir(), 'dsh-gifs-')), 'gifs')
  roots.push(dir)
  let now = 1_000_000
  const rendered: GifFrame[][] = []
  const infos: unknown[][] = []
  const warnings: unknown[][] = []
  const written = vi.fn()
  const make = (): SessionGifs => new SessionGifs({
    dir,
    log: { info: (...args: unknown[]) => { infos.push(args) }, warn: (...args: unknown[]) => { warnings.push(args) } },
    onWritten: written,
    now: () => now,
    render: async (frames) => {
      rendered.push([...frames])
      return await (options.render?.(frames) ?? Promise.resolve(Buffer.from(`GIF89a-${String(frames.length)}`)))
    },
  })
  return { dir, rendered, infos, warnings, written, make, gifs: make(), at: (time: number) => { now = time } }
}

const click = { label: 'Click #next', point: { x: 1, y: 2 } }

describe('automatic GIFs', () => {
  it('keeps each Session\'s frames on disk and writes them as one GIF when its turn ends', async () => {
    const bench = setup()
    const page = fakePage()
    await bench.gifs.capture('session/a', page, click)
    bench.at(1_000_500)
    await bench.gifs.capture('session/a', page, { label: 'Type into #name' })
    await bench.gifs.capture('session-b', page, { label: 'Open https://example.com/' })
    expect(readdirSync(bench.dir).filter(entry => entry.endsWith('.frames'))).toHaveLength(2)
    await bench.gifs.end('session/a', 'turn')
    await bench.gifs.end('nobody', 'turn')
    expect(bench.rendered[0]?.map(frame => [frame.image.toString(), frame.at, frame.action?.label])).toEqual([
      ['jpeg-1', 1_000_000, 'Click #next'],
      ['jpeg-2', 1_000_500, 'Type into #name'],
    ])
    const [gif] = await bench.gifs.list()
    expect(gif).toMatchObject({ owner: 'session/a', startedAt: 1_000_000, endedAt: 1_000_500, frames: 2, bytes: 8, end: 'turn' })
    expect(gif?.id.startsWith('session_a-')).toBe(true)
    expect((await bench.gifs.read(gif?.id ?? ''))?.toString()).toBe('GIF89a-2')
    expect(existsSync(join(bench.dir, `${gif?.id ?? ''}.frames`))).toBe(false)
    expect(bench.written).toHaveBeenCalledTimes(1)
    expect(bench.infos).toContainEqual([expect.stringContaining('wrote the automatic GIF'), gif?.id, 'session/a', 2, 8, expect.any(Number), 'turn'])
  })

  it('writes a segment out after an idle stretch, and starts another when one is full', async () => {
    vi.useFakeTimers()
    const bench = setup()
    const page = fakePage()
    for (let index = 0; index <= MAX_GIF_FRAMES; index += 1) await bench.gifs.capture('a', page, click)
    await bench.gifs.end('nobody', 'turn')
    expect(bench.rendered.map(frames => frames.length)).toEqual([MAX_GIF_FRAMES])
    await vi.advanceTimersByTimeAsync(GIF_IDLE_MS)
    await bench.gifs.end('nobody', 'turn')
    expect(bench.rendered.map(frames => frames.length)).toEqual([MAX_GIF_FRAMES, 1])
    expect((await bench.gifs.list()).map(gif => gif.end).sort()).toEqual(['full', 'idle'])
  })

  it('writes every segment on close and takes no frame after it', async () => {
    const bench = setup()
    await bench.gifs.capture('a', fakePage(), click)
    await bench.gifs.close()
    await bench.gifs.capture('a', fakePage(), click)
    expect((await bench.gifs.list()).map(gif => gif.end)).toEqual(['close'])
    expect(readdirSync(bench.dir).filter(entry => entry.endsWith('.frames'))).toEqual([])
  })

  it('renders what an earlier run left unwritten, leaves this run\'s segments, and deletes one without facts', async () => {
    const bench = setup()
    const page = fakePage()
    await bench.gifs.capture('a', page, click)
    const next = bench.make()
    await next.capture('b', page, click)
    mkdirSync(join(bench.dir, 'broken.frames'))
    // A line a crash cut short and a frame whose image is gone are left out.
    const [left] = readdirSync(bench.dir).filter(entry => entry.startsWith('a-'))
    writeFileSync(join(bench.dir, left ?? '', 'actions.jsonl'), `${readFileSync(join(bench.dir, left ?? '', 'actions.jsonl'), 'utf8')}{"index":5,"at":1}\n{"cut`)
    await next.recover()
    expect((await next.list()).map(gif => [gif.owner, gif.end])).toEqual([['a', 'restart']])
    expect(readdirSync(bench.dir).filter(entry => entry.endsWith('.frames'))).toEqual([expect.stringMatching(/^b-/u)])
    expect(next.dir).toBe(bench.dir)
    expect(bench.warnings).toContainEqual([expect.stringContaining('has no readable facts'), 'broken', expect.any(String)])
  })

  it('deletes a segment whose frames are all gone without writing a GIF', async () => {
    const bench = setup()
    await bench.gifs.capture('a', fakePage(), click)
    const [left] = readdirSync(bench.dir)
    rmSync(join(bench.dir, left ?? '', 'actions.jsonl'))
    await bench.gifs.end('a', 'turn')
    expect(readdirSync(bench.dir)).toEqual([])
    expect(bench.written).not.toHaveBeenCalled()
  })

  it('keeps the frames when a render fails, and skips a frame the page could not give', async () => {
    const bench = setup({ render: () => Promise.reject(new Error('sharp failed')) })
    await bench.gifs.capture('a', fakePage(true), click)
    expect(bench.warnings).toContainEqual([expect.stringContaining('was not kept'), 'a', 'page closed'])
    await bench.gifs.capture('a', fakePage(), click)
    await bench.gifs.end('a', 'turn')
    expect(bench.warnings).toContainEqual([expect.stringContaining('writing the automatic GIF'), expect.any(String), 'sharp failed'])
    expect(readdirSync(bench.dir).filter(entry => entry.endsWith('.frames'))).toHaveLength(1)
  })

  it('lists, sizes, and deletes written GIFs, refusing an id that is not one and leaving out an unreadable file', async () => {
    const bench = setup()
    expect(await bench.gifs.list()).toEqual([])
    await bench.gifs.capture('a', fakePage(), click)
    await bench.gifs.end('a', 'turn')
    writeFileSync(join(bench.dir, 'damaged.json'), '{')
    writeFileSync(join(bench.dir, 'other.json'), '{"id":"other"}')
    writeFileSync(join(bench.dir, 'plain.json'), 'null')
    const [gif] = await bench.gifs.list()
    expect(bench.warnings).toContainEqual([expect.stringContaining('cannot be read'), 'damaged.json', expect.any(String)])
    const [entry] = await bench.gifs.entries()
    expect(entry).toMatchObject({ id: gif?.id, endedAt: 1_000_000 })
    expect(entry?.bytes).toBeGreaterThan(gif?.bytes ?? 0)
    expect(await bench.gifs.read('../escape')).toBeUndefined()
    expect(await bench.gifs.read('missing')).toBeUndefined()
    await bench.gifs.remove('../escape')
    await bench.gifs.remove(gif?.id ?? '')
    expect(await bench.gifs.list()).toEqual([])
  })

  it('renders real frames with the tool\'s marks on its own clock, and recovers nothing from a directory that is not there', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'dsh-gifs-real-')), 'gifs')
    roots.push(dir)
    const warnings: unknown[][] = []
    const gifs = new SessionGifs({ dir, log: { info: () => {}, warn: (...args: unknown[]) => { warnings.push(args) } } })
    await gifs.recover()
    const frame = async (colour: string): Promise<Buffer> => await sharp({
      create: { width: 320, height: 200, channels: 3, background: colour },
    }).jpeg().toBuffer()
    const page = { screenshot: async () => await frame(page.next), next: '#204080' }
    await gifs.capture('real', page, click)
    page.next = '#802040'
    await gifs.capture('real', page, { label: 'Drag', point: { x: 10, y: 10 }, to: { x: 100, y: 50 } })
    await gifs.end('real', 'turn')
    await gifs.recover()
    const [written] = await gifs.list()
    const meta = await sharp(await gifs.read(written?.id ?? '')).metadata()
    expect(meta).toMatchObject({ format: 'gif', pages: 2, width: 320 })
    expect(written?.startedAt).toBeGreaterThan(0)
    expect(warnings).toEqual([])
  })
})
