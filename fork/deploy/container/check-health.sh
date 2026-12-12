#!/bin/bash
# Regression check for the container host's health check (systemd/dsh-event-health.sh, installed as health.sh), with docker,
# journalctl and curl faked on PATH and a temporary state directory. Shows:
#   - the services checked are the compose project's current ones: the state of a service the project no longer has is
#     dropped, and a running healthy project reports nothing;
#   - the first read of the kernel log only records where it ends;
#   - an out-of-memory kill in a container of the project queues one host.memory.finding event naming the killed process and
#     the kernel's memory table by process name; a kill of an agent command (oom_score_adj 1000) or outside the project is
#     only logged; the event stays queued until /hooks/events takes it, and each kill is reported once;
#   - V8 stopping the main process at its heap limit, which only the service's own log shows, queues one
#     host.memory.finding naming the heap limit and the last heap line before it, kept across reads, once per stop.
# usage: check-health.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dsh-health.XXXXXX")
trap 'rm -rf "${WORK:?}"' EXIT
fail() { echo "check-health: FAIL: $*" >&2; [ ! -f "${OUT:-}" ] || sed 's/^/  | /' "$OUT" >&2; exit 1; }

FAKE=$WORK/fake
STATE=$WORK/state
mkdir -p "$WORK/bin" "$FAKE" "$STATE"
DSH_ID=1111111111111111111111111111111111111111111111111111111111111111
OTHER_ID=2222222222222222222222222222222222222222222222222222222222222222

# The project has three services, each with one running healthy container.
cat >"$WORK/bin/docker" <<'FAKEDOCKER'
#!/bin/bash
set -euo pipefail
case "$*" in
  "compose --project-directory"*) printf 'dsh-event\nsearxng\ndisk-watch\n' ;;
  "ps -aq --no-trunc"*) echo "$DSH_ID" ;;
  "ps -aq"*)
    for arg in "$@"; do case "$arg" in label=com.docker.compose.service=*) echo "c-${arg##*=}" ;; esac; done
    ;;
  inspect*)
    case "$3" in
      *compose.service*) echo "$DSH_ID dsh-event" ;;
      *) echo "running healthy" ;;
    esac
    ;;
  *) echo "fake docker: unexpected $*" >&2; exit 2 ;;
esac
FAKEDOCKER

# journalctl prints $FAKE/kernel (-k) or $FAKE/unit (-u) after its cursor line, as `--after-cursor … --show-cursor` does.
cat >"$WORK/bin/journalctl" <<'FAKEJOURNAL'
#!/bin/bash
set -euo pipefail
echo "journalctl $*" >>"$FAKE/calls"
case " $* " in
  *" -n 0 "*) echo "-- cursor: c0" ;;
  *" -u "*) cat "$FAKE/unit" 2>/dev/null || true; echo "-- cursor: u$(date +%s%N)" ;;
  *) cat "$FAKE/kernel" 2>/dev/null || true; echo "-- cursor: c$(date +%s%N)" ;;
esac
FAKEJOURNAL

cat >"$WORK/bin/curl" <<'FAKECURL'
#!/bin/bash
set -euo pipefail
out='' body=''
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out=$2; shift ;;
    --data-binary) body=${2#@}; shift ;;
    --config) cat >/dev/null ;;
  esac
  shift
done
code=$(cat "$FAKE/code" 2>/dev/null || echo 202)
cat "$body" >>"$FAKE/posted"
echo >>"$FAKE/posted"
echo '{"ok":true}' >"$out"
printf '%s' "$code"
FAKECURL

