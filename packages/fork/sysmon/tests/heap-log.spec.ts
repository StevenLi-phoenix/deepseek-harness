/**
 * The heap line: V8's used heap against its limit, memory outside the heap and
 * the resident size, every five minutes, as a warning near the limit.
 */
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { constants } from 'node:perf_hooks'
import { HEAP_LOG_INTERVAL_MS, heapLine, includesFullCollection, NODE_HEAP_PROBES, startHeapLog, watchFullCollections } from '../src/heap-log.ts'
import type { HeapProbes, LiveHeapWatch } from '../src/heap-log.ts'

/** V8's collector for this test file; `--expose-gc` set at run time reaches a new context. */
function collector(): (options?: { readonly type: 'major' | 'minor' }) => void {
  setFlagsFromString('--expose-gc')
  return runInNewContext('gc') as (options?: { readonly type: 'major' | 'minor' }) => void
}

/**
 * Wait for the gc performance entries of the collections so far.
 * @returns after the observers ran.
 */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
}

const MB = 1048576

function probes(used: number, limit: number): HeapProbes {
  return {
    heap: () => ({ used: used * MB, limit: limit * MB }),
    memory: () => ({ rss: 2000 * MB, external: 120 * MB, arrayBuffers: 106 * MB }),
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('heapLine', () => {
  it('reports the heap against its limit as information below the warning share', () => {
    expect(heapLine(probes(1536, 3072))).toEqual({
      level: 'info',
      message: 'sysmon: service heap 1536 MB used of 3072 MB limit (50%); outside the heap 120 MB (array buffers 106 MB); resident 2000 MB',
    })
  })

  it('warns from 85% of the limit, and reads a zero limit as no share', () => {
    expect(heapLine(probes(2700, 3072)).level).toBe('warn')
    const empty = heapLine(probes(10, 0))
    expect(empty.level).toBe('info')
    expect(empty.message).toContain('(0%)')
  })

  it('names the heap after the latest full collection and its age, or that none ran yet', () => {
    const at = 1_000_000
    const after: LiveHeapWatch = { last: () => ({ used: 700 * MB, at }), stop: () => {} }
    expect(heapLine(probes(1536, 3072), after, at + 42_000).message).toBe(
      'sysmon: service heap 1536 MB used of 3072 MB limit (50%); 700 MB live after the last full collection (42 s ago); '
      + 'outside the heap 120 MB (array buffers 106 MB); resident 2000 MB',
    )
    const none: LiveHeapWatch = { last: () => undefined, stop: () => {} }
    expect(heapLine(probes(100, 3072), none).message).toContain('(3%); no full collection yet; outside')
  })

  it('reads the running process', () => {
    const heap = NODE_HEAP_PROBES.heap()
    const memory = NODE_HEAP_PROBES.memory()
    expect(heap.used).toBeGreaterThan(0)
    expect(heap.limit).toBeGreaterThan(heap.used)
    expect(memory.rss).toBeGreaterThan(0)
    expect(memory.arrayBuffers).toBeLessThanOrEqual(memory.external)
  })
})

describe('watchFullCollections', () => {
  it('counts only major collections as full', () => {
    const major = { detail: { kind: constants.NODE_PERFORMANCE_GC_MAJOR } }
    const minor = { detail: { kind: constants.NODE_PERFORMANCE_GC_MINOR } }
    expect(includesFullCollection([minor])).toBe(false)
    expect(includesFullCollection([minor, major])).toBe(true)
    expect(includesFullCollection([])).toBe(false)
  })

  it('reads the heap after a full collection until stopped', async () => {
    // V8 may run its own collections at any time in a shared worker, so only the outcomes that hold either way are checked.
    const gc = collector()
    let reads = 0
    const watch = watchFullCollections(() => { reads++; return 123 }, () => 7)
    // A scavenge on its own reaches the observer as a batch without a full collection.
    gc({ type: 'minor' })
    await settle()
    gc({ type: 'major' })
    await settle()
    expect(watch.last()).toEqual({ used: 123, at: 7 })
    expect(reads).toBeGreaterThanOrEqual(1)
    watch.stop()
    const stopped = reads
    gc({ type: 'major' })
    await settle()
    expect(reads).toBe(stopped)
  })

  it('reads V8 and the clock by default', async () => {
    const gc = collector()
    const watch = watchFullCollections()
    gc()
    await settle()
    expect(watch.last()?.used).toBeGreaterThan(0)
    expect(watch.last()?.at).toBeLessThanOrEqual(Date.now())
    watch.stop()
  })
})

describe('startHeapLog', () => {
  it('logs at once and every interval until stopped', () => {
    vi.useFakeTimers()
    const logger = { info: vi.fn(), warn: vi.fn() }
    const stop = startHeapLog(logger, probes(100, 3072))
    expect(logger.info).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(HEAP_LOG_INTERVAL_MS)
    expect(logger.info).toHaveBeenCalledTimes(2)
    stop()
    vi.advanceTimersByTime(HEAP_LOG_INTERVAL_MS * 3)
    expect(logger.info).toHaveBeenCalledTimes(2)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('uses the running process and the default interval when given nothing else', () => {
    vi.useFakeTimers()
    const logger = { info: vi.fn(), warn: vi.fn() }
    const stop = startHeapLog(logger)
    expect(logger.info.mock.calls.length + logger.warn.mock.calls.length).toBe(1)
    stop()
  })

  it('stops the watch of full collections with the lines', () => {
    const stopWatch = vi.fn()
    const logger = { info: vi.fn(), warn: vi.fn() }
    const stop = startHeapLog(logger, { ...probes(100, 3072), live: () => ({ last: () => undefined, stop: stopWatch }) })
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('no full collection yet'))
    stop()
    expect(stopWatch).toHaveBeenCalledTimes(1)
  })
})
