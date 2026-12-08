#!/bin/bash
# Check apply-runtime-patches.mjs on prefixes built here: it must refuse a prefix without the package, with another
# version, and with a bundle the patch does not fit, and must leave each of them unpatched. The real patch on the real
# package is checked by install-app.sh itself on every install.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
fail() { echo "check-runtime-patches: $*" >&2; exit 1; }

# A prefix whose headless-browser package asks for playwright-core, which is installed at the given version, or not at all.
fake() {
  local dir=$1 version=${2:-}
  mkdir -p "$dir/node_modules/@deepseek-ai/dsh-headless-browser"
  echo '{"name":"@deepseek-ai/dsh-headless-browser","version":"0.0.0"}' > "$dir/node_modules/@deepseek-ai/dsh-headless-browser/package.json"
  [ -z "$version" ] && return 0
  mkdir -p "$dir/node_modules/playwright-core/lib"
  echo "{\"name\":\"playwright-core\",\"version\":\"$version\",\"exports\":{\"./lib/coreBundle\":\"./lib/coreBundle.js\"}}" > "$dir/node_modules/playwright-core/package.json"
  echo '// not the Playwright bundle' > "$dir/node_modules/playwright-core/lib/coreBundle.js"
}

PINNED=$(node -p "require('$HERE/../../packages/browser-use/headless-browser/package.json').dependencies['playwright-core']")
fake "$TMP/none"
fake "$TMP/other" 1.0.0
fake "$TMP/junk" "$PINNED"
for case in none:"is installed in" other:"is installed in" junk:"does not apply"; do
  name=${case%%:*} want=${case#*:}
  if out=$(node "$HERE/apply-runtime-patches.mjs" "$TMP/$name" 2>&1); then fail "$name: the prefix was accepted"; fi
  grep -q "$want" <<<"$out" || fail "$name: the refusal does not say '$want': $out"
done
grep -q 'not the Playwright bundle' "$TMP/junk/node_modules/playwright-core/lib/coreBundle.js" || fail "the junk bundle was changed"
# A check of a prefix that was never patched fails too.
if out=$(node "$HERE/apply-runtime-patches.mjs" --check "$TMP/junk" 2>&1); then fail "an unpatched prefix passed the check"; fi
grep -q 'not the patched build' <<<"$out" || fail "the check does not name the unpatched build: $out"
echo "check-runtime-patches: ok"
