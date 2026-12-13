/**
 * The service's own memory in its log: one line every five minutes with V8's
 * used heap against its limit, the heap right after the latest full
 * collection, the memory outside the heap, and the resident size, so heap
 * pressure shows before V8 stops the process with "Reached heap limit". The
 * line is a warning from {@link HEAP_WARN_RATIO} of the limit.
 *
 * The used heap counts garbage V8 has not collected yet; with a limit of
 * several gigabytes it collects late, so the used figure can be twice what is
 * live. The heap right after a full (mark-compact) collection is what the
 * service actually holds.
 */

import { constants, PerformanceObserver } from 'node:perf_hooks'
import { getHeapStatistics } from 'node:v8'
import type { SamplerLogger } from './sampler.ts'

/** Milliseconds between two heap lines. */
export const HEAP_LOG_INTERVAL_MS = 300_000

/** Share of V8's heap limit from which the line is logged as a warning. */
export const HEAP_WARN_RATIO = 0.85

/** What one heap line reads; tests replace the probes. */
export interface HeapProbes {
  /** V8's used heap and its limit, in bytes. */
  readonly heap: () => { readonly used: number; readonly limit: number }
  /** Resident size and the memory outside V8's heap, in bytes. */
  readonly memory: () => { readonly rss: number; readonly external: number; readonly arrayBuffers: number }
  /** Start following full collections; the running process's probes do, test probes need not. */
  readonly live?: () => LiveHeapWatch
}

/** The used heap right after one full collection, and when it was read. */
export interface LiveHeap {
  readonly used: number
  readonly at: number
}

/** The `detail` of a `gc` performance entry: the kind of collection. */
interface GcDetail {
  readonly kind: number
}

/** A running watch of full collections. */
export interface LiveHeapWatch {
  /** The reading after the latest full collection, or nothing before the first. */
  readonly last: () => LiveHeap | undefined
  readonly stop: () => void
}

/**
 * Whether a batch of `gc` performance entries includes a full (mark-compact) collection.
 * @param entries - the entries one observer callback received.
 * @returns true when one of them is a major collection.
 */
export function includesFullCollection(entries: readonly object[]): boolean {
  return entries.some(entry => (Reflect.get(entry, 'detail') as GcDetail).kind === constants.NODE_PERFORMANCE_GC_MAJOR)
}

/**
 * Read the used heap after every full (mark-compact) collection.
 * @param read - the used heap in bytes; V8's by default.
 * @param now - the clock in milliseconds.
 * @returns the watch; it holds no timer and does not keep the process alive.
 */
export function watchFullCollections(
  read: () => number = () => getHeapStatistics().used_heap_size,
  now: () => number = Date.now,
): LiveHeapWatch {
  let last: LiveHeap | undefined
  const observer = new PerformanceObserver((list) => {
    if (includesFullCollection(list.getEntries())) last = { used: read(), at: now() }
  })
  observer.observe({ entryTypes: ['gc'] })
  return { last: () => last, stop: () => { observer.disconnect() } }
}

/** The running process's probes. */
export const NODE_HEAP_PROBES: HeapProbes = {
  heap: () => {
    const statistics = getHeapStatistics()
    return { used: statistics.used_heap_size, limit: statistics.heap_size_limit }
  },
  memory: () => {
    const usage = process.memoryUsage()
    return { rss: usage.rss, external: usage.external, arrayBuffers: usage.arrayBuffers }
  },
  live: () => watchFullCollections(),
}

/**
 * Build one heap line.
 * @param probes - where the numbers come from.
 * @param live - the reading after the latest full collection, when one is followed.
 * @param now - the clock in milliseconds, for the reading's age.
 * @returns the level and the text of the line.
 */
export function heapLine(
  probes: HeapProbes,
  live?: LiveHeapWatch,
  now: number = Date.now(),
): { readonly level: 'info' | 'warn'; readonly message: string } {
  const { used, limit } = probes.heap()
  const { rss, external, arrayBuffers } = probes.memory()
  const mb = (bytes: number): string => (bytes / 1048576).toFixed(0)
  const share = limit > 0 ? used / limit : 0
  let after = ''
  if (live !== undefined) {
    const last = live.last()
    after = last === undefined
      ? '; no full collection yet'
      : `; ${mb(last.used)} MB live after the last full collection (${Math.round((now - last.at) / 1000)} s ago)`
  }
  return {
    level: share >= HEAP_WARN_RATIO ? 'warn' : 'info',
    message: `sysmon: service heap ${mb(used)} MB used of ${mb(limit)} MB limit (${Math.round(share * 100)}%)${after}; `
      + `outside the heap ${mb(external)} MB (array buffers ${mb(arrayBuffers)} MB); resident ${mb(rss)} MB`,
  }
}

/**
 * Log a heap line now and every `intervalMs`; the timer never keeps the process alive.
 * @param logger - where the lines go.
 * @param probes - where the numbers come from.
 * @param intervalMs - milliseconds between lines.
 * @returns a function that stops the lines.
 */
export function startHeapLog(
  logger: SamplerLogger,
  probes: HeapProbes = NODE_HEAP_PROBES,
  intervalMs: number = HEAP_LOG_INTERVAL_MS,
): () => void {
  const live = probes.live?.()
  const log = (): void => {
    const { level, message } = heapLine(probes, live)
    logger[level](message)
  }
  log()
  const timer = setInterval(log, intervalMs)
  timer.unref()
  return () => {
    clearInterval(timer)
    live?.stop()
  }
}
