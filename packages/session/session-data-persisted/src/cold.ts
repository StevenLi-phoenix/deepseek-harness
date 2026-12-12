/**
 * Cold payloads: the events of a long Session that left the model's active
 * context keep their envelope in memory, and their `data` moves into zstd
 * blocks decoded on access. A reader sees the same frozen JSON value as
 * before; only memory and the cost of reading old history change.
 * @module @deepseek-ai/dsh-session-data-persisted/cold
 */

import { promisify } from 'node:util'
import { constants as zlibConstants, zstdCompress, zstdDecompressSync } from 'node:zlib'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ColdPayloadRequest, ColdPayloadResult } from '@deepseek-ai/dsh-session-data'

const compress = promisify(zstdCompress)

/** Freeze a parsed JSON value and everything in it; JSON has no cycles. */
function freezeJson<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeJson(child)
    Object.freeze(value)
  }
  return value
}

/** Tunables of one {@link ColdPayloadStore}. */
export interface ColdPayloadOptions {
  /** Whether passes release anything; `DSH_COLD_PAYLOADS=0` switches it off. */
  readonly enabled: boolean
  /** Payloads whose JSON is shorter stay resident: their envelope would cost about as much. */
  readonly minBytes: number
  /** A block closes once its JSON reaches this size. */
  readonly blockBytes: number
  /** A block closes once it holds this many payloads. */
  readonly blockEvents: number
  /** Decoded blocks kept strongly, most recent first, so a scan over old history does not decode a block per event. */
  readonly decodedBlocks: number
}

/**
 * Defaults, with the environment's overrides.
 * @param env - environment to read `DSH_COLD_PAYLOADS` and `DSH_COLD_PAYLOAD_MIN_BYTES` from.
 * @returns the options a new store uses.
 */
export function coldPayloadOptions(env: NodeJS.ProcessEnv = process.env): ColdPayloadOptions {
  const whole = (value: string | undefined, fallback: number): number => {
    const parsed = value === undefined ? Number.NaN : Number(value)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback
  }
  return {
    enabled: env.DSH_COLD_PAYLOADS !== '0',
    minBytes: whole(env.DSH_COLD_PAYLOAD_MIN_BYTES, 1024),
    blockBytes: 1024 * 1024,
    blockEvents: 512,
    decodedBlocks: 4,
  }
}

/** One compressed run of payloads, in the order of its events. */
interface ColdBlock {
  readonly bytes: Buffer
  readonly count: number
  /** The decoded payloads while something still holds them. */
  decoded: WeakRef<readonly unknown[]> | undefined
}

/** Counters a store reports through its owner's log. */
export interface ColdPayloadStats {
  /** Payloads held in blocks. */
  readonly events: number
  /** Their serialized JSON size. */
  readonly jsonBytes: number
  /** Their compressed size. */
  readonly storedBytes: number
  /** Blocks decoded since the last {@link ColdPayloadStore.takeDecodes} call. */
  readonly decodes: number
}

/** Whether `event` has a plain, defined `data` field the store can move. */
function movable(event: SessionEvent): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(event, 'data')
  return descriptor !== undefined && descriptor.get === undefined && descriptor.value !== undefined
}

/**
 * Per-data store of cold payloads. One release pass runs at a time; the data
 * array and every other holder swap originals for replacements only while the
 * entry is still the original, so a pass racing a later one or a close changes nothing it should not.
 */
export class ColdPayloadStore {
  private readonly cold = new WeakSet<SessionEvent>()
  /** Seqs whose payload is too small to move, so later passes skip serializing them again. */
  private small = new Uint8Array(0)
  /** Strong references of the most recently read blocks, oldest first. */
  private readonly recent = new Map<ColdBlock, readonly unknown[]>()
  private running: Promise<ColdPayloadResult> | undefined
  private events = 0
  private jsonBytes = 0
  private storedBytes = 0
  private decodes = 0

  constructor(readonly options: ColdPayloadOptions = coldPayloadOptions()) {}

  /**
   * Whether `event` is a replacement this store made.
   * @param event - an event of the data's log.
   * @returns true for a replacement whose payload lives in a block.
   */
  isCold(event: SessionEvent): boolean {
    return this.cold.has(event)
  }

  /**
   * Totals of the payloads this store holds.
   * @returns counts and sizes since the store was created, and the decodes since the last {@link takeDecodes}.
   */
  stats(): ColdPayloadStats {
    return { events: this.events, jsonBytes: this.jsonBytes, storedBytes: this.storedBytes, decodes: this.decodes }
  }

  /**
   * Return and reset the number of blocks decoded since the last call.
   * @returns blocks decoded for reads since the previous call.
   */
  takeDecodes(): number {
    const count = this.decodes
    this.decodes = 0
    return count
  }

