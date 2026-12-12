#!/bin/bash
# Health check and alert of the dsh-event compose project (fork/deploy/RUNBOOK.md, "Linux container host"). Installed as
# /usr/local/libexec/dsh-event/health.sh and run as root by two oneshot units:
#   health.sh check  (dsh-event-health.service, every minute from dsh-event-health.timer)
#     Reads each compose service's container state. A service that is not running-and-healthy for DOWN_AFTER_S seconds,
#     or one that came back after its outage was reported, makes the check fail; OnFailure= then starts the alert unit.
#     The services are the compose project's current ones (COMPOSE_DIR's compose file) unless HEALTH_SERVICES names them;
#     the state of a service that is no longer among them is dropped. It also reads the kernel log since its last read
#     for out-of-memory kills inside the project's containers and queues one host.memory.finding event per container
#     and read, naming the killed processes and the kernel's memory table; a kill of a process whose oom_score_adj is
#     OOM_IGNORE_SCORE or more (the agents' commands, killed first on purpose) is only logged. It reads the service's own
#     log (DSH_UNIT's journal) the same way for V8 stopping the main process at its heap limit ("Reached heap limit"),
#     which the kernel never sees, and queues one host.memory.finding per stop with the heap limit and the last
#     `sysmon: service heap` line before it.
#   health.sh alert  (dsh-event-alert.service)
#     Sends each due notice once: DSH itself (DSH_SERVICE) through NOTIFY_URL, past DSH, since DSH cannot report its own
#     outage; every other service as a host.container.* event to DSH's /hooks/events. A notice carries an idempotency
#     key (one per outage), and a recovery notice follows a reported outage. NOTIFY_URL answering 502 means delivery
#     failed or is unknown: the notice counts as sent and is not retried. Any other failure keeps it due for the next run.
#     Queued out-of-memory events go to /hooks/events too (the repair route) and stay queued until DSH takes them.
# Settings come from the environment (EnvironmentFile /etc/dsh-event/health.env); the defaults are below. State lives in
# STATE_DIRECTORY (/var/lib/dsh-event-health): one file per service with an open outage, the kernel log cursor
# (oom.cursor), the service log cursor (heap.cursor) with the last heap limit and heap line read (heap.last), and the
# queued out-of-memory events (oom/).
set -euo pipefail

COMPOSE_PROJECT=${COMPOSE_PROJECT:-dsh-event}
COMPOSE_DIR=${COMPOSE_DIR:-/srv/dsh-event}
HEALTH_SERVICES=${HEALTH_SERVICES:-}
OOM_SCAN=${OOM_SCAN:-1}
OOM_IGNORE_SCORE=${OOM_IGNORE_SCORE:-1000}
HEAP_SCAN=${HEAP_SCAN:-1}
DSH_UNIT=${DSH_UNIT:-dsh-event.service}
DSH_SERVICE=${DSH_SERVICE:-dsh-event}
DOWN_AFTER_S=${DOWN_AFTER_S:-600}
NOTIFY_URL=${NOTIFY_URL:-https://api.lishuyu.app/notify/send}
NOTIFY_CREDENTIALS=${NOTIFY_CREDENTIALS:-/etc/dsh-event/notify.env}
NOTIFY_LEVEL_DOWN=${NOTIFY_LEVEL_DOWN:-7}
NOTIFY_LEVEL_UP=${NOTIFY_LEVEL_UP:-3}
EVENT_URL=${EVENT_URL:-http://127.0.0.1:3081/hooks/events}
EVENT_CREDENTIALS=${EVENT_CREDENTIALS:-/srv/dsh-event/host-events.env}
HOST_LABEL=${HOST_LABEL:-$(hostname)}
STATE_DIR=${STATE_DIRECTORY:-/var/lib/dsh-event-health}

info() { printf 'health: %s\n' "$*"; }
error() { printf 'health: %s\n' "$*" >&2; }

case "$DOWN_AFTER_S" in ''|*[!0-9]*) error "DOWN_AFTER_S must be a whole number of seconds, got '$DOWN_AFTER_S'"; exit 64 ;; esac

# The value of one key in a state file, or nothing.
state_get() {
  local line
  [ -f "$1" ] || return 0
  while IFS= read -r line; do
    case "$line" in "$2="*) printf '%s' "${line#*=}"; return 0 ;; esac
  done < "$1"
}

# Replace a state file with the given key=value lines.
state_write() {
  local file=$1
  shift
  printf '%s\n' "$@" > "$file.new"
  mv "$file.new" "$file"
}

