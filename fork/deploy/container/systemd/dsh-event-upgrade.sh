#!/bin/bash
# Upgrade of DSH on request (fork/deploy/RUNBOOK.md, "Linux container host", "Upgrades"): the container host's counterpart of
# the mini's dsh-upgrade service. Installed as /usr/local/libexec/dsh-event/upgrade.sh with fork/deploy/upgrade-common.sh,
# deploy-paths.sh and install-fork-files.sh beside it, and run as root:
#   upgrade.sh serve               (dsh-event-upgrade.service, started by dsh-event-upgrade.path when a request exists)
#     Takes the request `.dsh/upgrade/request` from the DSH volume: one line, `main` or a full 40-hex commit SHA, written by
#     the agent in the container (or by `upgrade.sh request`). `main` is the newest commit of origin/main (the `:main` image's
#     revision label when git cannot say). It reports and stops when that commit already runs; otherwise it takes the cheapest
#     of three paths that the changes since the running commit allow (deploy-paths.sh, `restart_reason … container`):
#       no-build  only docs, skills, deploy scripts or the courses collector changed: the commit's fork files, from git, go into
#                 the live build and the profile setup runs again in the container. No image, no restart.
#       hot       only hot-replaceable fork plugins changed as well: their built files come from the commit's artifact
#                 HOT_REPO:<sha> (the `Fork hot plugins` workflow), verified, replace in the live build the plugins whose
#                 source changed (from git; builds are not compared),
#                 and the plugin manager's reconcile reloads just those plugins. A plugin that does not load gets its previous
#                 files back and is reloaded again; one an agent holds is restarted on the new files after the wait for turns.
#       restart   anything else, or when the fast paths cannot be used: waits up to IMAGE_WAIT_S for IMAGE_REPO:<sha> or,
#                 since a request means "at least this commit", for the newest descendant on origin/main with an image and
#                 a hot artifact (pick_image), copies
#                 its build into a new live build directory, stops the running turns (upgrade-common.sh drain_turns: at a
#                 step boundary through the restart-drain plugin, else a wait of up to DRAIN_S), sets DSH_IMAGE_TAG in the
#                 compose project's .env, restarts dsh-event.service, and keeps the new image only when every
#                 UPGRADE_SERVICES container is running, healthy and of that revision within HEALTH_WAIT_S and stays so for
#                 SETTLE_S; otherwise it puts the previous tag and live build back and restarts again. After a healthy
#                 restart the plugin continues the turns it stopped; the ones cut busy are prompted with text. An exit
#                 before the restart releases the drain.
#     The live build is LIVE_DIR on the host, mounted read-only at LIVE_MOUNT into dsh-event; only this script writes it. Its
#     `state` names the image it was seeded from, its build directory, and the commit whose files that directory holds; the
#     entrypoint (container/live-prefix.sh) starts from it only when it was seeded from the container's own image, so a
#     restart or a reboot runs the last deployed commit's files, and a missing or foreign live build runs the image's build.
#     After every settled deployment the cleanup removes the other images of IMAGE_REPO and HOT_REPO and live build
#     directories, keeping the running and the previous (rollback) ones. Every outcome goes to the main agent as an
#     `operator.dsh-upgrade` event and into `.dsh/upgrade/result`, with the path.
#   upgrade.sh request <main|sha>  (the operator, through ssh)
#     Writes the request as the agent would, then waits up to REQUEST_WAIT_S for its result, prints it, and exits 0 when that
#     commit runs.
# The request comes from a process that reads strangers' content, so it is data: the volume is reached without following a
# link, only a regular file of SERVICE_UID with one link and at most REQUEST_MAX_BYTES bytes counts, its content is matched
# whole against the two forms, and only the resolved full SHA is acted on. No path, tag, file or command comes from it. Code
# from the repository never runs on the host: git is read as data (what changed, the fork files of a commit on origin/main),
# the artifact's tarballs are checked against the checksums it carries and unpacked without links, and what runs is this
# script and its installed neighbours. Settings come from the environment (EnvironmentFile /etc/dsh-event/upgrade.env); the
# defaults are below. No token reaches a command line or the log.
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
IMAGE_SEARCH_MAX=${IMAGE_SEARCH_MAX:-50}
PULL_TIMEOUT_S=${PULL_TIMEOUT_S:-900}
DOCKER_ROOT=${DOCKER_ROOT:-/var/lib/docker}
DRAIN_S=${DRAIN_S:-600}
DRAIN_POLL_S=${DRAIN_POLL_S:-10}
HEALTH_WAIT_S=${HEALTH_WAIT_S:-300}
HEALTH_POLL_S=${HEALTH_POLL_S:-5}
SETTLE_S=${SETTLE_S:-120}
# The fast paths. LIVE_DIR defaults to DSH_LIVE_DIR in the compose project's .env, which compose mounts, else the path below.
LIVE_PATHS=${LIVE_PATHS:-1}
LIVE_DIR=${LIVE_DIR:-}
LIVE_MOUNT=${LIVE_MOUNT:-/opt/dsh/live}
HOT_REPO=${HOT_REPO:-ghcr.io/stevenli-phoenix/dsh-event-hot}
HOT_SOURCE=${HOT_SOURCE:-https://github.com/StevenLi-phoenix/deepseek-harness}
HOT_WAIT_S=${HOT_WAIT_S:-1200}
HOT_POLL_S=${HOT_POLL_S:-30}
HOT_MAX_BYTES=${HOT_MAX_BYTES:-268435456}
HOT_SETTLE_S=${HOT_SETTLE_S:-60}
REPO_URL=${REPO_URL:-https://github.com/StevenLi-phoenix/deepseek-harness.git}
CLONE_TIMEOUT_S=${CLONE_TIMEOUT_S:-1800}
FETCH_TIMEOUT_S=${FETCH_TIMEOUT_S:-120}
SEED_TIMEOUT_S=${SEED_TIMEOUT_S:-900}
EXEC_TIMEOUT_S=${EXEC_TIMEOUT_S:-120}
CONTAINER_DSH_HOME=${CONTAINER_DSH_HOME:-/Users/dsh-runtime/.dsh}
CONTAINER_LAYER=${CONTAINER_LAYER:-/opt/dsh/container/linux-layer}
RECONCILE_BUNDLE=${RECONCILE_BUNDLE:-@deepseek-ai/dsh-event-bundle}
RESUME_TRIES=${RESUME_TRIES:-3}
RESUME_RETRY_S=${RESUME_RETRY_S:-15}
RESUME_WAIT_S=${RESUME_WAIT_S:-120}
RESUME_POLL_S=${RESUME_POLL_S:-5}
REQUEST_WAIT_S=${REQUEST_WAIT_S:-$((HOT_WAIT_S + IMAGE_WAIT_S + PULL_TIMEOUT_S + DRAIN_S + 2 * (HEALTH_WAIT_S + SETTLE_S) + 600))}
REQUEST_POLL_S=${REQUEST_POLL_S:-5}
STUCK_WAIT_S=${STUCK_WAIT_S:-60}
STATE_DIR=${STATE_DIRECTORY:-/var/lib/dsh-event-upgrade}
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=fork/deploy/upgrade-common.sh
. "$HERE/upgrade-common.sh"
# shellcheck source=fork/deploy/deploy-paths.sh
. "$HERE/deploy-paths.sh"

log() { printf '%s dsh-upgrade: %s\n' "$(date '+%F %T')" "$*"; }
die() { log "$*" >&2; exit 1; }

for name in REQUEST_MAX_BYTES REQUEST_SETTLE_S IMAGE_WAIT_S IMAGE_POLL_S PULL_TIMEOUT_S DRAIN_S DRAIN_POLL_S HEALTH_WAIT_S \
    HEALTH_POLL_S SETTLE_S REQUEST_WAIT_S REQUEST_POLL_S STUCK_WAIT_S SERVICE_UID SERVICE_GID HOT_WAIT_S HOT_POLL_S \
    HOT_MAX_BYTES HOT_SETTLE_S CLONE_TIMEOUT_S FETCH_TIMEOUT_S SEED_TIMEOUT_S EXEC_TIMEOUT_S RESUME_TRIES RESUME_RETRY_S \
    IMAGE_SEARCH_MAX RESUME_WAIT_S RESUME_POLL_S; do
  case "${!name}" in '' | *[!0-9]*) die "$name must be a whole number, got '${!name}'" ;; esac
done
case "$LIVE_PATHS" in 0 | 1) ;; *) die "LIVE_PATHS must be 0 or 1, got '$LIVE_PATHS'" ;; esac