command -v flock >/dev/null || printf '#!/bin/sh\nexit 0\n' >"$WORK/bin/flock"
chmod +x "$WORK"/bin/*
printf 'EVENT_INGEST_TOKEN_HOST=host-token-check\n' >"$WORK/host-events.env"
chmod 600 "$WORK/host-events.env"

# health <case> <check|alert>: leaves the exit code in RC and the output in OUT.
health() {
  OUT=$WORK/$1.out
  RC=0
  env PATH="$WORK/bin:$PATH" FAKE="$FAKE" DSH_ID="$DSH_ID" STATE_DIRECTORY="$STATE" COMPOSE_DIR="$WORK" HOST_LABEL=server \
    EVENT_CREDENTIALS="$WORK/host-events.env" EVENT_URL=http://127.0.0.1:3081/hooks/events \
    "$HERE/systemd/dsh-event-health.sh" "$2" >"$OUT" 2>&1 || RC=$?
}

# A kernel report: the table, the kill of the main process in the project's container, then an agent command killed in the
# same container and a process killed in another container.
kernel_report() {
  local p='2026-12-05T08:04:22+00:00 server kernel:'
  cat <<EOF
$p chrome invoked oom-killer: gfp_mask=0x100cca(GFP_HIGHUSER_MOVABLE), order=0, oom_score_adj=300
$p memory: usage 5242876kB, limit 5242880kB, failcnt 188699
$p swap: usage 0kB, limit 0kB, failcnt 0
$p Tasks state (memory values in pages):
$p [  pid  ]   uid  tgid total_vm      rss rss_anon rss_file rss_shmem pgtables_bytes swapents oom_score_adj name
$p [ 871455] 10001 871455      277       20       12        8         0    40960        0             0 docker-init
$p [ 871576] 10001 871576  5102972   494410   489478     4893        39 50221056        0             0 MainThread
$p [ 874442] 10001 874442 379599293    34630    33291     1151       188  1634304        0           300 chrome
$p [ 874451] 10001 874451 380590178    19214    17791     1195       228  1466368        0           300 chrome
$p [ 876229] 10001 876229 379596667    38233    35846     1122      1265  2162688        0           300 chrome
$p oom-kill:constraint=CONSTRAINT_MEMCG,nodemask=(null),cpuset=docker-$DSH_ID.scope,mems_allowed=0,oom_memcg=/system.slice/docker-$DSH_ID.scope,task_memcg=/system.slice/docker-$DSH_ID.scope,task=MainThread,pid=871576,uid=10001
$p Memory cgroup out of memory: Killed process 871576 (MainThread) total-vm:20411888kB, anon-rss:1957912kB, file-rss:19572kB, shmem-rss:156kB, UID:10001 pgtables:49044kB oom_score_adj:0
$p tsgolint invoked oom-killer: gfp_mask=0x140cca(GFP_HIGHUSER_MOVABLE|__GFP_COMP), order=0, oom_score_adj=1000
$p oom-kill:constraint=CONSTRAINT_MEMCG,nodemask=(null),cpuset=docker-$DSH_ID.scope,mems_allowed=0,oom_memcg=/system.slice/docker-$DSH_ID.scope,task_memcg=/system.slice/docker-$DSH_ID.scope,task=tsgolint,pid=900,uid=10001
$p Memory cgroup out of memory: Killed process 900 (tsgolint) total-vm:1kB, anon-rss:4000000kB, file-rss:0kB, shmem-rss:0kB, UID:10001 pgtables:1kB oom_score_adj:1000
$p node invoked oom-killer: gfp_mask=0x140cca(GFP_HIGHUSER_MOVABLE|__GFP_COMP), order=0, oom_score_adj=0
$p oom-kill:constraint=CONSTRAINT_MEMCG,nodemask=(null),cpuset=docker-$OTHER_ID.scope,mems_allowed=0,oom_memcg=/system.slice/docker-$OTHER_ID.scope,task_memcg=/system.slice/docker-$OTHER_ID.scope,task=node,pid=901,uid=10010
$p Memory cgroup out of memory: Killed process 901 (node) total-vm:1kB, anon-rss:500000kB, file-rss:0kB, shmem-rss:0kB, UID:10010 pgtables:1kB oom_score_adj:0
EOF
}

# State left by services the project had once: dropped; the current services healthy: nothing due.
printf 'since=1\ndown_sent=1\nup_pending=0\nreason=no container\n' >"$STATE/napcat.state"
printf 'since=1\ndown_sent=1\nup_pending=0\nreason=no container\n' >"$STATE/qq-watch.state"
health first check
[ "$RC" = 0 ] || fail "a healthy project must pass the check (rc $RC)"
[ ! -e "$STATE/napcat.state" ] && [ ! -e "$STATE/qq-watch.state" ] && grep -q 'napcat is no longer a service of dsh-event; dropped its state' "$OUT" \
  || fail "the state of a service the project no longer has must be dropped"
! grep -q 'napcat\|qq-watch' <(sed -n '/dropped its state/!p' "$OUT") || fail "a removed service must not be checked"
[ "$(cat "$STATE/oom.cursor")" = c0 ] && [ "$(cat "$STATE/heap.cursor")" = c0 ] && [ -z "$(ls "$STATE/oom")" ] \
  || fail "the first read of the kernel log and the service log must only record where they end"

# A kill of the main process: one event, queued and due; the agent command and the other container only logged.
kernel_report | sed "s/\$DSH_ID/$DSH_ID/g; s/\$OTHER_ID/$OTHER_ID/g" >"$FAKE/kernel"
health kill check
[ "$RC" = 1 ] || fail "a queued out-of-memory event must make the check fail, so the alert unit sends it (rc $RC)"
[ "$(find "$STATE/oom" -name '*.json' | wc -l | tr -d ' ')" = 1 ] || fail "one kill in one container must queue one event"
EVENT=$(find "$STATE/oom" -name '*.json')
python3 -I - "$EVENT" <<'PY' || fail "the event must name the killed process and the memory table: $(cat "$EVENT")"
import json, sys
event = json.load(open(sys.argv[1]))
assert event["kind"] == "host.memory.finding", event["kind"]
assert event["subject"] == "dsh-event", event["subject"]
assert "MainThread" in event["title"] and "dsh-event" in event["title"] and "tsgolint" not in event["title"], event["title"]
text = event["text"]
assert "MainThread (pid 871576" in text and "chrome×3" in text and "docker-init" in text, text
assert "5.37 GB" in text and "tsgolint" not in text and "pid 901" not in text, text
PY
grep -q 'tsgolint.*an agent command, killed first on purpose; not reported' "$OUT" && grep -q 'node (pid 901.*outside the project' "$OUT" \
  || fail "a killed agent command and a kill outside the project must only be logged"

# The alert sends it once; a refused delivery keeps it queued.
echo 503 >"$FAKE/code"
health refused alert
[ "$RC" = 1 ] && [ -e "$EVENT" ] || fail "an event /hooks/events did not take must stay queued (rc $RC)"
rm "$FAKE/code"
health sent alert
[ "$RC" = 0 ] && [ ! -e "$EVENT" ] && grep -q '"host.memory.finding"' "$FAKE/posted" || fail "a taken event must leave the queue (rc $RC)"

# Read again: nothing new in the log since the cursor, nothing due.
: >"$FAKE/kernel"
health again check
[ "$RC" = 0 ] && [ -z "$(ls "$STATE/oom")" ] || fail "each kill must be reported once (rc $RC)"

# The host runs out before the container's limit (DSH_MEM_LIMIT above the host's memory): a global kill names the victim's
# container only in task_memcg. A kill in the project's container is reported; a host process stays outside the project.
p='2026-12-13T02:00:00+00:00 server kernel:'
cat >"$FAKE/kernel" <<EOF
$p chrome invoked oom-killer: gfp_mask=0x140cca(GFP_HIGHUSER_MOVABLE|__GFP_COMP), order=0, oom_score_adj=300
$p oom-kill:constraint=CONSTRAINT_NONE,nodemask=(null),cpuset=docker-$DSH_ID.scope,mems_allowed=0,global_oom,task_memcg=/system.slice/docker-$DSH_ID.scope,task=chrome,pid=902,uid=10001
$p Out of memory: Killed process 902 (chrome) total-vm:1519016316kB, anon-rss:933872kB, file-rss:126684kB, shmem-rss:34916kB, UID:10001 pgtables:4488kB oom_score_adj:300
$p snapd invoked oom-killer: gfp_mask=0x140cca(GFP_HIGHUSER_MOVABLE|__GFP_COMP), order=0, oom_score_adj=0
$p oom-kill:constraint=CONSTRAINT_NONE,nodemask=(null),cpuset=/,mems_allowed=0,global_oom,task_memcg=/system.slice/snapd.service,task=snapd,pid=903,uid=0
$p Out of memory: Killed process 903 (snapd) total-vm:1kB, anon-rss:100000kB, file-rss:0kB, shmem-rss:0kB, UID:0 pgtables:1kB oom_score_adj:0
EOF
health global check
[ "$RC" = 1 ] && [ "$(find "$STATE/oom" -name '*.json' | wc -l | tr -d ' ')" = 1 ] && grep -q '"title": "\[内存不足\] server 上 dsh-event 容器里的 chrome 被内核杀掉"' "$STATE"/oom/*.json \
  && grep -q 'snapd (pid 903.*outside the project' "$OUT" || fail "a global kill in the project's container must queue one event (rc $RC)"
health global-sent alert
[ "$RC" = 0 ] && [ -z "$(ls "$STATE/oom")" ] || fail "the global kill's event must be sent (rc $RC)"
: >"$FAKE/kernel"

# V8 stops the main process at its heap limit: the heap line comes in one read and the stop in the next, and the event
# still names both; each stop is reported once.
p='2026-12-11T17:43:08+0000 server docker[3541542]: dsh-event-1   |'
printf '%s entrypoint: dsh event on 172.19.0.3:3081, trusted hosts: --trusted-host 127.0.0.1:3081; heap limit: 2048 MiB\n%s 2026-12-11 17:40:00 [I] include sysmon: service heap 1990 MB used of 2096 MB limit (95%%); outside the heap 30 MB (array buffers 20 MB); resident 2600 MB\n' "$p" "$p" >"$FAKE/unit"
health heap-before check
[ "$RC" = 0 ] && [ -z "$(ls "$STATE/oom")" ] && grep -q '^heap=.*1990 MB used' "$STATE/heap.last" || fail "a heap line alone must be remembered and report nothing (rc $RC)"
printf '2026-12-11T17:43:41+0000 server docker[3541542]: dsh-event-1   | FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n' >"$FAKE/unit"
health heap check
[ "$RC" = 1 ] && [ "$(find "$STATE/oom" -name 'heap-*.json' | wc -l | tr -d ' ')" = 1 ] || fail "a heap-limit stop must queue one event (rc $RC)"
EVENT=$(find "$STATE/oom" -name 'heap-*.json')
python3 -I - "$EVENT" <<'PY' || fail "the heap event must name the limit and the last heap line: $(cat "$EVENT")"
import json, sys
event = json.load(open(sys.argv[1]))
assert event["kind"] == "host.memory.finding" and event["subject"] == "dsh-event", event
assert event["key"] == "heap-server-20261211174341", event["key"]
assert "V8 堆用到上限" in event["title"], event["title"]
text = event["text"]
assert "2048 MiB" in text and "1990 MB used of 2096 MB limit (95%)" in text and "Reached heap limit" in text, text
PY
grep -q 'heap: queued heap-server-20261211174341' "$OUT" || fail "the stop must be logged"
health heap-sent alert
[ "$RC" = 0 ] && [ ! -e "$EVENT" ] || fail "the heap event must be sent like the kernel's (rc $RC)"
: >"$FAKE/unit"
health heap-again check
[ "$RC" = 0 ] && [ -z "$(ls "$STATE/oom")" ] || fail "each heap stop must be reported once (rc $RC)"

echo "check-health: ok"
