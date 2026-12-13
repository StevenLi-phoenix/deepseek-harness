#!/bin/bash
# Build, pack, and install the current main checkout as a new release of the event service.
# Runs through self-upgrade.sh, as the service user. A deploy starts with fork/deploy/deploy-dsh.sh, not here: by hand this is for a
# first install, or when the service dsh-upgrade cannot run. It then prints the two commands that finish the switch.
# With DSH_BUILD_ONLY=1 it stops at the tested plugin tarballs and the recorder: self-upgrade.sh then replaces plugins in the
# running build, and neither a new prefix nor a switch happens.
# usage: fork/deploy/upgrade.sh            (from the repository root)
set -euo pipefail
export PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH"
ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT"
[ -z "$(git status --porcelain)" ] || { echo "upgrade: commit or stash local changes first" >&2; exit 1; }
SHA=$(git rev-parse --short HEAD)
DIST=${DSH_DIST_ROOT:-/Volumes/MiniSSD/dsh-dist}/$SHA
APPS=${DSH_APPS:-/Users/Shared/dsh}
BUILD_ONLY=${DSH_BUILD_ONLY:-}
# Builds sit in a *.noindex directory so Spotlight leaves their node_modules alone (see prune-builds.sh);
# <apps>/current stays the stable path the LaunchDaemon and the sudoers rules use.
BUILDS=$APPS/builds.noindex
PREFIX=$BUILDS/$SHA
echo "upgrade: building $SHA"
# The repository is public: a commit that names the owner is not built.
node "$ROOT/fork/deploy/check-owner-names.mjs" --self-test
node "$ROOT/fork/deploy/check-owner-names.mjs"
pnpm install --frozen-lockfile
# A row in the owner's profile patch replaces a bundle's whole config, so a bundle value it leaves out never runs; say
# which, in the upgrade log, before the build (2026-12-04: the bundle's 20-tab cap sat behind the owner's 12 all night).
node "$ROOT/fork/deploy/check-profile-shadow.mjs" --self-test
node "$ROOT/fork/deploy/check-profile-shadow.mjs"
# The mini has 16 GB shared with the running DSH, its browser and the digest model. Ten parallel build workers (one per
# core, the local default) took about 9 GB and, with the digest model, pushed it into swap (2026-11-30). DSH_BUILD_WORKERS
# caps the build gates and the Vitest forks; a build takes longer, the running service keeps its memory.
WORKERS=${DSH_BUILD_WORKERS:-3}
echo "upgrade: $WORKERS build worker(s); memory pressure $(sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null || echo '?') (1 normal, 2 warn, 4 critical)"
DSH_GATE_CONCURRENCY=$WORKERS pnpm run build:official
pnpm exec vitest run packages/fork --maxWorkers="$WORKERS"
if [ -n "$BUILD_ONLY" ]; then
  "$ROOT/fork/deploy/pack-hot-plugins.sh" "$DIST/hot"
elif [ ! -d "$DIST/dsh" ]; then
  # Pack beside the final directories and rename only after both packs succeed: a pack killed halfway must not leave a
  # directory that the next build of this commit takes as finished (2026-11-30: a stopped deploy left dist/<sha>/dsh
  # without the dsh tarball, and the retry installed a build with no lib/bin.js).
  rm -rf "$DIST/vendor.partial" "$DIST/dsh.partial" "$DIST/vendor"
  pnpm run release:pack --family vendor --out "$DIST/vendor.partial"
  pnpm run release:pack --family dsh --out "$DIST/dsh.partial"
  mv "$DIST/vendor.partial" "$DIST/vendor"
  mv "$DIST/dsh.partial" "$DIST/dsh"
fi
"$ROOT/fork/deploy/check-prune-builds.sh"
"$ROOT/fork/deploy/check-journal-gate.sh"
# Only this commit's tarballs stay: every deploy adds a directory, and any commit rebuilds from git.
"$ROOT/fork/deploy/prune-builds.sh" --dist "${DIST%/*}" "$SHA"
if [ -z "$BUILD_ONLY" ]; then
  if [ ! -d "$PREFIX" ]; then
    "$ROOT/fork/deploy/install-app.sh" "$DIST" "$PREFIX"
    # Ship the profile and its setup script with the build.
    "$ROOT/fork/deploy/install-fork-files.sh" "$ROOT" "$PREFIX"
  fi
  # The profile layout must hold in throwaway homes before current points at this build.
  "$ROOT/fork/deploy/check-setup-profile.sh" "$PREFIX"
  /usr/bin/python3 "$ROOT/fork/deploy/check-github-identity.py"
  PREVIOUS=$(readlink "$APPS/current" || true)
  ln -sfn "$PREFIX" "$APPS/current"
  echo "upgrade: $APPS/current -> $PREFIX"
  # Keep this build and the one the service still runs from until it restarts; delete the rest
  # outright. Each is ~1.6 GB of node_modules on the internal disk and rebuilds from git; moved
  # to the Trash they kept their space, which filled the disk on 2026-10-22.
  if [ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "$PREFIX" ]; then
    "$ROOT/fork/deploy/prune-builds.sh" "$APPS" "$PREFIX" "$PREVIOUS"
  fi
fi
# The QQ recorder is an AMS service of its own and holds QQ's one connection. Its bundle is built and pinned here, before
# the DSH switch below is printed, so a recorder is never older than the DSH that talks to it (a newer recorder serves an
# older DSH; the protocol only adds). On an upgrade deploy.sh reloads AMS, which restarts the recorder alone; on a first
# install it only places the declaration and says how to start it.
QQ_OUT=$(mktemp -d)
QQ_RECORDER_OUT="$QQ_OUT" pnpm exec tsdown -c fork/deploy/qq-recorder/tsdown.config.ts
"$ROOT/fork/deploy/qq-recorder/deploy.sh" "$QQ_OUT/qq-recorder.mjs"
rm -rf "${QQ_OUT:?}"
[ -z "$BUILD_ONLY" ] || { echo "upgrade: built $SHA, tarballs in $DIST"; exit 0; }
# The finish below is the retired mini install (dsh-runtime, app.lishuyu.dsh-events; RUNBOOK "Mini fallback (retired)");
# the Linux container host switches through its own upgrade.sh instead.
cat <<NEXT

Finish the switch (passwordless with /etc/sudoers.d/dsh-events):
  sudo -n -u dsh-runtime /usr/bin/env PATH=/opt/homebrew/bin:/usr/bin:/bin $APPS/current/fork/deploy/setup-profile.sh /Users/dsh-runtime/.dsh $APPS/current
  sudo -n /bin/launchctl kickstart -k system/app.lishuyu.dsh-events
Once the service answers on the new build, remove the one it replaced:
  $ROOT/fork/deploy/prune-builds.sh $APPS $PREFIX
Before that, ln -sfn ${PREVIOUS:-<the replaced build>} $APPS/current and the same two lines go back; after it, deploy the old commit.
NEXT