# Git reads the host's own clone as data: no system or user configuration, no prompt, no hooks.
REPO=$STATE_DIR/repo.git
export GIT_DIR=$REPO GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0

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
    elif command == "write" and args and args[0] in ("result", "request", "restart-result"):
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
        sys.exit("usage: take | write result|request|restart-result <line>... | read result | token")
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

# A label of a local image. usage: image_label <image> <label>
image_label() { timeout 20 docker image inspect -f "{{index .Config.Labels \"$2\"}}" "$1"; }

image_revision() { image_label "$1" org.opencontainers.image.revision; }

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

[ -n "$LIVE_DIR" ] || LIVE_DIR=$(env_value DSH_LIVE_DIR)
[ -n "$LIVE_DIR" ] || LIVE_DIR=/var/lib/dsh-event/live
case "$LIVE_DIR" in /*/*) ;; *) die "LIVE_DIR must be an absolute path below a directory, got '$LIVE_DIR'" ;; esac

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

# Every restart ends the turns that still run: they are listed in CUT_FILE first (record_cut), so a healthy restart can prompt
# their Sessions to continue (resumed_after_restart); a drain's recorded Sessions become the new process's to continue.
restart_service() {
  local id
  record_cut "$CUT_FILE" || true
  drain_restarted
  # The watch (upgrade.sh watch) leaves the turns this restart cuts to this run: it knows the restart by this line.
  id=$(container_of "$DSH_SERVICE") || id=
  if [ -n "$id" ]; then
    { tail -n 20 "$PLANNED_FILE" 2>/dev/null || true; printf '%s %s\n' "$id" "$(container_state "$id" | cut -d' ' -f3)"; } >"$PLANNED_FILE.new"
    mv -f "$PLANNED_FILE.new" "$PLANNED_FILE"
  fi
  log "restarting $COMPOSE_UNIT"
  systemctl restart "$COMPOSE_UNIT"
}

# After a restart that came up healthy, on whichever revision: the drain's recorded Sessions continue through the plugin, and
# the Sessions the restarts of this run cut are prompted (resume_after_restart).
resumed_after_restart() { resume_after_restart "$CUT_FILE"; }

# After a restart that did not come up: the Sessions it cut cannot be prompted; say so. The ones a drain recorded stay recorded
# under the service home, and the plugin continues them once the service starts healthy.
unresumed_after_restart() {
  local parked=0
  [ -z "${DRAIN_COMMITTED:-}" ] || parked=$(grep -c . "$PARKED_FILE" 2>/dev/null || true)
  [ -s "$CUT_FILE" ] || [ "${parked:-0}" != 0 ] || return 0
  RESUME_NOTE=
  [ ! -s "$CUT_FILE" ] || RESUME_NOTE="被打断的 $(grep -c . "$CUT_FILE") 个回合没能续上：服务没恢复。"
  [ "${parked:-0}" = 0 ] || RESUME_NOTE+="停在步骤边界的 ${parked} 个回合记在服务目录里，服务恢复健康后由 restart-drain 接着做。"
  RESUME_DETAIL="cut=$(cut -d' ' -f1 "$CUT_FILE" 2>/dev/null | paste -sd, -)
drained-pending=$(cut -d' ' -f1 "$PARKED_FILE" 2>/dev/null | paste -sd, -)
resumed=
left-to-parent=
not-resumed=all:service-unhealthy"
}

# What the report says about cut turns: the resumption, or the drain's note when nothing was resumed.
cut_note() { printf '%s' "${RESUME_NOTE:-${DRAINED:-}}"; }

# Pull <repository>:<tag> until it exists or <seconds> pass: CI pushes the SHA tag when its build ends.
# usage: wait_pull <repository> <tag> <seconds> <seconds between tries>
wait_pull() {
  local ref="$1:$2" deadline=$((SECONDS + $3)) out
  while :; do
    if out=$(timeout "$PULL_TIMEOUT_S" docker pull -q "$ref" 2>&1); then
      log "pulled $ref"
      return 0
    fi
    log "no $ref yet: $(printf '%s' "$out" | tail -n 1 | cut -c1-200)"
    [ $((SECONDS + $4)) -le "$deadline" ] || return 1
    sleep "$4"
  done
}

# Whether <repository>:<tag> exists in the registry, read from its manifest without pulling it.
in_registry() { timeout 60 docker manifest inspect "$1:$2" >/dev/null 2>&1; }

# Pull the image the restart path deploys. A request means "at least this commit": IMAGE_REPO:<SHA> when it exists, else the
# newest commit of origin/main that descends from SHA and has both its image and its hot artifact (an image whose commit's
# artifact is missing may still be building its sibling run; at most IMAGE_SEARCH_MAX of the newest descendants are looked
# at). Never an ancestor of SHA and never a commit off origin/main: `--ancestry-path SHA..origin/main` holds neither. Each
# round fetches origin/main again, so commits and images that appear during the wait count, within IMAGE_WAIT_S in all. Sets
# SHA to the commit it pulled and INSTEAD to the requested one when they differ. Returns 2, changing nothing, when no image of
# SHA exists and the running commit already contains it; 1 when nothing appeared in time.
pick_image() {
  local wanted=$SHA deadline=$((SECONDS + IMAGE_WAIT_S)) candidate out
  INSTEAD=
  while :; do
    if out=$(timeout "$PULL_TIMEOUT_S" docker pull -q "$IMAGE_REPO:$wanted" 2>&1); then
      log "pulled $IMAGE_REPO:$wanted"
      return 0
    fi
    log "no $IMAGE_REPO:$wanted yet: $(printf '%s' "$out" | tail -n 1 | cut -c1-200)"
    if [ -n "$REPO_OK" ]; then
      repo_sync || log "git fetch of $REPO_URL failed; looking at origin/main as last fetched"
      if is_sha "$RUNNING" && [ "$RUNNING" != "$wanted" ] && git merge-base --is-ancestor "$wanted" "$RUNNING" 2>/dev/null; then
        return 2
      fi
      while read -r candidate; do
        in_registry "$IMAGE_REPO" "$candidate" && in_registry "$HOT_REPO" "$candidate" || continue
        if timeout "$PULL_TIMEOUT_S" docker pull -q "$IMAGE_REPO:$candidate" >/dev/null 2>&1; then
          log "pulled $IMAGE_REPO:$candidate, the newest descendant of $(short "$wanted") on main with an image and a hot artifact"
          SHA=$candidate INSTEAD=$wanted
          return 0
        fi
      done < <(git rev-list --topo-order --max-count="$IMAGE_SEARCH_MAX" --ancestry-path "$wanted..refs/remotes/origin/main" 2>/dev/null || true)
    fi
    [ $((SECONDS + IMAGE_POLL_S)) -le "$deadline" ] || return 1
    sleep "$IMAGE_POLL_S"
  done
}

# --- The live build ------------------------------------------------------------------------------------------------------

# A key of the live build's state, or nothing.
live_value() { [ -f "$LIVE_DIR/state" ] || return 0; sed -n "s/^$1=//p" "$LIVE_DIR/state" | tail -n 1; }

# Whether <app> names a complete build directory in LIVE_DIR (the test live-prefix.sh makes in the container).
live_app_ok() { [[ "$1" =~ ^app-[0-9a-f]{40}-[0-9]+$ ]] && [ -f "$LIVE_DIR/$1/node_modules/@deepseek-ai/dsh/lib/bin.js" ]; }

# Replace the live build's state. usage: write_live_state <image> <app> <revision> <path> <since>
write_live_state() {
  printf 'image=%s\napp=%s\nrevision=%s\npath=%s\nsince=%s\ntime=%s\n' "$1" "$2" "$3" "$4" "$5" "$(date -u '+%FT%TZ')" \
    >"$LIVE_DIR/state.new"
  chmod 0644 "$LIVE_DIR/state.new"
  mv -f "$LIVE_DIR/state.new" "$LIVE_DIR/state"
  log "live build: image $(short "$1"), $2, revision $(short "$3") ($4)"
}

# The whole seconds of a docker timestamp (UTC, RFC 3339), or 0.
epoch_of() {
  python3 -I -c 'import datetime, sys
print(int(datetime.datetime.strptime(sys.argv[1][:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=datetime.timezone.utc).timestamp()))' "$1" \
    2>/dev/null || echo 0
}

# Sets, from the running dsh-event container and the live build: RUNNING_IMAGE (the container's image revision), RUNNING (the
# commit whose files run: the live build's revision when the container runs from it), ON_LIVE (it does: its image is the one
# the live build was seeded from, the build is complete, the container mounts LIVE_DIR at LIVE_MOUNT and started after the
# seeding, which is exactly when live-prefix.sh picks it), and CAN_SWITCH (its image and mounts allow the live build).
read_running() {
  local cid started label mounts since
  RUNNING_IMAGE='' RUNNING='' ON_LIVE='' CAN_SWITCH=''
  cid=$(container_of "$DSH_SERVICE")
  [ -n "$cid" ] || return 0
  RUNNING_IMAGE=$(container_state "$cid" | cut -d' ' -f4)
  RUNNING=$RUNNING_IMAGE
  [ "$LIVE_PATHS" = 1 ] || return 0
  IFS='|' read -r started label mounts <<<"$(timeout 20 docker inspect -f \
    '{{.State.StartedAt}}|{{index .Config.Labels "dsh.live-build"}}|{{range .Mounts}}{{.Source}}>{{.Destination}};{{end}}' "$cid")"
  [ "$label" = 1 ] && [[ ";$mounts" == *";$LIVE_DIR>$LIVE_MOUNT;"* ]] || return 0
  CAN_SWITCH=1
  since=$(live_value since)
  [ -n "$RUNNING_IMAGE" ] && [ "$(live_value image)" = "$RUNNING_IMAGE" ] && live_app_ok "$(live_value app)" \
    && [[ "$since" =~ ^[0-9]+$ ]] && [ "$(epoch_of "$started")" -ge "$since" ] || return 0
  ON_LIVE=1
  RUNNING=$(live_value revision)
}

# Copy the build of IMAGE_REPO:<sha> into a new directory of LIVE_DIR and set NEW_APP to its name. Nothing from the image
# runs: the files come out of a created, never started, container.
seed_live() {
  local sha=$1 app partial cid rc=0
  app="app-$sha-$(date +%s)"
  partial="$LIVE_DIR/.seed-$$"
  install -d -m 0755 "$LIVE_DIR" || return 1
  rm -rf "${partial:?}"
  install -d -m 0755 "$partial" || return 1
  cid=$(timeout 60 docker create "$IMAGE_REPO:$sha") || return 1
  timeout "$SEED_TIMEOUT_S" docker cp "$cid:/opt/dsh/app" - | tar -x -C "$partial" --strip-components=1 || rc=$?
  timeout 60 docker rm -f "$cid" >/dev/null || log "could not remove the seeding container $cid"
  if [ "$rc" != 0 ] || [ ! -f "$partial/node_modules/@deepseek-ai/dsh/lib/bin.js" ]; then
    rm -rf "${partial:?}"
    log "copying the build out of $IMAGE_REPO:$sha failed (rc $rc)"
    return 1
  fi
  mv "$partial" "$LIVE_DIR/$app" || return 1
  log "seeded $LIVE_DIR/$app from $IMAGE_REPO:$sha"
  NEW_APP=$app
}

# Free KiB on the filesystems holding <directories>, each filesystem counted once.
avail_kib() {
  local seen=' ' total=0 dir mount avail
  for dir in "$@"; do
    [ -e "$dir" ] || continue
    read -r mount avail <<<"$(df -Pk "$dir" | awk 'NR == 2 { print $6, $4 }')"
    [[ "$seen" != *" $mount "* ]] || continue
    seen+="$mount "
    total=$((total + avail))
  done
  echo "$total"
}

# The image the previous restart deployment replaced (the rollback target): as recorded, else the newest other IMAGE_REPO
# image the host holds.
previous_image() {
  local recorded tag
  recorded=$(cat "$STATE_DIR/previous-image" 2>/dev/null || true)
  if is_sha "$recorded" && [ "$recorded" != "$1" ]; then echo "$recorded"; return 0; fi
  timeout 60 docker image ls --format '{{.Tag}}' "$IMAGE_REPO" | while read -r tag; do
    is_sha "$tag" && [ "$tag" != "$1" ] || continue
    printf '%s %s\n' "$(image_created "$IMAGE_REPO:$tag")" "$tag"
  done | sort | tail -n 1 | cut -d' ' -f2
}

image_created() { timeout 20 docker image inspect -f '{{.Created}}' "$1" 2>/dev/null || echo 0; }

# After a deployment settled, free what it no longer needs: every IMAGE_REPO and HOT_REPO tag but those of the running image
# and of the previous one (the rollback target), the dangling images pulled from those two repositories, and every live build
# directory but the running one and the previous one. Nothing of another repository is touched, and an image a container
# still uses stays (docker refuses it). Sets CLEAN_NOTE (a sentence for the report) and CLEAN_DETAIL (a `cleaned=` line).
# usage: cleanup <running image sha> [<previous image sha>]
cleanup() {
  local running=$1 previous=${2:-} keep_ids=' ' keep_app previous_app before after repo tag id digests entry images=0 dirs=0 removed=''
  CLEAN_NOTE='' CLEAN_DETAIL=''
  is_sha "$previous" || previous=$(previous_image "$running" || true)
  before=$(avail_kib "$DOCKER_ROOT" "$LIVE_DIR")
  # Kept by image, so another tag of a kept image (`main`) stays too.
  for tag in "$running" ${previous:+"$previous"}; do
    id=$(timeout 20 docker image inspect -f '{{.Id}}' "$IMAGE_REPO:$tag" 2>/dev/null || true)
    [ -z "$id" ] || keep_ids+="$id "
  done
  for repo in "$IMAGE_REPO" "$HOT_REPO"; do
    while read -r tag; do
      [ -n "$tag" ] && [ "$tag" != '<none>' ] && [ "$tag" != "$running" ] && [ "$tag" != "$previous" ] || continue
      id=$(timeout 20 docker image inspect -f '{{.Id}}' "$repo:$tag" 2>/dev/null || true)
      [[ "$keep_ids" != *" $id "* ]] || continue
      if timeout 120 docker image rm "$repo:$tag" >/dev/null 2>&1; then
        images=$((images + 1))
        removed+="${removed:+ }${repo##*/}:$(short "$tag")"
      else
        log "kept $repo:$tag (in use or not removable)"
      fi
    done < <(timeout 60 docker image ls --format '{{.Tag}}' "$repo" || true)
  done
  while read -r id; do
    [ -n "$id" ] || continue
    digests=$(timeout 20 docker image inspect -f '{{join .RepoDigests " "}}' "$id" 2>/dev/null || true)
    [[ " $digests" == *" $IMAGE_REPO@"* || " $digests" == *" $HOT_REPO@"* ]] || continue
    if timeout 120 docker image rm "$id" >/dev/null 2>&1; then images=$((images + 1)); removed+="${removed:+ }dangling"; fi
  done < <(timeout 60 docker image ls -q --no-trunc --filter dangling=true || true)
  if [ -d "$LIVE_DIR" ]; then
    if [ "$(live_value image)" = "$running" ]; then keep_app=$(live_value app); else keep_app=''; rm -f "$LIVE_DIR/state"; fi
    previous_app=$(cat "$STATE_DIR/previous-app" 2>/dev/null || true)
    if ! live_app_ok "$previous_app" || [ "$previous_app" = "$keep_app" ]; then
      # The newest other complete build: the names end in their seeding time.
      previous_app=$(for entry in "$LIVE_DIR"/app-*; do
        [ -e "$entry" ] && [ "${entry##*/}" != "$keep_app" ] && live_app_ok "${entry##*/}" || continue
        printf '%s %s\n' "${entry##*-}" "${entry##*/}"
      done | sort -n | tail -n 1 | cut -d' ' -f2)
    fi
    for entry in "$LIVE_DIR"/app-* "$LIVE_DIR"/.seed-*; do
      [ -e "$entry" ] || continue
      [ "${entry##*/}" != "$keep_app" ] && [ "${entry##*/}" != "$previous_app" ] || continue
      rm -rf -- "$entry"
      dirs=$((dirs + 1))
      removed+="${removed:+ }${entry##*/}"
    done
  fi
  after=$(avail_kib "$DOCKER_ROOT" "$LIVE_DIR")
  after=$(((after - before) / 1024))
  [ "$after" -ge 0 ] || after=0
  log "cleanup: kept image $(short "$running")${previous:+ and $(short "$previous")}, live ${keep_app:-none}${previous_app:+ and $previous_app}; removed ${removed:-nothing}; freed ${after} MiB"
  CLEAN_DETAIL="cleaned=images:$images live:$dirs freed-mib:$after"
  [ $((images + dirs)) = 0 ] || CLEAN_NOTE="清理了 ${images} 个旧镜像和 ${dirs} 个旧 live 构建，空出约 ${after} MiB。"
}

