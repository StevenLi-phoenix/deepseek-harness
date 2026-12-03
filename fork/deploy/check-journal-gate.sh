#!/bin/bash
# Regression check for journal-gate.mjs against a throwaway ingest route: every stdout line of the command becomes one
# event in order, a refused post is retried without losing or repeating a line, one outage logs one error, and a
# missing token or command fails before anything runs.
# usage: check-journal-gate.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/journal-gate.XXXXXX")
SERVER_PID=
cleanup() {
  if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null || true; wait "$SERVER_PID" 2>/dev/null || true; fi
  rm -rf "${WORK:?}"
}
trap cleanup EXIT
fail() { echo "check-journal-gate: FAIL: $*" >&2; exit 1; }

# The route refuses the first two posts with 503, then records each body as one JSON line.
cat > "$WORK/route.mjs" <<'JS'
import { appendFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
const [received, portFile] = process.argv.slice(2)
let refused = 0
const server = createServer((request, response) => {
  let body = ''
  request.on('data', chunk => { body += chunk })
  request.on('end', () => {
    if (request.headers.authorization !== 'Bearer check-token') { response.writeHead(401).end('{}'); return }
    if (refused < 2) { refused++; response.writeHead(503).end('{"error":"busy"}'); return }
    appendFileSync(received, `${body}\n`)
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"outcome":"accepted"}')
  })
})
server.listen(0, '127.0.0.1', () => writeFileSync(portFile, String(server.address().port)))
JS
node "$WORK/route.mjs" "$WORK/received.jsonl" "$WORK/port" &
SERVER_PID=$!
for _ in $(seq 1 50); do [ -s "$WORK/port" ] && break; sleep 0.1; done
[ -s "$WORK/port" ] || fail "the throwaway route did not start"
URL="http://127.0.0.1:$(cat "$WORK/port")/hooks/events"

rc=0
EVENT_INGEST_TOKEN=check-token EVENT_INGEST_URL="$URL" JOURNAL_GATE_RETRY_S=1 \
  node "$HERE/journal-gate.mjs" -- /bin/sh -c 'printf "[新问题] level=warn first\n\n[旧问题重现] level=error second\n"; sleep 0.2; printf "[服务异常] third status=stopped\n"' \
  > "$WORK/out.log" 2> "$WORK/err.log" || rc=$?
# The command ended by itself, which is a failure of the gate for a supervisor: the exit status is non-zero.
[ "$rc" -eq 1 ] || fail "exit status $rc after the command ended, want 1: $(cat "$WORK/err.log")"
node -e '
const fs = require("node:fs")
const events = fs.readFileSync(process.argv[1], "utf8").trim().split("\n").map(line => JSON.parse(line))
const texts = events.map(event => event.text)
const want = ["[新问题] level=warn first", "[旧问题重现] level=error second", "[服务异常] third status=stopped"]
if (JSON.stringify(texts) !== JSON.stringify(want)) throw new Error(`events ${JSON.stringify(texts)}`)
if (new Set(events.map(event => event.key)).size !== 3) throw new Error("event keys repeat")
for (const event of events) {
  if (event.kind !== "host.ams.finding" || event.subject !== "ams" || event.title !== event.text) throw new Error(`event ${JSON.stringify(event)}`)
}
' "$WORK/received.jsonl" || fail "the route did not receive the three lines once each, in order"
[ "$(grep -c '"push failed"' "$WORK/err.log")" -eq 1 ] || fail "one outage must log one push failure: $(cat "$WORK/err.log")"
grep -q '"push recovered"' "$WORK/out.log" || fail "the recovery must be logged"

rc=0
EVENT_INGEST_TOKEN='' node "$HERE/journal-gate.mjs" -- /bin/echo x > /dev/null 2>&1 || rc=$?
[ "$rc" -eq 78 ] || fail "exit status $rc without a token, want 78"
rc=0
EVENT_INGEST_TOKEN=check-token node "$HERE/journal-gate.mjs" > /dev/null 2>&1 || rc=$?
[ "$rc" -eq 64 ] || fail "exit status $rc without a command, want 64"
echo "check-journal-gate: ok"
