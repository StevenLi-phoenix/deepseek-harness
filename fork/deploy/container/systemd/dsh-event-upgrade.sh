#!/bin/bash
# Upgrade of the dsh-event image on request (fork/deploy/RUNBOOK.md, "Linux container host", "Upgrades"): the container
# host's counterpart of the mini's dsh-upgrade service. Installed as /usr/local/libexec/dsh-event/upgrade.sh with
# fork/deploy/upgrade-common.sh beside it, and run as root:
#   upgrade.sh serve               (dsh-event-upgrade.service, started by dsh-event-upgrade.path when a request exists)
#     Takes the request `.dsh/upgrade/request` from the DSH volume: one line, `main` or a full 40-hex commit SHA, written by
#     the agent in the container (or by `upgrade.sh request`). It resolves `main` to the revision label of the `:main` image,
#     reports and stops when that commit already runs, waits up to IMAGE_WAIT_S for IMAGE_REPO:<sha> to exist and pulls it,
#     waits up to DRAIN_S for running turns to end, sets DSH_IMAGE_TAG in the compose project's .env, restarts
#     dsh-event.service, and keeps the new image only when every UPGRADE_SERVICES container is running, healthy and of that
#     revision within HEALTH_WAIT_S and stays so for SETTLE_S; otherwise it puts the previous tag back and restarts again.
#     Every outcome goes to the main agent as an `operator.dsh-upgrade` event and into `.dsh/upgrade/result`.
#   upgrade.sh request <main|sha>  (the operator, through ssh)
#     Writes the request as the agent would, then waits up to REQUEST_WAIT_S for its result, prints it, and exits 0 when that
#     commit runs.
# The request comes from a process that reads strangers' content, so it is data: the volume is reached without following a
# link, only a regular file of SERVICE_UID with one link and at most REQUEST_MAX_BYTES bytes counts, its content is matched
# whole against the two forms, and only IMAGE_REPO at the resolved full SHA ever runs. No path, tag, file or command comes from
# it. Settings come from the environment (EnvironmentFile /etc/dsh-event/upgrade.env); the defaults are below. No token reaches
# a command line or the log.
set -euo pipefail

# `upgrade.sh request` runs from a root shell, not from the unit, so it reads the unit's settings itself.
UPGRADE_ENV=${UPGRADE_ENV:-/etc/dsh-event/upgrade.env}
if [ "${1:-}" = request ] && [ -f "$UPGRADE_ENV" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$UPGRADE_ENV"
  set +a
fi

COMPOSE_DIR=${COMPOSE_DIR:-/srv/dsh-event}
COMPOSE_PROJECT=${COMPOSE_PROJECT:-dsh-event}
COMPOSE_UNIT=${COMPOSE_UNIT:-dsh-event.service}
IMAGE_REPO=${IMAGE_REPO:-ghcr.io/stevenli-phoenix/dsh-event}
DSH_SERVICE=${DSH_SERVICE:-dsh-event}
UPGRADE_SERVICES=${UPGRADE_SERVICES:-dsh-event disk-watch}
VOLUME_DIR=${VOLUME_DIR:-/var/lib/docker/volumes/dsh-event_dsh-home/_data}
SERVICE_UID=${SERVICE_UID:-10001}
SERVICE_GID=${SERVICE_GID:-10001}
REQUEST_MAX_BYTES=${REQUEST_MAX_BYTES:-64}
REQUEST_SETTLE_S=${REQUEST_SETTLE_S:-2}
URL=${URL:-http://127.0.0.1:3081}
IMAGE_WAIT_S=${IMAGE_WAIT_S:-2700}
IMAGE_POLL_S=${IMAGE_POLL_S:-60}
PULL_TIMEOUT_S=${PULL_TIMEOUT_S:-900}
DRAIN_S=${DRAIN_S:-600}
DRAIN_POLL_S=${DRAIN_POLL_S:-10}
HEALTH_WAIT_S=${HEALTH_WAIT_S:-300}
HEALTH_POLL_S=${HEALTH_POLL_S:-5}
SETTLE_S=${SETTLE_S:-120}
REQUEST_WAIT_S=${REQUEST_WAIT_S:-$((IMAGE_WAIT_S + PULL_TIMEOUT_S + DRAIN_S + 2 * (HEALTH_WAIT_S + SETTLE_S) + 600))}
REQUEST_POLL_S=${REQUEST_POLL_S:-5}
STUCK_WAIT_S=${STUCK_WAIT_S:-60}
STATE_DIR=${STATE_DIRECTORY:-/var/lib/dsh-event-upgrade}
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=fork/deploy/upgrade-common.sh
. "$HERE/upgrade-common.sh"

log() { printf '%s dsh-upgrade: %s\n' "$(date '+%F %T')" "$*"; }
die() { log "$*" >&2; exit 1; }

for name in REQUEST_MAX_BYTES REQUEST_SETTLE_S IMAGE_WAIT_S IMAGE_POLL_S PULL_TIMEOUT_S DRAIN_S DRAIN_POLL_S HEALTH_WAIT_S \
    HEALTH_POLL_S SETTLE_S REQUEST_WAIT_S REQUEST_POLL_S STUCK_WAIT_S SERVICE_UID SERVICE_GID; do
  case "${!name}" in '' | *[!0-9]*) die "$name must be a whole number, got '${!name}'" ;; esac
done

# File access inside the volume. Every path starts at VOLUME_DIR and opens each component relative to its parent with
# O_NOFOLLOW, so a link the container planted never leads root out of the volume; directories must belong to SERVICE_UID.
#   take                 move the request aside and print `none`, `ok <main|sha>` or `rejected <reason>`; the request is gone
#   write <name> <line>… replace .dsh/upgrade/<name> (result or request) with the lines, owned by the service user
#   read <name>          print .dsh/upgrade/<name>, or nothing
#   token                print EVENT_INGEST_TOKEN_OPERATOR from .dsh/.env
VOLUME_PY='
import os, re, stat, sys

volume, uid, gid, limit, command, args = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), sys.argv[5], sys.argv[6:]
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
FILE = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK


