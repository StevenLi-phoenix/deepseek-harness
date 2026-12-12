/**
 * Persisted Session data: every event stays in memory, and writable data can
 * move the payloads of events outside the active context into compressed
 * blocks decoded on access ({@link PersistedSessionData.releaseColdPayloads});
 * writable data stores events through its persistence write handle when it owns one.
 * @module @deepseek-ai/dsh-session-data-persisted/data
 */

import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { CheckSessionLogResult, SessionId } from '@deepseek-ai/dsh-session'
import { buildForkCreation, ReadonlyArraySessionData, SESSION_DATA_SERVICE_UNAVAILABLE } from '@deepseek-ai/dsh-session-data'
import type { ColdPayloadRequest, ColdPayloadResult, SessionData, SessionForkOptions } from '@deepseek-ai/dsh-session-data'
import type { SessionHandle } from '@deepseek-ai/dsh-session-persistence'
import { ColdPayloadStore } from './cold.ts'

/**
 * Persisted data holding all persisted-data behavior: the creating service's
 * context, an optional persistence write handle with its stored count, and
 * `flush` and `close` serialized in call order (both do nothing without a
 * handle). The inherited `writable` flag alone separates read-only from
 * writable instances: this class is read-only and its `append` throws
 * `HarnessError` with code `SESSION_DATA_READONLY`; the writable
 * {@link PersistedSessionData} only overrides the flag. Capabilities that need
 * services resolved from the context (fork) attach here.
 * Opened for reading, it is a snapshot taken at open with `persistedEventCount`.
 */
export class ReadonlyPersistedSessionData extends ReadonlyArraySessionData {
  /** Creating service context, whose isolation domain resolves services at call time. */
  protected readonly ctx: Context
  /** Events read from storage, excluding in-memory interrupted-turn closers; only data opened for reading has it. */
  readonly persistedEventCount?: SessionLogOffset
  private readonly handle: SessionHandle | undefined
  private storedCount: number
  private queue: Promise<void> = Promise.resolve()
  /** Set by the first {@link close}; release passes stop once it is. */
  protected closing: Promise<void> | undefined

  /**
   * @param log - validated log; the data takes ownership of `log.events`.
   * @param ctx - the creating service's context.
   * @param options.handle - owned write handle, released by {@link close}; omitted without a persistence backend or for reading.
   * @param options.storedCount - number of leading events the handle already stores.
   * @param options.persistedEventCount - events read from storage, excluding in-memory interrupted-turn closers; read opens always pass it.
   */
  constructor(
    log: CheckSessionLogResult,
    ctx: Context,
    options: {
      readonly handle?: SessionHandle
      readonly storedCount?: number
      readonly persistedEventCount?: SessionLogOffset
    } = {},
  ) {
    super(log)
    this.ctx = ctx
    this.handle = options.handle
    this.storedCount = options.storedCount ?? 0
    if (options.persistedEventCount !== undefined) this.persistedEventCount = options.persistedEventCount
  }

  /**
   * Append to the owned handle only the events it has not stored: the seed,
   * inherited or resume markers, and recovery closers buffered before the
   * Session enters the store. Live events committed after entry are stored by
   * the persistence backend's `session/event` listener through the same
   * handle, so flushing after entry can append that batch a second time.
   * Does nothing without a handle.
   * @returns a promise that settles after the buffered prefix reaches the handle.
   */
  override flush(): Promise<void> {
    const handle = this.handle
    if (handle === undefined) return Promise.resolve()
    return this.serial(async () => {
      const suffix = this.snapshotEvents(SessionLogOffset(this.storedCount))
      if (suffix.length > 0) await handle.append(suffix)
      this.storedCount += suffix.length
    })
  }

  override close(): Promise<void> {
    const handle = this.handle
    if (handle === undefined) return this.closing ??= Promise.resolve()
    return this.closing ??= this.serial(() => handle.close())
  }

  /**
   * Create the fork child through the `sessionData` service of this context's domain.
   * @throws `HarnessError` with code `SESSION_DATA_SERVICE_UNAVAILABLE` when the domain has no `sessionData` service.
   */
  override async fork(childId: SessionId, options: SessionForkOptions): Promise<SessionData> {
    const { header, options: creation } = buildForkCreation(this, childId, options)
    const service = this.ctx.get('sessionData')
    if (service === undefined) {
      throw new HarnessError(
        `session "${this.header.id}" data cannot reach service "sessionData" in its context`,
        SESSION_DATA_SERVICE_UNAVAILABLE,
      )
    }
    return await service.create(header, creation)
  }

  /** Run `operation` after every earlier flush or close settles; a failure does not block later ones. */
  private serial(operation: () => Promise<void>): Promise<void> {
    const run = this.queue.then(operation)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }
}

/** Writable persisted data: {@link ReadonlyPersistedSessionData} with its `writable` flag set, and cold payloads. */
export class PersistedSessionData extends ReadonlyPersistedSessionData implements SessionData {
  private coldStore: ColdPayloadStore | undefined

  protected override get writable(): boolean {
    return true
  }

  /**
   * Move the payloads of old events outside `request.keep` into zstd blocks;
   * see {@link SessionData.releaseColdPayloads}. One pass runs at a time and a
   * concurrent call joins it. Logs what each pass released and how many old
   * blocks readers decoded since the previous pass.
   */
  async releaseColdPayloads(request: ColdPayloadRequest): Promise<ColdPayloadResult> {
    if (this.closing !== undefined) return { released: 0, jsonBytes: 0, storedBytes: 0 }
    const store = this.coldStore ??= new ColdPayloadStore()
    const started = performance.now()
    let result: ColdPayloadResult
    try {
      result = await store.release(this.events, request, () => {
        this.eventsSnapshot = undefined
      })
    } catch (error: unknown) {
      // Entries swapped before the failure stay valid replacements; the rest stay resident.
      this.ctx.logger.warn(`session-data: session "${this.header.id}" cold payload pass failed: ${error instanceof Error ? error.message : String(error)}`)
      return { released: 0, jsonBytes: 0, storedBytes: 0 }
    }
    const decodes = store.takeDecodes()
    if (result.released > 0 || decodes > 0) {
      const mb = (bytes: number): string => (bytes / 1048576).toFixed(1)
      const total = store.stats()
      this.ctx.logger.info(
        `session-data: session "${this.header.id}" moved ${result.released} event payloads outside the active context into memory blocks `
        + `(${mb(result.jsonBytes)} MB JSON -> ${mb(result.storedBytes)} MB) in ${Math.round(performance.now() - started)} ms; `
        + `${total.events} of ${this.events.length} events cold (${mb(total.jsonBytes)} MB -> ${mb(total.storedBytes)} MB); `
        + `${decodes} cold blocks decoded for reads since the previous pass`,
      )
    }
    return result
  }
}
