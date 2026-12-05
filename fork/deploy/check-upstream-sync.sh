#!/bin/bash
# Regression check for upstream-sync.mjs and upstream-sync-finish.sh in a throwaway repository with pnpm faked: a sync
# branch name yields its tag and nothing else does, the fork manifests follow the root version with their formatting kept,
# the ledger's "Last sync" row names the merged tag once, only the bilingual pairs that differ from both the fork's side
# and the tag are re-recorded, and the finish script runs every step in order and refuses a tree it cannot sync.
# usage: check-upstream-sync.sh
# shellcheck disable=SC2016  # the backticks are the ledger's Markdown, not command substitutions
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SYNC="$HERE/upstream-sync.mjs"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/upstream-sync.XXXXXX")
trap 'rm -rf "${WORK:?}"' EXIT
fail() { echo "check-upstream-sync: FAIL: $*" >&2; exit 1; }
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL="$WORK/gitconfig"
printf '[user]\n\tname = check\n\temail = check@example.invalid\n[init]\n\tdefaultBranch = main\n' >"$GIT_CONFIG_GLOBAL"

# exits <code> <command...>: the command must exit with exactly <code>.
exits() {
  local want=$1 rc=0
  shift
  "$@" >/dev/null 2>&1 || rc=$?
  [ "$rc" = "$want" ] || fail "$* exited $rc, expected $want"
}

# Branch names.
[ "$(node "$SYNC" tag upstream-sync/dsh-v0.2.4-alpha.1)" = dsh-v0.2.4-alpha.1 ] || fail "a sync branch must name its tag"
for branch in feature/x upstream-sync/v0.2.4 'upstream-sync/dsh-v0.2.4;true' upstream-sync/dsh-v0.2 upstream-sync/ ''; do
  exits 2 node "$SYNC" tag "$branch"
done

# The repository: a common ancestor, upstream's tag on one side, the fork's main on the other.
R="$WORK/repo"
mkdir -p "$R/packages/fork/alpha" "$R/packages/fork/beta" "$R/docs"
cd "$R"
git init -q
printf '{\n  "name": "root",\n  "version": "0.2.3"\n}\n' >package.json
printf '{\n  "name": "@x/alpha",\n  "private": true,\n  "version": "0.2.3",\n  "dependencies": { "dep": "1.0.0", "version": "0.2.3" }\n}\n' >packages/fork/alpha/package.json
printf '{\n  "name": "@x/beta",\n  "version": "0.2.3"\n}\n' >packages/fork/beta/package.json
printf '# fork packages\n' >packages/fork/README.md
printf '# ledger\n\n| Field | Value |\n|---|---|\n| Base tag | `dsh-v0.2.2-rc.1` |\n| Last sync | upstream `dsh-v0.2.3`, 2026-12-01 |\n' >packages/fork/UPSTREAM.md
for pair in u v w x y z; do
  printf 'one\n\ntwo\n\nthree\n' >"docs/$pair.md"
  printf 'yi\n\ner\n\nsan\n' >"docs/$pair.zh.md"
  printf 'record: 1\n' >"docs/$pair.i18n.yaml"
done
rm docs/v.i18n.yaml
git add -A && git commit -qm ancestor

git switch -qc upstream
sed -i.bak 's/"0.2.3"/"0.2.4"/' package.json && rm package.json.bak
printf 'ONE\n\ntwo\n\nthree\n' >docs/y.md
printf 'ONE\n\ntwo\n\nthree\n' >docs/z.md
printf 'ONE\n\ntwo\n\nthree\n' >docs/v.md
printf 'record: 2\n\nbody\n' >docs/u.i18n.yaml
git commit -qam upstream && git tag dsh-v0.2.4

git switch -q main
printf 'one\n\ntwo\n\nTHREE\n' >docs/x.md
printf 'one\n\ntwo\n\nTHREE\n' >docs/z.md
printf 'one\n\ntwo\n\nTHREE\n' >docs/v.md
printf 'record: 1\n\nBODY\n' >docs/u.i18n.yaml
git commit -qam fork

git switch -qc upstream-sync/dsh-v0.2.4
exits 1 "$HERE/upstream-sync-finish.sh" dsh-v0.2.4 main
git merge -q --no-ff -m 'merge: sync upstream dsh-v0.2.4' dsh-v0.2.4 >/dev/null 2>&1 || {
  printf 'record: 2\n\nBODY\n' >docs/u.i18n.yaml
  git add docs/u.i18n.yaml && git commit -qm 'merge: sync upstream dsh-v0.2.4'
}
git merge-base --is-ancestor dsh-v0.2.4 HEAD || fail "the fixture merge did not happen"

