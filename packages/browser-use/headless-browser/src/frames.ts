/**
 * The pages a tab embeds that a read, a selector, or an element tree reaches
 * into: an iCIMS or Greenhouse application shown inside a careers page.
 *
 * @module @deepseek-ai/dsh-headless-browser/frames
 */

import type { Frame, Page } from 'playwright-core'
import { firstLine } from './error.ts'
import { MAX_READ_FRAMES, MIN_FRAME_AREA, type FrameRef } from './read.ts'

/** One embedded page and the address and box a result names it by. */
export interface EmbeddedFrame {
  readonly frame: Frame
  readonly ref: FrameRef
}

/** How many embedded pages deep a selector, a read, or an element tree looks, as a point is followed. */
const MAX_FRAME_DEPTH = 3

/**
 * The http(s) pages a page embeds, down to {@link MAX_FRAME_DEPTH} levels, whether or not they have a box.
 * @param page - the tab's page.
 * Nested pages are walked as a point is followed (#65), so Garmin's page inside an iCIMS frame is reached.
 * @returns each embedded frame, in document order, a frame before the pages inside it.
 */
export function embeddedFrames(page: Page): Frame[] {
  const found: Frame[] = []
  const visit = (parent: Frame, depth: number): void => {
    for (const frame of parent.childFrames()) {
      if (!/^https?:/iu.test(frame.url())) continue
      found.push(frame)
      if (depth < MAX_FRAME_DEPTH) visit(frame, depth + 1)
    }
  }
  visit(page.mainFrame(), 1)
  return found
}

/**
 * The http(s) pages a page embeds, down to {@link MAX_FRAME_DEPTH} levels, with their box on screen; a frame that
 * detached while it was listed is left out. Garmin's legacy iCIMS shows its EEO disclosures in a garmin.icims.com
 * page inside the careers-garmin.icims.com application page, so a selector for those selects matched nothing when
 * only the main frame's own children were asked.
 * @param page - the tab's page.
 * @returns each embedded frame with an address and a box, in document order, a frame before the pages inside it.
 */
export async function childFrames(page: Page): Promise<EmbeddedFrame[]> {
  const found: EmbeddedFrame[] = []
  for (const frame of embeddedFrames(page)) {
    try {
      const box = await (await frame.frameElement()).boundingBox()
      if (box !== null) found.push({ frame, ref: { url: frame.url(), width: Math.round(box.width), height: Math.round(box.height) } })
    } catch (error: unknown) {
      void firstLine(error)
    }
  }
  return found
}

/**
 * The embedded pages big enough to hold a form, the ones a whole-page read lists:
 * at least {@link MIN_FRAME_AREA}, at most {@link MAX_READ_FRAMES}.
 * @param page - the tab's page.
 * @returns those frames, in document order.
 */
export async function formFrames(page: Page): Promise<EmbeddedFrame[]> {
  return (await childFrames(page)).filter(entry => entry.ref.width * entry.ref.height >= MIN_FRAME_AREA).slice(0, MAX_READ_FRAMES)
}
