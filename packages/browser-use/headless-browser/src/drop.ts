/**
 * Dropping a file onto a page at a viewport point, as Claude in Chrome's
 * upload_image does for a drop zone that has no file input (an editor that
 * takes an image dragged onto it): the element under the point receives
 * `dragenter`, `dragover`, and `drop` carrying the file, as from a person's
 * drag. The function runs inside the page; Playwright serialises it, so it may
 * reference nothing outside itself.
 *
 * @module @deepseek-ai/dsh-headless-browser/drop
 */

/** One file to drop, with its bytes as base64 so it crosses into the page as text. */
export interface DroppedFile {
  /** Viewport x in CSS pixels. */
  readonly x: number
  /** Viewport y in CSS pixels. */
  readonly y: number
  /** File name the page sees. */
  readonly name: string
  /** MIME type the page sees. */
  readonly type: string
  /** The file's bytes, base64. */
  readonly data: string
}

/**
 * Drop one file on the element under a point.
 * @param file - the point and the file.
 * @returns whether the page took the drop: false when no element is under the point, or none cancelled `dragover`,
 *   which is how a page says it accepts a drop there.
 */
export function dropAt(file: DroppedFile): boolean {
  const target = document.elementFromPoint(file.x, file.y)
  if (target === null) return false
  const bytes = Uint8Array.from(atob(file.data), character => character.charCodeAt(0))
  const transfer = new DataTransfer()
  transfer.items.add(new File([bytes], file.name, { type: file.type }))
  const fire = (type: string): boolean => target.dispatchEvent(new DragEvent(type, {
    bubbles: true, cancelable: true, composed: true, dataTransfer: transfer, clientX: file.x, clientY: file.y,
  }))
  fire('dragenter')
  // A drop zone cancels dragover to accept the drop; an uncancelled one takes nothing, as for a person's drag.
  if (fire('dragover')) return false
  fire('drop')
  return true
}
