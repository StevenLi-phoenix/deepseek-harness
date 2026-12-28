#!/bin/bash
# Regression check for the container host's upgrade on request (systemd/dsh-upgrade.sh, installed as upgrade.sh beside
# upgrade-common.sh, deploy-paths.sh and install-fork-files.sh, as the runbook installs them), with docker, systemctl and curl
# faked on PATH, a real git repository as origin, and temporary directories as the DSH volume, /srv/dsh and the live
# build. The fake docker keeps images as label files and file trees, and its restart runs live-prefix.sh as the entrypoint
# does. Shows:
#   - an invalid request (bad content, a link, a directory, a hard link, oversize, a linked request directory, a request
#     directory of another owner) is refused, reported, and changes nothing;
#   - the restart path as before: the commit that runs changes nothing; a good request, by SHA, by `main`, or through
#     `upgrade.sh request`, rewrites only DSH_IMAGE_TAG and restarts after the wait for turns; an image that never gets
#     healthy is rolled back; an image that never appears times out without touching .env; no token reaches an argument or
#     the log;
#   - a service not yet on the live build switches to it with one restart, seeding it from the image;
#   - no-build: docs and skills reach the live build and the profile setup runs, with no restart and no reconcile;
#   - hot: the artifact's changed plugin replaces the live build's files and one reconcile reloads it, with no restart; a
#     restart afterwards still starts from the new files; a plugin that does not load gets its previous files back and is
#     reloaded; one an agent holds is restarted on the new files; an artifact that fails verification changes nothing; a
#     missing artifact falls back to the restart path;
#   - a path only the image carries, and a commit not on main, take the restart path; a restart that rolls back restores the
#     live build too;
#   - a request is "at least this commit": without its image, the newest descendant on main with both artifacts, never an
#     ancestor or a commit off main, also one whose artifacts appear during the wait; nothing when the running commit
#     contains it; the hot path replaces only plugins whose source changed, however the builds differ;
#   - after a settled deployment, the other images of the two repositories, their dangling ones and the other live builds go,
#     keeping the running and previous ones, an image in use, and another repository's;
#   - with the restart-drain plugin: the drain polls until quiesced, commits before the restart, and leaves the recorded
#     Sessions to the plugin (no text prompt); what is busy at the deadline is cut and prompted, as is a root the plugin
#     could not continue; an outcome refused while the plugin mounts is asked again; after a rollback onto a process without
#     the plugin every recorded root is prompted once, and after a rollback that cut a continued root that root is prompted
#     once; an abort before the restart releases the drain. Without the plugin (a 404) the wait for turns is unchanged.
#   - the units as the runbook enables them start in one boot transaction without an ordering cycle (skipped without
#     systemd-analyze).
# The owner check on the request file itself needs root, so it is covered through the directory's owner.
# usage: check-upgrade.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dsh-upgrade.XXXXXX")
trap 'rm -rf "${WORK:?}"' EXIT
fail() { echo "check-upgrade: FAIL: $*" >&2; [ ! -f "${OUT:-}" ] || sed 's/^/  | /' "$OUT" >&2; exit 1; }
export COPYFILE_DISABLE=1

OLD=1111111111111111111111111111111111111111
NEW=2222222222222222222222222222222222222222
LATER=3333333333333333333333333333333333333333
WEB_TOKEN=web-token-check-Zq7
OPERATOR_TOKEN=operator-token-check-Xr4
SOURCE=https://github.com/StevenLi-phoenix/deepseek-harness

mkdir -p "$WORK/libexec" "$WORK/bin" "$WORK/fake" "$WORK/state"
cp "$HERE/systemd/dsh-upgrade.sh" "$WORK/libexec/upgrade.sh"
cp "$HERE/../upgrade-common.sh" "$HERE/../deploy-paths.sh" "$HERE/../install-fork-files.sh" "$WORK/libexec/"
chmod +x "$WORK/libexec/upgrade.sh"
FAKE=$WORK/fake
LIVE=$WORK/live

# Images live in $FAKE/registry and, once pulled, $FAKE/local, as <kind>-<tag> directories (img for the service image, hot for
# the artifact) holding `labels` (key=value lines) and `fs/`. $FAKE/running names the local image dsh runs.
cat >"$WORK/bin/docker" <<'FAKEDOCKER'
#!/bin/bash
set -euo pipefail
echo "docker $*" >>"$FAKE/calls"
key_of() { case "$1" in dangling-*) echo "$1" ;; *-hot:*) echo "hot-${1##*:}" ;; *) echo "img-${1##*:}" ;; esac; }
label() { sed -n "s/^$2=//p" "$1/labels" 2>/dev/null | tail -n 1; }
running_dir() { echo "$FAKE/local/$(cat "$FAKE/running")"; }
case "$1" in
  ps)
    [ -s "$FAKE/running" ] || exit 0
    for arg in "$@"; do case "$arg" in label=com.docker.compose.service=*) echo "c-${arg##*=}-$(cat "$FAKE/gen")" ;; esac; done
    ;;
  inspect)
    format=$3
    revision=$(label "$(running_dir)" org.opencontainers.image.revision)
    if [[ "$format" == *Mounts* ]]; then
      echo "$(cat "$FAKE/started")|$(label "$(running_dir)" dsh.live-build)|$(cat "$FAKE/mounts")"
    else
      health=healthy
      ! grep -qx "$revision" "$FAKE/broken" 2>/dev/null || health=unhealthy
      echo "running $health $(cat "$FAKE/started") $revision"
    fi
    ;;
  image)
    case "$2" in
      inspect)
        dir=$FAKE/local/$(key_of "$5")
        case "$4" in
          *Labels*) name=$(printf '%s' "$4" | sed 's/.*Labels "\([^"]*\)".*/\1/'); label "$dir" "$name" ;;
          # A tag that is a link to another image's directory is another tag of that image.
          *.Id*) [ -d "$dir" ] || exit 1; echo "sha256:$(basename "$(cd -P "$dir" && pwd)")" ;;
          *.Created*) [ -d "$dir" ] || exit 1; label "$dir" created ;;
          *RepoDigests*) [ -d "$dir" ] || exit 1; label "$dir" repodigests ;;
        esac
        ;;
      # An image listed in $FAKE/in-use is held by a container, so docker refuses to remove it.
      rm)
        ! grep -qx "$(key_of "$3")" "$FAKE/in-use" 2>/dev/null || { echo "conflict: image is being used by a container" >&2; exit 1; }
        rm -rf "${FAKE:?}/local/$(key_of "$3")"
        ;;
      # Local images: the tags of one repository, or the dangling ones (dangling-* directories, with their repodigests label).
      ls)
        if [[ " $* " == *" dangling=true "* ]]; then
          for dir in "$FAKE"/local/dangling-*; do [ ! -e "$dir" ] || echo "${dir##*/}"; done
        else
          case "${@: -1}" in *-hot) kind=hot ;; *) kind=img ;; esac
          for dir in "$FAKE"/local/"$kind"-*; do [ ! -e "$dir" ] || echo "${dir##*/"$kind"-}"; done
        fi
        ;;
    esac
    ;;
  manifest) [ -d "$FAKE/registry/$(key_of "$3")" ] ;;
  pull)
    key=$(key_of "${@: -1}")
    [ -d "$FAKE/registry/$key" ] || { echo "Error response from daemon: manifest unknown" >&2; exit 1; }
    rm -rf "${FAKE:?}/local/$key"
    cp -R "$FAKE/registry/$key" "$FAKE/local/$key"
    echo "${@: -1}"
    ;;
  create) id=cr-$RANDOM; mkdir -p "$FAKE/created"; key_of "$2" >"$FAKE/created/$id"; echo "$id" ;;
  cp)
    id=${2%%:*} path=${2#*:}
    tar -cf - -C "$FAKE/local/$(cat "$FAKE/created/$id")/fs$(dirname "$path")" "$(basename "$path")"
    ;;
  rm) rm -f "$FAKE/created/${@: -1}" ;;
  exec) [ ! -e "$FAKE/exec-fails" ] || { echo "setup-profile: Error: cannot link" >&2; exit 1; }; echo "setup-profile: linked" ;;
  logs) echo "entrypoint: dsh event on 172.18.0.2:3081"; echo "dsh web: http://172.18.0.2:3081/?token=$WEB_TOKEN" ;;
  *) echo "fake docker: unexpected $*" >&2; exit 2 ;;
esac
FAKEDOCKER

# A restart starts the tag's image and, as the entrypoint does, records in $FAKE/prefix the build live-prefix.sh picks.
cat >"$WORK/bin/systemctl" <<'FAKESYSTEMCTL'
#!/bin/bash
set -euo pipefail
echo "systemctl $*" >>"$FAKE/calls"
case "$1" in
  is-active) exit 0 ;;
  restart)
    # $FAKE/sessions-next, when present, becomes the running Sessions of the process this restart starts.
    [ ! -e "$FAKE/sessions-next" ] || mv -f "$FAKE/sessions-next" "$FAKE/sessions"
    tag=$(sed -n 's/^DSH_IMAGE_TAG=//p' "$COMPOSE_DIR/.env" | tail -n 1)
    if [ -d "$FAKE/local/img-${tag:-main}" ]; then echo "img-${tag:-main}" >"$FAKE/running"; else echo missing >"$FAKE/running"; fi
    echo $(($(cat "$FAKE/gen") + 1)) >"$FAKE/gen"
    date -u '+%Y-%m-%dT%H:%M:%S.123456789Z' >"$FAKE/started"
    image=$FAKE/local/$(cat "$FAKE/running")
    revision=$(sed -n 's/^org.opencontainers.image.revision=//p' "$image/labels" 2>/dev/null || true)
    if grep -qx 'dsh.live-build=1' "$image/labels" 2>/dev/null; then
      "$LIVE_PREFIX" "$image/fs/opt/dsh/app" "$LIVE_DIR" "$revision" >"$FAKE/prefix" 2>>"$FAKE/entrypoint.log"
    else
      echo "$image/fs/opt/dsh/app" >"$FAKE/prefix"
    fi
    ;;
  *) echo "fake systemctl: unexpected $*" >&2; exit 2 ;;