  /**
   * Run one release pass over `log`, or join the pass already running.
   * @param log - the data's own event array; entries before `request.residentFrom` may be swapped in place.
   * @param request - what stays resident and how other holders swap.
   * @param onSwap - called after each batch swapped in `log`, before `request.swap`.
   * @returns what the pass released; a concurrent call gets the running pass's outcome.
   */
  release(log: SessionEvent[], request: ColdPayloadRequest, onSwap: () => void): Promise<ColdPayloadResult> {
    this.running ??= this.pass(log, request, onSwap).finally(() => {
      this.running = undefined
    })
    return this.running
  }

  private async pass(log: SessionEvent[], request: ColdPayloadRequest, onSwap: () => void): Promise<ColdPayloadResult> {
    let released = 0
    let jsonBytes = 0
    let storedBytes = 0
    if (!this.options.enabled) return { released, jsonBytes, storedBytes }
    const end = Math.min(request.residentFrom, log.length)
    if (this.small.length < end) {
      const grown = new Uint8Array(Math.max(end, this.small.length * 2))
      grown.set(this.small)
      this.small = grown
    }
    let batch: SessionEvent[] = []
    let texts: string[] = []
    let batchBytes = 0
    const flush = async (): Promise<void> => {
      if (batch.length === 0) return
      const originals = batch
      const json = `[${texts.join(',')}]`
      batch = []
      texts = []
      batchBytes = 0
      const raw = Buffer.from(json, 'utf8')
      const bytes = await compress(raw, { params: { [zlibConstants.ZSTD_c_compressionLevel]: 3 } })
      const block: ColdBlock = { bytes, count: originals.length, decoded: undefined }
      const pairs: (readonly [SessionEvent, SessionEvent])[] = []
      for (const [index, original] of originals.entries()) {
        if (log[original.seq] !== original) continue
        const replacement = this.replacement(original, block, index)
        log[original.seq] = replacement
        pairs.push([original, replacement])
      }
      if (pairs.length === 0) return
      onSwap()
      request.swap(pairs)
      released += pairs.length
      jsonBytes += raw.length
      storedBytes += bytes.length
      this.events += pairs.length
      this.jsonBytes += raw.length
      this.storedBytes += bytes.length
    }
    for (let seq = 0; seq < end; seq++) {
      const event = log[seq]
      if (event === undefined || this.small[seq] === 1 || this.cold.has(event) || !movable(event)) continue
      if (request.keep(event.seq)) continue
      const text = JSON.stringify(event.data)
      if (text.length < this.options.minBytes) {
        this.small[seq] = 1
        continue
      }
      batch.push(event)
      texts.push(text)
      batchBytes += text.length
      if (batchBytes >= this.options.blockBytes || batch.length >= this.options.blockEvents) {
        await flush()
        // Yield between blocks: serializing runs on the main thread, compression in the thread pool.
        await new Promise<void>(resolve => setImmediate(resolve))
      }
    }
    await flush()
    return { released, jsonBytes, storedBytes }
  }

  /** Build the frozen replacement of `original`: the same fields in the same order, `data` decoded on access. */
  private replacement(original: SessionEvent, block: ColdBlock, index: number): SessionEvent {
    const replacement = {}
    for (const key of Object.keys(original)) {
      if (key === 'data') {
        Object.defineProperty(replacement, 'data', {
          enumerable: true,
          get: () => this.payload(block, index),
        })
      } else {
        Object.defineProperty(replacement, key, {
          enumerable: true,
          value: Reflect.get(original, key),
        })
      }
    }
    const event = Object.freeze(replacement) as SessionEvent
    this.cold.add(event)
    return event
  }

  /** Decode `block` unless it is still alive, keep it among the recent blocks, and return one payload. */
  private payload(block: ColdBlock, index: number): unknown {
    let decoded = block.decoded?.deref()
    if (decoded === undefined) {
      const parsed: unknown = JSON.parse(zstdDecompressSync(block.bytes).toString('utf8'))
      if (!Array.isArray(parsed) || parsed.length !== block.count) {
        throw new Error(`cold session payload block decoded to ${Array.isArray(parsed) ? parsed.length : typeof parsed} entries, expected ${block.count}`)
      }
      decoded = freezeJson(parsed as unknown[])
      block.decoded = new WeakRef(decoded)
      this.decodes += 1
    }
    // Map order is recency: re-insert on every read and drop the oldest past the limit.
    this.recent.delete(block)
    this.recent.set(block, decoded)
    for (const oldest of this.recent.keys()) {
      if (this.recent.size <= this.options.decodedBlocks) break
      this.recent.delete(oldest)
    }
    return decoded[index]
  }
}
