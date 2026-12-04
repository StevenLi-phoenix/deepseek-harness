#!/bin/bash
# Start the event service in the container: refresh the profile links from the image's build (as the mini's switch step
# does), place the home patch on a home that has none, and run `dsh event` on the container's own address. The Web server
# refuses a wildcard bind, so it binds the container's interface address and the host publishes that port on 127.0.0.1.
# Arguments go to `dsh event` (compose.yaml passes --trusted-host), after one --trusted-host per name in DSH_TRUSTED_HOSTS
# (space- or comma-separated; unset: the loopback names of the published port).
set -euo pipefail
PREFIX=/opt/dsh/app
umask 077
mkdir -p "$DSH_HOME" "$HOME/work"
"$PREFIX/fork/deploy/setup-profile.sh" "$DSH_HOME" "$PREFIX"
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
echo "entrypoint: dsh event on $HOST:3081, trusted hosts: ${TRUSTED[*]} $*"
cd "$HOME/work"
exec node "$PREFIX/node_modules/@deepseek-ai/dsh/lib/bin.js" event --no-open --host "$HOST" --port 3081 "${TRUSTED[@]}" "$@"
