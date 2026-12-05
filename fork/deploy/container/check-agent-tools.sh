#!/bin/bash
# What the agent's shell finds in the event service image (fork/deploy/RUNBOOK.md, "Agent environment"): every command
# and Python module of the lists below, a working `python3 -m venv`, pnpm through corepack and uv as an unprivileged user
# with a writable HOME, the mini's build path /Users/Shared/dsh/current with its playwright-core, and cc-bridge's pinned
# Claude Code (/opt/claude-code) with its launcher. The image build runs
# it as the service user, so a missing entry fails the build; in a running container: `docker compose exec dsh-event
# /opt/dsh/container/check-agent-tools.sh` (its pnpm check downloads pnpm into HOME on first use).
# usage: check-agent-tools.sh
set -euo pipefail
COMMANDS=(jq unzip zip xxd file less ssh rsync lsof pdftotext pdfinfo pdftoppm gs mutool pandoc sqlite3 bc dig ping
  pnpm uv uvx pip3 python3 git gh curl rg tmux ffmpeg)
MODULES=(lxml pikepdf PIL pypdf requests yaml)
fail() { echo "check-agent-tools: FAIL: $*" >&2; exit 1; }
[ "$(id -u)" != 0 ] || fail "run it as the service user, not root"
[ -w "$HOME" ] || fail "HOME ($HOME) is not writable"

missing=()
for command in "${COMMANDS[@]}"; do command -v "$command" >/dev/null || missing+=("$command"); done
[ ${#missing[@]} -eq 0 ] || fail "commands not on PATH ($PATH): ${missing[*]}"
python3 - "${MODULES[@]}" <<'PY' || fail "python3 cannot import the modules above"
import importlib, sys
missing = []
for name in sys.argv[1:]:
    try:
        importlib.import_module(name)
    except ImportError as error:
        missing.append(f"{name} ({error})")
if missing:
    sys.exit("check-agent-tools: python3 lacks " + ", ".join(missing))
PY

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
python3 -m venv "$scratch/venv" || fail "python3 -m venv cannot create an environment"
"$scratch/venv/bin/python" -m pip --version >/dev/null || fail "a new virtualenv has no pip"
(cd "$scratch" && pnpm --version >/dev/null) || fail "pnpm (corepack) does not run for $(id -un) with HOME=$HOME"
uv --version >/dev/null && uvx --version >/dev/null || fail "uv or uvx does not run"
node -e "require('/Users/Shared/dsh/current/node_modules/playwright-core')" \
  || fail "/Users/Shared/dsh/current/node_modules/playwright-core does not load"
# cc-bridge: the pinned Claude Code runs for this user and reports the pinned version, and its launcher is in place.
claude_pin=$(cat /opt/claude-code/VERSION) || fail "/opt/claude-code/VERSION is missing"
claude_version=$(/opt/claude-code/claude --version </dev/null) || fail "/opt/claude-code/claude --version does not run for $(id -un)"
[ "$claude_version" = "$claude_pin (Claude Code)" ] || fail "/opt/claude-code/claude reports '$claude_version', not the pinned $claude_pin"
[ -x /opt/dsh/container/claude-dsh ] || fail "the Claude Code launcher /opt/dsh/container/claude-dsh is missing or not executable"
echo "check-agent-tools: ok (${#COMMANDS[@]} commands, ${#MODULES[@]} Python modules, venv, pnpm $(cd "$scratch" && pnpm --version), $(uv --version), Claude Code $claude_pin)"
