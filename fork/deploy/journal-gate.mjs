#!/usr/bin/env node
// Hands the AMS escalation gate's findings to dsh as events. It runs the command after `--` (on the mini:
// `ams watch journal`, which prints one line per new cause, per cause back after 12 hours, per flapping cause, and
// per service that is down or just restarted) and posts each stdout line as one `host.ams.finding` event to dsh's
// event-ingest route (source `host`), where the `repair` route queues them for a repair Session. No model runs
// unless a line arrives. Runs as an AMS service (the owner's, on the mini), so AMS restarts it and the gate; no launchd job of its own.
// A line that cannot be posted waits in memory (at most JOURNAL_GATE_QUEUE lines, oldest dropped) and is retried
// every JOURNAL_GATE_RETRY_S seconds. One outage logs one "push failed" at level "error"; the AMS rules file must
// ignore that message of this service, or the gate reports its own outage once.
//   env: EVENT_INGEST_TOKEN (required, the `host` source token), EVENT_INGEST_URL, JOURNAL_GATE_KIND,
//        JOURNAL_GATE_SUBJECT, JOURNAL_GATE_QUEUE, JOURNAL_GATE_RETRY_S
//   usage: journal-gate.mjs -- <command> [args...]
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createInterface } from 'node:readline'

const URL = process.env.EVENT_INGEST_URL || 'http://127.0.0.1:3081/hooks/events'
const TOKEN = (process.env.EVENT_INGEST_TOKEN || '').trim()
const KIND = process.env.JOURNAL_GATE_KIND || 'host.ams.finding'
const SUBJECT = process.env.JOURNAL_GATE_SUBJECT || 'ams'
const QUEUE_MAX = Number(process.env.JOURNAL_GATE_QUEUE || '200')
const RETRY_S = Number(process.env.JOURNAL_GATE_RETRY_S || '30')
// The ingest route's limits (packages/fork/event-ingest/src/event.ts).
const TITLE_MAX = 300
const TEXT_MAX = 8000

const log = (level, msg, fields = {}) => {
  const line = JSON.stringify({ level, msg, service: 'journal-gate', ...fields, ts: new Date().toISOString() })
  if (level === 'error' || level === 'warn') process.stderr.write(`${line}\n`)
  else process.stdout.write(`${line}\n`)
}

const separator = process.argv.indexOf('--')
const command = separator === -1 ? [] : process.argv.slice(separator + 1)
if (TOKEN === '') {
  log('error', 'EVENT_INGEST_TOKEN is not set')
  process.exit(78)
}
if (command.length === 0 || !(QUEUE_MAX >= 1) || !(RETRY_S >= 1)) {
  log('error', 'usage: journal-gate.mjs -- <command> [args...]; JOURNAL_GATE_QUEUE >= 1, JOURNAL_GATE_RETRY_S >= 1', {
    queue: QUEUE_MAX, retryS: RETRY_S,
  })
  process.exit(64)
}

/** Lines waiting for the route, oldest first; `seq` keeps the event key of a retried line stable. */
const queue = []
let seq = 0
let dropped = 0
let failing = false
let draining
let retryTimer

async function post(entry) {
  const digest = createHash('sha256').update(entry.line).digest('hex').slice(0, 16)
  const body = {
    kind: KIND,
    key: `journal-gate-${digest}-${entry.at}-${entry.seq}`,
    subject: SUBJECT,
    title: entry.line.slice(0, TITLE_MAX),
    text: entry.line.slice(0, TEXT_MAX),
  }
  const response = await fetch(URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  })
  const answer = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(`HTTP ${response.status} ${answer.error ?? ''}`.trim())
  return answer.outcome
}

/** Post the queue in order; stop at the first failure and try again after RETRY_S. One pass runs at a time. */
function drain() {
  draining ??= pass().finally(() => { draining = undefined })
  return draining
}

async function pass() {
  clearTimeout(retryTimer)
  while (queue.length > 0) {
    const entry = queue[0]
    try {
      const outcome = await post(entry)
      // A full queue may have dropped this entry while it was in flight; never shift the next, unsent line instead.
      if (queue[0] === entry) queue.shift()
      if (failing) log('info', 'push recovered', { waiting: queue.length, dropped })
      failing = false
      dropped = 0
      log('info', 'pushed', { outcome, chars: entry.line.length })
    } catch (error) {
      if (!failing) log('error', 'push failed', { error: error instanceof Error ? error.message : String(error), waiting: queue.length })
      failing = true
      retryTimer = setTimeout(() => { void drain() }, RETRY_S * 1000)
      return
    }
  }
}

function accept(raw) {
  const line = raw.trim()
  if (line === '') return
  queue.push({ line, at: Date.now(), seq: seq++ })
  if (queue.length > QUEUE_MAX) {
    queue.shift()
    dropped++
  }
  void drain()
}

const child = spawn(command[0], command.slice(1), { stdio: ['ignore', 'pipe', 'inherit'] })
log('info', 'started', { command: command.join(' '), kind: KIND, url: URL })
createInterface({ input: child.stdout }).on('line', accept)

let stopping = false
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    stopping = true
    child.kill('SIGTERM')
  })
}
child.on('error', (error) => {
  log('error', 'the command did not start', { error: error.message })
  process.exit(69)
})
// `close` follows the last stdout line; `exit` can precede it.
child.on('close', async (code, signal) => {
  await drain()
  await drain()
  clearTimeout(retryTimer)
  if (stopping) process.exit(0)
  log('error', 'the command exited', { code, signal, unsent: queue.length })
  process.exit(code === 0 || code === null ? 1 : code)
})
