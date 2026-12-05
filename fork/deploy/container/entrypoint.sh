#!/bin/bash
# Start the event service in the container: pick the build (the host's live build for this image, or the image's own;
# live-prefix.sh) and point /tmp/dsh-current, which /Users/Shared/dsh/current names, at it; refresh the profile links from that
# build (as the mini's switch step does) with the Linux deployment layer after the shipped bundles, merge the Linux overrides into the owner's rows of the
# same ids once per overrides version (linux-overrides.mjs), clear Chromium profile locks a copy or an earlier container
# left, place the home patch on a home that has none, and run `dsh event` on the container's own address. The Web server
# refuses a wildcard bind, so it binds the container's interface address and the host publishes that port on 127.0.0.1.
# Arguments go to `dsh event` (compose.yaml passes --trusted-host), after one --trusted-host per name in DSH_TRUSTED_HOSTS
# (space- or comma-separated; unset: the loopback names of the published port). DSH_HEAP_MB (compose.yaml) caps V8's heap
# with --max-old-space-size, so the collector frees memory before the container's limit is reached; unset, V8 sizes the
# heap from the container's memory limit.
set -euo pipefail
HEAP=()
if [ -n "${DSH_HEAP_MB:-}" ]; then
  case "$DSH_HEAP_MB" in
    *[!0-9]* | 0*) echo "entrypoint: DSH_HEAP_MB must be a whole number of MiB without a leading zero, got '$DSH_HEAP_MB'" >&2; exit 64 ;;
  esac
  HEAP=(--max-old-space-size="$DSH_HEAP_MB")
fi
PREFIX=$(/opt/dsh/container/live-prefix.sh)
ln -sfn "$PREFIX" /tmp/dsh-current
umask 077
mkdir -p "$DSH_HOME" "$HOME/work"
"$PREFIX/fork/deploy/setup-profile.sh" "$DSH_HOME" "$PREFIX" /opt/dsh/container/linux-layer
node /opt/dsh/container/linux-overrides.mjs owner "$DSH_HOME/profiles/event/cordis.patch.yml" \
  "$DSH_HOME/profiles/event/linux-overrides.applied.json" --overrides /opt/dsh/container/linux-overrides.yml --prefix "$PREFIX"
# No Chromium runs in a container that is starting, and only this container writes the volume, so every Chromium
# Singleton link under the data directory is stale: one copied from the mini names the mini's host, and one an earlier
# container left names a host name (the container id) and pid namespace that are gone. Chromium refuses such a profile.
while IFS= read -r -d '' lock; do
  echo "entrypoint: removed the stale Chromium lock $lock (it named $(readlink "$lock" || echo '?'))"
  rm -f "$lock"
done < <(find "$DSH_HOME/data" -xdev -type l \( -name SingletonLock -o -name SingletonCookie -o -name SingletonSocket \) -print0 2>/dev/null)
# The home patch holds deployment fixtures the Web UI does not edit; the operator owns it once it exists.
if [ ! -f "$DSH_HOME/cordis.patch.yml" ]; then
  cp /opt/dsh/container/home.cordis.patch.yml "$DSH_HOME/cordis.patch.yml"
  echo "entrypoint: placed the home patch $DSH_HOME/cordis.patch.yml"
fi
HOST=${DSH_BIND_HOST:-$(node -e '
const addresses = Object.values(require("node:os").networkInterfaces()).flat()
const own = addresses.find(address => address.family === "IPv4" && !address.internal)
if (own !== undefined) console.log(own.address)')}
[ -n "$HOST" ] || { echo "entrypoint: the container has no IPv4 interface address to bind; set DSH_BIND_HOST" >&2; exit 1; }
printf '%s\n' "$HOST" > /tmp/dsh-bind-host
TRUSTED=()
IFS=', ' read -r -a NAMES <<< "${DSH_TRUSTED_HOSTS-127.0.0.1:3081 localhost:3081}"
for name in "${NAMES[@]}"; do [ -z "$name" ] || TRUSTED+=(--trusted-host "$name"); done
echo "entrypoint: dsh event on $HOST:3081, trusted hosts: ${TRUSTED[*]} $*; heap limit: ${DSH_HEAP_MB:-V8 default} MiB"
cd "$HOME/work"
exec node ${HEAP[@]+"${HEAP[@]}"} "$PREFIX/node_modules/@deepseek-ai/dsh/lib/bin.js" event --no-open --host "$HOST" --port 3081 "${TRUSTED[@]}" "$@"