# Run the profile setup again in the running container, as the entrypoint does on start: it links the live build's skills and
# scripts. It runs as the service user, inside the container's confinement.
refresh_profile() {
  local cid prefix
  cid=$(container_of "$DSH_SERVICE")
  [ -n "$cid" ] || { log "no $DSH_SERVICE container to run the profile setup in"; return 1; }
  prefix="$LIVE_MOUNT/$(live_value app)"
  timeout "$EXEC_TIMEOUT_S" docker exec --user "$SERVICE_UID:$SERVICE_GID" "$cid" \
    "$prefix/fork/deploy/setup-profile.sh" "$CONTAINER_DSH_HOME" "$prefix" "$CONTAINER_LAYER" 2>&1 | tail -n 5 | sed 's/^/  /'
}

# --- Git, as data --------------------------------------------------------------------------------------------------------

# Bring the host's clone (commits and trees; files fetched as needed) up to origin/main.
repo_sync() {
  if [ ! -d "$REPO" ]; then
    log "cloning $REPO_URL into $REPO"
    rm -rf "${REPO:?}.partial"
    if ! env -u GIT_DIR timeout "$CLONE_TIMEOUT_S" git clone -q --bare --filter=blob:none "$REPO_URL" "$REPO.partial"; then
      rm -rf "${REPO:?}.partial"
      return 1
    fi
    mv "$REPO.partial" "$REPO"
  fi
  timeout "$FETCH_TIMEOUT_S" git fetch -q origin '+refs/heads/main:refs/remotes/origin/main'
}