# One line: `healthy`, or what is wrong with the service's container.
status_of() {
  local ids out
  if ! ids=$(timeout 20 docker ps -aq --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
      --filter "label=com.docker.compose.service=$1" --filter "label=com.docker.compose.oneoff=False" 2>&1); then
    printf 'docker unavailable: %s' "$(printf '%s' "$ids" | tail -n 1)"
    return 0
  fi
  if [ -z "$ids" ]; then printf 'no container'; return 0; fi
  if ! out=$(timeout 20 docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' \
      "$(printf '%s\n' "$ids" | head -n 1)" 2>&1); then
    printf 'inspect failed: %s' "$(printf '%s' "$out" | tail -n 1)"
    return 0
  fi
  if [ "$out" = "running healthy" ]; then printf 'healthy'; else printf '%s' "$out"; fi
}

# The services to check: HEALTH_SERVICES when set, else the compose project's current services. Fails when neither answers.
services() {
  local out
  if [ -n "$HEALTH_SERVICES" ]; then printf '%s\n' $HEALTH_SERVICES; return 0; fi
  if ! out=$(timeout 30 docker compose --project-directory "$COMPOSE_DIR" -p "$COMPOSE_PROJECT" config --services 2>&1) || [ -z "$out" ]; then
    error "cannot read the services of $COMPOSE_DIR: $(printf '%s' "$out" | tail -n 1)"
    return 1
  fi
  printf '%s\n' "$out"
}

# Reads the kernel log (journalctl -k format short-iso) on stdin and writes one event body per container of the project with
# an out-of-memory kill into the directory argv[1]. argv[2]: `<container id> <compose service>` lines; argv[3]: the host label;
# argv[4]: OOM_IGNORE_SCORE. Prints one log line per kill.
OOM_PY='
import json, os, re, sys
out_dir, containers, host, ignore = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
names = dict(line.split(" ", 1) for line in containers.splitlines() if " " in line)
page = os.sysconf("SC_PAGE_SIZE")
ROW = re.compile(r"\[\s*\d+\]\s+\d+\s+\d+\s+\d+\s+\d+\s.*\s-?\d+\s+\S+$")
KILLED = re.compile(r"Killed process (\d+) \((.*?)\).*?anon-rss:(\d+)kB.*?oom_score_adj:(-?\d+)")
def gb(n): return "%.2f GB" % (n / 1e9)
block, incidents = None, {}
for raw in sys.stdin:
    stamp, _, text = raw.rstrip("\n").partition(" kernel: ")
    if not text:
        continue
    stamp = stamp.split(" ", 1)[0]
    if "invoked oom-killer:" in text:
        block = {"time": stamp, "rows": [], "usage": None, "swap": None, "memcg": None}
    elif block is None:
        continue
    elif m := re.match(r"memory: usage (\d+)kB, limit (\d+)kB", text):
        block["usage"] = (int(m[1]) * 1024, int(m[2]) * 1024)
    elif m := re.match(r"swap: usage (\d+)kB, limit (\d+)kB", text):
        block["swap"] = (int(m[1]) * 1024, int(m[2]) * 1024)
    elif m := ROW.match(text):
        # Columns after the pid: uid tgid total_vm rss [rss_anon rss_file rss_shmem] pgtables_bytes swapents oom_score_adj
        # name. rss_anon, where the kernel prints it, is what each process alone holds; shared pages count once in the cgroup.
        fields = text.split("]", 1)[1].split()
        pages = int(fields[4]) if len(fields) == 11 else int(fields[3])
        block["rows"].append((pages * page, fields[-1], int(fields[-2])))
    elif text.startswith("oom-kill:"):
        # A kill at the container limit names the container in oom_memcg. With DSH_MEM_LIMIT above the memory of the host
        # (the whole host serves DSH) the host runs out first, and a global kill has no oom_memcg, only the task_memcg of
        # the victim; without this fallback such kills were logged as outside the project and never reported.
        m = re.search(r"oom_memcg=[^,]*docker-([0-9a-f]{64})\.scope", text) or re.search(
            r"task_memcg=[^,]*docker-([0-9a-f]{64})\.scope", text)
        block["memcg"] = m[1] if m else None
    elif m := KILLED.search(text):
        cid = block["memcg"]
        service = names.get(cid or "")
        victim = "%s (pid %s, %s, oom_score_adj %s)" % (m[2], m[1], gb(int(m[3]) * 1024), m[4])
        if service is None:
            print("oom: %s killed %s outside the project; not reported" % (block["time"], victim))
        elif int(m[4]) >= ignore:
            print("oom: %s killed %s in %s; an agent command, killed first on purpose; not reported" % (block["time"], victim, service))
        else:
            print("oom: %s killed %s in %s" % (block["time"], victim, service))
            incidents.setdefault(cid, {"service": service, "kills": []})["kills"].append((victim, m[2], block))
        block = None
for cid, incident in incidents.items():
    kills = incident["kills"]
    first, last = kills[0][2], kills[-1][2]
    totals = {}
    for rss, name, adj in last["rows"]:
        count, size = totals.get(name, (0, 0))
        totals[name] = (count + 1, size + rss)
    top = sorted(totals.items(), key=lambda item: -item[1][1])[:6]
    table = "；".join("%s×%d %s" % (name, count, gb(size)) if count > 1 else "%s %s" % (name, gb(size)) for name, (count, size) in top)
    lines = ["%s 内核杀掉：%s" % (block["time"], victim) for victim, _, block in kills]
    if last["usage"]:
        lines.append("容器内存 %s / 上限 %s" % (gb(last["usage"][0]), gb(last["usage"][1])))
    if last["swap"]:
        lines.append("swap %s / 上限 %s" % (gb(last["swap"][0]), gb(last["swap"][1])))
    lines.append("当时最大的进程（按名字合计独占内存）：%s" % table)
    lines.append("MainThread 是 DSH 主进程（node），chrome 是共享的 headless 浏览器，其余多是 agent 跑的命令。")
    victims = "、".join(dict.fromkeys(k[1] for k in kills))
    key = "oom-%s-%s-%s" % (host, cid[:12], re.sub(r"[^0-9]", "", first["time"])[:14])
    body = {"kind": "host.memory.finding", "key": key, "subject": incident["service"],
            "title": "[内存不足] %s 上 %s 容器里的 %s 被内核杀掉" % (host, incident["service"], victims),
            "text": "\n".join(lines)}
    with open(os.path.join(out_dir, key + ".json.new"), "w") as handle:
        json.dump(body, handle, ensure_ascii=False)
    os.replace(os.path.join(out_dir, key + ".json.new"), os.path.join(out_dir, key + ".json"))
    print("oom: queued %s (%s)" % (key, body["title"]))
'

# Queue the out-of-memory kills the kernel logged since the last read (one event per container and read). The first read
# only records where the log ends.
oom_scan() {
  local cursor_file=$STATE_DIR/oom.cursor log containers cursor
  [ "$OOM_SCAN" = 1 ] || return 0
  mkdir -p "$STATE_DIR/oom"
  if [ ! -s "$cursor_file" ]; then
    cursor=$(journalctl -k -n 0 --show-cursor -q --no-pager 2>/dev/null | sed -n 's/^-- cursor: //p' | tail -n 1)
    [ -z "$cursor" ] || { printf '%s\n' "$cursor" > "$cursor_file"; info "oom: reading the kernel log from now on"; }
    return 0
  fi
  log=$(mktemp)
  # shellcheck disable=SC2064
  trap "rm -f '$log'" RETURN
  if ! journalctl -k --after-cursor "$(cat "$cursor_file")" --show-cursor -o short-iso -q --no-pager > "$log" 2>&1; then
    error "oom: reading the kernel log failed: $(tail -n 1 "$log")"
    return 0
  fi
  cursor=$(sed -n 's/^-- cursor: //p' "$log" | tail -n 1)
  [ -n "$cursor" ] || return 0
  containers=$(timeout 20 docker ps -aq --no-trunc --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
    | xargs -r timeout 20 docker inspect -f '{{.Id}} {{index .Config.Labels "com.docker.compose.service"}}') || containers=
  if ! sed '/^-- cursor: /d' "$log" | python3 -I -c "$OOM_PY" "$STATE_DIR/oom" "$containers" "$HOST_LABEL" "$OOM_IGNORE_SCORE" > "$log.out" 2>&1; then
    error "oom: reading the kills failed; the same lines are read again next time: $(tail -n 1 "$log.out")"
    rm -f "$log.out"
    return 0
  fi
  while IFS= read -r line; do info "$line"; done < "$log.out"
  rm -f "$log.out"
  printf '%s\n' "$cursor" > "$cursor_file.new"
  mv "$cursor_file.new" "$cursor_file"
}

# Reads the service's journal (short-iso) on stdin and writes one event body per heap-limit stop to argv[1] (the oom/
# queue). argv[2]: host label; argv[3]: service name; argv[4]: the state file with the last heap limit and heap line, read
# first and rewritten. Prints one log line per stop.
HEAP_PY='
import json, os, re, sys
out_dir, host, service, last_file = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
last = {}
if os.path.exists(last_file):
    for line in open(last_file, encoding="utf-8"):
        key, _, value = line.rstrip("\n").partition("=")
        if key in ("limit", "heap"):
            last[key] = value
for raw in sys.stdin:
    text = raw.rstrip("\n")
    when = text.split(" ", 1)[0]
    limit = re.search(r"heap limit: (\S+) MiB", text)
    if limit:
        last["limit"] = "%s MiB" % limit[1]
    at = text.find("sysmon: service heap")
    if at >= 0:
        last["heap"] = "%s %s" % (when, text[at:])
    if "Reached heap limit" not in text:
        continue
    key = "heap-%s-%s" % (host, re.sub(r"[^0-9]", "", when)[:14])
    lines = ["%s V8 报 Reached heap limit：DSH 主进程的堆用到上限，进程退出，容器随后自动重启，被打断的回合由宿主机续跑。" % when]
    lines.append("堆上限：%s（compose 的 DSH_HEAP_MB）" % last.get("limit", "未读到"))
    lines.append("退出前最后一次堆读数：%s" % last.get("heap", "未读到（sysmon 每 5 分钟记一行 sysmon: service heap）"))
    lines.append("堆里主要是已加载会话的日志；长会话的冷载荷见日志行 session-data: … moved N event payloads，空闲会话的卸载见 session-idle。")
    body = {"kind": "host.memory.finding", "key": key, "subject": service,
            "title": "[内存不足] %s 上 %s 的主进程 V8 堆用到上限后退出" % (host, service),
            "text": "\n".join(lines)}
    with open(os.path.join(out_dir, key + ".json.new"), "w") as handle:
        json.dump(body, handle, ensure_ascii=False)
    os.replace(os.path.join(out_dir, key + ".json.new"), os.path.join(out_dir, key + ".json"))
    print("heap: queued %s (%s)" % (key, body["title"]))
with open(last_file + ".new", "w", encoding="utf-8") as handle:
    for key in ("limit", "heap"):
        if key in last:
            handle.write("%s=%s\n" % (key, last[key]))
os.replace(last_file + ".new", last_file)
'

# Queue the heap-limit stops the service logged since the last read (one event per stop). The first read only records where
# the log ends.
heap_scan() {
  local cursor_file=$STATE_DIR/heap.cursor log cursor
  [ "$HEAP_SCAN" = 1 ] || return 0
  mkdir -p "$STATE_DIR/oom"
  if [ ! -s "$cursor_file" ]; then
    cursor=$(journalctl -u "$DSH_UNIT" -n 0 --show-cursor -q --no-pager 2>/dev/null | sed -n 's/^-- cursor: //p' | tail -n 1)
    [ -z "$cursor" ] || { printf '%s\n' "$cursor" > "$cursor_file"; info "heap: reading the $DSH_UNIT log from now on"; }
    return 0
  fi
  log=$(mktemp)
  # shellcheck disable=SC2064
  trap "rm -f '$log'" RETURN
  if ! journalctl -u "$DSH_UNIT" --after-cursor "$(cat "$cursor_file")" --show-cursor -o short-iso -q --no-pager > "$log" 2>&1; then
    error "heap: reading the $DSH_UNIT log failed: $(tail -n 1 "$log")"
    return 0
  fi
  cursor=$(sed -n 's/^-- cursor: //p' "$log" | tail -n 1)
  [ -n "$cursor" ] || return 0
  if ! sed '/^-- cursor: /d' "$log" | python3 -I -c "$HEAP_PY" "$STATE_DIR/oom" "$HOST_LABEL" "$DSH_SERVICE" "$STATE_DIR/heap.last" > "$log.out" 2>&1; then
    error "heap: reading the stops failed; the same lines are read again next time: $(tail -n 1 "$log.out")"
    rm -f "$log.out"
    return 0
  fi
  while IFS= read -r line; do info "$line"; done < "$log.out"
  rm -f "$log.out"
  printf '%s\n' "$cursor" > "$cursor_file.new"
  mv "$cursor_file.new" "$cursor_file"
}

cmd_check() {
  local now svc file status since down_sent up_pending list
  local -a due=()
  now=$(date +%s)
  oom_scan
  heap_scan
  for file in "$STATE_DIR"/oom/*.json; do
    if [ -e "$file" ]; then due+=("out-of-memory event $(basename "$file" .json)"); fi
  done
  list=$(services) || exit 1
  # A service the project no longer has is not checked, and its open outage goes with it.
  for file in "$STATE_DIR"/*.state; do
    [ -e "$file" ] || continue
    svc=$(basename "$file" .state)
    if ! printf '%s\n' "$list" | grep -qxF -- "$svc"; then
      rm -f "$file"
      info "$svc is no longer a service of $COMPOSE_PROJECT; dropped its state"
    fi
  done
  for svc in $list; do
    file="$STATE_DIR/$svc.state"
    status=$(status_of "$svc")
    since=$(state_get "$file" since)
    down_sent=$(state_get "$file" down_sent)
    up_pending=$(state_get "$file" up_pending)
    if [ "$status" = healthy ]; then
      [ -f "$file" ] || continue
      if [ "$down_sent" = 1 ]; then
        if [ "$up_pending" != 1 ]; then
          state_write "$file" "since=$since" "down_sent=1" "up_pending=1" "reason=$(state_get "$file" reason)" "recovered=$now"
          info "$svc is healthy again after $((now - since)) s; recovery notice due"
        fi
        due+=("$svc recovered")
      else
        rm -f "$file"
        info "$svc is healthy again after $((now - since)) s, within DOWN_AFTER_S=$DOWN_AFTER_S; nothing to report"
      fi
      continue
    fi
    if [ -z "$since" ]; then
      since=$now
      down_sent=0
      info "$svc is not healthy: $status"
    fi
    # Unhealthy again before its recovery notice went out: the same outage goes on, and no second down notice is due.
    state_write "$file" "since=$since" "down_sent=${down_sent:-0}" "up_pending=0" "reason=$status"
    if [ "${down_sent:-0}" = 1 ]; then
      info "$svc still not healthy after $((now - since)) s ($status); already reported"
    elif [ $((now - since)) -ge "$DOWN_AFTER_S" ]; then
      due+=("$svc not healthy for $((now - since)) s ($status)")
    fi
  done
  if [ ${#due[@]} -gt 0 ]; then
    error "notice due: $(IFS=';'; printf '%s' "${due[*]}")"
    exit 1
  fi
}

# The value of NAME in a KEY=value credentials file; fails loudly when the file or the name is missing.
credential() {
  local file=$1 name=$2 line value=''
  if [ ! -f "$file" ]; then
    error "credentials file $file does not exist; it must hold $name=<token> (owner root, mode 0600)"
    return 1
  fi
  [ "$(stat -c '%a' "$file")" = 600 ] || error "warning: $file has mode $(stat -c '%a' "$file"); it should be 0600"
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in "$name="*) value=${line#*=} ;; esac
  done < "$file"
  value=${value#\"}
  value=${value%\"}
  if [ -z "$value" ]; then
    error "credentials file $file has no $name"
    return 1
  fi
  printf '%s' "$value"
}

# POST the JSON in $2 to $1 with the bearer token $3; prints the HTTP status, or fails when the request did not complete.
post() {
  local url=$1 body=$2 token=$3 response=$4
  # The token goes to curl on stdin, so it is never on a command line.
  printf 'header = "Authorization: Bearer %s"\n' "$token" \
    | curl -sS --config - --max-time 30 -o "$response" -w '%{http_code}' \
        -H 'content-type: application/json' --data-binary "@$body" "$url"
}

# send <service> <down|up> <key> <title> <text>
send() {
  local svc=$1 phase=$2 key=$3 title=$4 text=$5 token code body response level kind
  body=$(mktemp)
  response=$(mktemp)
  # shellcheck disable=SC2064
  trap "rm -f '$body' '$response'" RETURN
  if [ "$svc" = "$DSH_SERVICE" ]; then
    token=$(credential "$NOTIFY_CREDENTIALS" NOTIFY_SEND_TOKEN) || return 1
    if [ "$phase" = down ]; then level=$NOTIFY_LEVEL_DOWN; else level=$NOTIFY_LEVEL_UP; fi
    python3 -c 'import json, sys; print(json.dumps({"title": sys.argv[1], "body": sys.argv[2], "level": int(sys.argv[3]), "idempotency_key": sys.argv[4]}, ensure_ascii=False))' \
      "$title" "$text" "$level" "$key" > "$body"
    if ! code=$(post "$NOTIFY_URL" "$body" "$token" "$response"); then
      error "$svc $phase notice to $NOTIFY_URL did not complete (key $key); due again on the next run"
      return 1
    fi
    case "$code" in
      2??) info "$svc $phase notice sent to $NOTIFY_URL (key $key, HTTP $code)" ;;
      502) error "$svc $phase notice to $NOTIFY_URL answered 502 (delivery failed or unknown; key $key): $(head -c 300 "$response"); not retried" ;;
      *) error "$svc $phase notice to $NOTIFY_URL answered HTTP $code (key $key): $(head -c 300 "$response")"; return 1 ;;
    esac
    return 0
  fi
  token=$(credential "$EVENT_CREDENTIALS" EVENT_INGEST_TOKEN_HOST) || return 1
  if [ "$phase" = down ]; then kind=host.container.warn; else kind=host.container.info; fi
  python3 -c 'import json, sys; print(json.dumps({"kind": sys.argv[1], "key": sys.argv[2], "subject": sys.argv[3], "title": sys.argv[4], "text": sys.argv[5]}, ensure_ascii=False))' \
    "$kind" "$key" "$svc" "$title" "$text" > "$body"
  if ! code=$(post "$EVENT_URL" "$body" "$token" "$response"); then
    error "$svc $phase event to $EVENT_URL did not complete (key $key); due again on the next run"
    return 1
  fi
  case "$code" in
    2??) info "$svc $phase event $kind sent to $EVENT_URL (key $key, HTTP $code): $(head -c 200 "$response")" ;;
    *) error "$svc $phase event to $EVENT_URL answered HTTP $code (key $key): $(head -c 300 "$response")"; return 1 ;;
  esac
}

# Send the queued out-of-memory events to DSH's /hooks/events; each stays queued until DSH takes it.
send_oom() {
  local file token code response failed=0
  for file in "$STATE_DIR"/oom/*.json; do
    [ -e "$file" ] || continue
    token=$(credential "$EVENT_CREDENTIALS" EVENT_INGEST_TOKEN_HOST) || return 1
    response=$(mktemp)
    if code=$(post "$EVENT_URL" "$file" "$token" "$response") && [ "${code#2}" != "$code" ]; then
      info "out-of-memory event $(basename "$file" .json) sent to $EVENT_URL (HTTP $code): $(head -c 200 "$response")"
      rm -f "$file"
    else
      error "out-of-memory event $(basename "$file" .json) to $EVENT_URL answered ${code:-nothing}: $(head -c 300 "$response"); due again on the next run"
      failed=1
    fi
    rm -f "$response"
  done
  return "$failed"
}

cmd_alert() {
  local now file svc since down_sent up_pending reason recovered key failed=0
  now=$(date +%s)
  send_oom || failed=1
  for file in "$STATE_DIR"/*.state; do
    [ -e "$file" ] || continue
    svc=$(basename "$file" .state)
    since=$(state_get "$file" since)
    down_sent=$(state_get "$file" down_sent)
    up_pending=$(state_get "$file" up_pending)
    reason=$(state_get "$file" reason)
    recovered=$(state_get "$file" recovered)
    key="$COMPOSE_PROJECT-$HOST_LABEL-$svc-$since"
    if [ "$up_pending" = 1 ]; then
      if send "$svc" up "$key-recovered" "$HOST_LABEL 上的 $svc 已恢复" \
          "$svc on $HOST_LABEL is healthy again after $(( (recovered - since) / 60 )) min ($(date -d "@$since" '+%F %T %Z') to $(date -d "@$recovered" '+%T %Z'))."; then
        rm -f "$file"
      else
        failed=1
      fi
    elif [ "$down_sent" != 1 ] && [ $((now - since)) -ge "$DOWN_AFTER_S" ]; then
      if send "$svc" down "$key" "$HOST_LABEL 上的 $svc 不可用" \
          "$svc on $HOST_LABEL has not been healthy for $(( (now - since) / 60 )) min, since $(date -d "@$since" '+%F %T %Z'): $reason."; then
        state_write "$file" "since=$since" "down_sent=1" "up_pending=0" "reason=$reason"
      else
        failed=1
      fi
    fi
  done
  return "$failed"
}

[ -d "$STATE_DIR" ] || { error "state directory $STATE_DIR does not exist"; exit 1; }
exec 9>"$STATE_DIR/lock"
flock 9
case "${1:-}" in
  check) cmd_check ;;
  alert) cmd_alert ;;
  *) error "usage: $0 check|alert"; exit 64 ;;
esac