# Versions.
exits 1 node "$SYNC" bump --check
[ "$(node "$SYNC" bump --check 2>/dev/null || true)" = "stale packages/fork/alpha/package.json: 0.2.3 -> 0.2.4
stale packages/fork/beta/package.json: 0.2.3 -> 0.2.4" ] || fail "bump --check must list each stale manifest"
node "$SYNC" bump >/dev/null
exits 0 node "$SYNC" bump --check
[ "$(cat packages/fork/alpha/package.json)" = '{
  "name": "@x/alpha",
  "private": true,
  "version": "0.2.4",
  "dependencies": { "dep": "1.0.0", "version": "0.2.3" }
}' ] || fail "bump must change only the top-level version line: $(cat packages/fork/alpha/package.json)"
[ "$(node "$SYNC" bump)" = "every packages/fork manifest is at 0.2.4" ] || fail "a second bump must change nothing"
git checkout -q -- packages/fork

# Ledger.
exits 1 node "$SYNC" ledger dsh-v0.2.4 2026-12-05 --check
exits 2 node "$SYNC" ledger v0.2.4 2026-12-05
exits 2 node "$SYNC" ledger dsh-v0.2.4 12/05/2026
node "$SYNC" ledger dsh-v0.2.4 2026-12-05 >/dev/null
grep -qx '| Last sync | upstream `dsh-v0.2.4`, 2026-12-05 |' packages/fork/UPSTREAM.md || fail "ledger must write the tag and date"
grep -qx '| Base tag | `dsh-v0.2.2-rc.1` |' packages/fork/UPSTREAM.md || fail "ledger must leave the base tag alone"
node "$SYNC" ledger dsh-v0.2.4 2026-12-09 >/dev/null
grep -q '2026-12-05' packages/fork/UPSTREAM.md || fail "a second run for the same tag must keep the first date"
exits 0 node "$SYNC" ledger dsh-v0.2.4 2026-12-09 --check
git checkout -q -- packages/fork/UPSTREAM.md
printf '# no table\n' >packages/fork/UPSTREAM.md
exits 1 node "$SYNC" ledger dsh-v0.2.4 2026-12-05
git checkout -q -- packages/fork/UPSTREAM.md

# Pairs: z and u merged both sides, x is the fork's alone, y upstream's alone, v has no record, w is unchanged until a
# generator writes it.
[ "$(node "$SYNC" pairs main dsh-v0.2.4)" = "docs/u.md
docs/z.md" ] || fail "pairs must list exactly the pairs that differ from both sides: $(node "$SYNC" pairs main dsh-v0.2.4 | tr '\n' ' ')"
printf 'generated\n' >>docs/w.zh.md
[ "$(node "$SYNC" pairs main dsh-v0.2.4)" = "docs/u.md
docs/w.md
docs/z.md" ] || fail "a pair a generator changed must be listed"
git checkout -q -- docs
exits 2 node "$SYNC" pairs main

# The finish script, with pnpm faked: a generator writes into w.
mkdir -p "$WORK/bin"
cat >"$WORK/bin/pnpm" <<'PNPM'
#!/bin/bash
set -euo pipefail
echo "$*" >>"$CALLS"
[ "$*" != "run gen-config-catalog" ] || printf 'generated\n' >>docs/w.md
[ "$*" != "run build:artifacts" ] || [ -z "${FAKE_BUILD_FAILS:-}" ] || exit 3
PNPM
chmod +x "$WORK/bin/pnpm"
export CALLS="$WORK/calls" UPSTREAM_SYNC_PNPM="$WORK/bin/pnpm"
: >"$CALLS"
"$HERE/upstream-sync-finish.sh" dsh-v0.2.4 main >"$WORK/finish.log" 2>&1 || { cat "$WORK/finish.log" >&2; fail "finish must succeed on a merged tree"; }
[ "$(cat "$CALLS")" = "install --no-frozen-lockfile
run gen-tsconfig-paths
run build:artifacts
run gen-cordis-catalog
run gen-config-catalog
run gen-client-catalog
run gen-plugin-packages
run gen-doc-graphs
run gen-module-graph
run gen-third-party-notices
run verify-package-dependencies -- --fix
run verify-translation-pairing --write docs/u.md docs/w.md docs/z.md" ] || fail "finish must run the steps in order: $(tr '\n' '|' <"$CALLS")"
exits 0 node "$SYNC" bump --check
grep -q 'upstream `dsh-v0.2.4`' packages/fork/UPSTREAM.md || fail "finish must set the ledger's Last sync"
! git status --porcelain --untracked-files=all | grep -q -v -e ' docs/w.md$' -e ' packages/fork/' || fail "finish must change only what its steps write: $(git status --short | tr '\n' '|')"

# It refuses a dirty tree, a missing tag or base, and stops at the first failing step.
exits 1 "$HERE/upstream-sync-finish.sh" dsh-v0.2.4 main
git checkout -q -- .
exits 1 "$HERE/upstream-sync-finish.sh" dsh-v9.9.9 main
exits 1 "$HERE/upstream-sync-finish.sh" dsh-v0.2.4 no-such-base
: >"$CALLS"
FAKE_BUILD_FAILS=1 exits 3 "$HERE/upstream-sync-finish.sh" dsh-v0.2.4 main
[ "$(tail -1 "$CALLS")" = "run build:artifacts" ] || fail "finish must stop at a failing step"
git checkout -q -- .
echo "check-upstream-sync: ok"
