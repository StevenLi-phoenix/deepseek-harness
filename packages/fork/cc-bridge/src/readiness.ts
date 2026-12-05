/**
 * Whether Claude Code can serve the bridge on this host, asked of the launcher itself with the cleaned environment
 * the started sessions get: it runs (`--version`), it is signed in (`auth status`), and, right before a session is
 * started, one short request goes through (`-p`), which also catches a login that has expired or been revoked.
 */

import { spawn } from 'node:child_process'

/** Exit code and the combined standard output and error of a finished launcher run; 127 when it could not run at all. */
export interface CheckResult {
  code: number
  output: string
}

/** Runs the launcher with these arguments and returns once it exits or the timeout kills it. */
export type CheckRun = (args: string[], timeoutMs: number) => Promise<CheckResult>

/** What is missing: Claude Code itself (the launcher or its binary) or its login. */
export type Missing = 'claude' | 'login'

/** The outcome of a check: the version that answered, or what is missing and the launcher's own words about it. */
export type Readiness = { ok: true; version: string } | { ok: false; missing: Missing; detail: string }

/** Settings for a `ClaudeCodeCheck`. */
export interface CheckOptions {
  /** The launcher `cc_start` runs. */
  command: string
  /** The only `PATH` the launcher gets. */
  commandPath: string
  home: string
  /** The model of the request check. */
  model: string
  run?: CheckRun
}

const VERSION_TIMEOUT_MS = 20_000
/** One short request: the model's first answer, after a cold start of the binary. */
const REQUEST_TIMEOUT_MS = 90_000
const VERSION = /^(\S+) \(Claude Code\)/mu

/** The last non-empty output line, without control characters, at most 200 characters; what the launcher said last. */
function lastLine(output: string): string {
  const line = output.split('\n').map(part => part.replace(/\p{Cc}/gu, '').trim()).findLast(part => part !== '') ?? ''
  return line.length <= 200 ? line : `${line.slice(0, 200)}...`
}

/** Checks the launcher in the order a session needs it: installed, signed in, answering. */
export class ClaudeCodeCheck {
  private readonly run: CheckRun

  /** @param o - the launcher, its search path, the home, the model of the request check, and an optional runner. */
  constructor(private readonly o: CheckOptions) {
    this.run = o.run ?? ((args, timeoutMs) => runLauncher(['-i', `HOME=${o.home}`, `PATH=${o.commandPath}`, 'LANG=en_US.UTF-8', o.command, ...args], timeoutMs))
  }

  /**
   * Whether Claude Code runs and says it is signed in. No request leaves the host.
   * @returns the version, or what is missing.
   */
  async signedIn(): Promise<Readiness> {
    const version = await this.run(['--version'], VERSION_TIMEOUT_MS)
    const found = VERSION.exec(version.output)?.[1]
    if (version.code !== 0 || found === undefined) {
      return { ok: false, missing: 'claude', detail: `${this.o.command} --version exited ${String(version.code)}${lastLine(version.output) === '' ? '' : `: ${lastLine(version.output)}`}` }
    }
    const status = await this.run(['auth', 'status'], VERSION_TIMEOUT_MS)
    let loggedIn = status.code === 0
    try {
      loggedIn = loggedIn && (JSON.parse(status.output) as { loggedIn?: unknown }).loggedIn === true
    } catch (_error) {
      // Not JSON: a version whose `auth status` prints text; its exit code alone answers.
    }
    if (!loggedIn) return { ok: false, missing: 'login', detail: `Claude Code ${found} reports no login for ${this.o.home}` }
    return { ok: true, version: found }
  }

  /**
   * `signedIn`, then one short request with the configured model, without keeping a session.
   * @returns the version, or what is missing; a failed request counts as a missing login, with Claude Code's last line.
   */
  async answers(): Promise<Readiness> {
    const signed = await this.signedIn()
    if (!signed.ok) return signed
    const reply = await this.run(['-p', '--model', this.o.model, '--no-session-persistence', 'Reply with exactly: OK'], REQUEST_TIMEOUT_MS)
    if (reply.code === 0) return signed
    return { ok: false, missing: 'login', detail: `Claude Code ${signed.version} could not answer a request (exit ${String(reply.code)}${lastLine(reply.output) === '' ? '' : `: ${lastLine(reply.output)}`})` }
  }
}

/**
 * Default `CheckRun` body: `/usr/bin/env` with these arguments, standard input closed, both output streams combined,
 * killed after the timeout. Never rejects.
 * @param args - arguments to `/usr/bin/env`.
 * @param timeoutMs - how long the run may take.
 * @returns the exit code (127 when it could not start, 124 on timeout) and the output.
 */
export function runLauncher(args: string[], timeoutMs: number): Promise<CheckResult> {
  return new Promise((resolve) => {
    const child = spawn('/usr/bin/env', args, { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin' } })
    let output = ''
    let timedOut = false
    const take = (chunk: Buffer): void => { if (output.length < 65_536) output += chunk.toString('utf8') }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMs)
    /* v8 ignore next 4 -- spawning /usr/bin/env itself fails only on a host without it; a missing launcher is env's exit 127. */
    child.once('error', (error) => {
      clearTimeout(timer)
      resolve({ code: 127, output: error.message })
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      resolve({ code: timedOut ? 124 : code ?? 1, output })
    })
  })
}
