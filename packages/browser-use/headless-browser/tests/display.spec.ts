// @vitest-environment node

/**
 * The virtual display a windowed browser draws into on a Linux host without a screen: when one is needed, the Xvfb
 * command line, and how the server's start, failure, and stop are reported. The process is a fake.
 */

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { DISPLAY_START_TIMEOUT_MS, needsVirtualDisplay, startVirtualDisplay, xvfbArgs, type DisplayProcess } from '../src/display.ts'

class FakeXvfb extends EventEmitter {
  readonly pid = 4242
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly signals: string[] = []
  kill(signal?: NodeJS.Signals | number): boolean {
    this.signals.push(String(signal))
    return true
  }
}

/** A logger whose calls a test reads. */
function log(): { info: Mock<(format: string, ...args: unknown[]) => void>; warn: Mock<(format: string, ...args: unknown[]) => void> } {
  return { info: vi.fn<(format: string, ...args: unknown[]) => void>(), warn: vi.fn<(format: string, ...args: unknown[]) => void>() }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('whether a windowed browser needs a virtual display', () => {
  it('needs one only on Linux with neither an X nor a Wayland display', () => {
    expect(needsVirtualDisplay({ platform: 'linux', env: {} })).toBe(true)
    expect(needsVirtualDisplay({ platform: 'linux', env: { DISPLAY: '' } })).toBe(true)
    expect(needsVirtualDisplay({ platform: 'linux', env: { DISPLAY: ':0' } })).toBe(false)
    expect(needsVirtualDisplay({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' } })).toBe(false)
    expect(needsVirtualDisplay({ platform: 'darwin', env: {} })).toBe(false)
    expect(needsVirtualDisplay({ platform: 'win32', env: {} })).toBe(false)
  })

  it('reads this process when nothing is passed', () => {
    expect(needsVirtualDisplay()).toBe(process.platform === 'linux' && (process.env.DISPLAY ?? '') === '' && (process.env.WAYLAND_DISPLAY ?? '') === '')
  })
})

describe('the Xvfb command line', () => {
  it('lets the server pick a free display, at a desktop depth, without TCP', () => {
    expect(xvfbArgs(1920, 1080)).toEqual(['-displayfd', '1', '-screen', '0', '1920x1080x24', '-nolisten', 'tcp'])
  })
})

describe('starting the virtual display', () => {
  it('reports the display Xvfb chose and stops it once', async () => {
    const child = new FakeXvfb()
    const spawn = vi.fn((_command: string, _args: readonly string[]): DisplayProcess => child)
    const logger = log()
    const started = startVirtualDisplay({ width: 1280, height: 720 }, logger, { spawn })
    child.stdout.write('9')
    child.stdout.write('9\n')
    const display = await started
    expect(spawn).toHaveBeenCalledWith('Xvfb', xvfbArgs(1280, 720))
    expect(display.display).toBe(':99')
    expect(display.pid).toBe(4242)
    expect(display.alive()).toBe(true)
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('started virtual display'), ':99', 1280, 720, '4242')
    display.stop()
    display.stop()
    expect(child.signals).toEqual(['SIGTERM'])
    expect(display.alive()).toBe(false)
    child.emit('exit', 0)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('warns when the server dies on its own, and is no longer alive', async () => {
    const child = new FakeXvfb()
    const logger = log()
    const started = startVirtualDisplay({ width: 1920, height: 1080 }, logger, { spawn: () => child })
    child.stdout.write('3\n')
    const display = await started
    child.emit('exit', 1)
    expect(display.alive()).toBe(false)
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('exited'), ':3', '1')
  })

  it('fails with the last line Xvfb printed when it exits before naming a display', async () => {
    const child = new FakeXvfb()
    const started = startVirtualDisplay({ width: 1920, height: 1080 }, log(), { spawn: () => child })
    child.stderr.write('first\n(EE) Fatal server error: no screens\n')
    await new Promise(resolve => setImmediate(resolve))
    child.emit('exit', 1)
    await expect(started).rejects.toThrow('Xvfb exited with 1 before it reported a display: (EE) Fatal server error: no screens')
    expect(child.signals).toEqual(['SIGTERM'])
  })

  it('fails plainly when Xvfb exits silently', async () => {
    const child = new FakeXvfb()
    const started = startVirtualDisplay({ width: 1920, height: 1080 }, log(), { spawn: () => child })
    child.emit('exit', null)
    await expect(started).rejects.toThrow(/^Xvfb exited with null before it reported a display$/)
  })

  it('fails when Xvfb is not installed', async () => {
    const child = new FakeXvfb()
    const started = startVirtualDisplay({ width: 1920, height: 1080 }, log(), { spawn: () => child })
    child.emit('error', new Error('spawn Xvfb ENOENT\nmore'))
    await expect(started).rejects.toThrow('Xvfb could not start: spawn Xvfb ENOENT')
  })

  it('gives up and stops the server when no display is reported in time', async () => {
    vi.useFakeTimers()
    const child = new FakeXvfb()
    const started = startVirtualDisplay({ width: 1920, height: 1080 }, log(), { spawn: () => child })
    const failed = expect(started).rejects.toThrow(`Xvfb reported no display within ${String(DISPLAY_START_TIMEOUT_MS)} ms`)
    await vi.advanceTimersByTimeAsync(DISPLAY_START_TIMEOUT_MS)
    await failed
    expect(child.signals).toEqual(['SIGTERM'])
  })
})

describe('the real Xvfb', () => {
  it('starts with the default spawn when the host has Xvfb, and stops', async () => {
    let display
    try {
      display = await startVirtualDisplay({ width: 640, height: 480 }, log())
    } catch (error: unknown) {
      // A host without Xvfb reports it as a failed start; that path is covered above with a fake.
      expect(String(error)).toMatch(/Xvfb/)
      return
    }
    expect(display.display).toMatch(/^:\d+$/)
    display.stop()
  })
})