class Refused(Exception):
    pass


class Stuck(Refused):
    """A refusal that leaves the request where the path unit sees it."""


def open_dir(names, create=False):
    fd = os.open(volume, os.O_RDONLY | os.O_DIRECTORY)
    for name in names:
        try:
            try:
                child = os.open(name, DIRECTORY, dir_fd=fd)
            except FileNotFoundError:
                if not create:
                    return None
                os.mkdir(name, 0o700, dir_fd=fd)
                child = os.open(name, DIRECTORY, dir_fd=fd)
                os.fchown(child, uid, gid)
            except OSError as error:
                raise Refused("%s is a link or not a directory (%s)" % (name, error.strerror))
        finally:
            os.close(fd)
        fd = child
        if os.fstat(fd).st_uid != uid:
            os.close(fd)
            raise Refused("%s does not belong to uid %d" % (name, uid))
    return fd


def read_file(directory, name, size):
    """The bytes of a regular file of the service user with one link, at most size bytes; Refused otherwise."""
    try:
        fd = os.open(name, FILE, dir_fd=directory)
    except FileNotFoundError:
        return None
    except OSError as error:
        raise Refused("%s is a link or cannot be opened (%s)" % (name, error.strerror))
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise Refused("%s is not a regular file" % name)
        if info.st_uid != uid:
            raise Refused("%s does not belong to uid %d" % (name, uid))
        if info.st_nlink != 1:
            raise Refused("%s has %d links" % (name, info.st_nlink))
        if info.st_size > size:
            raise Refused("%s holds %d bytes, more than %d" % (name, info.st_size, size))
        data = os.read(fd, size + 1)
        if len(data) > size:
            raise Refused("%s holds more than %d bytes" % (name, size))
        return data
    finally:
        os.close(fd)


