import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createConnection, createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildFrame, encodeAddress, keyPath, wrapMessage } from '../src/wire.ts'

/** A fake Claude Code session: a unix socket that records the JSON lines written to it, and its registry record. */
export class FakeSession {
  readonly received: Record<string, unknown>[] = []
  private server: Server | undefined

  constructor(readonly dir: string, readonly sessionsDir: string, readonly name: string, readonly pid = process.ppid) {}

  get socketPath(): string { return join(this.dir, `${this.name}.sock`) }

  async start(extra: Record<string, unknown> = {}): Promise<void> {
    this.server = createServer((socket) => {
      let buffer = ''
      socket.setEncoding('utf8')
      socket.on('data', (chunk: string) => {
        buffer += chunk
        for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
          this.received.push(JSON.parse(buffer.slice(0, nl)) as Record<string, unknown>)
          buffer = buffer.slice(nl + 1)
        }
      })
      socket.on('error', () => {})
    })
    await new Promise<void>((resolve) => { this.server!.listen(this.socketPath, resolve) })
    writeFileSync(join(this.sessionsDir, `${String(this.pid)}.json`), JSON.stringify({
      pid: this.pid, sessionId: `aaaaaaaa-1111-2222-3333-${String(this.pid).padStart(12, '0')}`, cwd: '/work/app', kind: 'interactive',
      status: 'idle', name: this.name, procStart: 'S', messagingSocketPath: this.socketPath, updatedAt: Date.now() - 5000, ...extra,
    }))
  }

  writeKey(token: string): void {
    writeFileSync(keyPath(this.sessionsDir, this.pid, this.socketPath), JSON.stringify({ peerToken: token }))
  }

  /** What this session would write to the agent's inbox, as Claude Code's SendMessage does. */
  async sendTo(inbox: string, text: string, claimedName = this.name): Promise<void> {
    const from = encodeAddress(this.socketPath)
    const frame = { ...buildFrame('x', from, claimedName), message: { role: 'user', content: wrapMessage(text, from, claimedName) } }
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection({ path: inbox })
      socket.once('error', reject)
      socket.once('connect', () => { socket.write(`${JSON.stringify(frame)}\n`, () => { setTimeout(() => { socket.end(); resolve() }, 20) }) })
    })
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => { if (this.server?.listening === true) this.server.close(() => { resolve() }); else resolve() })
  }
}

export function tempDirs(): { root: string; stateDir: string; sessionsDir: string; socks: string } {
  const root = mkdtempSync(join(tmpdir(), 'ccb-'))
  const stateDir = join(root, 'state')
  const sessionsDir = join(root, 'sessions')
  const socks = join(root, 'socks')
  mkdirSync(sessionsDir)
  mkdirSync(socks)
  return { root, stateDir, sessionsDir, socks }
}

export async function until(predicate: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms
  while (!await predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting')
    await new Promise((resolve) => { setTimeout(resolve, 10) })
  }
}

/** A tmux stand-in for `Spawner`: it keeps its session names in a file beside the script and takes the arguments the real tmux gets. */
export function fakeTmux(): { path: string; root: string; sessions: () => string[] } {
  const root = mkdtempSync(join(tmpdir(), 'ccb-tmux-'))
  const path = join(root, 'tmux')
  writeFileSync(path, [
    '#!/bin/sh',
    'state="$0.sessions"',
    'shift 2',
    'case "$1" in',
    '  list-sessions) [ -s "$state" ] || exit 1; cat "$state" ;;',
    '  new-session) printf \'%s\\n\' "$4" >> "$state" ;;',
    '  kill-session) grep -vx "$3" "$state" > "$state.next"; mv "$state.next" "$state" ;;',
    'esac',
    'exit 0',
    '',
  ].join('\n'), { mode: 0o755 })
  const state = `${path}.sessions`
  const sessions = (): string[] => existsSync(state) ? readFileSync(state, 'utf8').split('\n').filter(Boolean) : []
  return { path, root, sessions }
}

/** How the fake launcher answers: signed in and answering, signed out, or signed in with a login that no longer works. */
export type FakeLogin = 'ok' | 'signed-out' | 'expired'

/**
 * A Claude Code launcher stand-in that answers `--version`, `auth status`, and `-p` the way Claude Code 2.1.314 does;
 * `setLogin` changes its login state, and every call is appended to `calls()`.
 */
export function fakeClaude(): { path: string; root: string; setLogin: (login: FakeLogin) => void; calls: () => string[] } {
  const root = mkdtempSync(join(tmpdir(), 'ccb-claude-'))
  const path = join(root, 'claude-dsh')
  writeFileSync(path, [
    '#!/bin/sh',
    'printf \'%s\\n\' "$*" >> "$0.calls"',
    'login=$(cat "$0.login" 2>/dev/null || echo ok)',
    'case "$1" in',
    '  --version) echo "2.1.314 (Claude Code)" ;;',
    '  auth) if [ "$login" = signed-out ]; then echo \'{"loggedIn": false, "authMethod": "none"}\'; exit 1; fi',
    '        echo \'{"loggedIn": true, "authMethod": "oauth_token"}\' ;;',
    '  -p) if [ "$login" = expired ]; then echo "Failed to authenticate: OAuth session expired and could not be refreshed" >&2; exit 1; fi',
    '      echo OK ;;',
    'esac',
    'exit 0',
    '',
  ].join('\n'), { mode: 0o755 })
  const setLogin = (login: FakeLogin): void => { writeFileSync(`${path}.login`, login) }
  const calls = (): string[] => existsSync(`${path}.calls`) ? readFileSync(`${path}.calls`, 'utf8').split('\n').filter(Boolean) : []
  return { path, root, setLogin, calls }
}
