#!/bin/bash
# Regression check for the container host's upgrade on request (systemd/dsh-event-upgrade.sh, installed as upgrade.sh beside
# upgrade-common.sh, as the runbook installs them), with docker, systemctl and curl faked on PATH and temporary directories
# as the DSH volume and /srv/dsh-event. Shows: an invalid request (bad content, a link, a directory, a hard link, oversize,
# a linked request directory, a request directory of another owner) is refused, reported, and changes nothing; the commit
# that runs changes nothing and reports; a good request, by SHA, by `main`, or through `upgrade.sh request`, rewrites only
# DSH_IMAGE_TAG and restarts after the wait for turns; an image that never gets healthy is rolled back to the old tag and
# reported; an image that never appears times out and reports without touching .env; and no token reaches an argument or
# the log. The owner check on the request file itself needs root, so it is covered through the directory's owner.
# usage: check-upgrade.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dsh-upgrade.XXXXXX")
trap 'rm -rf "${WORK:?}"' EXIT
fail() { echo "check-upgrade: FAIL: $*" >&2; [ ! -f "${OUT:-}" ] || sed 's/^/  | /' "$OUT" >&2; exit 1; }

OLD=1111111111111111111111111111111111111111
NEW=2222222222222222222222222222222222222222
LATER=3333333333333333333333333333333333333333
WEB_TOKEN=web-token-check-Zq7
OPERATOR_TOKEN=operator-token-check-Xr4

mkdir -p "$WORK/libexec" "$WORK/bin" "$WORK/fake" "$WORK/state"
cp "$HERE/systemd/dsh-event-upgrade.sh" "$WORK/libexec/upgrade.sh"
cp "$HERE/../upgrade-common.sh" "$WORK/libexec/upgrade-common.sh"
chmod +x "$WORK/libexec/upgrade.sh"
FAKE=$WORK/fake

cat >"$WORK/bin/docker" <<'FAKEDOCKER'
#!/bin/bash
set -euo pipefail
echo "docker $*" >>"$FAKE/calls"
tag_of() { printf '%s' "${1##*:}"; }
case "$1" in
  ps)
    [ -s "$FAKE/running" ] || exit 0
    for arg in "$@"; do case "$arg" in label=com.docker.compose.service=*) echo "c-${arg##*=}-$(cat "$FAKE/gen")" ;; esac; done
    ;;
  inspect)
    revision=$(cat "$FAKE/running")
    health=healthy
    ! grep -qx "$revision" "$FAKE/broken" 2>/dev/null || health=unhealthy
    echo "running $health 2026-12-04T00:00:$(cat "$FAKE/gen")Z $revision"
    ;;
  image) cat "$FAKE/local/$(tag_of "${@: -1}")" ;;
  pull)
    tag=$(tag_of "${@: -1}")
    [ -f "$FAKE/registry/$tag" ] || { echo "Error response from daemon: manifest unknown" >&2; exit 1; }
    cp "$FAKE/registry/$tag" "$FAKE/local/$tag"
    echo "${@: -1}"
    ;;
  logs) echo "entrypoint: dsh event on 172.18.0.2:3081"; echo "dsh web: http://172.18.0.2:3081/?token=$WEB_TOKEN" ;;
  *) echo "fake docker: unexpected $*" >&2; exit 2 ;;
esac
FAKEDOCKER

cat >"$WORK/bin/systemctl" <<'FAKESYSTEMCTL'
#!/bin/bash
set -euo pipefail
echo "systemctl $*" >>"$FAKE/calls"
case "$1" in
  is-active) exit 0 ;;
  restart)
    tag=$(sed -n 's/^DSH_IMAGE_TAG=//p' "$COMPOSE_DIR/.env" | tail -n 1)
    cat "$FAKE/local/${tag:-main}" >"$FAKE/running" 2>/dev/null || echo missing >"$FAKE/running"
    echo $(($(cat "$FAKE/gen") + 1)) >"$FAKE/gen"
    ;;
  *) echo "fake systemctl: unexpected $*" >&2; exit 2 ;;
