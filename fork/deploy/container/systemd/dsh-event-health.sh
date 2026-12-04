#!/bin/bash
# Health check and alert of the dsh-event compose project (fork/deploy/RUNBOOK.md, "Linux container host"). Installed as
# /usr/local/libexec/dsh-event/health.sh and run as root by two oneshot units:
#   health.sh check  (dsh-event-health.service, every minute from dsh-event-health.timer)
#     Reads each compose service's container state. A service that is not running-and-healthy for DOWN_AFTER_S seconds,
#     or one that came back after its outage was reported, makes the check fail; OnFailure= then starts the alert unit.
#   health.sh alert  (dsh-event-alert.service)
#     Sends each due notice once: DSH itself (DSH_SERVICE) through NOTIFY_URL, past DSH, since DSH cannot report its own
#     outage; every other service as a host.container.* event to DSH's /hooks/events. A notice carries an idempotency
#     key (one per outage), and a recovery notice follows a reported outage. NOTIFY_URL answering 502 means delivery
#     failed or is unknown: the notice counts as sent and is not retried. Any other failure keeps it due for the next run.
# Settings come from the environment (EnvironmentFile /etc/dsh-event/health.env); the defaults are below. State lives in
# STATE_DIRECTORY (/var/lib/dsh-event-health), one file per service with an open outage.
set -euo pipefail

COMPOSE_PROJECT=${COMPOSE_PROJECT:-dsh-event}
HEALTH_SERVICES=${HEALTH_SERVICES:-dsh-event searxng disk-watch}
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

cmd_check() {
  local now svc file status since down_sent up_pending
  local -a due=()
  now=$(date +%s)
  for svc in $HEALTH_SERVICES; do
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

cmd_alert() {
  local now file svc since down_sent up_pending reason recovered key failed=0
  now=$(date +%s)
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
