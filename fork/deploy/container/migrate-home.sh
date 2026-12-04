#!/bin/bash
# Copy the event service's home from the mini into the DSH volume of the Linux container host (fork/deploy/RUNBOOK.md,
# "Drill" and "Cutover"). Run it on the operator's machine, which reaches both hosts with ssh:
#   fork/deploy/container/migrate-home.sh drill   # the service on the mini keeps running; files it writes meanwhile differ
#   fork/deploy/container/migrate-home.sh final   # refuses unless the service on the mini is stopped; any difference fails
#   fork/deploy/container/migrate-home.sh verify  # copies nothing: compares the volume with the source again, strictly
# The data flows from the source's ssh through this machine's pipe into the destination's ssh; nothing of it is written
# here. Only the two manifests (names, modes, sizes, SHA-256) land in a private temporary directory, removed on exit.
# What is copied and what is left out: INCLUDE, EXCLUDE_NAMES and EXCLUDE_PATHS in migrate-home.py beside this script.
# The source is only read: as the service user, through `sudo -n -u`, from `cd /`. Nothing here deletes, moves or
# changes anything on the source. The destination volume must be empty (or absent: it is created with compose's labels);
# every entry lands owned by the container user with the source's permission bits, and the volume root is 0700.
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
usage: migrate-home.sh drill|final|verify [options]
  --source-host HOST       ssh name of the source, or `local` for this machine   (mini)
  --source-user USER       service user read through sudo -n -u; empty: no sudo  (dsh-runtime)
  --source-home DIR        the service user's home on the source                 (/Users/dsh-runtime)
  --source-python PATH     Python 3.9+ on the source                              (/usr/bin/python3)
  --service-pattern TEXT   pgrep -f pattern of the event service process           (node_modules/@deepseek-ai/dsh/lib/bin.js event)
  --service-label LABEL    launchd label of the service; empty: no launchd check  (app.lishuyu.dsh-events)
  --dest-host HOST         ssh name of the container host                          (server)
  --dest-volume NAME       docker volume mounted at the container's home           (dsh-event_dsh-home)
  --uid N --gid N          owner of every copied entry in the volume               (10001 10001)
EOF
  exit 64
}

[ $# -ge 1 ] || usage
MODE=$1
shift
case "$MODE" in drill|final|verify) ;; *) usage ;; esac
SOURCE_HOST=mini
SOURCE_USER=dsh-runtime
SOURCE_HOME=/Users/dsh-runtime
SOURCE_PYTHON=/usr/bin/python3
SERVICE_PATTERN='node_modules/@deepseek-ai/dsh/lib/bin.js event'
SERVICE_LABEL=app.lishuyu.dsh-events
DEST_HOST=server
DEST_VOLUME=dsh-event_dsh-home
OWNER_UID=10001
OWNER_GID=10001
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || usage
  case "$1" in
    --source-host) SOURCE_HOST=$2 ;;
    --source-user) SOURCE_USER=$2 ;;
    --source-home) SOURCE_HOME=$2 ;;
    --source-python) SOURCE_PYTHON=$2 ;;
    --service-pattern) SERVICE_PATTERN=$2 ;;
    --service-label) SERVICE_LABEL=$2 ;;
    --dest-host) DEST_HOST=$2 ;;
    --dest-volume) DEST_VOLUME=$2 ;;
    --uid) OWNER_UID=$2 ;;
    --gid) OWNER_GID=$2 ;;
    *) usage ;;
  esac
  shift 2
done
case "$OWNER_UID$OWNER_GID" in ''|*[!0-9]*) echo "migrate-home: --uid and --gid must be numbers" >&2; exit 64 ;; esac
case "$DEST_VOLUME" in *_*) ;; *) echo "migrate-home: --dest-volume must be <compose project>_<volume>" >&2; exit 64 ;; esac

HELPER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/migrate-home.py"
[ -f "$HELPER" ] || { echo "migrate-home: $HELPER is missing" >&2; exit 66; }
SSH=(ssh -o BatchMode=yes -o ServerAliveInterval=30 -o Compression=yes)
STARTED=$(date +%s)

log() { printf '%s migrate-home: %s\n' "$(date +%H:%M:%S)" "$*" >&2; }
die() { log "$*"; exit 1; }

# One shell word for the remote shell (bash or zsh): single-quoted, inner quotes escaped.
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

# Run the helper on the source with the given arguments, the helper itself on stdin. `as_service` reads as the service user.
source_helper() {
  local as=$1 cmd arg
  shift
  cmd="cd / &&"
  if [ "$as" = as_service ] && [ -n "$SOURCE_USER" ]; then cmd+=" sudo -n -u $(q "$SOURCE_USER")"; fi
  cmd+=" $(q "$SOURCE_PYTHON") -"
  for arg in "$@"; do cmd+=" $(q "$arg")"; done
  if [ "$SOURCE_HOST" = local ]; then
    /bin/bash -c "$cmd" < "$HELPER"
  else
    "${SSH[@]}" "$SOURCE_HOST" "$cmd" < "$HELPER"
  fi
}