esac
FAKESYSTEMCTL

cat >"$WORK/bin/curl" <<'FAKECURL'
#!/bin/bash
set -euo pipefail
echo "curl $*" >>"$FAKE/calls"
url='' data='' config=''
while [ $# -gt 0 ]; do
  case "$1" in
    -K) [ "$2" != - ] || config=$(cat); shift ;;
    -d) data=$2; shift ;;
    http*) url=$1 ;;
  esac
  shift
done
[ -z "$config" ] || printf '%s\n' "$config" >>"$FAKE/curl-config"
case "$url" in
  '') exit 0 ;;
  */api/session/list)
    turns=$(cat "$FAKE/turns" 2>/dev/null || echo 0)
    python3 -c 'import json,sys; print(json.dumps({"result":{"ok":True,"value":{"items":[{"running":True,"projections":{"values":{"agentPreset":"unattended","title":"t"}}}]*int(sys.argv[1])}}}))' "$turns"
    # Each read sees one turn fewer, so a wait for turns ends.
    [ "$turns" = 0 ] || echo $((turns - 1)) >"$FAKE/turns"
    ;;
  */hooks/events) printf '%s\n' "$data" >>"$FAKE/events"; printf 202 ;;
  *) echo "fake curl: unexpected $url" >&2; exit 2 ;;
esac
FAKECURL