on_main() { git merge-base --is-ancestor "$1" refs/remotes/origin/main 2>/dev/null; }

# The fork files of the commit (scripts, profile, bundles, skills, courses collector), as install-fork-files.sh copies them,
# in $STAGE/tree; a directory the commit lacks is left out.
export_tree() {
  local present=() path
  rm -rf "${STAGE:?}/tree" "$STAGE/index"
  mkdir -p "$STAGE/tree"
  for path in fork/deploy fork/profiles fork/bundles fork/skills fork/courses-collector; do
    [ -z "$(git ls-tree "$SHA" -- "$path")" ] || present+=("$path")
  done
  GIT_INDEX_FILE="$STAGE/index" timeout "$FETCH_TIMEOUT_S" git --work-tree="$STAGE/tree" checkout -q "$SHA" -- "${present[@]}"
}

# --- The hot artifact ----------------------------------------------------------------------------------------------------

# Checks the copied-out /hot of the artifact (a tar) and unpacks its plugins: the tar holds only regular files and directories
# under hot/; COMMIT names the requested commit; SHA256SUMS lists exactly the tarballs, each matching; each tarball holds only
# regular files and directories under package/ and a package.json naming an @deepseek-ai package once. Prints
# `plugin <name> <unpacked directory>` lines, then `ok`; or one `refused <reason>` line.
ARTIFACT_PY='
import hashlib, io, json, os, re, sys, tarfile

outer, sha, dest, limit = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
NAME = re.compile(r"@deepseek-ai/[a-z0-9][a-z0-9._-]*")
SUM = re.compile(r"([0-9a-f]{64})  ([A-Za-z0-9][A-Za-z0-9._-]*\.tgz)")


class Refused(Exception):
    pass


def check(member, root):
    parts = member.name.rstrip("/").split("/")
    if member.name.startswith("/") or ".." in parts or parts[0] != root:
        raise Refused("%s lies outside %s/" % (member.name[:200], root))
    if not (member.isfile() or member.isdir()):
        raise Refused("%s is a link or a special file" % member.name[:200])


def main():
    if os.path.getsize(outer) > limit:
        raise Refused("the artifact holds more than %d bytes" % limit)
    files = {}
    with tarfile.open(outer) as tar:
        for member in tar:
            check(member, "hot")
            if member.isfile():
                rel = member.name[len("hot/"):]
                if "/" in rel:
                    raise Refused("%s is nested" % member.name[:200])
                files[rel] = tar.extractfile(member).read()
    commit = files.pop("COMMIT", b"").decode("ascii", "replace").strip()
    if commit != sha:
        raise Refused("its COMMIT names %s, not %s" % (commit[:40] or "nothing", sha))
    listed = {}
    for line in files.pop("SHA256SUMS", b"").decode("ascii", "replace").splitlines():
        match = SUM.fullmatch(line)
        if not match:
            raise Refused("SHA256SUMS has an unreadable line")
        listed[match.group(2)] = match.group(1)
    if not listed or set(listed) != set(files):
        raise Refused("SHA256SUMS does not list exactly the tarballs it carries")
    names = set()
    out = []
    for index, tarball in enumerate(sorted(listed)):
        data = files[tarball]
        if hashlib.sha256(data).hexdigest() != listed[tarball]:
            raise Refused("%s does not match its SHA-256" % tarball)
        target = os.path.join(dest, str(index))
        os.makedirs(target)
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as package:
            members = package.getmembers()
            for member in members:
                check(member, "package")
            if hasattr(tarfile, "data_filter"):
                package.extractall(target, members=members, filter="data")
            else:
                package.extractall(target, members=members)
        try:
            with open(os.path.join(target, "package", "package.json"), encoding="utf-8") as handle:
                name = json.load(handle).get("name")
        except (OSError, ValueError, AttributeError):
            raise Refused("%s has no readable package.json" % tarball)
        if not isinstance(name, str) or not NAME.fullmatch(name) or name in names:
            raise Refused("%s names no @deepseek-ai package, or one named twice" % tarball)
        names.add(name)
        out.append("plugin %s %s" % (name, os.path.join(target, "package")))
    print("\n".join(out))
    print("ok")