esac
FAKESYSTEMCTL

# The reconcile answers with the first line of $FAKE/reconcile (applied, restart or failed; applied when empty) and records
# what the running build's wechat plugin holds at that moment.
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
    # A process that cannot answer ($FAKE/list-fails) fails the request.
    [ ! -e "$FAKE/list-fails" ] || exit 7
    # $FAKE/sessions, when present, lists the running Sessions as `<id> <parent or -> <preset>` lines, and they keep running; a
    # Session with a parent has origin `subagent`, as the job and subagent workers do.
    if [ -f "$FAKE/sessions" ]; then
      python3 -c 'import json,sys
items = [dict({"sessionId": i, "running": True, "projections": {"values": {"agentPreset": p}}},
              **({"origin": "schedule"} if parent == "-" else {"parentSessionId": parent, "origin": "subagent"}))
         for i, parent, p in (line.split() for line in open(sys.argv[1]) if line.strip())]
print(json.dumps({"result": {"ok": True, "value": {"items": items}}}))' "$FAKE/sessions"
      exit 0
    fi
    turns=$(cat "$FAKE/turns" 2>/dev/null || echo 0)
    python3 -c 'import json,sys; print(json.dumps({"result":{"ok":True,"value":{"items":[{"running":True,"projections":{"values":{"agentPreset":"unattended","title":"t"}}}]*int(sys.argv[1])}}}))' "$turns"
    # Each read sees one turn fewer, so a wait for turns ends.
    [ "$turns" = 0 ] || echo $((turns - 1)) >"$FAKE/turns"
    ;;
  */api/pluginManager/setBundleEnabled)
    word=$(head -n 1 "$FAKE/reconcile" 2>/dev/null || true)
    [ ! -s "$FAKE/reconcile" ] || { tail -n +2 "$FAKE/reconcile" >"$FAKE/reconcile.next"; mv "$FAKE/reconcile.next" "$FAKE/reconcile"; }
    app=$(sed -n 's/^app=//p' "$LIVE_DIR/state" 2>/dev/null || true)
    echo "reconcile ${word:-applied} $(cat "$LIVE_DIR/$app/node_modules/@deepseek-ai/dsh-wechat/lib/index.js" 2>/dev/null)" >>"$FAKE/calls"
    case "${word:-applied}" in
      applied) echo '{"result":{"ok":true,"value":{"application":"applied"}}}' ;;
      restart) echo '{"result":{"ok":true,"value":{"application":"restart-required","restartReason":"unmanaged-plugin"}}}' ;;
      failed) echo '{"result":{"ok":true,"value":{"application":"failed","failure":"Cannot find module wechat/lib/chunk.js"}}}' ;;
    esac
    ;;
  # A prompt is recorded as `prompt <session> <request id> <mode> <text>` (`subprompt …` through the subagent route). As in
  # the real API, session/prompt refuses a subagent Session; a Session listed in $FAKE/prompt-fails refuses it; one listed in
  # $FAKE/prompt-later answers gateway/internal once, as a process that is not ready yet would.
  */api/session/prompt | */api/subagents/prompt)
    route=prompt
    [[ "$url" != */subagents/prompt ]] || route=subprompt
    python3 -c 'import json,sys
r = json.loads(sys.argv[1])["payload"]["args"]["request"]
sid = r.get("sessionId") or r.get("childSessionId")
if r["content"]:
    print(sys.argv[2], sid, r["requestId"], r.get("mode") or r.get("delivery"), r["content"][0]["text"].replace("\n", " "))
else:
    print("activate", sid, r["mode"])' "$data" "$route" >>"$FAKE/calls"
    sid=$(python3 -c 'import json,sys; r = json.loads(sys.argv[1])["payload"]["args"]["request"]; print(r.get("sessionId") or r.get("childSessionId"))' "$data")
    # An empty steer loads the Session and is refused, as session/prompt does; the subagent route delivers only through a
    # loaded tree root (a child's parent here), as after a restart.
    if [ "$route" = prompt ] && python3 -c 'import json,sys; r = json.loads(sys.argv[1])["payload"]["args"]["request"]; sys.exit(0 if r["mode"] == "steer" and not r["content"] else 1)' "$data"; then
      echo "$sid" >>"$FAKE/live-roots"
      echo '{"result":{"ok":false,"error":{"code":"session/agent-busy","details":{"reason":"NO_CONTINUABLE_FAILURE_OR_PENDING_INPUT"}}}}'
    elif [ "$route" = subprompt ] && ! grep -qxF "$(awk -v id="$sid" '$1 == id { print $2 }' "$FAKE/sessions")" "$FAKE/live-roots" 2>/dev/null; then
      echo '{"result":{"ok":false,"error":{"code":"subagent/delivery-unavailable","message":"subagent tree root is not live"}}}'
    elif [ "$route" = prompt ] && awk -v id="$sid" '$1 == id && $2 != "-" { found = 1 } END { exit !found }' "$FAKE/sessions" 2>/dev/null; then
      echo '{"result":{"ok":false,"error":{"code":"session/agent-busy","message":"owned by subagent routing"}}}'
    elif grep -qxF "$sid" "$FAKE/prompt-fails" 2>/dev/null; then
      echo '{"result":{"ok":false,"error":{"code":"session/agent-busy","message":"busy"}}}'
    elif grep -qxF "$sid" "$FAKE/prompt-later" 2>/dev/null; then
      grep -vxF "$sid" "$FAKE/prompt-later" >"$FAKE/prompt-later.next" || true
      mv "$FAKE/prompt-later.next" "$FAKE/prompt-later"
      echo '{"result":{"ok":false,"error":{"code":"gateway/internal","message":"restoring"}}}'
    else
      echo '{"result":{"ok":true,"value":{"accepted":true}}}'
    fi
    ;;
  # The restart-drain plugin, present when $FAKE/drain exists (the process answers 404 otherwise, as one without it does).
  # Each status call takes the next line of $FAKE/drain (`busy` or `quiesced`; the last line stays); commit answers the
  # Sessions in $FAKE/drain-parked (`<id> <parent or -> <preset> <root|subagent> <tree root or ->`) and $FAKE/drain-busy
  # (`<id> <preset>`); outcome answers $FAKE/drain-outcome (`<id> <state>`), or 404 when $FAKE/drain-gone exists (a
  # process without the plugin after a rollback), or 404 once when $FAKE/drain-mounting exists (a process whose plugin has
  # not mounted yet). Each call is recorded as `drain <method> <run id>`.
  */api/restartDrain/*)
    method=${url##*/}
    echo "drain $method $(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["payload"]["args"]["request"]["runId"])' "$data")" >>"$FAKE/calls"
    if [ "$method" = outcome ] && [ -e "$FAKE/drain-mounting" ]; then
      rm -f "$FAKE/drain-mounting"
      echo 'Not Found'
      exit 0
    fi
    if [ ! -e "$FAKE/drain" ] || { [ "$method" = outcome ] && [ -e "$FAKE/drain-gone" ]; }; then
      echo 'Not Found'
      exit 0
    fi
    case "$method" in
      begin | release) echo '{"result":{"ok":true,"value":{"released":true,"resuming":0}}}' ;;
      status)
        word=$(head -n 1 "$FAKE/drain")
        [ "$(grep -c . "$FAKE/drain")" -le 1 ] || { tail -n +2 "$FAKE/drain" >"$FAKE/drain.next"; mv "$FAKE/drain.next" "$FAKE/drain"; }
        python3 -c 'import json,sys
quiet = sys.argv[1] == "quiesced"
sessions = [{"sessionId": "root-a", "state": "parked" if quiet else "busy"}]
print(json.dumps({"result": {"ok": True, "value": {"quiesced": quiet, "sessions": sessions}}}))' "$word"
        ;;
      commit)
        python3 -c 'import json,sys
def rows(path):
    try:
        return [line.split() for line in open(path) if line.strip()]
    except FileNotFoundError:
        return []
parked = [{"sessionId": s, "parentSessionId": None if p == "-" else p, "preset": pr, "kind": k, "rootSessionId": None if r == "-" else r, "state": "left-to-parent" if k == "subagent" else "pending", "error": None} for s, p, pr, k, r in rows(sys.argv[1])]
busy = [{"sessionId": s, "preset": pr, "state": "busy", "kind": "root", "parentSessionId": None} for s, pr in rows(sys.argv[2])]
print(json.dumps({"result": {"ok": True, "value": {"parked": parked, "busy": busy}}}))' "$FAKE/drain-parked" "$FAKE/drain-busy"
        ;;
      outcome)
        python3 -c 'import json,sys
