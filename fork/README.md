# fork — event-driven agent service (fork-local)

English | [中文](README.zh.md)

Deployment files for running this fork as an always-on, event-driven agent service on a Mac mini: the owner talks to the agent on WeChat, the agent creates its own watches and reminders, sensors poll GitHub, the bus decides what matters, and an unattended agent run or a WeChat message handles it. Code lives in [`packages/fork/`](../packages/fork/README.md); this directory holds the profile, service definitions, and runbooks.

## Layout

| Path | Contents |
|---|---|
| [`CHANGELOG.md`](CHANGELOG.md) | Fork-local changes (Keep a Changelog) |
| [`changelog.d/`](changelog.d/) | One fragment file per pull request, folded into `CHANGELOG.md` by `node fork/ci/changelog.mjs fold` |
| [`bundles/event/`](bundles/event/) | `@deepseek-ai/dsh-event-bundle`: the event service skeleton as a bundle layer (webhook runtime, owner relay, event bus and its subscriptions, ingest, the console and settings rows, the `notify` and `unattended` presets; routing state lives in storage and is managed by the agent's tools). Every feature is a bundle of its own beside it, mounted after it: `github`, `headless-browser`, `provider-balance`, `subagent-activity`, `sysmon`, `memory`, `presence`, `wechat`, `cc-admin`, `voice`, `bili`, `qq`, `courses`, `gmail`, `qqbot`, `voice-call`, `integrity`, `guard`, `style`, `restart-drain`, `nyx` ([`bundles/event/README.md`](bundles/event/README.md) holds the mount order) |
| [`profiles/event/`](profiles/event/) | Event profile: `package.json` (Web bundles, the skeleton, then one bundle per feature in mount order) and `cordis.patch.yml`, the owner's empty patch layer that Web UI settings write to |
| [`courses-collector/`](courses-collector/README.md) | Python Brightspace collector for the daily courses sync (not a workspace package; runs under `python3 -m courses_collector`) |
| [`deploy/RUNBOOK.md`](deploy/RUNBOOK.md) | Deployment on the Linux container host, where DSH runs; the Mac mini's AMS and services under the owner's single account; and the retired mini install (`dsh-runtime` user, LaunchDaemon) kept as the fallback reference |
| [`deploy/container/`](deploy/container/) | The Linux image (`Dockerfile`, built and pushed to GHCR by [`fork-image.yml`](../.github/workflows/fork-image.yml)), `compose.yaml` with its limits, the Chromium seccomp profile, and the entrypoint |
| [`deploy/`](deploy/) | `install-app.sh`, `setup-profile.sh` (links plugins and every fork bundle; creates the owner layer once), `check-setup-profile.sh <installed prefix>` (checks fresh, migrated, and re-run homes; `upgrade.sh` runs it before switching `current`), `upgrade.sh`, `wechat-login.mjs`, `home.cordis.patch.yml`, LaunchDaemon template |
| [`../packages/fork/UPSTREAM.md`](../packages/fork/UPSTREAM.md) | Upstream baseline, copied packages, touched upstream files, upgrade procedure |

## Checks for the fork group

```sh
node fork/deploy/check-owner-names.mjs
pnpm exec vitest run packages/fork
pnpm exec vitest run packages/fork --coverage --coverage.include='packages/fork/*/src/**/*.ts'
pnpm exec tsc -b packages/fork/cc-bridge packages/fork/event-bus packages/fork/github-sensor packages/fork/tool-watch packages/fork/wechat packages/fork/wechat-guest packages/fork/qq packages/fork/qqbot packages/fork/tool-qq packages/fork/speaking-style packages/fork/content-guard packages/fork/provider-balance packages/fork/bili packages/fork/tool-bili
pnpm exec tsc -p tsconfig.host.json --noEmit   # also type-checks tests
pnpm exec tsx scripts/run-oxlint.ts packages/fork fork/deploy
pnpm run constraints && pnpm run verify-product-use && pnpm run verify-tsconfig-paths
pnpm run verify-translation-pairing packages/fork/README.md packages/fork/*/README.md fork/README.md docs/subsystems/fork.md
pnpm run verify-package-readme-model-experience && pnpm run verify-package-readme-summaries
pnpm run verify-config-catalog && pnpm run verify-cordis-catalog && pnpm run verify-md-links
```

`tsconfig.host.json` excludes `*.client.spec.*` tests; they type-check in the Client aggregate, `tsconfig.client.json`.

On GitHub, [`.github/workflows/fork-ci.yml`](../.github/workflows/fork-ci.yml) runs the pull-request gates of `ci.yml` on every push to `main` and on every pull request on hosted runners: static gates, the fork's script checks (owner names, the deploy scripts' offline checks, the courses collector's tests), typecheck and lint as parallel jobs, coverage at 100% per file in twelve shards dealt by recorded test durations ([`ci/`](ci/refresh-coverage-times.mjs) rebuilds the table), and the build. Each job reports every failing gate. A newer push to `main` cancels the run in progress, since a deployment takes the newest green commit; a failed run reaches the owner through the `ci` route. `sandbox.yml` runs the Linux confinement proofs on every push, and the Seatbelt proof and the darwin unit inventory nightly (`gh workflow run Sandbox` starts one): GitHub's hosted macOS runners are sometimes never assigned. The repository keeps upstream's workflows that cannot run here disabled (`gh workflow enable <name>` turns one back on): `CI master`, `CI`, and `CI Windows` wait for upstream's runners, `CI Python` is replaced by [`fork-python.yml`](../.github/workflows/fork-python.yml), which runs the Python lanes for the pull requests that can break them, and `Issue policy`, `Issue lifecycle`, and the `weighted-approval` workflows need upstream's App, Project, and reviewers. No workflow runs a test against a real model API: `e2e.yml` and `pi-ai-provider-e2e.yml` keep their jobs switched off, and those suites run locally with a key. The [upstream ledger](../packages/fork/UPSTREAM.md) gives the reason for each.

[`.github/workflows/fork-upstream-sync.yml`](../.github/workflows/fork-upstream-sync.yml) (`Fork upstream sync`) finishes an upstream sync on a pull request from a branch `upstream-sync/<tag>`: it runs `deploy/upstream-sync-finish.sh` (install, build, regeneration, fork manifest versions, pairing records, the ledger's "Last sync") pushes the result to the branch with `GITHUB_TOKEN`, and dispatches `Fork CI` on it, since that push starts no pull-request run. `deploy/check-upstream-sync.sh` checks the finish step offline. The ledger's upgrade procedure and the [`upstream-sync`](skills/upstream-sync/SKILL.md) skill own the flow.

## Run the event profile from source

```sh
export DSH_HOME=/path/to/test-home            # never the live ~/.dsh
fork/deploy/setup-profile.sh "$DSH_HOME" "$PWD" # links the plugins and every fork bundle
pnpm dsh event --dump-config | less            # composed tree, with the layer that set each row
pnpm dsh event --port 3092 --no-open           # Web UI + sensors + bus + WeChat channel
```

Without `$DSH_HOME/wechat/account.json` the WeChat channel idles and queues notifications. Watches are created from a Session with the `unattended` preset (`watch_create`); a `$DSH_HOME/cordis.patch.yml` can still override any row for experiments.