try:
    main()
except (Refused, tarfile.TarError, OSError) as error:
    print("refused %s" % str(error)[:300])
'

# Copy the artifact's files out of a created, never started, container and check them into $STAGE/hot. Prints nothing and
# fails, with the reason in WHY, when the artifact cannot be trusted.
verify_hot() {
  local cid verdict rc=0
  WHY=
  [ "$(image_label "$HOT_REPO:$SHA" org.opencontainers.image.revision || true)" = "$SHA" ] \
    || { WHY="its revision label is not $SHA"; return 1; }
  [ "$(image_label "$HOT_REPO:$SHA" org.opencontainers.image.source || true)" = "$HOT_SOURCE" ] \
    || { WHY="its source label is not $HOT_SOURCE"; return 1; }
  rm -rf "${STAGE:?}/hot" "$STAGE/hot.tar"
  mkdir -p "$STAGE/hot"
  cid=$(timeout 60 docker create "$HOT_REPO:$SHA" /hot) || { WHY="docker could not create a container of it"; return 1; }
  timeout "$PULL_TIMEOUT_S" docker cp "$cid:/hot" - >"$STAGE/hot.tar" || rc=$?
  timeout 60 docker rm -f "$cid" >/dev/null || log "could not remove the artifact container $cid"
  timeout 60 docker image rm "$HOT_REPO:$SHA" >/dev/null 2>&1 || log "could not remove the image $HOT_REPO:$SHA"
  [ "$rc" = 0 ] || { WHY="its files could not be copied out (rc $rc)"; return 1; }
  verdict=$(python3 -I -c "$ARTIFACT_PY" "$STAGE/hot.tar" "$SHA" "$STAGE/hot" "$HOT_MAX_BYTES")
  [ "$(printf '%s\n' "$verdict" | tail -n 1)" = ok ] || { WHY=$(printf '%s\n' "$verdict" | tail -n 1 | sed 's/^refused //'); return 1; }
  printf '%s\n' "$verdict" | sed -n 's/^plugin //p' >"$STAGE/plugins"
}