def take():
    try:
        directory = open_dir((".dsh", "upgrade"))
    except Refused as refused:
        # The path unit follows links, so a request behind this directory would start the unit again and again: the
        # directory moves aside, inside .dsh and without following it.
        try:
            home = open_dir((".dsh",))
            if home is None:
                raise Refused(".dsh vanished")
            os.rename("upgrade", "upgrade.rejected-%d" % os.getpid(), src_dir_fd=home, dst_dir_fd=home)
        except (Refused, OSError) as error:
            raise Stuck("%s, and it could not be moved aside (%s)" % (refused, error))
        raise Refused("%s; it was moved aside" % refused)
    if directory is None:
        return "none"
    try:
        info = os.stat("request", dir_fd=directory, follow_symlinks=False)
    except FileNotFoundError:
        return "none"
    if stat.S_ISDIR(info.st_mode):
        os.rename("request", "request.rejected-%d" % os.getpid(), src_dir_fd=directory, dst_dir_fd=directory)
        raise Refused("the request is a directory")
    if not stat.S_ISREG(info.st_mode):
        os.unlink("request", dir_fd=directory)
        raise Refused("the request is a link, a pipe or a device, not a regular file")
    # Renamed first, so a request written meanwhile stays for the next run and this one is served once.
    try:
        os.rename("request", "request.taken", src_dir_fd=directory, dst_dir_fd=directory)
    except OSError as error:
        os.unlink("request", dir_fd=directory)
        raise Refused("the request could not be taken (%s)" % error.strerror)
    try:
        data = read_file(directory, "request.taken", limit)
    finally:
        try:
            os.unlink("request.taken", dir_fd=directory)
        except OSError as error:
            print("dsh-upgrade: could not remove request.taken: %s" % error.strerror, file=sys.stderr)
    if data is None:
        raise Refused("the request vanished while being taken")
    try:
        text = data.decode("ascii")
    except UnicodeDecodeError:
        raise Refused("the request is not ASCII")
    if text.endswith("\n"):
        text = text[:-1]
    if not re.fullmatch(r"main|[0-9a-f]{40}", text):
        raise Refused("the request is neither main nor a full 40-hex commit SHA")
    return "ok " + text


def write(name, lines):
    directory = open_dir((".dsh", "upgrade"), create=True)
    staged = name + ".new"
    try:
        os.unlink(staged, dir_fd=directory)
    except FileNotFoundError:
        pass
    fd = os.open(staged, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644, dir_fd=directory)
    try:
        os.fchown(fd, uid, gid)
        os.write(fd, "".join(line + "\n" for line in lines).encode())
        os.fsync(fd)
    finally:
        os.close(fd)
    os.rename(staged, name, src_dir_fd=directory, dst_dir_fd=directory)


try:
    if command == "take":
        try:
            print(take())
        except Refused as refused:
            print("%s %s" % ("stuck" if isinstance(refused, Stuck) else "rejected", refused))
    elif command == "write" and args and args[0] in ("result", "request"):
        write(args[0], args[1:])
    elif command == "read" and len(args) == 1 and args[0] == "result":
        directory = open_dir((".dsh", "upgrade"))
        data = None if directory is None else read_file(directory, args[0], 4096)
        sys.stdout.write("" if data is None else data.decode("utf-8", "replace"))
    elif command == "token":
        directory = open_dir((".dsh",))
        data = None if directory is None else read_file(directory, ".env", 1 << 20)
        for line in ("" if data is None else data.decode("utf-8", "replace")).splitlines():
            if line.startswith("EVENT_INGEST_TOKEN_OPERATOR="):
                print(line.split("=", 1)[1].strip().strip(chr(34) + chr(39)))
                break
        else:
            sys.exit(1)
    else:
        sys.exit("usage: take | write result|request <line>... | read result | token")
except Refused as refused:
    sys.exit("dsh-upgrade: %s" % refused)
'

volume() { python3 -I -c "$VOLUME_PY" "$VOLUME_DIR" "$SERVICE_UID" "$SERVICE_GID" "$REQUEST_MAX_BYTES" "$@"; }

# The running container of a compose service, or nothing.
container_of() {
  timeout 20 docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
    --filter "label=com.docker.compose.service=$1" --filter "label=com.docker.compose.oneoff=False" \
    --filter status=running | head -n 1
}

# `<status> <health> <started at> <image revision>` of a container.
container_state() {
  timeout 20 docker inspect -f \
    '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.State.StartedAt}} {{index .Config.Labels "org.opencontainers.image.revision"}}' "$1"
}