command -v flock >/dev/null || printf '#!/bin/sh\nexit 0\n' >"$WORK/bin/flock"
chmod +x "$WORK"/bin/*

ENV_ORIGINAL="# Limits of this host
DSH_MEM_LIMIT=6g
DSH_IMAGE_TAG=$OLD
SEARXNG_IMAGE_TAG=2026.12.4-e734a72f5"

# reset: the volume, /srv/dsh-event/.env (0640), a registry with OLD and NEW (main = NEW), and OLD running.
reset() {
  rm -rf "${VOL:-$WORK/none}" "$WORK/srv" "$FAKE"
  VOL=$WORK/vol
  mkdir -p "$VOL/.dsh/upgrade" "$WORK/srv" "$FAKE/registry" "$FAKE/local"
  printf 'OTHER=1\nEVENT_INGEST_TOKEN_OPERATOR=%s\n' "$OPERATOR_TOKEN" >"$VOL/.dsh/.env"
  printf '%s\n' "$ENV_ORIGINAL" >"$WORK/srv/.env"
  chmod 0640 "$WORK/srv/.env"
  cp "$WORK/srv/.env" "$WORK/env.before"
  echo "$OLD" >"$FAKE/registry/$OLD"
  echo "$OLD" >"$FAKE/local/$OLD"
  echo "$NEW" >"$FAKE/registry/$NEW"
  echo "$NEW" >"$FAKE/registry/main"
  echo "$OLD" >"$FAKE/running"
  echo 1 >"$FAKE/gen"
  : >"$FAKE/calls"
  : >"$FAKE/events"
  : >"$FAKE/curl-config"
}

# upgrade [VAR=value ...] <arguments of upgrade.sh>
upgrade() {
  local vars=()
  while [ $# -gt 0 ] && [[ "$1" == *=* ]]; do vars+=("$1"); shift; done
  env PATH="$WORK/bin:$PATH" FAKE="$FAKE" WEB_TOKEN="$WEB_TOKEN" COMPOSE_DIR="$WORK/srv" VOLUME_DIR="$VOL" \
    STATE_DIRECTORY="$WORK/state" UPGRADE_ENV="$WORK/none.env" SERVICE_UID="$(id -u)" SERVICE_GID="$(id -g)" \
    REQUEST_SETTLE_S=0 IMAGE_WAIT_S=2 IMAGE_POLL_S=1 PULL_TIMEOUT_S=10 DRAIN_S=30 DRAIN_POLL_S=0 HEALTH_WAIT_S=2 \
    HEALTH_POLL_S=1 SETTLE_S=0 REQUEST_POLL_S=1 STUCK_WAIT_S=0 ${vars[@]+"${vars[@]}"} "$WORK/libexec/upgrade.sh" "$@"
}

# serve <case>: runs `upgrade.sh serve`; leaves the exit code in RC and its output in OUT.
serve() {
  OUT=$WORK/$1.out
  RC=0
  upgrade "${@:2}" serve >"$OUT" 2>&1 || RC=$?
}

called() { grep -q -- "$1" "$FAKE/calls"; }
result() { sed -n "s/^$1=//p" "$VOL/.dsh/upgrade/result"; }
events() { grep -c '"operator.dsh-upgrade"' "$FAKE/events" || true; }
titles() { python3 -c 'import json,sys; [print(json.loads(line)["title"]) for line in open(sys.argv[1]) if line.strip()]' "$FAKE/events"; }
unchanged() { cmp -s "$WORK/env.before" "$WORK/srv/.env" || fail "$1: .env changed: $(cat "$WORK/srv/.env")"; }
no_secrets() {
  ! grep -qF -e "$WEB_TOKEN" -e "$OPERATOR_TOKEN" "$FAKE/calls" "$OUT" || fail "$1: a token reached an argument or the log"
}
write_request() { printf '%s' "$1" >"$VOL/.dsh/upgrade/request"; }

# refused <case> [VAR=value ...]: the request is refused, reported once, and nothing else happens.
refused() {
  serve "$@"
  [ "$RC" = 0 ] || fail "$1: a refused request exits 0 (rc $RC)"
  [ ! -e "$VOL/.dsh/upgrade/request" ] && [ ! -L "$VOL/.dsh/upgrade/request" ] || fail "$1: the request must be taken"
  [ "$(events)" = 1 ] || fail "$1: a refused request must be reported once"
  ! called pull || fail "$1: a refused request must pull nothing"
  ! called restart || fail "$1: a refused request must restart nothing"
  ! called session/list || fail "$1: a refused request must not ask for turns"
  unchanged "$1"
  no_secrets "$1"
}

reset
serve none
[ "$RC" = 0 ] && [ "$(events)" = 0 ] && [ ! -s "$FAKE/calls" ] || fail "no request must do nothing and report nothing"

for bad in "main; reboot" "MAIN" "${NEW:0:12}" "$(tr 1 A <<<"$OLD")" "$NEW $OLD" "$NEW"$'\n'"$OLD" "ghcr.io/other/image:$NEW" "../$NEW" ""; do
  reset
  write_request "$bad"
  refused content
  [ "$(result outcome)" = rejected ] || fail "content '$bad' must be refused in the result file"
  grep -Eq 'neither main nor|more than 64' "$OUT" || fail "content '$bad' must say why"
done

reset
write_request "$(printf 'a%.0s' $(seq 1 100))"
refused oversize
grep -q 'more than 64' "$OUT" || fail "an oversize request must say why"

reset
echo "$NEW" >"$WORK/elsewhere"
ln -s "$WORK/elsewhere" "$VOL/.dsh/upgrade/request"
refused symlink
[ "$(cat "$WORK/elsewhere")" = "$NEW" ] || fail "a linked request must leave its target alone"

reset
mkdir "$VOL/.dsh/upgrade/request"
refused directory

reset
echo "$NEW" >"$WORK/elsewhere"
ln "$WORK/elsewhere" "$VOL/.dsh/upgrade/request"
refused hardlink
grep -q '2 links' "$OUT" || fail "a hard-linked request must say why"

# A linked request directory: nothing in its target is read or written, and the link moves aside, since the path unit
# follows it and would start the upgrade again at once.
reset
rm -rf "$VOL/.dsh/upgrade"
mkdir -p "$WORK/outside"
echo "$NEW" >"$WORK/outside/request"
ln -s "$WORK/outside" "$VOL/.dsh/upgrade"
serve linked-dir
[ "$RC" = 0 ] && [ "$(events)" = 1 ] || fail "a linked request directory must be refused and reported (rc $RC)"
[ "$(cat "$WORK/outside/request")" = "$NEW" ] && [ ! -e "$WORK/outside/result" ] || fail "a linked request directory must leave its target alone"
[ ! -L "$VOL/.dsh/upgrade" ] && ls -d "$VOL"/.dsh/upgrade.rejected-* >/dev/null 2>&1 || fail "a linked request directory must move aside"
! called restart && ! called pull || fail "a linked request directory must change nothing"
unchanged linked-dir

# A volume that is not the service user's: refused and logged; nothing in it can be moved or trusted, not even the
# operator token, so the run waits STUCK_WAIT_S before the path unit starts it again.
reset
write_request "$NEW"
STUCK_START=$SECONDS
serve other-owner SERVICE_UID=$(($(id -u) + 1)) STUCK_WAIT_S=2
[ "$RC" = 1 ] && [ "$(events)" = 0 ] || fail "a request directory of another owner must be refused, and no token read from it (rc $RC)"
[ $((SECONDS - STUCK_START)) -ge 2 ] || fail "a request that stays must hold the next run back"
grep -q 'could not be moved aside' "$OUT" || fail "a request that stays must say so"
[ -e "$VOL/.dsh/upgrade/request" ] && [ ! -e "$VOL/.dsh/upgrade/result" ] || fail "a request directory of another owner must not be touched"
grep -q 'does not belong to uid' "$OUT" || fail "a request directory of another owner must say why"
! called restart && ! called pull || fail "a request directory of another owner must change nothing"
unchanged other-owner

reset
write_request "$OLD"
serve running
[ "$RC" = 0 ] || fail "the commit that runs must exit 0 (rc $RC)"
[ "$(result outcome)" = already-running ] && [ "$(result sha)" = "$OLD" ] || fail "the commit that runs must say so in the result file"
[ "$(events)" = 1 ] && titles | grep -q '已经是' || fail "the commit that runs must be reported"
! called pull && ! called restart || fail "the commit that runs must change nothing"
unchanged running

reset
write_request "$NEW"$'\n'
echo 2 >"$FAKE/turns"
serve good
[ "$RC" = 0 ] || fail "a good request must exit 0 (rc $RC)"
[ "$(sed -n 's/^DSH_IMAGE_TAG=//p' "$WORK/srv/.env")" = "$NEW" ] || fail "a good request must set the tag"
diff <(grep -v '^DSH_IMAGE_TAG=' "$WORK/env.before") <(grep -v '^DSH_IMAGE_TAG=' "$WORK/srv/.env") >/dev/null || fail "a good request must keep every other line"
[ "$(grep -n '^DSH_IMAGE_TAG=' "$WORK/srv/.env" | cut -d: -f1)" = 3 ] || fail "a good request must keep the tag's line in place"
[ "$(python3 -c 'import os,sys; print(oct(os.stat(sys.argv[1]).st_mode & 0o777))' "$WORK/srv/.env")" = 0o640 ] || fail "a good request must keep the mode of .env"
[ ! -e "$WORK/srv/.env.dsh-upgrade.new" ] || fail "a good request must leave no staged .env"
[ "$(grep -c 'systemctl restart' "$FAKE/calls")" = 1 ] || fail "a good request must restart once"
[ "$(grep -n 'session/list' "$FAKE/calls" | tail -n 1 | cut -d: -f1)" -lt "$(grep -n 'systemctl restart' "$FAKE/calls" | cut -d: -f1)" ] || fail "a good request must wait for turns before the restart"
[ "$(grep -c 'session/list' "$FAKE/calls")" -ge 3 ] || fail "a good request must keep waiting while turns run"
[ "$(result outcome)" = deployed ] && [ "$(result sha)" = "$NEW" ] && [ "$(result request)" = "$NEW" ] || fail "a good request must say so in the result file"
[ "$(events)" = 1 ] && titles | grep -q '已部署到' || fail "a good request must be reported"
grep -qF "$OPERATOR_TOKEN" "$FAKE/curl-config" || fail "the report must carry the operator token"
grep -qF "$WEB_TOKEN" "$FAKE/curl-config" || fail "the wait for turns must sign in with the web token"
no_secrets good

reset
write_request main
serve main
[ "$RC" = 0 ] || fail "a request for main must exit 0 (rc $RC)"
[ "$(sed -n 's/^DSH_IMAGE_TAG=//p' "$WORK/srv/.env")" = "$NEW" ] || fail "main must resolve to the :main image's revision"
[ "$(result request)" = main ] && [ "$(result sha)" = "$NEW" ] && [ "$(result outcome)" = deployed ] || fail "main must report the commit it deployed"

reset
echo "$NEW" >"$FAKE/broken"
write_request "$NEW"
serve broken
[ "$RC" = 1 ] || fail "a rollback must exit 1 (rc $RC)"
unchanged broken
[ "$(cat "$FAKE/running")" = "$OLD" ] || fail "a rollback must run the old image again"
[ "$(grep -c 'systemctl restart' "$FAKE/calls")" = 2 ] || fail "a rollback must restart twice"
[ "$(result outcome)" = rolled-back ] || fail "a rollback must say so in the result file"
[ "$(events)" = 1 ] && titles | grep -q '已自动回滚' || fail "a rollback must be reported once"

reset
echo "$NEW" >"$FAKE/broken"
echo "$OLD" >>"$FAKE/broken"
write_request "$NEW"
serve broken-twice
[ "$RC" = 1 ] && [ "$(result outcome)" = rollback-failed ] || fail "a rollback that does not come up either must say so (rc $RC)"
unchanged broken-twice

reset
write_request "$LATER"
serve missing
[ "$RC" = 1 ] || fail "an image that never appears must exit 1 (rc $RC)"
unchanged missing
! called restart && ! called session/list || fail "an image that never appears must not restart or wait for turns"
[ "$(grep -c "docker pull -q .*:$LATER" "$FAKE/calls")" -ge 2 ] || fail "an image that never appears must be tried again"
[ "$(result outcome)" = image-timeout ] && [ "$(events)" = 1 ] || fail "an image that never appears must be reported"

# An unexpected failure still reports: here .env cannot be replaced.
reset
write_request "$NEW"
chmod 0555 "$WORK/srv"
serve unwritable
chmod 0755 "$WORK/srv"
[ "$RC" != 0 ] || fail "an unexpected failure must exit non-zero"
unchanged unwritable
! called restart || fail "an unexpected failure before the tag changed must not restart"
[ "$(result outcome)" = failed ] && [ "$(events)" = 1 ] || fail "an unexpected failure must be reported"

# The operator's way in: the same request, then its result.
reset
upgrade REQUEST_WAIT_S=20 request "$NEW" >"$WORK/request.out" 2>&1 &
REQUESTER=$!
for _ in $(seq 1 50); do [ -e "$VOL/.dsh/upgrade/request" ] && break; sleep 0.1; done
[ "$(cat "$VOL/.dsh/upgrade/request")" = "$NEW" ] || fail "upgrade.sh request must write the request"
serve operator
RRC=0
wait "$REQUESTER" || RRC=$?
[ "$RC" = 0 ] && [ "$RRC" = 0 ] || fail "upgrade.sh request must exit 0 once its commit runs (serve $RC, request $RRC): $(cat "$WORK/request.out")"
grep -qx 'outcome=deployed' "$WORK/request.out" || fail "upgrade.sh request must print the result"
[ "$(sed -n 's/^DSH_IMAGE_TAG=//p' "$WORK/srv/.env")" = "$NEW" ] || fail "upgrade.sh request must deploy"
upgrade request "$NEW; reboot" >/dev/null 2>&1 && fail "upgrade.sh request must refuse what serve would refuse"

echo "check-upgrade: ok"