# List in $STAGE/changed, as `<name> <unpacked directory>`, the artifact's builds of the fork packages whose source changed
# between the running commit and SHA ($STATE_DIR/paths, without docs and tests). The builds are not compared: the image's and
# the artifact's builds of unchanged code differ (client bundle hashes), so comparing them would replace unchanged plugins.
# Fails, with the reason in WHY, when a changed package cannot be replaced live: one without a manifest at SHA, one the
# artifact or the live build lacks, or one whose manifest changed.
stage_changes() {
  local path dir dirs=' ' name unpacked target
  : >"$STAGE/changed"
  while IFS= read -r path; do
    case "$path" in packages/fork/*/*) ;; *) continue ;; esac
    ! no_build_path "$path" || continue
    dir=${path#packages/fork/}
    dir=packages/fork/${dir%%/*}
    case "$path" in "$dir"/tests/*) continue ;; esac
    [[ "$dirs" == *" $dir "* ]] || dirs+="$dir "
  done <"$STATE_DIR/paths"
  for dir in $dirs; do
    name=$(git show "$SHA:$dir/package.json" 2>/dev/null | python3 -I -c 'import json, sys; print(json.load(sys.stdin)["name"])' 2>/dev/null) \
      || { WHY="$dir has no package.json at $(short "$SHA")"; return 1; }
    [[ "$name" =~ ^@deepseek-ai/[a-z0-9-]+$ ]] || { WHY="$dir names its package '${name:0:80}'"; return 1; }
    unpacked=$(awk -v name="$name" '$1 == name { print $2 }' "$STAGE/plugins")
    [ -n "$unpacked" ] || { WHY="the artifact has no build of $name"; return 1; }
    target="$APP_DIR/node_modules/$name"
    [ -d "$target" ] || { WHY="$name is new"; return 1; }
    cmp -s "$unpacked/package.json" "$target/package.json" || { WHY="the manifest of $name changed"; return 1; }
    printf '%s %s\n' "$name" "$unpacked" >>"$STAGE/changed"
  done
}

# --- Files changed in the live build, and their way back -----------------------------------------------------------------

FILES_CHANGED=

# Keep the fork files and the changed plugins' files of the live build in $BACKUP.
backup_files() {
  local name unpacked index=0
  rm -rf "${BACKUP:?}"
  mkdir -p "$BACKUP/plugins"
  rsync -a "$APP_DIR/fork/" "$BACKUP/fork/"
  : >"$BACKUP/plugins.list"
  while read -r name unpacked; do
    index=$((index + 1))
    rsync -a --exclude node_modules "$APP_DIR/node_modules/$name/" "$BACKUP/plugins/$index/"
    printf '%s %s\n' "$name" "$index" >>"$BACKUP/plugins.list"
  done <"$STAGE/changed"
}

# Put the fork files and the changed plugins' files back. Files the new version added stay: nothing of the old version imports
# them, and a module still in memory may lazily import its own.
restore_files() {
  local name index
  log "restoring the live build's previous files"
  rsync -a --delete "$BACKUP/fork/" "$APP_DIR/fork/"
  while read -r name index; do
    rsync -rlpc --exclude node_modules "$BACKUP/plugins/$index/" "$APP_DIR/node_modules/$name/"
  done <"$BACKUP/plugins.list"
  write_live_state "$(live_value image)" "$(live_value app)" "$FROM" "$(live_value path)" "$(live_value since)"
  FILES_CHANGED=
}

# Write the commit's fork files and changed plugins into the live build. A plugin imports only when the reconcile starts it, so
# a file swapped ahead of that is not half-read; old files stay, as restore_files says.
apply_files() {
  local name unpacked
  FILES_CHANGED=1
  while read -r name unpacked; do
    log "replacing $name"
    rsync -rlpc --exclude node_modules "$unpacked/" "$APP_DIR/node_modules/$name/"
  done <"$STAGE/changed"
  "$HERE/install-fork-files.sh" "$STAGE/tree" "$APP_DIR"
  write_live_state "$(live_value image)" "$(live_value app)" "$SHA" "$ROUTE" "$(live_value since)"
}

# --- Requests and reports ------------------------------------------------------------------------------------------------

REQUEST=
SHA=
FROM=
ROUTE=
REPORTED=
TAG_CHANGED=
STATE_CHANGED=
STATE_BEFORE=
PREVIOUS_TAG=
ROLLBACK_TAG=
NEW_APP=
DRAINED=
RESUME_NOTE=
RESUME_DETAIL=
INSTEAD=
CLEAN_NOTE=
CLEAN_DETAIL=
CUT_FILE=$STATE_DIR/cut
# The Sessions a restart drain recorded, as record_cut lines (drain_turns).
PARKED_FILE=$STATE_DIR/parked
# The watch's files: the turns running now (record_cut lines), the container they run in (`<id> <started at> <epoch>`), and
# the containers this unit restarted (`<id> <started at>` lines).
TURNS_FILE=$STATE_DIR/turns
TURNS_OF=$STATE_DIR/turns.container
PLANNED_FILE=$STATE_DIR/planned

# Tell the requester: the result file for a shell, the event for the main agent; both carry RESUME_DETAIL, the Sessions a
# restart cut and what became of them. usage: report <outcome> <message>
report() {
  local detail=() line
  REPORTED=1
  log "$1 (${ROUTE:-no path}): $2"
  # Each line is bounded so the result stays within what `upgrade.sh request` reads back (4096 bytes).
  if [ -n "$RESUME_DETAIL" ]; then
    while IFS= read -r line; do detail+=("${line:0:700}"); done <<<"$RESUME_DETAIL"
  fi
  [ -z "$CLEAN_DETAIL" ] || detail+=("$CLEAN_DETAIL")
  volume write result "time=$(date -u '+%FT%TZ')" "request=${REQUEST:--}" "sha=${SHA:--}" "outcome=$1" "path=${ROUTE:--}" \
    ${detail[@]+"${detail[@]}"} "message=$2" || log "could not write the result file"
  notify "$2" "${RESUME_DETAIL:+$(cut_note)
$RESUME_DETAIL}"
}

short() { printf '%s' "${1:0:12}"; }

# Put the previous tag and live build back, restart, verify, report, and exit 1. usage: rollback <why, in the report's words>
rollback() {
  local expected=''
  TAG_CHANGED=
  log "rolling back: $1"
  if [ -n "$STATE_CHANGED" ]; then
    if [ -n "$STATE_BEFORE" ]; then printf '%s\n' "$STATE_BEFORE" >"$LIVE_DIR/state.new" && mv -f "$LIVE_DIR/state.new" "$LIVE_DIR/state"
    else rm -f "$LIVE_DIR/state"; fi
    STATE_CHANGED=
  fi
  if [ -n "$ROLLBACK_TAG" ]; then
    set_tag "$ROLLBACK_TAG"
    expected=$ROLLBACK_TAG
  else
    set_tag "$PREVIOUS_TAG"
  fi
  if restart_service && wait_healthy "$expected"; then
    [ -z "$NEW_APP" ] || rm -rf -- "${LIVE_DIR:?}/$NEW_APP"
    resumed_after_restart
    report rolled-back "DSH 部署 $(short "$SHA") 失败：$1，已自动回滚到 $(short "${ROLLBACK_TAG:-${PREVIOUS_TAG:-main}}")，运行正常。$(cut_note)日志：journalctl -u dsh-event-upgrade。"
  else
    unresumed_after_restart
    report rollback-failed "DSH 部署 $(short "$SHA") 失败：$1；回滚到 $(short "${ROLLBACK_TAG:-${PREVIOUS_TAG:-main}}") 后也没恢复健康，需要主人在 server 上处理（journalctl -u dsh-event-upgrade -u dsh-event）。$(cut_note)"
  fi
  exit 1
}

# Every exit reports: an unexpected failure after the tag changed rolls back, one after the live build's files changed puts
# them back, and one before either says nothing changed.
on_exit() {
  local rc=$?
  [ -z "$REPORTED" ] && [ -n "$REQUEST" ] || return 0
  trap - EXIT
  set +eu
  [ "$rc" != 0 ] || rc=1
  if [ -n "$TAG_CHANGED" ]; then
    rollback "升级中途出错（退出码 ${rc}）"
  fi
  # No restart follows: the turns a drain holds go on, and the ones it ended are continued in the running process.
  drain_release
  if [ -n "$FILES_CHANGED" ]; then
    restore_files
    reconcile >/dev/null 2>&1
    report failed "DSH 部署 $(short "$SHA") 中途出错（退出码 ${rc}），live 构建已恢复成 $(short "$FROM") 的文件并重新加载。日志：journalctl -u dsh-event-upgrade。"
    exit "$rc"
  fi
  report failed "DSH 部署 ${SHA:-$REQUEST} 中途出错（退出码 ${rc}），线上版本没动。日志：journalctl -u dsh-event-upgrade。"
  exit "$rc"
}

# --- The three paths -----------------------------------------------------------------------------------------------------

# no-build and hot: the commit's files into the running live build. Exits with the outcome; returns, with the reason in WHY,
# only when the change turns out to need the restart path before anything changed.
fast_path() {
  local names='' before rc=0 out=''
  STAGE=$STATE_DIR/stage
  BACKUP=$STATE_DIR/backup
  APP_DIR=$LIVE_DIR/$(live_value app)
  rm -rf "${STAGE:?}"
  mkdir -p "$STAGE"
  : >"$STAGE/changed"
  if [ "$ROUTE" = hot ]; then
    if ! wait_pull "$HOT_REPO" "$SHA" "$HOT_WAIT_S" "$HOT_POLL_S"; then
      WHY="${HOT_WAIT_S} 秒内没有这个提交的热更新包"
      return 0
    fi
    if ! verify_hot; then
      report failed "DSH 部署 $(short "$SHA") 没做：这个提交的热更新包没通过校验（${WHY}），线上版本没动。"
      exit 1
    fi
    stage_changes || return 0
    names=$(cut -d' ' -f1 "$STAGE/changed" | sed 's#^@deepseek-ai/dsh-##; s#^@deepseek-ai/##' | paste -sd ' ' -)
  fi
  export_tree
  backup_files
  before=$(container_of "$DSH_SERVICE")
  log "$ROUTE path: $(short "$FROM") -> $(short "$SHA") in $APP_DIR${names:+, replacing [$names]}"
  apply_files
  if ! refresh_profile; then
    restore_files
    refresh_profile || log "the profile setup failed again on the previous files"
    [ -z "$names" ] || reconcile || true
    report rolled-back "DSH 部署 $(short "$SHA") 失败：容器里的 setup-profile 没跑通，已恢复 $(short "$FROM") 的文件。日志：journalctl -u dsh-event-upgrade。"
    exit 1
  fi
  if [ -z "$names" ]; then
    FILES_CHANGED=
    cleanup "$RUNNING_IMAGE"
    if [ "$ROUTE" = hot ]; then
      report deployed "DSH 已热更新到 $(short "$SHA")：没有插件的源码变化（只改了测试），只换了脚本和 skill，进程没动。$CLEAN_NOTE"
    else
      report deployed "DSH 已免构建部署到 $(short "$SHA")：只改了文档、skill 或脚本，没重启，回合不断。$CLEAN_NOTE"
    fi
    log "image $(short "$RUNNING_IMAGE") runs commit $(short "$SHA")'s files from $APP_DIR"
    exit 0
  fi
  out=$(reconcile) || rc=$?
  log "$out"
  case "$rc" in
    0)
      sleep "$HOT_SETTLE_S"
      if [ "$(container_of "$DSH_SERVICE")" = "$before" ] && healthy_snapshot "$RUNNING_IMAGE" >/dev/null; then
        FILES_CHANGED=
        cleanup "$RUNNING_IMAGE"
        report deployed "DSH 已热更新到 $(short "$SHA")：替换了 ${names}，进程没重启，回合不断。$CLEAN_NOTE"
        exit 0
      fi
      hot_failed "替换后容器重启了或不健康"
      ;;
    2)
      log "a live agent holds a changed plugin; restarting on the new files once no turn runs"
      drain_turns
      restart_service || hot_failed "重启 $COMPOSE_UNIT 失败"
      if wait_healthy "$RUNNING_IMAGE"; then
        read_running
        if [ -n "$ON_LIVE" ] && [ "$RUNNING" = "$SHA" ]; then
          FILES_CHANGED=
          resumed_after_restart
          cleanup "$RUNNING_IMAGE"
          report deployed "DSH 已部署到 $(short "$SHA")：${names} 有活着的 agent 在用，没法热加载，等回合结束后在新文件上重启了容器（镜像没换），运行正常。$(cut_note)$CLEAN_NOTE"
          exit 0
        fi
      fi
      hot_failed "在新文件上重启后没有健康地跑起来"
      ;;
    *) hot_failed "新插件没能加载（${out#reconcile: }）" ;;
  esac
}

# A hot deployment that did not hold: the previous files go back and are reloaded; when the process cannot reload them, the
# service restarts on them. Exits 1. usage: hot_failed <what went wrong, in the report's words>
hot_failed() {
  local why=${1:0:160} out='' rc=0
  restore_files
  refresh_profile || log "the profile setup failed on the previous files"
  if healthy_snapshot "$RUNNING_IMAGE" >/dev/null; then
    out=$(reconcile) || rc=$?
    log "$out"
    if [ "$rc" = 0 ]; then
      report rolled-back "DSH 热更新 $(short "$SHA") 失败：${why}。已恢复 $(short "$FROM") 的文件并重新加载，进程没重启。"
      exit 1
    fi
  fi
  restart_service || true
  if wait_healthy "$RUNNING_IMAGE"; then
    resumed_after_restart
    report rolled-back "DSH 热更新 $(short "$SHA") 失败：${why}。已恢复 $(short "$FROM") 的文件并重启容器，运行正常。$(cut_note)"
  else
    unresumed_after_restart
    report rollback-failed "DSH 热更新 $(short "$SHA") 失败：${why}；恢复 $(short "$FROM") 的文件并重启后也没恢复健康，需要主人在 server 上处理（journalctl -u dsh-event-upgrade -u dsh-event）。"
  fi
  exit 1
}

# restart: the image of the commit, with a fresh live build seeded from it. Exits with the outcome.
restart_path() {
  local live_note='' picked=0 instead_note=''
  pick_image || picked=$?
  case "$picked" in
    0) ;;
    2)
      report already-running "DSH 没部署 $(short "$SHA")：仓库里没有它的镜像，而在跑的 $(short "$RUNNING") 已经包含它，这次什么也没做。"
      exit 0
      ;;
    *)
      report image-timeout "DSH 部署 $(short "$SHA") 没做：等了 $((IMAGE_WAIT_S / 60)) 分钟，仓库里既没有这个提交的镜像，也没有它在 main 上之后、镜像和热更新包都齐的提交（Fork image 可能失败、被取消或还在排队），线上版本没动。"
      exit 1
      ;;
  esac
  if [ -n "$INSTEAD" ]; then
    instead_note="请求的 $(short "$INSTEAD") 没有镜像（Fork image 被后来的推送取消或还没建完），按「至少这个提交」部署了它在 main 上之后最新的、镜像和热更新包都齐的 $(short "$SHA")。"
    log "deploying $SHA instead of $INSTEAD, which has no image"
  fi
  [ "$(image_revision "$IMAGE_REPO:$SHA" || true)" = "$SHA" ] || {
    report failed "DSH 部署 $(short "$SHA") 没做：拉到的镜像标签不是这个提交，线上版本没动。"
    exit 1
  }
  if is_sha "$PREVIOUS_TAG"; then
    ROLLBACK_TAG=$PREVIOUS_TAG
  elif is_sha "$RUNNING_IMAGE"; then
    # `main` moves, and may already name the new image: the rollback pins the revision that ran.
    ROLLBACK_TAG=$RUNNING_IMAGE
  fi
  if [ "$LIVE_PATHS" = 1 ] && [ "$(image_label "$IMAGE_REPO:$SHA" dsh.live-build || true)" = 1 ]; then
    seed_live "$SHA" || { NEW_APP=; live_note="（live 构建没复制成，这次跑镜像自带的构建）"; }
  fi
  drain_turns
  if [ -n "$NEW_APP" ]; then
    STATE_BEFORE=$(cat "$LIVE_DIR/state" 2>/dev/null || true)
    STATE_CHANGED=1
    write_live_state "$SHA" "$NEW_APP" "$SHA" restart "$(date +%s)"
  fi
  set_tag "$SHA"
  TAG_CHANGED=1
  restart_service || rollback "重启 $COMPOSE_UNIT 失败"
  if wait_healthy "$SHA"; then
    TAG_CHANGED=
    STATE_CHANGED=
    read_running
    [ -z "$NEW_APP" ] || [ -n "$ON_LIVE" ] || live_note="（容器没从 live 构建启动：compose.yaml 缺 ${LIVE_MOUNT} 的挂载？之后的部署都走重启）"
    resumed_after_restart
    # The rollback target of the next cleanups: the image this one replaced and the live build it ran from.
    if is_sha "$ROLLBACK_TAG" && [ "$ROLLBACK_TAG" != "$SHA" ]; then printf '%s\n' "$ROLLBACK_TAG" >"$STATE_DIR/previous-image"; fi
    printf '%s\n' "$STATE_BEFORE" | sed -n 's/^app=//p' | tail -n 1 >"$STATE_DIR/previous-app"
    cleanup "$SHA" "$ROLLBACK_TAG"
    report deployed "${instead_note}DSH 已部署到 $(short "$SHA")，重启了容器（${PLAN_WHY:-需要新镜像}），运行正常。${live_note}$(cut_note)${MAIN_NOTE}${CLEAN_NOTE}"
    exit 0
  fi
  rollback "新镜像 ${HEALTH_WAIT_S} 秒内没有健康并保持 ${SETTLE_S} 秒（${WHY}）"
}

serve() {
  local taken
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
  : >"$CUT_FILE"
  trap on_exit EXIT
  trap 'exit 143' TERM INT

  [ "$(env_value DSH_IMAGE)" = "" ] || [ "$(env_value DSH_IMAGE)" = "$IMAGE_REPO" ] || {
    report failed "DSH 部署 ${REQUEST} 没做：$COMPOSE_DIR/.env 的 DSH_IMAGE 不是 ${IMAGE_REPO}，线上版本没动。"
    exit 1
  }
  REPO_OK=
  if [ "$LIVE_PATHS" = 1 ]; then
    if repo_sync; then REPO_OK=1; else log "git fetch of $REPO_URL failed; only the restart path is open"; fi
  fi
  MAIN_NOTE=
  if [ "$REQUEST" = main ] && [ -n "$REPO_OK" ]; then
    SHA=$(git rev-parse -q --verify 'refs/remotes/origin/main^{commit}')
    log "main is $SHA (origin/main)"
  elif [ "$REQUEST" = main ]; then
    if ! timeout "$PULL_TIMEOUT_S" docker pull -q "$IMAGE_REPO:main" >/dev/null 2>&1; then
      report failed "DSH 部署 main 没做：拉不到 $IMAGE_REPO:main，线上版本没动。"
      exit 1
    fi
    SHA=$(image_revision "$IMAGE_REPO:main" || true)
    is_sha "$SHA" || { SHA=; report failed "DSH 部署 main 没做：$IMAGE_REPO:main 没有提交标签，线上版本没动。"; exit 1; }
    log "main is $SHA (the :main image)"
    MAIN_NOTE="（main 镜像就是它；之后推送的提交若还在构建，请求那个提交的完整 SHA）"
  else
    SHA=$REQUEST
  fi

  PREVIOUS_TAG=$(env_value DSH_IMAGE_TAG)
  read_running
  FROM=$RUNNING
  log "running ${RUNNING:-unknown} (image ${RUNNING_IMAGE:-unknown}, from $([ -n "$ON_LIVE" ] && echo "the live build" || echo "the image's build")), .env tag ${PREVIOUS_TAG:-unset (main)}"

  # The path: the cheapest the changes since the running commit allow, and the restart path whenever that cannot be told.
  PLAN_WHY=
  if [ "$RUNNING" = "$SHA" ]; then
    if [ -n "$ON_LIVE" ] || [ -z "$CAN_SWITCH" ]; then
      report already-running "DSH 已经是 $(short "$SHA")，这次部署什么也没做。$MAIN_NOTE"
      return 0
    fi
    PLAN_WHY="改从主机的 live 构建运行"
  elif [ -z "$ON_LIVE" ]; then
    PLAN_WHY=${CAN_SWITCH:+服务还没从 live 构建运行}
  elif [ -z "$REPO_OK" ]; then
    PLAN_WHY="主机的 git 拉不到 main"
  elif ! on_main "$SHA"; then
    PLAN_WHY="这个提交不在 main 上"
  else
    PLAN_WHY=$(restart_reason "$RUNNING" "$SHA" "$STATE_DIR/paths" container)
    if [ -z "$PLAN_WHY" ]; then
      if needs_build "$STATE_DIR/paths"; then ROUTE=hot; else ROUTE=no-build; fi
      WHY=
      fast_path
      PLAN_WHY="热更新不了：$WHY"
      log "the hot path cannot take it ($WHY); restart path"
    fi
  fi
  ROUTE=restart
  log "restart path${PLAN_WHY:+: $PLAN_WHY}"
  restart_path
}

# --- Restarts this unit did not make ---------------------------------------------------------------------------------------

# What a Session whose turn a restart this unit did not make cut is told; the rest as RESUME_TEXT.
CRASH_RESUME_TEXT='（部署主机的消息，不是主人的）上一个回合被 DSH 的一次意外重启打断了（不是部署：进程被内核因内存不足杀掉、V8 堆用到上限、崩溃，或 docker、主机重启），进程已经重新启动。请看本会话日志里中断前做到哪一步，从那里接着把那件事做完；已经完成的步骤不要重做，做过的外部操作（发消息、提交、写入）先核对再决定要不要补。'
CRASH_CUT_FILE=$STATE_DIR/crash-cut

# Why the container <id> stopped, in the report's words: an out-of-memory kill of its main process the kernel logged since
# <epoch> (less a minute), V8 stopping the main process at its heap limit (the service's own log, COMPOSE_UNIT's journal,
# says "Reached heap limit"), or a restart of another kind. usage: restart_cause <container id> <epoch>
restart_cause() {
  if journalctl -k --since "@$(($2 - 60))" -q --no-pager -o cat 2>/dev/null \
      | grep -F "oom-kill:" | grep -F "docker-$1" | grep -qF "task=MainThread,"; then
    printf '内核因内存不足杀掉了 DSH 主进程'
  elif journalctl -u "$COMPOSE_UNIT" --since "@$(($2 - 60))" -q --no-pager -o cat 2>/dev/null \
      | grep -qF "Reached heap limit"; then
    printf 'DSH 主进程的 V8 堆用到了上限（Reached heap limit），进程退出后重启'
  else
    printf '不是部署：进程退出，或 docker、主机重启'
  fi
}

# The container that ran the listed turns stopped and this unit did not restart it: once the service is healthy, prompt the
# Sessions whose turns ran (resume_cut, with the same rules as after an upgrade), record the outcome in
# .dsh/upgrade/restart-result and tell the main agent. usage: resume_unplanned <stopped container id> <epoch of the list>
resume_unplanned() {
  local cause count detail=() line
  cause=$(restart_cause "$1" "$2")
  count=$(grep -c . "$TURNS_FILE" 2>/dev/null || true)
  log "watch: $DSH_SERVICE restarted without an upgrade ($cause); ${count:-0} turn(s) were running"
  [ "${count:-0}" -gt 0 ] || return 0
  cp "$TURNS_FILE" "$CRASH_CUT_FILE"
  RESUME_NOTE='' RESUME_DETAIL=''
  if wait_healthy ""; then
    RESUME_TEXT=$CRASH_RESUME_TEXT
    resume_cut "$CRASH_CUT_FILE"
  else
    RESUME_NOTE="被打断的 ${count} 个回合没能续上：服务没恢复健康。"
    RESUME_DETAIL="cut=$(cut -d' ' -f1 "$CRASH_CUT_FILE" | paste -sd, -)
resumed=
left-to-parent=
not-resumed=all:service-unhealthy"
  fi
  while IFS= read -r line; do detail+=("${line:0:700}"); done <<<"$RESUME_DETAIL"
  volume write restart-result "time=$(date -u '+%FT%TZ')" "cause=$cause" "${detail[@]}" "message=$RESUME_NOTE" \
    || log "could not write the restart result"
  NOTIFY_SUBJECT='DSH 意外重启' notify "DSH 意外重启（${cause}）。${RESUME_NOTE}" "$RESUME_DETAIL"
}

# Keep the list of running turns current while the service runs, and notice a restart this unit did not make (started every
# 15 seconds by dsh-event-turns.timer). After a crash nobody can ask the dead process, so the list is taken while it lives:
# each run lists the running turns into TURNS_FILE, for the container named in TURNS_OF. When the container found is another
# one, or the same one started again, the list belongs to the one that stopped: an upgrade's restart (PLANNED_FILE) resumes
# its own; any other restart resumes the listed turns (resume_unplanned). A turn that started after the last list is not
# known, and one that ended after it is prompted once more and finds its work done.
watch() {
  local id status health started revision prev_id='' prev_started='' prev_epoch=''
  [ -d "$STATE_DIR" ] || die "state directory $STATE_DIR does not exist"
  exec 8>"$STATE_DIR/watch.lock"
  flock -n 8 || { log "watch: another watch runs"; return 0; }
  id=$(container_of "$DSH_SERVICE") || id=
  # Down: the list stays for the container that comes back.
  [ -n "$id" ] || return 0
  read -r status health started revision <<<"$(container_state "$id")"
  [ ! -s "$TURNS_OF" ] || read -r prev_id prev_started prev_epoch <"$TURNS_OF"
  if [ -n "$prev_id" ] && [ "$prev_id $prev_started" != "$id $started" ]; then
    if grep -qxF "$prev_id $prev_started" "$PLANNED_FILE" 2>/dev/null; then
      log "watch: $DSH_SERVICE was restarted by an upgrade, which resumes the turns it cut"
    else
      resume_unplanned "$prev_id" "${prev_epoch:-0}"
    fi
    rm -f "$TURNS_FILE" "$TURNS_OF"
    return 0
  fi
  [ "$status $health" = "running healthy" ] || return 0
  : >"$TURNS_FILE.new"
  record_cut "$TURNS_FILE.new" || { rm -f "$TURNS_FILE.new"; return 0; }
  mv -f "$TURNS_FILE.new" "$TURNS_FILE"
  printf '%s %s %s\n' "$id" "$started" "$(date +%s)" >"$TURNS_OF.new"
  mv -f "$TURNS_OF.new" "$TURNS_OF"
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
  watch) watch ;;
  *) die "usage: $0 serve | watch | request main|<full 40-hex commit SHA>" ;;
esac