image_revision() { timeout 20 docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$1"; }

is_sha() { [[ "$1" =~ ^[0-9a-f]{40}$ ]]; }

# The first-login token of the running DSH, from the newest `dsh web:` line its container printed since it started. It is
# printed only into the caller's variable, never logged.
web_token() {
  local id started
  id=$(container_of "$DSH_SERVICE")
  [ -n "$id" ] || return 1
  started=$(container_state "$id" | cut -d' ' -f3)
  { timeout 60 docker logs --since "$started" "$id" 2>&1 || true; } \
    | { grep -a 'dsh web:' || true; } | tail -n 1 | sed -nE 's/.*[?&]token=([A-Za-z0-9_-]+).*/\1/p'
}

operator_token() { volume token; }

# The value of KEY in the compose project's .env (last assignment wins, as compose reads it), or nothing.
env_value() {
  local line value=''
  [ -f "$COMPOSE_DIR/.env" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in "$1="*) value=${line#*=} ;; esac
  done < "$COMPOSE_DIR/.env"
  value=${value#\"}
  value=${value%\"}
  printf '%s' "$value"
}

# Set DSH_IMAGE_TAG in the compose project's .env, or remove it when the value is empty, keeping every other line, the mode
# and the owner. The new file replaces the old one by rename, so compose never reads half of it.
set_tag() {
  python3 -I - "$COMPOSE_DIR/.env" "$1" <<'PY'
import os, sys
path, value = sys.argv[1], sys.argv[2]
try:
    with open(path, encoding="utf-8") as handle:
        lines = handle.read().splitlines()
    info = os.stat(path)
except FileNotFoundError:
    lines, info = [], None
out, placed = [], False
for line in lines:
    if line.startswith("DSH_IMAGE_TAG="):
        if value and not placed:
            out.append("DSH_IMAGE_TAG=" + value)
            placed = True
        continue
    out.append(line)
if value and not placed:
    out.append("DSH_IMAGE_TAG=" + value)
staged = path + ".dsh-upgrade.new"
fd = os.open(staged, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o644 if info is None else info.st_mode & 0o7777)
with os.fdopen(fd, "w", encoding="utf-8") as handle:
    handle.write("".join(line + "\n" for line in out))
    handle.flush()
    os.fsync(handle.fileno())
if info is not None:
    os.chown(staged, info.st_uid, info.st_gid)
    os.chmod(staged, info.st_mode & 0o7777)
os.rename(staged, path)
PY
  log "DSH_IMAGE_TAG in $COMPOSE_DIR/.env is now ${1:-unset}"
}

# Prints `<service>=<container>@<started at>` for each UPGRADE_SERVICES container when the unit is active and every one runs,
# is healthy, and (given a SHA) is of that revision; otherwise prints what is wrong and fails.
healthy_snapshot() {
  local expected=$1 svc id status health started revision snapshot=''
  systemctl is-active --quiet "$COMPOSE_UNIT" || { printf '%s is not active' "$COMPOSE_UNIT"; return 1; }
  for svc in $UPGRADE_SERVICES; do
    id=$(container_of "$svc")
    [ -n "$id" ] || { printf '%s has no running container' "$svc"; return 1; }
    read -r status health started revision <<<"$(container_state "$id")"
    [ "$status $health" = "running healthy" ] || { printf '%s is %s %s' "$svc" "$status" "$health"; return 1; }
    [ -z "$expected" ] || [ "$revision" = "$expected" ] || { printf '%s runs %s, not %s' "$svc" "${revision:-no revision}" "$expected"; return 1; }
    snapshot+="$svc=$id@$started "
  done
  printf '%s' "$snapshot"
}

# Healthy within HEALTH_WAIT_S, and the same containers still healthy after SETTLE_S, so a crash loop does not pass.
# usage: wait_healthy <expected revision, or empty for any>
wait_healthy() {
  local expected=$1 deadline=$((SECONDS + HEALTH_WAIT_S)) snapshot again
  WHY=
  while [ "$SECONDS" -lt "$deadline" ]; do
    if snapshot=$(healthy_snapshot "$expected"); then
      sleep "$SETTLE_S"
      if again=$(healthy_snapshot "$expected") && [ "$again" = "$snapshot" ]; then
        log "healthy and unchanged for ${SETTLE_S}s: $snapshot"
        return 0
      fi
      WHY="did not stay healthy for ${SETTLE_S}s: ${again:-restarted}"
    else
      WHY=$snapshot
    fi
    log "waiting for health: $WHY"
    sleep "$HEALTH_POLL_S"
  done
  log "not healthy within ${HEALTH_WAIT_S}s: $WHY"
  return 1
}

restart_service() {
  log "restarting $COMPOSE_UNIT"
  systemctl restart "$COMPOSE_UNIT"
}

# Pull IMAGE_REPO:<tag> until it exists or IMAGE_WAIT_S passes: CI pushes the SHA tag when its image build ends.
wait_image() {
  local tag=$1 deadline=$((SECONDS + IMAGE_WAIT_S)) out
  while :; do
    if out=$(timeout "$PULL_TIMEOUT_S" docker pull -q "$IMAGE_REPO:$tag" 2>&1); then
      log "pulled $IMAGE_REPO:$tag"
      return 0
    fi
    log "no $IMAGE_REPO:$tag yet: $(printf '%s' "$out" | tail -n 1 | cut -c1-200)"
    [ $((SECONDS + IMAGE_POLL_S)) -le "$deadline" ] || return 1
    sleep "$IMAGE_POLL_S"
  done
}

REQUEST=
SHA=
REPORTED=
TAG_CHANGED=
PREVIOUS_TAG=
ROLLBACK_TAG=

# Tell the requester: the result file for a shell, the event for the main agent. usage: report <outcome> <message>
report() {
  REPORTED=1
  log "$1: $2"
  volume write result "time=$(date -u '+%FT%TZ')" "request=${REQUEST:--}" "sha=${SHA:--}" "outcome=$1" "message=$2" \
    || log "could not write the result file"
  notify "$2"
}

short() { printf '%s' "${1:0:12}"; }

# Put the previous tag back, restart, verify, report, and exit 1. usage: rollback <why, in the report's words>
rollback() {
  local expected=''
  TAG_CHANGED=
  log "rolling back: $1"
  if [ -n "$ROLLBACK_TAG" ]; then
    set_tag "$ROLLBACK_TAG"
    expected=$ROLLBACK_TAG
  else
    set_tag "$PREVIOUS_TAG"
  fi
  if restart_service && wait_healthy "$expected"; then
    report rolled-back "DSH 部署 $(short "$SHA") 失败：$1，已自动回滚到 $(short "${ROLLBACK_TAG:-${PREVIOUS_TAG:-main}}")，运行正常。日志：journalctl -u dsh-event-upgrade。"
  else
    report rollback-failed "DSH 部署 $(short "$SHA") 失败：$1；回滚到 $(short "${ROLLBACK_TAG:-${PREVIOUS_TAG:-main}}") 后也没恢复健康，需要主人在 server 上处理（journalctl -u dsh-event-upgrade -u dsh-event）。"
  fi
  exit 1
}

# Every exit reports: an unexpected failure after the tag changed rolls back, and one before it says nothing changed.
on_exit() {
  local rc=$?
  [ -z "$REPORTED" ] && [ -n "$REQUEST" ] || return 0
  trap - EXIT
  set +eu
  [ "$rc" != 0 ] || rc=1
  if [ -n "$TAG_CHANGED" ]; then
    rollback "升级中途出错（退出码 ${rc}）"
  fi
  report failed "DSH 部署 ${SHA:-$REQUEST} 中途出错（退出码 ${rc}），线上版本没动。日志：journalctl -u dsh-event-upgrade。"
  exit "$rc"
}

serve() {
  local taken running main_note=''
  [ -d "$STATE_DIR" ] || die "state directory $STATE_DIR does not exist"
  exec 9>"$STATE_DIR/lock"
  flock 9
  # A writer that does not rename its file into place gets a moment to finish it.
  sleep "$REQUEST_SETTLE_S"
  taken=$(volume take) || die "could not read the request"
  case "$taken" in
    none) log "no request"; return 0 ;;
    'rejected '*)
      REQUEST=-
      report rejected "DSH 部署请求被拒绝：${taken#rejected }；什么也没做。请求只能是一行 main 或完整的 40 位提交 SHA。"
      return 0
      ;;
    'stuck '*)
      # The path unit starts this again at once; the wait keeps that to one report per STUCK_WAIT_S.
      REQUEST=-
      report rejected "DSH 部署请求被拒绝：${taken#stuck }；什么也没做。"
      log "waiting ${STUCK_WAIT_S}s before the path unit may start this again"
      sleep "$STUCK_WAIT_S"
      return 1
      ;;
    'ok '*) REQUEST=${taken#ok } ;;
    *) die "unexpected answer from the request reader" ;;
  esac
  log "request: $REQUEST"
  trap on_exit EXIT
  trap 'exit 143' TERM INT

  [ "$(env_value DSH_IMAGE)" = "" ] || [ "$(env_value DSH_IMAGE)" = "$IMAGE_REPO" ] || {
    report failed "DSH 部署 ${REQUEST} 没做：$COMPOSE_DIR/.env 的 DSH_IMAGE 不是 ${IMAGE_REPO}，线上版本没动。"
    exit 1
  }
  if [ "$REQUEST" = main ]; then
    if ! timeout "$PULL_TIMEOUT_S" docker pull -q "$IMAGE_REPO:main" >/dev/null 2>&1; then
      report failed "DSH 部署 main 没做：拉不到 $IMAGE_REPO:main，线上版本没动。"
      exit 1
    fi
    SHA=$(image_revision "$IMAGE_REPO:main" || true)
    is_sha "$SHA" || { SHA=; report failed "DSH 部署 main 没做：$IMAGE_REPO:main 没有提交标签，线上版本没动。"; exit 1; }
    log "main is $SHA"
    main_note="（main 镜像就是它；之后推送的提交若还在构建，请求那个提交的完整 SHA）"
  else
    SHA=$REQUEST
  fi

  PREVIOUS_TAG=$(env_value DSH_IMAGE_TAG)
  running=$(cid=$(container_of "$DSH_SERVICE") && [ -n "$cid" ] && container_state "$cid" | cut -d' ' -f4 || true)
  log "running ${running:-unknown}, .env tag ${PREVIOUS_TAG:-unset (main)}"
  if [ "$running" = "$SHA" ]; then
    report already-running "DSH 已经是 $(short "$SHA")，这次部署什么也没做。$main_note"
    return 0
  fi

  if ! wait_image "$SHA"; then
    report image-timeout "DSH 部署 $(short "$SHA") 没做：等了 $((IMAGE_WAIT_S / 60)) 分钟仓库里还没有这个提交的镜像（Fork image 可能失败、被取消或还在排队），线上版本没动。"
    exit 1
  fi
  [ "$(image_revision "$IMAGE_REPO:$SHA" || true)" = "$SHA" ] || {
    report failed "DSH 部署 $(short "$SHA") 没做：拉到的镜像标签不是这个提交，线上版本没动。"
    exit 1
  }

  if is_sha "$PREVIOUS_TAG"; then
    ROLLBACK_TAG=$PREVIOUS_TAG
  elif is_sha "$running"; then
    # `main` moves, and may already name the new image: the rollback pins the revision that ran.
    ROLLBACK_TAG=$running
  fi
  drain_turns
  set_tag "$SHA"
  TAG_CHANGED=1
  restart_service || rollback "重启 $COMPOSE_UNIT 失败"
  if wait_healthy "$SHA"; then
    TAG_CHANGED=
    report deployed "DSH 已部署到 $(short "$SHA")，重启了容器，运行正常。${DRAINED:-}$main_note"
    return 0
  fi
  rollback "新镜像 ${HEALTH_WAIT_S} 秒内没有健康并保持 ${SETTLE_S} 秒（${WHY}）"
}

# The operator's way in: the same request the agent writes, then its result.
request() {
  local target=${1:-} before result deadline
  [[ "$target" =~ ^(main|[0-9a-f]{40})$ ]] || die "usage: $0 request main|<full 40-hex commit SHA>"
  before=$(volume read result || true)
  volume write request "$target"
  log "requested $target; waiting up to ${REQUEST_WAIT_S}s for the result (journalctl -u dsh-event-upgrade -f)"
  deadline=$((SECONDS + REQUEST_WAIT_S))
  while [ "$SECONDS" -lt "$deadline" ]; do
    sleep "$REQUEST_POLL_S"
    result=$(volume read result || true)
    if [ "$result" != "$before" ] && printf '%s\n' "$result" | grep -qx "request=$target"; then
      printf '%s\n' "$result"
      printf '%s\n' "$result" | grep -Eqx 'outcome=(deployed|already-running)'
      return
    fi
  done
  die "no result after ${REQUEST_WAIT_S}s; a request still in .dsh/upgrade means nothing serves it (systemctl status dsh-event-upgrade.path)"
}

case "${1:-}" in
  serve) serve ;;
  request) request "${2:-}" ;;
  *) die "usage: $0 serve | request main|<full 40-hex commit SHA>" ;;
esac