entries = [{"sessionId": s, "state": st} for s, st in (line.split() for line in open(sys.argv[1]) if line.strip())]
print(json.dumps({"result": {"ok": True, "value": {"settled": all(e["state"] not in ("pending", "resuming") for e in entries), "entries": entries}}}))' "$FAKE/drain-outcome"
        ;;
    esac
    ;;
  */hooks/events) printf '%s\n' "$data" >>"$FAKE/events"; printf 202 ;;
  *) echo "fake curl: unexpected $url" >&2; exit 2 ;;
esac
FAKECURL

# The kernel log is $FAKE/kernel.
# journalctl prints $FAKE/unit for a unit's journal (-u) and $FAKE/kernel otherwise.
printf '#!/bin/sh\ncase " $* " in *" -u "*) cat "$FAKE/unit" 2>/dev/null || true ;; *) cat "$FAKE/kernel" 2>/dev/null || true ;; esac\n' >"$WORK/bin/journalctl"
command -v flock >/dev/null || printf '#!/bin/sh\nexit 0\n' >"$WORK/bin/flock"
chmod +x "$WORK"/bin/*

# The origin repository: C0 a base, C1 docs, a skill and the courses collector (no build), C2 a plugin's source and another
# plugin's README and tests (hot, one plugin), C3 the
# container's entrypoint (image only), C4 the lockfile (restart); BRANCH a hot change that is not on main.
ORIGIN=$WORK/origin
commit() { git -C "$ORIGIN" add -A && git -C "$ORIGIN" -c user.name=check -c user.email=check@example.invalid commit -qm "$1" && git -C "$ORIGIN" rev-parse HEAD; }
put() { mkdir -p "$(dirname "$ORIGIN/$1")"; printf '%s\n' "$2" >"$ORIGIN/$1"; }
git init -q -b main "$ORIGIN"
git -C "$ORIGIN" config uploadpack.allowFilter true
put pnpm-lock.yaml lock-0
put packages/fork/wechat/package.json '{"name":"@deepseek-ai/dsh-wechat"}'
put packages/fork/wechat/src/index.ts wechat-0
put packages/fork/presence/package.json '{"name":"@deepseek-ai/dsh-presence"}'
put fork/deploy/setup-profile.sh 'echo setup'
put fork/deploy/github-identity.py 'print(0)'
put fork/deploy/container/entrypoint.sh entrypoint-0
put fork/profiles/event/package.json '{}'
put fork/bundles/event/package.json '{"name":"@deepseek-ai/dsh-event-bundle"}'
put fork/skills/demo/SKILL.md skill-0
put docs/notes.md docs-0
C0=$(commit base)
put fork/skills/demo/SKILL.md skill-1
put docs/notes.md docs-1
put fork/courses-collector/collect.py 'print(1)'
C1=$(commit no-build)
put packages/fork/wechat/src/index.ts wechat-1
put packages/fork/presence/README.md presence-docs-1
put packages/fork/presence/tests/presence.spec.ts presence-test-1
C2=$(commit hot)
put fork/deploy/container/entrypoint.sh entrypoint-1
C3=$(commit image)
put pnpm-lock.yaml lock-1
C4=$(commit restart)
git -C "$ORIGIN" checkout -q -b side "$C2"
put packages/fork/presence/src/index.ts presence-1
BRANCH=$(commit side)
git -C "$ORIGIN" checkout -q main

# image <tag> <revision> [<wechat file> <skill file>]: a service image in the registry; with the files, one that supports the
# live build and holds a build with them.
image() {
  local dir=$FAKE/registry/img-$1 app
  mkdir -p "$dir"
  printf 'org.opencontainers.image.revision=%s\n' "$2" >"$dir/labels"
  [ $# -gt 2 ] || return 0
  echo dsh.live-build=1 >>"$dir/labels"
  app=$dir/fs/opt/dsh/app
  mkdir -p "$app/node_modules/@deepseek-ai/dsh/lib" "$app/node_modules/@deepseek-ai/dsh-wechat/lib" \
    "$app/node_modules/@deepseek-ai/dsh-presence/lib" "$app/fork/deploy" "$app/fork/skills/demo" "$app/fork/bundles/event" \
    "$app/fork/profiles/event"
  echo bin >"$app/node_modules/@deepseek-ai/dsh/lib/bin.js"
  echo '{"name":"@deepseek-ai/dsh-wechat"}' >"$app/node_modules/@deepseek-ai/dsh-wechat/package.json"
  echo "$3" >"$app/node_modules/@deepseek-ai/dsh-wechat/lib/index.js"
  echo '{"name":"@deepseek-ai/dsh-presence"}' >"$app/node_modules/@deepseek-ai/dsh-presence/package.json"
  echo presence-0 >"$app/node_modules/@deepseek-ai/dsh-presence/lib/index.js"
  echo "$4" >"$app/fork/skills/demo/SKILL.md"
  echo 'echo setup' >"$app/fork/deploy/setup-profile.sh"
  echo '{"name":"@deepseek-ai/dsh-event-bundle"}' >"$app/fork/bundles/event/package.json"
  echo '{}' >"$app/fork/profiles/event/package.json"
}

# hot <commit> <wechat file> [COMMIT override] [label revision override] [tamper]: the commit's artifact in the registry, as
# the workflow packs it: a changed wechat and a presence whose source did not change but whose build differs from the image's,
# as client bundles built twice do.
hot() {
  local dir=$FAKE/registry/hot-$1 pack
  pack=$WORK/pack-$RANDOM
  mkdir -p "$dir/fs/hot" "$pack/wechat/package/lib" "$pack/presence/package/lib"
  printf 'org.opencontainers.image.revision=%s\norg.opencontainers.image.source=%s\n' "${4:-$1}" "$SOURCE" >"$dir/labels"
  echo '{"name":"@deepseek-ai/dsh-wechat"}' >"$pack/wechat/package/package.json"
  echo "$2" >"$pack/wechat/package/lib/index.js"
  echo '{"name":"@deepseek-ai/dsh-presence"}' >"$pack/presence/package/package.json"
  echo presence-rebuilt >"$pack/presence/package/lib/index.js"
  tar -czf "$dir/fs/hot/deepseek-ai-dsh-wechat-1.0.0.tgz" -C "$pack/wechat" package
  tar -czf "$dir/fs/hot/deepseek-ai-dsh-presence-1.0.0.tgz" -C "$pack/presence" package
  echo "${3:-$1}" >"$dir/fs/hot/COMMIT"
  (cd "$dir/fs/hot" && for f in *.tgz; do printf '%s  %s\n' "$(python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$f")" "$f"; done) >"$dir/fs/hot/SHA256SUMS"
  [ -z "${5:-}" ] || echo tampered >>"$dir/fs/hot/deepseek-ai-dsh-wechat-1.0.0.tgz"
  rm -rf "$pack"
}

ENV_ORIGINAL="# Limits of this host
DSH_MEM_LIMIT=6g
DSH_IMAGE_TAG=$OLD
SEARXNG_IMAGE_TAG=2026.12.4-e734a72f5"

# reset: the volume, /srv/dsh/.env (0640), a registry with OLD and NEW (main = NEW) that predate the live build, OLD
# running, an empty live directory that compose mounts, and every commit's image and the hot commits' artifacts.
reset() {
  rm -rf "${VOL:-$WORK/none}" "$WORK/srv" "$FAKE" "$LIVE"
  rm -f "$WORK/state/previous-image" "$WORK/state/previous-app"
  VOL=$WORK/vol
  mkdir -p "$VOL/.dsh/upgrade" "$WORK/srv" "$FAKE/registry" "$FAKE/local" "$LIVE"
  printf 'OTHER=1\nEVENT_INGEST_TOKEN_OPERATOR=%s\n' "$OPERATOR_TOKEN" >"$VOL/.dsh/.env"
  printf '%s\n' "$ENV_ORIGINAL" >"$WORK/srv/.env"
  chmod 0640 "$WORK/srv/.env"
  cp "$WORK/srv/.env" "$WORK/env.before"
  image "$OLD" "$OLD"
  image "$NEW" "$NEW"
  image main "$NEW"
  image "$C0" "$C0" wechat-0 skill-0
  image "$C1" "$C1" wechat-0 skill-1
  image "$C2" "$C2" wechat-1 skill-1
  image "$C3" "$C3" wechat-1 skill-1
  image "$C4" "$C4" wechat-1 skill-1
  hot "$C2" wechat-1
  cp -R "$FAKE/registry/img-$OLD" "$FAKE/local/img-$OLD"
  echo "img-$OLD" >"$FAKE/running"
  echo 1 >"$FAKE/gen"
  echo '2026-12-04T00:00:01.000000000Z' >"$FAKE/started"
  echo "$WORK/vol>/Users/dsh-runtime;$LIVE>/opt/dsh/live;" >"$FAKE/mounts"
  : >"$FAKE/calls"
  : >"$FAKE/events"
  : >"$FAKE/curl-config"
}

# live_at <commit>: the service runs <commit>'s image from a live build seeded from it, started after the seeding.
live_at() {
  reset
  cp -R "$FAKE/registry/img-$1" "$FAKE/local/img-$1"
  echo "img-$1" >"$FAKE/running"
  cp -R "$FAKE/local/img-$1/fs/opt/dsh/app" "$LIVE/app-$1-100"
  printf 'image=%s\napp=app-%s-100\nrevision=%s\npath=restart\nsince=%s\n' "$1" "$1" "$1" "$(($(date +%s) - 60))" >"$LIVE/state"
  date -u '+%Y-%m-%dT%H:%M:%S.000000000Z' >"$FAKE/started"
  sed "s/^DSH_IMAGE_TAG=.*/DSH_IMAGE_TAG=$1/" "$WORK/env.before" >"$WORK/srv/.env"
  cp "$WORK/srv/.env" "$WORK/env.before"
}

