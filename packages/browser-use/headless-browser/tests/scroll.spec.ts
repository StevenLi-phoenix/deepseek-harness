/**
 * Scrolling over a scripted page: the wheel point, the distance, both edges,
 * pages shorter than the viewport, and a page that refuses to move. The model
 * keeps no page script, so this suite pins the position and page-height
 * arithmetic that stands in for `window.scrollY`. The CDP adapter's commands
 * are pinned here, and `browser.spec.ts` runs it against real Chromium.
 */

import type { CDPSession } from 'playwright-core'
import { describe, expect, it, vi } from 'vitest'
import { cdpScrollChannel, scrollPage, type ScrollChannel, type ScrollPosition, type ScrollViewportSize } from '../src/scroll.ts'

const SIZE: ScrollViewportSize = { width: 800, height: 600 }

/** A page whose scroll offset follows each wheel step, clamped to its edges. */
class FakeScrollPage implements ScrollChannel {
  scrollX = 0
  scrollY = 0
  pageWidth = 800
  pageHeight = 3_000
  viewportWidth = 800
  viewportHeight = 600
  readonly wheels: Array<{ x: number; y: number; deltaX?: number; deltaY: number }> = []
  /** Set false to model an element that keeps the wheel to itself. */
  movable = true

  async position(): Promise<ScrollPosition> {
    return {
      scrollX: this.scrollX,
      scrollY: this.scrollY,
      pageWidth: this.pageWidth,
      pageHeight: this.pageHeight,
      viewportWidth: this.viewportWidth,
      viewportHeight: this.viewportHeight,
    }
  }

  async wheel(x: number, y: number, deltaX: number, deltaY: number): Promise<void> {
    this.wheels.push({ x, y, ...deltaX === 0 ? {} : { deltaX }, deltaY })
    if (!this.movable) return
    this.scrollX = Math.max(0, Math.min(this.scrollX + deltaX, Math.max(0, this.pageWidth - this.viewportWidth)))
    this.scrollY = Math.max(0, Math.min(this.scrollY + deltaY, Math.max(0, this.pageHeight - this.viewportHeight)))
  }
}

