#!/bin/bash
# Print the build prefix the event service starts from (fork/deploy/RUNBOOK.md, "Linux container host", "Upgrades"): the live
# build the host's upgrade unit keeps for this image, or the image's own build. The host mounts its live directory read-only;
# the directory's `state` names the image it was seeded from (`image=`), the build directory (`app=`) and the commit whose files
# that directory holds (`revision=`). It is used only when it was seeded from this very image and holds a complete build, so a
# container never runs plugin files older than its image, and a host with no live directory, a lost one, or one seeded from
# another image starts the image's build. The reason goes to stderr, the prefix to stdout.
# usage: live-prefix.sh [<image prefix> <live directory> <image revision>]
set -euo pipefail
IMAGE_PREFIX=${1:-/opt/dsh/app}
LIVE=${2:-/opt/dsh/live}
REVISION=${3:-$(cat /opt/dsh/container/revision 2>/dev/null || true)}

say() { echo "live-prefix: $*" >&2; }
value() { sed -n "s/^$1=//p" "$LIVE/state" | tail -n 1; }

if [ ! -f "$LIVE/state" ]; then
  say "no live build in $LIVE; the image's build ($REVISION) runs"
  echo "$IMAGE_PREFIX"
  exit 0
fi
image=$(value image)
app=$(value app)
revision=$(value revision)
if [ -z "$REVISION" ] || [ "$image" != "$REVISION" ]; then
  say "the live build in $LIVE was seeded from image ${image:-?}, this image is ${REVISION:-unlabelled}; the image's build runs"
  echo "$IMAGE_PREFIX"
elif [[ ! "$app" =~ ^app-[0-9a-f]{40}-[0-9]+$ ]] || [ ! -f "$LIVE/$app/node_modules/@deepseek-ai/dsh/lib/bin.js" ]; then
  say "the live build ${app:-?} in $LIVE is incomplete; the image's build ($REVISION) runs"
  echo "$IMAGE_PREFIX"
else
  say "commit ${revision:-?} runs from the live build $LIVE/$app (image $image)"
  echo "$LIVE/$app"
fi
