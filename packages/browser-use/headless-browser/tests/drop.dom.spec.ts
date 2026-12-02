// @vitest-environment jsdom

/**
 * Dropping a file at a point: which element receives the drag events, what the
 * drop carries, and when the page did not take it. jsdom has no layout, no
 * DataTransfer, and no DragEvent, so this spec supplies the point lookup and
 * minimal versions of both; the Chromium pass is in input.browser.spec.ts.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { dropAt } from '../src/drop.ts'

/** The files one stand-in transfer carries. */
class FakeTransfer {
  readonly files: File[] = []
  readonly items = { add: (file: File): void => { this.files.push(file) } }
}

/** A drag event that keeps the transfer it was given. */
class FakeDragEvent extends Event {
  readonly dataTransfer: FakeTransfer
  constructor(type: string, init: EventInit & { dataTransfer: FakeTransfer }) {
    super(type, init)
    this.dataTransfer = init.dataTransfer
  }
}

let under: Element | null = null

beforeAll(() => {
  Object.assign(globalThis, { DataTransfer: FakeTransfer, DragEvent: FakeDragEvent })
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => under })
})

afterAll(() => {
  Reflect.deleteProperty(globalThis, 'DataTransfer')
  Reflect.deleteProperty(globalThis, 'DragEvent')
  Reflect.deleteProperty(document, 'elementFromPoint')
})

afterEach(() => {
  document.body.innerHTML = ''
  under = null
})

const FILE = { x: 40, y: 60, name: 'shot.png', type: 'image/png', data: Buffer.from('png-bytes').toString('base64') }

describe('dropping a file at a point', () => {
  it('fires dragenter, dragover, and drop on the element under the point, carrying the file', async () => {
    document.body.innerHTML = '<div id="zone"><span id="label">Drop here</span></div>'
    under = document.getElementById('label')
    const seen: string[] = []
    let dropped: File | undefined
    const zone = document.getElementById('zone')
    zone?.addEventListener('dragenter', (event) => { seen.push(event.type) })
    zone?.addEventListener('dragover', (event) => { seen.push(event.type); event.preventDefault() })
    zone?.addEventListener('drop', (event) => {
      seen.push(event.type)
      const transfer: unknown = Reflect.get(event, 'dataTransfer')
      if (transfer instanceof FakeTransfer) dropped = transfer.files[0]
    })
    expect(dropAt(FILE)).toBe(true)
    expect(seen).toEqual(['dragenter', 'dragover', 'drop'])
    expect(dropped?.name).toBe('shot.png')
    expect(dropped?.type).toBe('image/png')
    expect(await dropped?.text()).toBe('png-bytes')
  })

  it('reports no drop when nothing is under the point, or when no element accepts it', () => {
    expect(dropAt(FILE)).toBe(false)
    document.body.innerHTML = '<p id="text">Plain text</p>'
    under = document.getElementById('text')
    let dropped = false
    under?.addEventListener('drop', () => { dropped = true })
    expect(dropAt(FILE)).toBe(false)
    expect(dropped).toBe(false)
  })
})
