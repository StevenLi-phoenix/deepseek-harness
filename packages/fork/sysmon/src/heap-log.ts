/**
 * The service's own memory in its log: one line every five minutes with V8's
 * used heap against its limit, the memory outside the heap, and the resident
 * size, so heap pressure shows before V8 stops the process with "Reached heap
 * limit". The line is a warning from {@link HEAP_WARN_RATIO} of the limit.
 */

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
}

/**
 * Build one heap line.
 * @param probes - where the numbers come from.
 * @returns the level and the text of the line.
 */
export function heapLine(probes: HeapProbes): { readonly level: 'info' | 'warn'; readonly message: string } {
  const { used, limit } = probes.heap()
  const { rss, external, arrayBuffers } = probes.memory()
  const mb = (bytes: number): string => (bytes / 1048576).toFixed(0)
  const share = limit > 0 ? used / limit : 0
  return {
    level: share >= HEAP_WARN_RATIO ? 'warn' : 'info',
    message: `sysmon: service heap ${mb(used)} MB used of ${mb(limit)} MB limit (${Math.round(share * 100)}%); `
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
  const log = (): void => {
    const { level, message } = heapLine(probes)
    logger[level](message)
  }
  log()
  const timer = setInterval(log, intervalMs)
  timer.unref()
  return () => { clearInterval(timer) }
}