describe('scrollPage', () => {
  it('scrolls by deltaY at the viewport centre and reports the resulting position', async () => {
    const page = new FakeScrollPage()
    const result = await scrollPage(page, { deltaY: 500 }, SIZE)
    expect(page.wheels).toEqual([{ x: 400, y: 300, deltaY: 500 }])
    expect(result).toEqual({
      x: 400,
      y: 300,
      scrollX: 0,
      scrollY: 500,
      pageHeight: 3_000,
      viewportHeight: 600,
      atTop: false,
      atBottom: false,
    })
  })

  it('scrolls the element under an explicit point, upward, without passing the top', async () => {
    const page = new FakeScrollPage()
    page.scrollY = 300
    const result = await scrollPage(page, { x: 30, y: 40, deltaY: -500 }, SIZE)
    expect(page.wheels).toEqual([{ x: 30, y: 40, deltaY: -500 }])
    expect(result).toMatchObject({ x: 30, y: 40, scrollY: 0, atTop: true, atBottom: false })
  })

  it('reports the current position without a wheel turn when deltaY is zero', async () => {
    const page = new FakeScrollPage()
    page.scrollY = 120
    const result = await scrollPage(page, { deltaY: 0 }, SIZE)
    expect(page.wheels).toEqual([])
    expect(result).toMatchObject({ scrollY: 120, atTop: false, atBottom: false })
  })

  it('reaches the bottom edge in wheel steps and says it is at the end', async () => {
    const page = new FakeScrollPage()
    const result = await scrollPage(page, { to: 'bottom' }, SIZE)
    expect(page.wheels.length).toBeGreaterThan(0)
    expect(page.wheels.reduce((sum, wheel) => sum + wheel.deltaY, 0)).toBe(2_400)
    expect(result).toMatchObject({ scrollY: 2_400, atBottom: true, atTop: false })
    expect(result.scrollY + result.viewportHeight).toBe(result.pageHeight)
  })

  it('reaches the top edge from the bottom', async () => {
    const page = new FakeScrollPage()
    page.scrollY = 2_400
    const result = await scrollPage(page, { to: 'top' }, SIZE)
    expect(page.wheels.length).toBeGreaterThan(0)
    expect(page.wheels.every(wheel => wheel.deltaY < 0)).toBe(true)
    expect(result).toMatchObject({ scrollY: 0, atTop: true, atBottom: false })
  })

  it('sends no wheel turn when the page is already at the requested edge', async () => {
    const page = new FakeScrollPage()
    expect(await scrollPage(page, { to: 'top' }, SIZE)).toMatchObject({ scrollY: 0, atTop: true })
    page.scrollY = 2_400
    expect(await scrollPage(page, { to: 'bottom' }, SIZE)).toMatchObject({ scrollY: 2_400, atBottom: true })
    expect(page.wheels).toEqual([])
  })

  it('scrolls across by deltaX, alone or with deltaY, and says whether it reached the left or right edge', async () => {
    const page = new FakeScrollPage()
    page.pageWidth = 2_000
    const across = await scrollPage(page, { deltaX: 500 }, SIZE)
    expect(page.wheels).toEqual([{ x: 400, y: 300, deltaX: 500, deltaY: 0 }])
    expect(across).toMatchObject({ scrollX: 500, scrollY: 0, atLeft: false, atRight: false })
    const both = await scrollPage(page, { deltaX: 5_000, deltaY: 200 }, SIZE)
    expect(both).toMatchObject({ scrollX: 1_200, scrollY: 200, atLeft: false, atRight: true })
    expect(await scrollPage(page, { deltaX: -5_000 }, SIZE)).toMatchObject({ scrollX: 0, atLeft: true, atRight: false })
    page.pageWidth = 600
    expect(await scrollPage(page, { deltaX: 100 }, SIZE)).toMatchObject({ scrollX: 0, atLeft: true, atRight: true })
    expect(await scrollPage(page, { deltaY: 100 }, SIZE)).not.toHaveProperty('atLeft')
  })

  it('treats a page shorter than the viewport as both edges at once', async () => {
    const page = new FakeScrollPage()
    page.pageHeight = 400
    const scrolled = await scrollPage(page, { deltaY: 300 }, SIZE)
    expect(scrolled).toMatchObject({ scrollY: 0, pageHeight: 400, atTop: true, atBottom: true })
    const bottom = await scrollPage(page, { to: 'bottom' }, SIZE)
    expect(bottom).toMatchObject({ scrollY: 0, atBottom: true })
  })

  it('retries one dropped wheel, then stops when the element keeps the scroll to itself', async () => {
    const page = new FakeScrollPage()
    page.movable = false
    const result = await scrollPage(page, { to: 'bottom' }, SIZE)
    expect(page.wheels).toHaveLength(2)
    expect(result).toMatchObject({ scrollY: 0, atBottom: false })
  })

  it('reports the position reached when a scroll never settles', async () => {
    let reads = 0
    const page: ScrollChannel = {
      async position() {
        reads += 1
        return { scrollX: 0, scrollY: reads, pageWidth: 800, pageHeight: 3_000, viewportWidth: 800, viewportHeight: 600 }
      },
      async wheel() {},
    }
    const result = await scrollPage(page, { deltaY: 100 }, SIZE)
    expect(result.scrollY).toBeGreaterThan(1)
    expect(result.atBottom).toBe(false)
  }, 10_000)
})

describe('cdpScrollChannel', () => {
  it('reads the position from the CSS layout metrics and turns the wheel with a mouseWheel event', async () => {
    const send = vi.fn().mockResolvedValueOnce({
      cssVisualViewport: { pageX: 12, pageY: 640, clientWidth: 1280, clientHeight: 800 },
      cssContentSize: { x: 0, y: 0, width: 1280, height: 4_200 },
    }).mockResolvedValueOnce({})
    const cdp: Partial<CDPSession> = { send }
    const channel = cdpScrollChannel(cdp as CDPSession)
    expect(await channel.position()).toEqual({
      scrollX: 12, scrollY: 640, pageWidth: 1280, pageHeight: 4_200, viewportWidth: 1280, viewportHeight: 800,
    })
    await channel.wheel(640, 400, 90, -360)
    expect(send.mock.calls).toEqual([
      ['Page.getLayoutMetrics'],
      ['Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 400, deltaX: 90, deltaY: -360, button: 'none', modifiers: 0 }],
    ])
  })
})
