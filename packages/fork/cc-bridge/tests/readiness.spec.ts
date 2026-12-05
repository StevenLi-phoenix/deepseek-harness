import { describe, expect, it } from 'vitest'
import { ClaudeCodeCheck, runLauncher, type CheckRun } from '../src/readiness.ts'

function check(answers: Record<string, { code: number; output: string }>) {
  const calls: string[][] = []
  const run: CheckRun = (args) => {
    calls.push(args)
    return Promise.resolve(answers[args[0]!] ?? { code: 0, output: '' })
  }
  return { check: new ClaudeCodeCheck({ command: '/bin/claude-dsh', commandPath: '/usr/bin:/bin', home: '/home/svc', model: 'sonnet', run }), calls }
}

const VERSION = { code: 0, output: '2.1.314 (Claude Code)\n' }

describe('ClaudeCodeCheck', () => {
  it('reports the version once Claude Code runs and says it is signed in, without a request', async () => {
    const { check: c, calls } = check({ '--version': VERSION, auth: { code: 0, output: '{"loggedIn": true}' } })
    expect(await c.signedIn()).toEqual({ ok: true, version: '2.1.314' })
    expect(calls).toEqual([['--version'], ['auth', 'status']])
  })

  it('names the launcher and its last words when Claude Code does not run', async () => {
    const { check: c } = check({ '--version': { code: 127, output: 'claude-dsh: Claude Code is not installed\n\n' } })
    expect(await c.signedIn()).toEqual({ ok: false, missing: 'claude', detail: '/bin/claude-dsh --version exited 127: claude-dsh: Claude Code is not installed' })
  })

  it('counts output that is not Claude Code\'s version line as Claude Code not running', async () => {
    const { check: c } = check({ '--version': { code: 0, output: '' } })
    expect(await c.signedIn()).toEqual({ ok: false, missing: 'claude', detail: '/bin/claude-dsh --version exited 0' })
  })

  it('reports a missing login from the JSON status, and from the exit code of a text status', async () => {
    const signedOut = check({ '--version': VERSION, auth: { code: 0, output: '{"loggedIn": false}' } })
    expect(await signedOut.check.signedIn()).toEqual({ ok: false, missing: 'login', detail: 'Claude Code 2.1.314 reports no login for /home/svc' })
    const text = check({ '--version': VERSION, auth: { code: 0, output: 'Logged in' } })
    expect(await text.check.signedIn()).toEqual({ ok: true, version: '2.1.314' })
    const textOut = check({ '--version': VERSION, auth: { code: 1, output: 'Not logged in' } })
    expect(await textOut.check.signedIn()).toMatchObject({ ok: false, missing: 'login' })
  })

  it('sends one short request without keeping a session, and reports its failure as the login', async () => {
    const good = check({ '--version': VERSION, auth: { code: 0, output: '{"loggedIn": true}' }, '-p': { code: 0, output: 'OK' } })
    expect(await good.check.answers()).toEqual({ ok: true, version: '2.1.314' })
    expect(good.calls.at(-1)).toEqual(['-p', '--model', 'sonnet', '--no-session-persistence', 'Reply with exactly: OK'])
    const long = `Failed to authenticate: ${'x'.repeat(300)}`
    const expired = check({ '--version': VERSION, auth: { code: 0, output: '{"loggedIn": true}' }, '-p': { code: 1, output: `${long}\n` } })
    expect(await expired.check.answers()).toEqual({
      ok: false, missing: 'login', detail: `Claude Code 2.1.314 could not answer a request (exit 1: ${long.slice(0, 200)}...)`,
    })
    const silent = check({ '--version': VERSION, auth: { code: 0, output: '{"loggedIn": true}' }, '-p': { code: 124, output: '' } })
    expect(await silent.check.answers()).toEqual({ ok: false, missing: 'login', detail: 'Claude Code 2.1.314 could not answer a request (exit 124)' })
  })

  it('stops before the request when Claude Code is not signed in', async () => {
    const { check: c, calls } = check({ '--version': VERSION, auth: { code: 1, output: '{"loggedIn": false}' } })
    expect(await c.answers()).toMatchObject({ ok: false, missing: 'login' })
    expect(calls.map(args => args[0])).toEqual(['--version', 'auth'])
  })

  it('runs the launcher through env with only the given variables', async () => {
    const c = new ClaudeCodeCheck({ command: '/bin/sh', commandPath: '/usr/bin:/bin', home: '/home/svc', model: 'sonnet' })
    // `/bin/sh --version` is not Claude Code, so the check fails, and its detail shows the launcher really ran.
    expect(await c.signedIn()).toMatchObject({ ok: false, missing: 'claude', detail: expect.stringMatching(/^\/bin\/sh --version exited/u) as string })
  })
})

describe('runLauncher', () => {
  it('passes the environment it is given, combines both output streams, and closes standard input', async () => {
    expect(await runLauncher(['-i', 'HOME=/h', 'PATH=/usr/bin:/bin', '/bin/sh', '-c', 'printf "%s" "$HOME"; printf " err" >&2; cat; exit 3'], 5000))
      .toEqual({ code: 3, output: '/h err' })
  })

  it('kills a run that outlasts the timeout and reports 124', async () => {
    expect(await runLauncher(['/bin/sh', '-c', 'sleep 5'], 100)).toEqual({ code: 124, output: '' })
  })

  it('keeps at most about 64 KiB of output', async () => {
    const { code, output } = await runLauncher(['/bin/sh', '-c', 'i=0; while [ $i -lt 40 ]; do head -c 4096 /dev/zero | tr "\\0" a; i=$((i+1)); done'], 5000)
    expect(code).toBe(0)
    expect(output.length).toBeGreaterThanOrEqual(65_536)
    expect(output.length).toBeLessThan(163_840)
  })

  it('reports 1 when the launcher dies from a signal of its own', async () => {
    expect(await runLauncher(['/bin/sh', '-c', 'kill -9 $$'], 5000)).toEqual({ code: 1, output: '' })
  })

  it('reports 127 when the launcher does not exist', async () => {
    expect(await runLauncher(['-i', '/nonexistent/claude-dsh', '--version'], 5000)).toMatchObject({ code: 127 })
  })
})
