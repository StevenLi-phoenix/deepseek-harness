/**
 * Bounded, Session-keyed access to job-browser screenshots; no path is opened for reading.
 *
 * Each Session keeps its own newest images, so one job worker's screenshots never push out another's: five workers
 * answering CAPTCHAs side by side each take a screenshot every few seconds. An identifier is looked up with or without
 * its `.png` suffix and surrounding whitespace, because models drop the suffix as a file extension: on 2026-12-06 all 21
 * failed `read_image` calls of the job workers named a snapshot without it, and all 25 that kept it succeeded.
 *
 * @module @deepseek-ai/dsh-headless-browser/job-snapshots
 */
import { randomUUID } from 'node:crypto'

/** Most images one Session keeps; its oldest go first. */
export const MAX_SESSION_SNAPSHOTS = 16
/** Most bytes all Sessions' images take together; the oldest image of any Session goes first. */
export const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024
/** Largest single image. */
const MAX_IMAGE_BYTES = 32 * 1024 * 1024

const PREFIX = 'job-snapshot:'
const SUFFIX = '.png'

/**
 * The key an identifier names: its UUID part, without the prefix, the suffix, or whitespace around it.
 * @param id - an identifier as a caller wrote it.
 * @returns the key, or undefined when it is not a snapshot identifier.
 */
function keyOf(id: string): string | undefined {
  const trimmed = id.trim()
  if (!trimmed.startsWith(PREFIX)) return undefined
  const rest = trimmed.slice(PREFIX.length)
  return rest.endsWith(SUFFIX) ? rest.slice(0, -SUFFIX.length) : rest
}

/** Stores only screenshot bytes supplied by the owned browser. */
export class JobSnapshots {
  /** Every image by key, oldest first. */
  readonly #images = new Map<string, { readonly owner: string; readonly data: Buffer }>()
  #bytes = 0

  /**
   * Retain a screenshot for one Session, evicting that Session's oldest images past {@link MAX_SESSION_SNAPSHOTS} and then
   * the oldest images of any Session past {@link MAX_SNAPSHOT_BYTES}.
   * @param owner - trusted Session key.
   * @param data - newly captured PNG.
   * @returns the opaque identifier for later retrieval, `job-snapshot:<uuid>.png`.
   * @throws Error - when the image alone exceeds 32 MB.
   */
  add(owner: string, data: Buffer): string {
    if (data.length > MAX_IMAGE_BYTES) throw new Error('The browser snapshot is too large; capture the viewport instead.')
    const key = randomUUID()
    this.#images.set(key, { owner, data })
    this.#bytes += data.length
    let excess = -MAX_SESSION_SNAPSHOTS
    for (const image of this.#images.values()) if (image.owner === owner) excess += 1
    for (const [stale, image] of this.#images) {
      if (excess <= 0) break
      if (image.owner !== owner) continue
      this.#delete(stale, image.data)
      excess -= 1
    }
    for (const [stale, image] of this.#images) {
      if (this.#bytes <= MAX_SNAPSHOT_BYTES) break
      this.#delete(stale, image.data)
    }
    return `${PREFIX}${key}${SUFFIX}`
  }

  /**
   * Look up a retained screenshot, visible only to the Session that stored it.
   * @param owner - trusted Session key.
   * @param id - the identifier `add` returned, with or without its `.png` suffix.
   * @returns the PNG bytes, or undefined when the id is unknown, evicted, or owned by another Session.
   */
  get(owner: string, id: string): Buffer | undefined {
    const key = keyOf(id)
    const image = key === undefined ? undefined : this.#images.get(key)
    return image?.owner === owner ? image.data : undefined
  }

  /** Drop references to screenshot bytes on disposal. */
  clear(): void {
    this.#images.clear()
    this.#bytes = 0
  }

  #delete(key: string, data: Buffer): void {
    this.#images.delete(key)
    this.#bytes -= data.length
  }
}
