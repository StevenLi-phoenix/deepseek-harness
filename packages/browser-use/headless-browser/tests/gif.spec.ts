/**
 * The GIF recording: what a recording keeps, the marks an export draws over
 * each frame, how long each frame shows, and the GIF sharp joins them into.
 */

import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { encodingOf, frameDelays, GIF_WIDTH, GifRecorder, MAX_GIF_FRAMES, overlaySvg, renderGif, type GifFrame, type GifMarks } from '../src/gif.ts'

const ALL: GifMarks = { clickIndicators: true, dragPaths: true, actionLabels: true, progressBar: true, watermark: true }
const NONE: GifMarks = { clickIndicators: false, dragPaths: false, actionLabels: false, progressBar: false, watermark: false }
const PLACED = { scale: 0.5, left: 10, top: 0 }

/** A solid JPEG of one size, as a page screenshot would be. */
async function jpeg(width: number, height: number): Promise<Buffer> {
  return await sharp({ create: { width, height, channels: 3, background: '#3366cc' } }).jpeg().toBuffer()
}

describe('a recording', () => {
  it('keeps frames only while recording, up to its limit, and counts the actions it left out', async () => {
    let clock = 1_000
    const recorder = new GifRecorder(() => clock)
    const shots: unknown[] = []
    const page = { screenshot: async (options: unknown) => { shots.push(options); return Buffer.from('frame') } }
    await recorder.capture(page)
    expect(recorder.frames).toEqual([])
    recorder.start()
    expect(recorder.recording).toBe(true)
    await recorder.capture(page)
    clock = 2_000
    await recorder.capture(page, { label: 'Click #go', point: { x: 5, y: 6 } })
    expect(recorder.frames).toEqual([
      { image: Buffer.from('frame'), at: 1_000 },
      { image: Buffer.from('frame'), at: 2_000, action: { label: 'Click #go', point: { x: 5, y: 6 } } },
    ])
    expect(shots).toEqual([{ type: 'jpeg', quality: 70 }, { type: 'jpeg', quality: 70 }])
    recorder.stop()
    await recorder.capture(page)
    expect(recorder.frames).toHaveLength(2)
    recorder.start()
    for (let index = 0; index < MAX_GIF_FRAMES + 3; index += 1) await recorder.capture(page)
    expect(recorder.frames).toHaveLength(MAX_GIF_FRAMES)
    expect(recorder.dropped).toBe(3)
    recorder.clear()
    expect([recorder.recording, recorder.frames.length, recorder.dropped]).toEqual([false, 0, 0])
  })
})

describe('the marks over a frame', () => {
  it('draws a ring at a clicked point, an arrow along a drag, an escaped label, and the progress so far', () => {
    const click = overlaySvg({ label: 'Click <b> & co', point: { x: 100, y: 40 } }, 1, 4, { width: 400, height: 300 }, PLACED, ALL)
    expect(click).toContain('<circle cx="60" cy="20" r="14"')
    expect(click).toContain('>Click &lt;b&gt; &amp; co</text>')
    expect(click).toContain('<rect x="0" y="295" width="200" height="5"')
    expect(click).not.toContain('marker-end')
    const drag = overlaySvg({ label: 'Drag', point: { x: 0, y: 0 }, to: { x: 200, y: 100 } }, 0, 1, { width: 400, height: 300 }, PLACED, ALL)
    expect(drag).toContain('<path d="M 10 0 L 110 50"')
    expect(drag).not.toContain('<circle')
    const long = overlaySvg({ label: 'x'.repeat(100) }, 0, 1, { width: 400, height: 300 }, PLACED, ALL)
    expect(long).toContain(`>${'x'.repeat(79)}…</text>`)
    expect(long).toContain('width="384" height="26"')
    expect(click).toContain('text-anchor="end"')
    expect(click).toContain('>DeepSeek Harness</text>')
  })

  it('draws nothing it was told to leave out, and no action marks on a frame without an action', () => {
    const empty = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"></svg>'
    expect(overlaySvg({ label: 'Drag', point: { x: 0, y: 0 }, to: { x: 1, y: 1 } }, 0, 1, { width: 400, height: 300 }, PLACED, NONE)).toBe(empty)
    expect(overlaySvg({ label: 'Click', point: { x: 0, y: 0 } }, 0, 1, { width: 400, height: 300 }, PLACED, NONE)).toBe(empty)
    const marks = { ...NONE, actionLabels: true, clickIndicators: true }
    expect(overlaySvg(undefined, 0, 1, { width: 400, height: 300 }, PLACED, marks)).toBe(empty)
  })
})

describe('frame timing', () => {
  it('shows each frame until the next, between half a second and three, and holds the last for two', () => {
    const frame = (at: number): GifFrame => ({ image: Buffer.alloc(0), at })
    expect(frameDelays([frame(0), frame(100), frame(1_300), frame(9_000)])).toEqual([500, 1_200, 3_000, 2_000])
  })
})

describe('exporting a GIF', () => {
  it('joins the frames into one looping GIF no wider than the limit, fitting a frame of another size', async () => {
    const wide = await jpeg(1_280, 800)
    const narrow = await jpeg(390, 844)
    const gif = await renderGif([
      { image: wide, at: 0 },
      { image: narrow, at: 1_000, action: { label: 'Resize to 390x844' } },
      { image: wide, at: 2_000, action: { label: 'Click (640, 400)', point: { x: 640, y: 400 } } },
    ], ALL, 10)
    const meta = await sharp(gif, { animated: true }).metadata()
    expect(meta).toMatchObject({ format: 'gif', width: GIF_WIDTH, pages: 3, loop: 0, delay: [1_000, 1_000, 2_000] })
    expect(meta.pageHeight).toBe(500)
  })

  it('draws a coarser palette at a higher quality number, as Claude in Chrome\'s quality does', async () => {
    expect([encodingOf(1), encodingOf(10), encodingOf(30)]).toEqual([
      { colours: 256, interFrameMaxError: 0 }, { colours: 182, interFrameMaxError: 10 }, { colours: 16, interFrameMaxError: 32 },
    ])
    // A gradient has many more colours than a palette keeps, so the palette size shows in the file.
    const pixels = Buffer.alloc(128 * 128 * 3)
    for (let index = 0; index < 128 * 128; index += 1) {
      pixels.set([(index % 128) * 2, Math.floor(index / 128) * 2, (index * 7) % 256], index * 3)
    }
    const gradient = await sharp(pixels, { raw: { width: 128, height: 128, channels: 3 } }).jpeg().toBuffer()
    const frames: [GifFrame, ...GifFrame[]] = [{ image: gradient, at: 0 }]
    const fine = await renderGif(frames, NONE, 1)
    const coarse = await renderGif(frames, NONE, 30)
    expect(coarse.length).toBeLessThan(fine.length)
  })
})