# upgrade [VAR=value ...] <arguments of upgrade.sh>
upgrade() {
  local vars=()
  while [ $# -gt 0 ] && [[ "$1" == *=* ]]; do vars+=("$1"); shift; done
  env PATH="$WORK/bin:$PATH" FAKE="$FAKE" WEB_TOKEN="$WEB_TOKEN" COMPOSE_DIR="$WORK/srv" VOLUME_DIR="$VOL" \
    STATE_DIRECTORY="$WORK/state" UPGRADE_ENV="$WORK/none.env" SERVICE_UID="$(id -u)" SERVICE_GID="$(id -g)" \
    LIVE_DIR="$LIVE" LIVE_PREFIX="$HERE/live-prefix.sh" REPO_URL="file://$ORIGIN" HOT_SOURCE="$SOURCE" \
    REQUEST_SETTLE_S=0 IMAGE_WAIT_S=2 IMAGE_POLL_S=1 PULL_TIMEOUT_S=10 DRAIN_S=30 DRAIN_POLL_S=0 HEALTH_WAIT_S=2 \
    HEALTH_POLL_S=1 SETTLE_S=0 HOT_WAIT_S=2 HOT_POLL_S=1 HOT_SETTLE_S=0 REQUEST_POLL_S=1 STUCK_WAIT_S=0 \
    ${vars[@]+"${vars[@]}"} "$WORK/libexec/upgrade.sh" "$@"
}

# serve <case>: runs `upgrade.sh serve`; leaves the exit code in RC and its output in OUT.
serve() {
  OUT=$WORK/$1.out
  RC=0
  upgrade "${@:2}" serve >"$OUT" 2>&1 || RC=$?
}

called() { grep -q -- "$1" "$FAKE/calls"; }
count() { grep -c -- "$1" "$FAKE/calls" || true; }
result() { sed -n "s/^$1=//p" "$VOL/.dsh/upgrade/result"; }
events() { grep -c '"operator.dsh-upgrade"' "$FAKE/events" || true; }
titles() { python3 -c 'import json,sys; [print(json.loads(line)["title"]) for line in open(sys.argv[1]) if line.strip()]' "$FAKE/events"; }
unchanged() { cmp -s "$WORK/env.before" "$WORK/srv/.env" || fail "$1: .env changed: $(cat "$WORK/srv/.env")"; }
no_secrets() {
  ! grep -qF -e "$WEB_TOKEN" -e "$OPERATOR_TOKEN" "$FAKE/calls" "$OUT" || fail "$1: a token reached an argument or the log"
}
write_request() { printf '%s' "$1" >"$VOL/.dsh/upgrade/request"; }
state() { sed -n "s/^$1=//p" "$LIVE/state"; }
app() { echo "$LIVE/$(state app)"; }
wechat() { cat "$(app)/node_modules/@deepseek-ai/dsh-wechat/lib/index.js"; }
tree_sum() { (cd "$LIVE" && find . -type f -exec cksum {} + | sort); }

# refused <case> [VAR=value ...]: the request is refused, reported once, and nothing else happens.
refused() {
  serve "$@"
  [ "$RC" = 0 ] || fail "$1: a refused request exits 0 (rc $RC)"
  [ ! -e "$VOL/.dsh/upgrade/request" ] && [ ! -L "$VOL/.dsh/upgrade/request" ] || fail "$1: the request must be taken"
  [ "$(events)" = 1 ] || fail "$1: a refused request must be reported once"
  ! called pull || fail "$1: a refused request must pull nothing"
  ! called 'systemctl restart' || fail "$1: a refused request must restart nothing"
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
! called 'systemctl restart' && ! called pull || fail "a linked request directory must change nothing"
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
! called 'systemctl restart' && ! called pull || fail "a request directory of another owner must change nothing"
unchanged other-owner

# The restart path, for images that predate the live build: unchanged.
reset
write_request "$OLD"
serve running
[ "$RC" = 0 ] || fail "the commit that runs must exit 0 (rc $RC)"
[ "$(result outcome)" = already-running ] && [ "$(result sha)" = "$OLD" ] || fail "the commit that runs must say so in the result file"
[ "$(events)" = 1 ] && titles | grep -q '已经是' || fail "the commit that runs must be reported"
! called pull && ! called 'systemctl restart' || fail "the commit that runs must change nothing"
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
[ "$(count 'systemctl restart')" = 1 ] || fail "a good request must restart once"
[ "$(grep -n 'session/list' "$FAKE/calls" | tail -n 1 | cut -d: -f1)" -lt "$(grep -n 'systemctl restart' "$FAKE/calls" | cut -d: -f1)" ] || fail "a good request must wait for turns before the restart"
[ "$(count 'session/list')" -ge 3 ] || fail "a good request must keep waiting while turns run"
[ "$(result outcome)" = deployed ] && [ "$(result sha)" = "$NEW" ] && [ "$(result request)" = "$NEW" ] || fail "a good request must say so in the result file"
[ "$(result path)" = restart ] || fail "a good request must name the restart path"
[ "$(events)" = 1 ] && titles | grep -q '已部署到' || fail "a good request must be reported"
grep -qF "$OPERATOR_TOKEN" "$FAKE/curl-config" || fail "the report must carry the operator token"
grep -qF "$WEB_TOKEN" "$FAKE/curl-config" || fail "the wait for turns must sign in with the web token"
[ ! -e "$LIVE/state" ] || fail "an image that predates the live build must leave no live state"
no_secrets good

# `main` without the fast paths is the :main image; with them, the newest commit of origin/main.
reset
write_request main
serve main LIVE_PATHS=0
[ "$RC" = 0 ] || fail "a request for main must exit 0 (rc $RC)"
[ "$(sed -n 's/^DSH_IMAGE_TAG=//p' "$WORK/srv/.env")" = "$NEW" ] || fail "main must resolve to the :main image's revision"
[ "$(result request)" = main ] && [ "$(result sha)" = "$NEW" ] && [ "$(result outcome)" = deployed ] || fail "main must report the commit it deployed"

reset
write_request main
serve main-git
[ "$(result sha)" = "$C4" ] || fail "main must resolve to origin/main when git answers (got $(result sha))"

reset
echo "$NEW" >"$FAKE/broken"
write_request "$NEW"
serve broken
[ "$RC" = 1 ] || fail "a rollback must exit 1 (rc $RC)"
unchanged broken
[ "$(cat "$FAKE/running")" = "img-$OLD" ] || fail "a rollback must run the old image again"
[ "$(count 'systemctl restart')" = 2 ] || fail "a rollback must restart twice"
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
! called 'systemctl restart' && ! called session/list || fail "an image that never appears must not restart or wait for turns"
[ "$(grep -c "docker pull -q .*:$LATER" "$FAKE/calls")" -ge 2 ] || fail "an image that never appears must be tried again"
[ "$(result outcome)" = image-timeout ] && [ "$(events)" = 1 ] || fail "an image that never appears must be reported"

# A request means "at least this commit": without its image, the newest commit of origin/main that descends from it and has
# both an image and a hot artifact; C4 has no artifact, and BRANCH, off main, has both but never counts.
reset
rm -rf "${FAKE:?}/registry/img-$C2"
hot "$C3" wechat-1
image "$BRANCH" "$BRANCH" wechat-1 skill-1
hot "$BRANCH" wechat-1
write_request "$C2"
serve descendant
[ "$RC" = 0 ] && [ "$(result outcome)" = deployed ] && [ "$(result path)" = restart ] || fail "a commit without an image must deploy a descendant (rc $RC, $(result outcome))"
[ "$(result request)" = "$C2" ] && [ "$(result sha)" = "$C3" ] && [ "$(sed -n 's/^DSH_IMAGE_TAG=//p' "$WORK/srv/.env")" = "$C3" ] \
  || fail "the descendant deployed must be the newest on main with both artifacts (got $(result sha))"
result message | grep -q "请求的 ${C2:0:12} 没有镜像.*${C3:0:12}" && titles | grep -q "${C2:0:12} 没有镜像" || fail "the result and the event must say which commit was deployed instead, and why"
! called "docker pull -q .*:$BRANCH" && ! called "docker pull -q .*:$C4" || fail "a commit off main, or one without its artifact, must not be deployed"

# Never an ancestor: C3 without an image, C4 without an artifact, and C2 (both, but older) waits until the bound.
reset
rm -rf "${FAKE:?}/registry/img-$C3"
write_request "$C3"
serve no-ancestor
[ "$RC" = 1 ] && [ "$(result outcome)" = image-timeout ] || fail "an ancestor must never stand in for the request (rc $RC, $(result outcome) $(result sha))"
! called "docker pull -q .*:$C2" && ! called "manifest inspect .*:$C2" || fail "an ancestor must not even be looked at"
unchanged no-ancestor

# A descendant whose artifact appears during the wait is deployed once it does.
reset
rm -rf "${FAKE:?}/registry/img-$C2" "${FAKE:?}/registry/img-$C3"
( sleep 2; hot "$C4" wechat-1 ) &
write_request "$C2"
serve descendant-later IMAGE_WAIT_S=10
wait
[ "$(result outcome)" = deployed ] && [ "$(result sha)" = "$C4" ] || fail "a descendant that gets its artifacts during the wait must be deployed (got $(result outcome) $(result sha))"

# The commit that runs already contains the request: nothing to do.
live_at "$C3"
rm -rf "${FAKE:?}/registry/img-$C1"
write_request "$C1"
serve contained
[ "$RC" = 0 ] && [ "$(result outcome)" = already-running ] && result message | grep -q '已经包含' || fail "a request the running commit contains must be already-running (rc $RC, $(result outcome))"
! called 'systemctl restart' || fail "a request the running commit contains must not restart"

# After a settled restart deployment: images of the two repositories but the new one and the previous one (the rollback
# target) go, with the dangling ones pulled from them; an image a container uses, and anything of another repository, stay.
reset
cp -R "$FAKE/registry/img-$C0" "$FAKE/local/img-$C0"
cp -R "$FAKE/registry/img-$C1" "$FAKE/local/img-$C1"
cp -R "$FAKE/registry/hot-$C2" "$FAKE/local/hot-$C2"
mkdir -p "$FAKE/local/dangling-1" "$FAKE/local/dangling-2"
echo 'repodigests=ghcr.io/stevenli-phoenix/dsh@sha256:aa' >"$FAKE/local/dangling-1/labels"
echo 'repodigests=docker.io/searxng/searxng@sha256:bb' >"$FAKE/local/dangling-2/labels"
echo "img-$C1" >"$FAKE/in-use"
ln -s "img-$NEW" "$FAKE/local/img-main"
write_request "$NEW"
serve cleanup
[ "$(result outcome)" = deployed ] || fail "the deployment must succeed before the cleanup ($(result outcome))"
[ -d "$FAKE/local/img-$NEW" ] && [ -d "$FAKE/local/img-$OLD" ] && [ -L "$FAKE/local/img-main" ] || fail "the cleanup must keep the running image, its other tags, and the previous one"
[ ! -d "$FAKE/local/img-$C0" ] && [ ! -d "$FAKE/local/hot-$C2" ] && [ ! -d "$FAKE/local/dangling-1" ] || fail "the cleanup must remove the other images of the two repositories and their dangling ones"
[ -d "$FAKE/local/img-$C1" ] && [ -d "$FAKE/local/dangling-2" ] || fail "the cleanup must leave an image in use, and another repository's, alone"
[[ "$(result cleaned)" == 'images:3 live:0 '* ]] && titles | grep -q '清理了 3 个旧镜像' || fail "the cleanup must report what it removed (got '$(result cleaned)')"
[ "$(cat "$WORK/state/previous-image")" = "$OLD" ] || fail "the restart must record its rollback target for later cleanups"
[ "$(grep -n 'systemctl restart' "$FAKE/calls" | cut -d: -f1)" -lt "$(grep -n "docker image rm .*:$C0" "$FAKE/calls" | cut -d: -f1)" ] \
  || fail "the cleanup must come after the deployment settled"

# An unexpected failure still reports: here .env cannot be replaced.
reset
write_request "$NEW"
chmod 0555 "$WORK/srv"
serve unwritable
chmod 0755 "$WORK/srv"
[ "$RC" != 0 ] || fail "an unexpected failure must exit non-zero"
unchanged unwritable
! called 'systemctl restart' || fail "an unexpected failure before the tag changed must not restart"
[ "$(result outcome)" = failed ] && [ "$(events)" = 1 ] || fail "an unexpected failure must be reported"

# --- Turns a restart cuts ---

# cut_sessions: a root, its job worker, a subagent whose parent is not running, and a Session whose id is not plain.
cut_sessions() { printf 'root-a - unattended\nchild-b root-a job-worker\nchild-c idle-parent subagent\nwe!rd - unattended\n' >"$FAKE/sessions"; }
line_of() { grep -n -- "$1" "$FAKE/calls" | head -n 1 | cut -d: -f1; }

# The turns still running when the wait for turns ends are prompted to continue after the healthy restart: the root through
# session/prompt and the child whose parent was idle through subagents/prompt (session/prompt refuses subagents), not the
# child of a cut root, never a Session whose id cannot be read back.
reset
cut_sessions
write_request "$NEW"
serve resume DRAIN_S=0
[ "$RC" = 0 ] && [ "$(result outcome)" = deployed ] || fail "a restart that cuts turns must still deploy (rc $RC)"
[ "$(result cut)" = 'root-a,child-b,child-c,-' ] || fail "the result must list every cut Session (got '$(result cut)')"
[ "$(result resumed)" = 'root-a,child-c' ] && [ "$(result left-to-parent)" = child-b ] && [ "$(result not-resumed)" = '-:unreadable-id' ] \
  || fail "the root and the orphan child must be resumed, the cut root's child left to it: $(grep -E '^(resumed|left|not)' "$VOL/.dsh/upgrade/result" | tr '\n' ' ')"
[ "$(count '^prompt ')" = 1 ] && [ "$(count '^subprompt ')" = 1 ] && ! called 'prompt child-b' && ! called '^prompt child-c' \
  || fail "each resumable Session must be prompted exactly once, a subagent through the subagent route"
grep -q '^subprompt child-c untrusted:dsh-upgrade:[0-9a-f-]* queue .*部署重启打断' "$FAKE/calls" || fail "a subagent's resumption must be a queued subagent delivery"
[ "$(line_of '^activate idle-parent steer')" -lt "$(line_of '^subprompt child-c')" ] && ! called '^activate root-a' \
  || fail "a subagent's idle tree root must be loaded, by a refused empty steer, before the delivery; a root Session needs none"
[ "$(line_of '^prompt root-a')" -gt "$(line_of 'systemctl restart')" ] || fail "the Sessions must be prompted after the restart"
grep -q '^prompt root-a untrusted:dsh-upgrade:[0-9a-f-]* queue .*部署重启打断' "$FAKE/calls" || fail "a resumption must be a queued prompt that turn-taint reads as untrusted, saying why"
titles | grep -q '重启打断了 4 个回合.*已让 2 个会话' || fail "the report must say how many turns were cut and resumed: $(titles)"
python3 -c 'import json,sys; t=[json.loads(l)["text"] for l in open(sys.argv[1]) if l.strip()][-1]; sys.exit(0 if "resumed=root-a,child-c" in t else 1)' "$FAKE/events" \
  || fail "the event must carry which Sessions were cut and resumed"
no_secrets resume

reset
cut_sessions
echo root-a >"$FAKE/prompt-fails"
write_request "$NEW"
serve resume-refused DRAIN_S=0
[ "$(result outcome)" = deployed ] && [ "$(result not-resumed)" = 'root-a:session/agent-busy,-:unreadable-id' ] && [ "$(result resumed)" = child-c ] \
  || fail "a refused prompt must be reported with its reason, and the others still resumed"

# A process that cannot take the prompt yet is asked again, within the bound.
reset
cut_sessions
echo child-c >"$FAKE/prompt-later"
write_request "$NEW"
serve resume-later DRAIN_S=0 RESUME_RETRY_S=0
[ "$(result resumed)" = 'root-a,child-c' ] && [ "$(count '^subprompt child-c')" = 2 ] || fail "a prompt answered gateway/internal must be tried again"

# After a rollback the cut Sessions continue on the old revision, once; when nothing comes back, none is prompted.
reset
cut_sessions
echo "$NEW" >"$FAKE/broken"
write_request "$NEW"
serve resume-rollback DRAIN_S=0
[ "$(result outcome)" = rolled-back ] && [ "$(result resumed)" = 'root-a,child-c' ] || fail "a rollback must resume the cut Sessions on the old revision"
[ $(($(count '^prompt ') + $(count '^subprompt '))) = 2 ] && [ "$(line_of '^prompt root-a')" -gt "$(grep -n 'systemctl restart' "$FAKE/calls" | tail -n 1 | cut -d: -f1)" ] \
  || fail "the Sessions must be prompted once, after the rollback's restart"

reset
cut_sessions
printf '%s\n%s\n' "$NEW" "$OLD" >"$FAKE/broken"
write_request "$NEW"
serve resume-down DRAIN_S=0
[ "$(result outcome)" = rollback-failed ] && [ "$(result not-resumed)" = all:service-unhealthy ] && ! called '^prompt ' && ! called '^subprompt ' \
  || fail "a service that does not come back must prompt nothing and say so"
# Without the restart-drain plugin the wait for turns is the one above: it asked, got a 404, and never committed.
called '^drain begin dsh-upgrade-' && ! called '^drain status' && ! called '^drain commit' || fail "a process without the plugin must fall back to the wait for turns"

# --- Turns stopped at a step boundary (the restart-drain plugin) ---

# drain_setup <status lines>: the process has the plugin; root-a parks and its subagent child-b is left to it.
drain_setup() {
  printf '%s\n' "$@" >"$FAKE/drain"
  printf 'root-a - job-lead root -\nchild-b root-a job-worker subagent root-a\n' >"$FAKE/drain-parked"
  : >"$FAKE/drain-busy"
  printf 'root-a resumed\nchild-b left-to-parent\n' >"$FAKE/drain-outcome"
}

# Quiesced: begin, wait while a turn is busy, commit once all hold, restart, and let the plugin continue them; no text prompt.
reset
drain_setup busy quiesced
write_request "$NEW"
serve drain-quiesced
[ "$RC" = 0 ] && [ "$(result outcome)" = deployed ] || fail "a drained restart must deploy (rc $RC)"
[ "$(count '^drain status')" = 2 ] && [ "$(count '^drain commit')" = 1 ] || fail "the drain must poll until quiesced, then commit once"
run_id=$(sed -n 's/^drain begin //p' "$FAKE/calls")
[ "$(sed -n 's/^drain commit //p' "$FAKE/calls")" = "$run_id" ] && [ "$(sed -n 's/^drain outcome //p' "$FAKE/calls" | sort -u)" = "$run_id" ] \
  || fail "every drain call must name the run that began it"
[ "$(line_of '^drain commit')" -lt "$(line_of 'systemctl restart')" ] && [ "$(line_of 'systemctl restart')" -lt "$(line_of '^drain outcome')" ] \
  || fail "the commit must come before the restart and the outcome after it"
! called '^prompt ' && ! called '^subprompt ' && ! called '^drain release' || fail "drained Sessions must not be prompted with text nor released after the restart"
[ "$(result drained)" = root-a ] || fail "the result must name the Sessions the plugin continued (got '$(result drained)')"
titles | grep -q '停在步骤边界的回合已原样续上 1 个，1 个子会话交给上级决定' \
  || fail "the report must say how many turns were parked and continued exactly: $(titles)"
[ "$(cat "$WORK/state/parked")" = "$(cat "$FAKE/drain-parked")" ] || fail "the drain must keep its recorded Sessions in the state directory"
no_secrets drain-quiesced

# A subagent the plugin suspended counts as continued exactly when the plugin continued it; one the plugin failed is prompted
# through the subagent route after its tree root is loaded, since its parent was never told it stopped.
reset
drain_setup quiesced
printf 'root-a resumed\nchild-b resumed\n' >"$FAKE/drain-outcome"
write_request "$NEW"
serve drain-subagent-resumed
[ "$(result outcome)" = deployed ] && ! called '^prompt ' && ! called '^subprompt ' && [ "$(result drained)" = root-a,child-b ] \
  || fail "a subagent the plugin continued must count as continued and get no text prompt (drained '$(result drained)')"
titles | grep -q '停在步骤边界的回合已原样续上 2 个。' || fail "the report must count the continued subagent: $(titles)"
reset
drain_setup quiesced
printf 'root-a resumed\nchild-b failed\n' >"$FAKE/drain-outcome"
printf 'child-b root-a job-worker\n' >"$FAKE/sessions"
write_request "$NEW"
serve drain-subagent-failed
[ "$(count '^subprompt child-b untrusted:dsh-upgrade:')" = 1 ] && ! called '^prompt ' \
  || fail "a subagent the plugin could not continue must be prompted once through the subagent route: $(grep -E '^(prompt|subprompt|activate)' "$FAKE/calls" | tr '\n' ';')"
titles | grep -q '停在步骤边界的回合已原样续上 1 个，1 个没续上、改用文字提示' || fail "the report must say the subagent was not continued: $(titles)"

# Busy at the deadline: what still runs is cut and prompted with text; a recorded Session the plugin failed is prompted too.
reset
drain_setup busy
printf 'worker-x unattended\n' >"$FAKE/drain-busy"
printf 'worker-x - unattended\n' >"$FAKE/sessions"
printf 'root-a failed\nchild-b left-to-parent\n' >"$FAKE/drain-outcome"
write_request "$NEW"
serve drain-busy DRAIN_S=0
[ "$(result outcome)" = deployed ] && [ "$(count '^drain commit')" = 1 ] || fail "a drain still busy at the deadline must commit and deploy"
[ "$(count '^prompt worker-x untrusted:dsh-upgrade:')" = 1 ] && [ "$(count '^prompt root-a untrusted:dsh-upgrade:')" = 1 ] \
  && ! called '^prompt child-b' && ! called '^subprompt ' \
  || fail "the busy Session and the root the plugin could not continue must be prompted once each, the subagent left to its parent"
[ "$(result cut)" = 'worker-x,root-a' ] || fail "the result must list what was prompted with text (got '$(result cut)')"
titles | grep -q '停在步骤边界的回合已原样续上 0 个，1 个子会话交给上级决定，1 个没续上、改用文字提示' \
  && grep -q '1 turn(s) still busy after 0s; committing anyway' "$OUT" \
  || fail "the report must say what the restart cut and what the plugin could not continue: $(titles)"

# A rollback onto a process without the plugin: every recorded root is prompted with text, once.
reset
drain_setup quiesced
touch "$FAKE/drain-gone"
printf '%s\n' "$NEW" >"$FAKE/broken"
write_request "$NEW"
serve drain-rollback RESUME_WAIT_S=0
[ "$(result outcome)" = rolled-back ] && [ "$(count '^prompt root-a untrusted:dsh-upgrade:')" = 1 ] && ! called '^subprompt child-b' \
  || fail "after a rollback onto a process without the plugin, the recorded root must be prompted once: $(grep -E '^(prompt|subprompt|drain)' "$FAKE/calls" | tr '\n' ';')"

# A process whose plugin has not mounted when the outcome is first asked: the deploy keeps asking within RESUME_WAIT_S and
# leaves the recorded Sessions to the plugin, prompting none with text.
reset
drain_setup quiesced
touch "$FAKE/drain-mounting"
write_request "$NEW"
serve drain-mounting RESUME_POLL_S=0
[ "$(result outcome)" = deployed ] && [ "$(count '^drain outcome')" = 2 ] && ! called '^prompt ' && ! called '^subprompt ' \
  || fail "an outcome refused while the plugin mounts must be asked again, not read as a process without the plugin: $(grep -E '^(prompt|subprompt|drain)' "$FAKE/calls" | tr '\n' ';')"
titles | grep -q '停在步骤边界的回合已原样续上 1 个，1 个子会话交给上级决定' && [ "$(result drained)" = root-a ] \
  || fail "the report must say the plugin continued the recorded root: $(titles)"

# A rollback after the new process continued a recorded root: the rollback's restart cuts that continuation, so the root is
# prompted with text once after the rollback and is not reported as continued exactly; its subagent stays with it.
reset
drain_setup quiesced
printf 'root-a - job-lead\n' >"$FAKE/sessions-next"
printf '%s\n' "$NEW" >"$FAKE/broken"
write_request "$NEW"
serve drain-recut RESUME_WAIT_S=0
[ "$(result outcome)" = rolled-back ] && [ "$(count '^prompt root-a untrusted:dsh-upgrade:')" = 1 ] && ! called '^subprompt child-b' \
  && [ "$(line_of '^prompt root-a')" -gt "$(grep -n 'systemctl restart' "$FAKE/calls" | tail -n 1 | cut -d: -f1)" ] \
  || fail "a root the rollback cut after the plugin continued it must be prompted once after the rollback: $(grep -E '^(prompt|subprompt|drain|systemctl restart)' "$FAKE/calls" | tr '\n' ';')"
[ "$(result drained)" = '' ] && [ "$(result cut)" = root-a ] || fail "the result must list the cut continuation, not name it continued (drained '$(result drained)', cut '$(result cut)')"
titles | grep -q '停在步骤边界的回合已原样续上 0 个，1 个子会话交给上级决定，1 个续上后又被重启打断、改用文字提示' \
  || fail "the report must say the continuation was cut: $(titles)"

# An abort before the restart releases the drain, so held turns go on and recorded ones continue in the running process.
reset
drain_setup quiesced
write_request "$NEW"
chmod 0555 "$WORK/srv"
serve drain-abort
chmod 0755 "$WORK/srv"
[ "$RC" != 0 ] && [ "$(result outcome)" = failed ] && ! called 'systemctl restart' || fail "an abort before the restart must not restart"
[ "$(count '^drain release')" = 1 ] && [ "$(line_of '^drain commit')" -lt "$(line_of '^drain release')" ] || fail "an abort before the restart must release the drain"

# --- Restarts outside a deployment (upgrade.sh watch) ---

# watch_run <case> [VAR=value ...]: runs `upgrade.sh watch`; leaves the exit code in RC and its output in OUT.
watch_run() {
  OUT=$WORK/$1.out
  RC=0
  upgrade "${@:2}" watch >"$OUT" 2>&1 || RC=$?
}
watch_reset() { reset; rm -f "$WORK/state/turns" "$WORK/state/turns.container" "$WORK/state/planned" "$VOL/.dsh/upgrade/restart-result"; }
restart_result() { sed -n "s/^$1=//p" "$VOL/.dsh/upgrade/restart-result"; }

# While the service runs, each watch lists its running turns and prompts nothing.
watch_reset
cut_sessions
watch_run watch-list
[ "$RC" = 0 ] && [ "$(cut -d' ' -f1 "$WORK/state/turns" | paste -sd, -)" = 'root-a,child-b,child-c,-' ] \
  && [ "$(cut -d' ' -f1-2 "$WORK/state/turns.container")" = "c-dsh-1 $(cat "$FAKE/started")" ] \
  || fail "a watch must list the running turns and the container they run in (rc $RC): $(cat "$WORK/state/turns" 2>/dev/null)"
! called 'prompt ' && [ "$(events)" = 0 ] || fail "a watch of a running service must prompt and report nothing"

# A list the process cannot give keeps the last one.
touch "$FAKE/list-fails"
printf 'root-a - unattended\n' >"$FAKE/sessions"
watch_run watch-list-fails
[ "$RC" = 0 ] && [ "$(grep -c . "$WORK/state/turns")" = 4 ] || fail "a watch that cannot list the turns must keep the last list"
rm "$FAKE/list-fails"
cut_sessions

# The same container started again without an upgrade (the kernel killed its main process): the listed turns are resumed by
# the upgrade's rules, the outcome is recorded and reported with the cause, and the next watch lists the new process.
echo '2026-12-04T09:00:00.000000000Z' >"$FAKE/started"
printf 'oom-kill:constraint=CONSTRAINT_MEMCG,oom_memcg=/system.slice/docker-c-dsh-1.scope,task_memcg=/system.slice/docker-c-dsh-1.scope,task=MainThread,pid=7,uid=10001\n' >"$FAKE/kernel"
watch_run watch-crash
[ "$RC" = 0 ] || fail "a watch after a crash must succeed (rc $RC)"
[ "$(restart_result resumed)" = 'root-a,child-c' ] && [ "$(restart_result left-to-parent)" = child-b ] \
  && [ "$(restart_result not-resumed)" = '-:unreadable-id' ] && restart_result cause | grep -q '内存不足' \
  || fail "a crash must resume the root and the orphan child, leave the cut root's child to it, and name the cause: $(cat "$VOL/.dsh/upgrade/restart-result" 2>/dev/null)"
[ "$(count '^prompt ')" = 1 ] && [ "$(count '^subprompt ')" = 1 ] && grep -q '^prompt root-a untrusted:dsh-upgrade:[0-9a-f-]* queue .*意外重启' "$FAKE/calls" \
  && grep -q '^subprompt child-c untrusted:dsh-upgrade:[0-9a-f-]* queue .*意外重启' "$FAKE/calls" \
  || fail "a crash's resumption must prompt each Session once, untrusted, in queue mode, naming an unplanned restart"
titles | grep -q 'DSH 意外重启（内核因内存不足杀掉了 DSH 主进程）.*已让 2 个会话' || fail "the main agent must hear the crash and its resumption: $(titles)"
[ ! -e "$WORK/state/turns" ] || fail "the stopped container's list must be dropped once handled"
: >"$FAKE/calls"
watch_run watch-after-crash
[ "$(cut -d' ' -f2 "$WORK/state/turns.container")" = '2026-12-04T09:00:00.000000000Z' ] && ! called 'prompt ' \
  || fail "the next watch must list the new process's turns and prompt nothing"
rm -f "$FAKE/kernel"

# The same container started again after V8 stopped the main process at its heap limit: the service's own log names it.
cut_sessions
watch_run watch-before-heap
echo '2026-12-04T10:00:00.000000000Z' >"$FAKE/started"
printf 'dsh-1  | FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n' >"$FAKE/unit"
: >"$FAKE/events"
watch_run watch-heap
[ "$RC" = 0 ] && restart_result cause | grep -q 'V8 堆用到了上限' && titles | grep -q 'DSH 意外重启（DSH 主进程的 V8 堆用到了上限' \
  || fail "a heap-limit stop must be named as such: $(cat "$VOL/.dsh/upgrade/restart-result" 2>/dev/null) $(titles)"
rm -f "$FAKE/unit"
: >"$FAKE/calls"
watch_run watch-after-heap

# A restart of another kind (a new container, a docker or host restart) resumes the same way and says it was no deployment.
echo 2 >"$FAKE/gen"
: >"$FAKE/calls"
: >"$FAKE/events"
watch_run watch-recreated
[ "$(restart_result resumed)" = 'root-a,child-c' ] && restart_result cause | grep -q '不是部署' \
  || fail "a recreated container must resume the listed turns too: $(cat "$VOL/.dsh/upgrade/restart-result" 2>/dev/null)"

# An upgrade's restart is the upgrade's to resume: the watch prompts nothing for it.
watch_reset
cut_sessions
watch_run watch-before-upgrade
write_request "$NEW"
serve watch-upgrade DRAIN_S=0
[ "$(result outcome)" = deployed ] && [ "$(count '^prompt ')" = 1 ] || fail "the upgrade must resume what it cut"
: >"$FAKE/calls"
: >"$FAKE/events"
watch_run watch-after-upgrade
[ "$RC" = 0 ] && ! called 'prompt ' && [ "$(events)" = 0 ] && grep -q 'restarted by an upgrade' "$OUT" \
  || fail "a watch after an upgrade's restart must leave the resumption to the upgrade"
no_secrets watch

# A service that does not come back after a crash prompts nothing and says so.
watch_reset
cut_sessions
watch_run watch-before-down
echo "$OLD" >"$FAKE/broken"
echo '2026-12-04T10:00:00.000000000Z' >"$FAKE/started"
watch_run watch-down
[ "$(restart_result not-resumed)" = all:service-unhealthy ] && ! called 'prompt ' || fail "a crash the service does not recover from must prompt nothing and say so"

# --- The live build ---

# A service that runs an image supporting the live build, but not from it (a fresh host, a lost live directory, the first
# request after the install): a request for the commit that runs switches it with one restart, seeding the live build.
reset
cp -R "$FAKE/registry/img-$C0" "$FAKE/local/img-$C0"
echo "img-$C0" >"$FAKE/running"
sed "s/^DSH_IMAGE_TAG=.*/DSH_IMAGE_TAG=$C0/" "$WORK/env.before" >"$WORK/srv/.env"
cp "$WORK/srv/.env" "$WORK/env.before"
write_request "$C0"
serve switch
[ "$RC" = 0 ] && [ "$(result outcome)" = deployed ] && [ "$(result path)" = restart ] || fail "a service off the live build must switch to it (rc $RC, $(result outcome))"
[ "$(count 'systemctl restart')" = 1 ] || fail "the switch must restart once"
unchanged switch
[ "$(state image)" = "$C0" ] && [ "$(state revision)" = "$C0" ] && [ -f "$(app)/node_modules/@deepseek-ai/dsh/lib/bin.js" ] || fail "the switch must seed the live build from the image"
[ "$(cat "$FAKE/prefix")" = "$(app)" ] || fail "after the switch the service must start from the live build, not $(cat "$FAKE/prefix")"
write_request "$C0"
serve switch-again
[ "$(result outcome)" = already-running ] || fail "once on the live build, the same commit must be already-running"

# Without the mount the service cannot use the live build: the commit that runs is already-running, not a restart loop.
reset
cp -R "$FAKE/registry/img-$C0" "$FAKE/local/img-$C0"
echo "img-$C0" >"$FAKE/running"
echo "$WORK/vol>/Users/dsh-runtime;" >"$FAKE/mounts"
write_request "$C0"
serve no-mount
[ "$(result outcome)" = already-running ] && ! called 'systemctl restart' || fail "a container without the live mount must not be restarted to switch"

# no-build: docs, a skill and the courses collector. Of three older live builds and a partial seeding, the cleanup keeps the
# newest as the previous one.
live_at "$C0"
for epoch in 50 70; do cp -R "$LIVE/app-$C0-100" "$LIVE/app-$C1-$epoch"; done
mkdir -p "$LIVE/.seed-9"
write_request "$C1"
serve no-build
[ -d "$LIVE/app-$C1-70" ] && [ ! -e "$LIVE/app-$C1-50" ] && [ ! -e "$LIVE/.seed-9" ] && [ -d "$(app)" ] \
  || fail "a fast path must keep the running live build and the newest other one, and remove the rest"
[[ "$(result cleaned)" == 'images:0 live:2 '* ]] || fail "the cleanup must count the live builds it removed (got '$(result cleaned)')"
[ "$RC" = 0 ] && [ "$(result outcome)" = deployed ] && [ "$(result path)" = no-build ] || fail "a docs and skill change must take the no-build path (rc $RC, $(result path))"
[ "$(cat "$(app)/fork/skills/demo/SKILL.md")" = skill-1 ] || fail "the no-build path must put the commit's skill into the live build"
[ -f "$(app)/fork/courses-collector/collect.py" ] || fail "the no-build path must put the commit's courses collector into the live build"
[ "$(state revision)" = "$C1" ] && [ "$(state image)" = "$C0" ] || fail "the no-build path must record the commit, on the same image"
! called 'systemctl restart' && ! called reconcile && ! called 'docker pull' || fail "the no-build path must not pull, restart or reconcile"
! called '^prompt ' || fail "the no-build path cuts no turn, so it must prompt no Session"
grep -q "docker exec --user $(id -u):$(id -g) c-dsh-1 /opt/dsh/live/app-$C0-100/fork/deploy/setup-profile.sh" "$FAKE/calls" \
  || fail "the no-build path must run the profile setup on the live build in the container"
unchanged no-build
titles | grep -q '免构建' || fail "the no-build path must be reported as such"
write_request "$C1"
serve no-build-again
[ "$(result outcome)" = already-running ] || fail "the commit a no-build deployment left must be already-running"

# hot: one changed plugin, one reconcile, no restart; a restart afterwards starts from the new files.
live_at "$C1"
write_request "$C2"
serve hot
[ "$RC" = 0 ] && [ "$(result outcome)" = deployed ] && [ "$(result path)" = hot ] || fail "a plugin change must take the hot path (rc $RC, $(result outcome) $(result path))"
[ "$(wechat)" = wechat-1 ] || fail "the hot path must replace the changed plugin's files"
[ "$(cat "$(app)/node_modules/@deepseek-ai/dsh-presence/lib/index.js")" = presence-0 ] || fail "the hot path must leave a plugin whose source did not change alone, however its build differs"
[ "$(count 'reconcile applied wechat-1')" = 1 ] || fail "the hot path must reconcile once, after the files changed"
! called 'systemctl restart' && ! called session/list || fail "the hot path must not restart or wait for turns"
! called '^prompt ' || fail "the hot path cuts no turn, so it must prompt no Session"
[ "$(state revision)" = "$C2" ] || fail "the hot path must record the commit"
titles | grep -q '热更新到.*wechat' || fail "the hot path must name the plugin it replaced"
unchanged hot
no_secrets hot
env FAKE="$FAKE" COMPOSE_DIR="$WORK/srv" LIVE_DIR="$LIVE" LIVE_PREFIX="$HERE/live-prefix.sh" "$WORK/bin/systemctl" restart
[ "$(cat "$FAKE/prefix")" = "$(app)" ] && [ "$(cat "$(cat "$FAKE/prefix")/node_modules/@deepseek-ai/dsh-wechat/lib/index.js")" = wechat-1 ] \
  || fail "a container restart after the hot path must start from the new plugin files"

# A plugin that does not load: its previous files come back and are reloaded; nothing restarts.
live_at "$C1"
printf 'failed\napplied\n' >"$FAKE/reconcile"
write_request "$C2"
serve hot-fails
[ "$RC" = 1 ] && [ "$(result outcome)" = rolled-back ] && [ "$(result path)" = hot ] || fail "a plugin that does not load must be rolled back (rc $RC, $(result outcome))"
[ "$(wechat)" = wechat-0 ] || fail "a plugin that does not load must get its previous files back"
called 'reconcile failed wechat-1' && called 'reconcile applied wechat-0' || fail "the previous files must be reloaded after the failure"
! called 'systemctl restart' || fail "a reload of the previous files must not restart"
[ "$(state revision)" = "$C1" ] || fail "the live build must record the previous commit again"
titles | grep -q 'Cannot find module' || fail "the report must carry the load error"

# A plugin a live agent holds: the reconcile asks for a restart, which runs on the new files after the wait for turns.
live_at "$C1"
echo restart >"$FAKE/reconcile"
echo 1 >"$FAKE/turns"
write_request "$C2"
serve hot-restart
[ "$RC" = 0 ] && [ "$(result outcome)" = deployed ] && [ "$(result path)" = hot ] || fail "a held plugin must be deployed by a restart on the new files (rc $RC, $(result outcome))"
[ "$(count 'systemctl restart')" = 1 ] && called session/list || fail "a held plugin must restart once, after the wait for turns"
[ "$(cat "$FAKE/prefix")" = "$(app)" ] && [ "$(wechat)" = wechat-1 ] || fail "the restart must start from the new files"
unchanged hot-restart

# An artifact that fails verification changes nothing: a wrong COMMIT, a tampered tarball, a wrong revision label.
for variant in commit tamper label; do
  live_at "$C1"
  case "$variant" in
    commit) hot "$C2" wechat-1 "$C3" ;;
    tamper) hot "$C2" wechat-1 "" "" tamper ;;
    label) hot "$C2" wechat-1 "" "$C3" ;;
  esac
  BEFORE=$(tree_sum)
  write_request "$C2"
  serve "unverified-$variant"
  [ "$RC" = 1 ] && [ "$(result outcome)" = failed ] && [ "$(result path)" = hot ] || fail "an unverifiable artifact ($variant) must fail (rc $RC, $(result outcome))"
  [ "$(tree_sum)" = "$BEFORE" ] || fail "an unverifiable artifact ($variant) must change nothing in the live build"
  ! called reconcile && ! called 'systemctl restart' && ! called exec || fail "an unverifiable artifact ($variant) must not reload, restart or set up"
  titles | grep -q '没通过校验' || fail "an unverifiable artifact ($variant) must be reported as such"
  unchanged "unverified-$variant"
