#!/bin/bash
# Regression check for the boot order of the container host's systemd units (container/systemd/ and host-services/systemd/), with
# `systemd-analyze verify` on copies in a temporary directory; nothing is installed. Shows:
#   - all units together, enabled as their [Install] sections say (the ones without a section, which a timer, a path unit or
#     OnFailure= starts, count as wanted at boot too), start in one boot transaction without an ordering cycle;
#   - the check sees the cycle each unit that sets DefaultDependencies=no would make without that line.
# systemd breaks a cycle by dropping one of its jobs: once docker.service, and DSH did not start (#188). Skipped, with a
# message, without systemd-analyze.
# usage: check-boot-order.sh   (container/check-upgrade.sh, in Fork CI, runs it)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dsh-boot-order.XXXXXX")
trap 'rm -rf "${WORK:?}"' EXIT
fail() { echo "check-boot-order: FAIL: $*" >&2; exit 1; }
if ! command -v systemd-analyze >/dev/null; then
  echo "check-boot-order: skipped, no systemd-analyze" >&2
  exit 0
fi

UNITS=$WORK/units
mkdir "$UNITS"
cp "$HERE"/container/systemd/*.{path,timer,service} "$HERE"/host-services/systemd/*.{path,timer,service} "$UNITS/"
NAMES=$(cd "$UNITS" && ls)
# What the units run is not on this machine, so their commands are stubbed; so is docker.service, which keeps the default
# dependency on basic.target the cycles run through.
sed -i -e 's#^ExecStart=.*#ExecStart=/bin/true#' -e '/^ExecStop=/d' -e '/^WorkingDirectory=/d' "$UNITS"/*.service
printf '[Unit]\nDescription=stub\n[Service]\nExecStart=/bin/true\n' >"$UNITS/docker.service"
for unit in $NAMES; do
  targets=$(sed -n 's/^WantedBy=//p' "$UNITS/$unit")
  for target in ${targets:-multi-user.target}; do
    mkdir -p "$UNITS/$target.wants"
    ln -s "../$unit" "$UNITS/$target.wants/$unit"
  done
done

# `verify` reports a cycle and still exits 0, so its output is read: cycles, and any complaint about one of the units.
problems() {
  SYSTEMD_UNIT_PATH="$UNITS:/usr/lib/systemd/system" systemd-analyze verify --man=no --generators=no multi-user.target >"$WORK/out" 2>&1 \
    || echo "systemd-analyze verify failed: $(cat "$WORK/out")"
  grep -E "ordering cycle|(^|/)($(echo $NAMES | sed 's/\./\\./g; s/ /|/g')):" "$WORK/out" || true
}

FOUND=$(problems)
[ -z "$FOUND" ] || fail "the units must start at boot without an ordering cycle: $FOUND"
for unit in $(cd "$UNITS" && grep -l '^DefaultDependencies=no$' $NAMES); do
  cp "$UNITS/$unit" "$WORK/saved"
  sed -i '/^DefaultDependencies=no$/d' "$UNITS/$unit"
  [[ "$(problems)" == *"ordering cycle"*"$unit"* ]] || fail "the check must see the cycle that $unit makes with default dependencies"
  cp "$WORK/saved" "$UNITS/$unit"
done
echo "check-boot-order: ok"
