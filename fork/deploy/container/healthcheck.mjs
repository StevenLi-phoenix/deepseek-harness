// Container health check: the event service answers HTTP on the address entrypoint.sh bound. Any status below 500 counts
// (an unauthenticated request gets 401); a refused connection, a timeout, or a 5xx fails the check.
import { readFileSync } from 'node:fs'

const host = readFileSync('/tmp/dsh-bind-host', 'utf8').trim()
try {
  const response = await fetch(`http://${host}:3081/`, { signal: AbortSignal.timeout(8000) })
  process.exitCode = response.status < 500 ? 0 : 1
} catch (error) {
  console.error(`healthcheck: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