done

# No artifact: the restart path, with a live build seeded from the commit's image; the old live build goes.
live_at "$C1"
rm -rf "${FAKE:?}/registry/hot-$C2"
write_request "$C2"
serve no-artifact
[ "$RC" = 0 ] && [ "$(result outcome)" = deployed ] && [ "$(result path)" = restart ] || fail "a missing artifact must fall back to the restart path (rc $RC, $(result outcome))"
[ "$(state image)" = "$C2" ] && [ "$(sed -n 's/^DSH_IMAGE_TAG=//p' "$WORK/srv/.env")" = "$C2" ] || fail "the restart path must move the tag and the live build to the image"
[ -e "$LIVE/app-$C1-100" ] && [ "$(cat "$FAKE/prefix")" = "$(app)" ] || fail "the restart path must start from the new live build and keep the previous one"

# A path only the image carries takes the restart path, as does a lockfile change.
live_at "$C2"
write_request "$C3"
serve image-path
[ "$(result outcome)" = deployed ] && [ "$(result path)" = restart ] && grep -q 'fork/deploy/container/entrypoint.sh' "$OUT" || fail "an entrypoint change must take the restart path"
! called setBundleEnabled || fail "an entrypoint change must not reconcile"

# A commit that is not on main never takes a fast path.
live_at "$C1"
write_request "$BRANCH"
serve off-main
[ "$(result outcome)" = image-timeout ] && grep -q '不在 main 上' "$OUT" || fail "a commit off main must take the restart path"
[ "$(state revision)" = "$C1" ] && ! called exec || fail "a commit off main must not touch the live build"

