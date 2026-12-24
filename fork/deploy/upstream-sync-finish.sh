#!/bin/bash
# The mechanical half of an upstream sync, run after the merge of <tag> is committed: bump the fork manifests, install,
# build, regenerate every generated file the ledger names, re-write the pairing records of the bilingual pairs the merge
# or the regeneration changed, and set the ledger's "Last sync" row (packages/fork/UPSTREAM.md, "Upgrade procedure").
# It leaves the results in the working tree, uncommitted. The `Fork upstream sync` workflow runs it on a sync pull
# request; a developer machine that can build runs it the same way. It needs the memory of a full build: never on the
# container host.
# usage: upstream-sync-finish.sh <tag> <base>    <base> is the fork's side, normally origin/main or the pull request's base
set -euo pipefail
TAG=${1:?usage: upstream-sync-finish.sh <tag> <base>}
BASE=${2:?usage: upstream-sync-finish.sh <tag> <base>}
PNPM=${UPSTREAM_SYNC_PNPM:-pnpm}
HERE=$(cd "$(dirname "$0")" && pwd)
SYNC="$HERE/upstream-sync.mjs"
cd "$(git rev-parse --show-toplevel)"

log() { printf 'upstream-sync-finish: %s\n' "$*"; }
fail() { printf 'upstream-sync-finish: %s\n' "$*" >&2; exit 1; }
step() { log "$*"; "$PNPM" "$@"; }

git rev-parse -q --verify "$TAG^{commit}" >/dev/null || fail "$TAG is not here; fetch it: git fetch https://github.com/deepseek-ai/deepseek-harness refs/tags/$TAG:refs/tags/$TAG"
git merge-base --is-ancestor "$TAG^{commit}" HEAD || fail "HEAD does not contain $TAG; merge it and commit the merge first"
git rev-parse -q --verify "$BASE^{commit}" >/dev/null || fail "base $BASE is not here"
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail "the working tree has uncommitted changes; commit them first"
ROOT_VERSION=$(node -p 'require("./package.json").version')
[ "dsh-v$ROOT_VERSION" = "$TAG" ] || log "note: the root version is $ROOT_VERSION, the tag is $TAG; the fork manifests follow the root"

node "$SYNC" bump
# The merge may change any manifest, and a conflicted lockfile is resolved by taking upstream's: install writes the result.
step install --no-frozen-lockfile
step run gen-tsconfig-paths
step run build:artifacts
# Every generator the ledger's "Upstream files touched" names for a fork-touched file. The module graph comes before
# verify-package-dependencies, whose --fix writes the packages/fork group of the same file.
for generator in gen-cordis-catalog gen-config-catalog gen-client-catalog gen-plugin-packages gen-doc-graphs gen-module-graph gen-third-party-notices; do
  step run "$generator"
done
step run verify-package-dependencies -- --fix

PAIRS=$(node "$SYNC" pairs "$BASE" "$TAG")
# Archived Agent Notes keep their own pairing record (scripts/archived-agent-notes.ts) and `--write`
# rejects them as outside the paired corpus; only the in-scope pairs are re-recorded here.
PAIRS=$(printf '%s\n' "$PAIRS" | grep -v '^\.agents/notes/archived/' || true)
if [ -n "$PAIRS" ]; then
  log "re-writing the pairing records of: $(printf '%s' "$PAIRS" | tr '\n' ' ')"
  # shellcheck disable=SC2086  # one path per line, none with spaces
  step run verify-translation-pairing --write $PAIRS
else
  log "no bilingual pair differs from both sides"
fi

node "$SYNC" ledger "$TAG" "$(TZ=America/New_York date +%F)"
log "changes left in the working tree:"
git status --short
