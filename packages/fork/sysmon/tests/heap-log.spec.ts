/**
 * The heap line: V8's used heap against its limit, memory outside the heap and
 * the resident size, every five minutes, as a warning near the limit.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HEAP_LOG_INTERVAL_MS, heapLine, NODE_HEAP_PROBES, startHeapLog } from '../src/heap-log.ts'
import type { HeapProbes } from '../src/heap-log.ts'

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

  it('reads the running process', () => {
    const heap = NODE_HEAP_PROBES.heap()
    const memory = NODE_HEAP_PROBES.memory()
    expect(heap.used).toBeGreaterThan(0)
    expect(heap.limit).toBeGreaterThan(heap.used)
    expect(memory.rss).toBeGreaterThan(0)
    expect(memory.arrayBuffers).toBeLessThanOrEqual(memory.external)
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
})