# A restart that rolls back puts the live build back too, with the files a hot deployment left.
live_at "$C1"
write_request "$C2"
serve hot-before-rollback
echo "$C4" >"$FAKE/broken"
: >"$FAKE/calls"
write_request "$C4"
serve restart-rollback
[ "$RC" = 1 ] && [ "$(result outcome)" = rolled-back ] || fail "a broken image must be rolled back (rc $RC)"
[ "$(state image)" = "$C1" ] && [ "$(state revision)" = "$C2" ] && [ "$(sed -n 's/^DSH_IMAGE_TAG=//p' "$WORK/srv/.env")" = "$C1" ] \
  || fail "the rollback must restore the tag and the live build's state"
[ "$(cat "$FAKE/prefix")" = "$(app)" ] && [ "$(wechat)" = wechat-1 ] || fail "after the rollback the service must start from the hot-deployed files"
[ "$(find "$LIVE" -maxdepth 1 -name 'app-*' | wc -l | tr -d ' ')" = 1 ] || fail "the rollback must remove the unused live build"

# The entrypoint's choice: a live build seeded from another image, or an incomplete one, runs the image's build.
mkdir -p "$WORK/pick/live/app-$C1-5/node_modules/@deepseek-ai/dsh/lib" "$WORK/pick/image"
touch "$WORK/pick/live/app-$C1-5/node_modules/@deepseek-ai/dsh/lib/bin.js"
printf 'image=%s\napp=app-%s-5\nrevision=%s\n' "$C1" "$C1" "$C2" >"$WORK/pick/live/state"
[ "$("$HERE/live-prefix.sh" "$WORK/pick/image" "$WORK/pick/live" "$C1" 2>/dev/null)" = "$WORK/pick/live/app-$C1-5" ] || fail "live-prefix.sh must pick the live build of its image"
[ "$("$HERE/live-prefix.sh" "$WORK/pick/image" "$WORK/pick/live" "$C2" 2>/dev/null)" = "$WORK/pick/image" ] || fail "live-prefix.sh must ignore another image's live build"
rm "$WORK/pick/live/app-$C1-5/node_modules/@deepseek-ai/dsh/lib/bin.js"
[ "$("$HERE/live-prefix.sh" "$WORK/pick/image" "$WORK/pick/live" "$C1" 2>/dev/null)" = "$WORK/pick/image" ] || fail "live-prefix.sh must ignore an incomplete live build"
[ "$("$HERE/live-prefix.sh" "$WORK/pick/image" "$WORK/pick/none" "$C1" 2>/dev/null)" = "$WORK/pick/image" ] || fail "live-prefix.sh must run the image's build without a live directory"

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

