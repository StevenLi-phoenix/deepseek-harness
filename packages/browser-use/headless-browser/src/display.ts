/**
 * The virtual display a windowed browser draws into on a Linux host that has no screen: an `Xvfb` server this plugin
 * starts and stops itself, so `headless: false` works in a container or a service account the same way it works on a
 * desktop.
 *
 * Why a window at all. A headless Chromium differs from the browser people run in ways a site's risk check reads
 * (its `HeadlessChrome` brand, a screen exactly the size of the page, no window frame), and covering those over with
 * reported values makes the browser contradict itself. A windowed Chromium on a virtual display is the ordinary
 * browser, so it has nothing to cover.
 *
 * @module @deepseek-ai/dsh-headless-browser/display
 */

import { spawn } from 'node:child_process'
import { firstLine } from './error.ts'

/** How long Xvfb may take to report its display number. */
export const DISPLAY_START_TIMEOUT_MS = 10_000

/** Colour depth of the virtual screen; the depth a desktop monitor has. */
const DISPLAY_DEPTH = 24

/** A running virtual display. */
export interface VirtualDisplay {
  /** The `DISPLAY` value a client connects with, such as `:99`. */
  readonly display: string
  /** Pid of the Xvfb process, for the synchronous kill on process exit. */
  readonly pid: number | undefined
  /** Whether the server is still running; a launch starts another once it is not. */
  alive(): boolean
  /** Stop the server. Calling it again does nothing. */
  stop(): void
}

/** The part of a child process the display uses; a Node `ChildProcess` spawned with piped stdout and stderr satisfies it. */
export interface DisplayProcess {
  /** Pid of the process, when it started. */
  readonly pid: number | undefined
  /** Where Xvfb writes the display number. */
  readonly stdout: NodeJS.ReadableStream
  /** Where Xvfb writes its errors. */
  readonly stderr: NodeJS.ReadableStream
  /** The process exited. */
  once(event: 'exit', listener: (code: number | null) => void): unknown
  /** The process could not start. */
  once(event: 'error', listener: (error: Error) => void): unknown
  /** Send a signal. */
  kill(signal: NodeJS.Signals): boolean
}

/** How the display reaches the machine; a test replaces each part. */
export interface DisplayDeps {
  /** Start a process; `child_process.spawn` by default. */
  readonly spawn?: (command: string, args: readonly string[]) => DisplayProcess
  /** The host platform; `process.platform` by default. */
  readonly platform?: NodeJS.Platform
  /** The environment the browser would inherit; `process.env` by default. */
  readonly env?: NodeJS.ProcessEnv
}

/**
 * Whether a windowed browser needs a display this plugin starts: on Linux, when no `DISPLAY` (and no Wayland
 * socket) is set. macOS and Windows draw windows on their own screen.
 * @param deps - platform and environment to read.
 * @returns true when the launch must start a virtual display first.
 */
export function needsVirtualDisplay(deps: DisplayDeps = {}): boolean {
  const platform = deps.platform ?? process.platform
  const env = deps.env ?? process.env
  if (platform !== 'linux') return false
  return (env.DISPLAY ?? '') === '' && (env.WAYLAND_DISPLAY ?? '') === ''
}

/**
 * The Xvfb command line: one screen of the given size at a desktop colour depth, no TCP listener, and `-displayfd`
 * so the server picks a free display number itself and writes it to stdout.
 * @param width - screen width in pixels.
 * @param height - screen height in pixels.
 * @returns the arguments after the `Xvfb` command.
 */
export function xvfbArgs(width: number, height: number): string[] {
  return ['-displayfd', '1', '-screen', '0', `${String(width)}x${String(height)}x${String(DISPLAY_DEPTH)}`, '-nolisten', 'tcp']
}

/**
 * Start Xvfb and wait for the display number it chose.
 * @param size - the screen size, which is also the screen the browser's pages read.
 * @param size.width - screen width in pixels.
 * @param size.height - screen height in pixels.
 * @param log - plugin logger.
 * @param deps - how to start the process.
 * @returns the running display.
 * @throws Error - when Xvfb is missing, exits, or reports no display within {@link DISPLAY_START_TIMEOUT_MS}.
 */
export async function startVirtualDisplay(
  size: { readonly width: number; readonly height: number },
  log: { info(format: string, ...args: unknown[]): void; warn(format: string, ...args: unknown[]): void },
  deps: DisplayDeps = {},
): Promise<VirtualDisplay> {
  const start = deps.spawn ?? ((command: string, args: readonly string[]) => spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] }))
  const child = start('Xvfb', xvfbArgs(size.width, size.height))
  let stopped = false
  const stop = (): void => {
    if (stopped) return
    stopped = true
    child.kill('SIGTERM')
  }
  const display = await new Promise<string>((resolve, reject) => {
    let settled = false
    let out = ''
    let err = ''
    const settle = (result: { display: string } | { error: Error }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if ('display' in result) {
        resolve(result.display)
        return
      }
      stop()
      reject(result.error)
    }
    const timer = setTimeout(() => { settle({ error: new Error(`Xvfb reported no display within ${String(DISPLAY_START_TIMEOUT_MS)} ms`) }) }, DISPLAY_START_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString()
      const end = out.indexOf('\n')
      if (end !== -1) settle({ display: `:${out.slice(0, end).trim()}` })
    })
    child.stderr.on('data', (chunk: Buffer) => { err = (err + chunk.toString()).slice(-2000) })
    child.once('error', (error: Error) => { settle({ error: new Error(`Xvfb could not start: ${firstLine(error)}`) }) })
    child.once('exit', (code: number | null) => {
      const text = err.trim()
      const last = text.slice(text.lastIndexOf('\n') + 1)
      settle({ error: new Error(`Xvfb exited with ${String(code)} before it reported a display${last === '' ? '' : `: ${last}`}`) })
    })
  })
  // A server that dies later leaves the browser without its screen; the next launch starts another.
  child.once('exit', (code: number | null) => {
    if (!stopped) log.warn('headless-browser: the virtual display %s exited with %s', display, String(code))
    stopped = true
  })
  log.info('headless-browser: started virtual display %s (%dx%d, Xvfb pid %s)', display, size.width, size.height, String(child.pid))
  return { display, pid: child.pid, alive: () => !stopped, stop }
}