# Run a command line on the destination.
dest() { "${SSH[@]}" "$DEST_HOST" "$1"; }

log "$MODE: $SOURCE_HOST:$SOURCE_HOME (as ${SOURCE_USER:-the ssh user}) -> $DEST_HOST volume $DEST_VOLUME (owner $OWNER_UID:$OWNER_GID)"

# The source service: a final copy needs it stopped; a drill copy only reports it.
if [ -n "$SOURCE_USER" ]; then
  SERVICE_USER=$SOURCE_USER
elif [ "$SOURCE_HOST" = local ]; then
  SERVICE_USER=$(id -un)
else
  SERVICE_USER=$("${SSH[@]}" "$SOURCE_HOST" 'id -un')
fi
PATTERN_HEX=$(printf '%s' "$SERVICE_PATTERN" | od -An -tx1 | tr -d ' \n')
service_stopped() { source_helper plain check-stopped --user "$SERVICE_USER" --pattern-hex "$PATTERN_HEX" --label "$SERVICE_LABEL"; }
if service_stopped; then
  SERVICE_STOPPED=yes
else
  SERVICE_STOPPED=no
fi
if [ "$MODE" = final ] && [ "$SERVICE_STOPPED" = no ]; then
  die "refusing the final copy: stop the event service on $SOURCE_HOST first (RUNBOOK \"Cutover\"); nothing was copied"
fi
[ "$SERVICE_STOPPED" = yes ] || log "$MODE: the source service is running; files it writes are listed as different"

# The destination volume: created with compose's labels when absent, refused when a container uses it or, to copy, when it
# holds anything.
dest "sudo -n true" || die "sudo -n fails on $DEST_HOST"
if ! dest "sudo -n docker volume inspect $(q "$DEST_VOLUME") >/dev/null 2>&1"; then
  [ "$MODE" != verify ] || die "there is no volume $DEST_VOLUME to verify"
  dest "sudo -n docker volume create --label com.docker.compose.project=$(q "${DEST_VOLUME%%_*}") --label com.docker.compose.volume=$(q "${DEST_VOLUME#*_}") $(q "$DEST_VOLUME") >/dev/null"
  log "created the volume $DEST_VOLUME"
fi
MOUNT=$(dest "sudo -n docker volume inspect -f '{{.Mountpoint}}' $(q "$DEST_VOLUME")")
[ -n "$MOUNT" ] || die "no mountpoint for $DEST_VOLUME"
USERS=$(dest "sudo -n docker ps -q --filter volume=$(q "$DEST_VOLUME")")
[ -z "$USERS" ] || die "a running container uses $DEST_VOLUME; stop the project first (sudo systemctl stop dsh-event, or docker compose down)"
if [ "$MODE" != verify ]; then
  FIRST=$(dest "sudo -n find $(q "$MOUNT") -mindepth 1 -maxdepth 1 -print -quit")
  [ -z "$FIRST" ] || die "$DEST_VOLUME is not empty; remove it first (sudo docker volume rm $DEST_VOLUME) so no earlier copy mixes in"

  # Copy: the source streams a tar of the selected entries, owned by uid:gid; root's tar on the destination keeps owners
  # and modes. pipefail fails the step when either side fails.
  log "copying"
  source_helper as_service stream --home "$SOURCE_HOME" --uid "$OWNER_UID" --gid "$OWNER_GID" \
    | dest "sudo -n tar -x -f - -C $(q "$MOUNT") --numeric-owner --same-owner --same-permissions"
  dest "sudo -n chown $OWNER_UID:$OWNER_GID $(q "$MOUNT") && sudo -n chmod 0700 $(q "$MOUNT")"
  log "copied"
fi
log "listing both sides"

TMP=$(mktemp -d "${TMPDIR:-/tmp}/migrate-home.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
chmod 700 "$TMP"
source_helper as_service manifest --root "$SOURCE_HOME" --select > "$TMP/source.jsonl"
dest "sudo -n /usr/bin/python3 - manifest --root $(q "$MOUNT")" < "$HELPER" > "$TMP/dest.jsonl"

ALLOW=()
[ "$MODE" != drill ] || ALLOW=(--allow-changes)
if python3 "$HELPER" compare "$TMP/source.jsonl" "$TMP/dest.jsonl" --uid "$OWNER_UID" --gid "$OWNER_GID" ${ALLOW[@]+"${ALLOW[@]}"}; then
  RESULT=0
else
  RESULT=1
fi

if [ "$MODE" = final ]; then
  service_stopped || { log "the source service started during the copy"; RESULT=1; }
fi
if [ "$RESULT" -eq 0 ]; then
  log "$MODE copy verified in $(( $(date +%s) - STARTED )) s"
else
  log "$MODE copy FAILED verification ($(( $(date +%s) - STARTED )) s); the source is untouched, the volume holds the copy"
fi
exit "$RESULT"