# The units at boot: `systemd-analyze verify` reports an ordering cycle and still exits 0, so its output is read. The commands
# are stubbed, as is docker.service, which keeps the default dependency on basic.target the cycle runs through.
boot_cycle() { # boot_cycle <unit directory>; prints the cycle, if any
  SYSTEMD_UNIT_PATH="$1:/usr/lib/systemd/system" systemd-analyze verify --man=no --generators=no multi-user.target 2>&1 \
    | grep -E 'ordering cycle|dsh[a-z-]*\.(path|timer|service):' || true
}
if command -v systemd-analyze >/dev/null; then
  UNITS=$WORK/units
  mkdir -p "$UNITS/dsh.service.wants" "$UNITS/multi-user.target.wants"
  cp "$HERE"/systemd/*.{path,timer,service} "$UNITS/"
  sed -i -e 's#^ExecStart=.*#ExecStart=/bin/true#' -e '/^ExecStop=/d' -e '/^WorkingDirectory=/d' "$UNITS"/*.service
  printf '[Unit]\nDescription=stub\n[Service]\nExecStart=/bin/true\n' >"$UNITS/docker.service"
  ln -s ../dsh.service "$UNITS/multi-user.target.wants/dsh.service"
  for unit in dsh-upgrade.path dsh-health.timer dsh-turns.timer; do ln -s "../$unit" "$UNITS/dsh.service.wants/$unit"; done
  CYCLE=$(boot_cycle "$UNITS")
  [ -z "$CYCLE" ] || fail "the units must start at boot without an ordering cycle: $CYCLE"
  sed -i '/^DefaultDependencies=no$/d' "$UNITS/dsh-upgrade.path"
  [[ "$(boot_cycle "$UNITS")" == *"ordering cycle"* ]] || fail "the boot check must see the cycle that default dependencies of dsh-upgrade.path make"
else
  echo "check-upgrade: no systemd-analyze, the boot order of the units is not checked" >&2
fi

echo "check-upgrade: ok"
