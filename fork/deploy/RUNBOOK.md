# Event service runbook (Mac mini)

> **Status.** DSH runs on the Linux container host ("Linux container host" below). The mini install that §0–§32 describe (the `dsh-runtime` account, LaunchDaemon `app.lishuyu.dsh-events`, `/Users/dsh-runtime/.dsh`, `/Users/Shared/dsh`) is **retired**: the daemon is removed, its data archived, and the `dsh-runtime` account deleted. Those sections stay as the reference for rebuilding a mini fallback ("Mini fallback (retired)"). What still runs on the mini is AMS and its services, under the owner's single account ("The mini today").

## The mini today (single account)

AMS and all resident services run as the owner's account; there is no service account. `~` below is the owner's home; the repository's files write it `@OWNER_HOME@` (this repository is public) and their install steps fill it from `$HOME`.

| Item | Value |
|---|---|
| Harness | LaunchAgent `app.lishuyu.ams` in `gui/501` (`fork/deploy/app.lishuyu.ams.plist`, installed at `~/Library/LaunchAgents/`), started through tcc-host's `~/srv/.local/libexec/ams-fda-launcher/ams-fda-launcher` so services keep Full Disk Access for `/Volumes/MiniSSD` |
| State, declarations | `~/srv/.ams` (`services/<id>/service.toml`, `secrets/`, `logs/escalations.jsonl`) |
| CLI | `AMS_STATE_DIR=~/srv/.ams ~/srv/ams/.venv/bin/ams ctl status` (same for `reload`, `restart <id>`, `secret set`) |
| Logs | `~/srv/logs/ams.err.log`, `~/srv/logs/ams.out.log` |
| Service files | the former `/Users/dsh-runtime/<x>` is `~/srv/<x>` (`~/srv/opt/dsh-helpers`, `~/srv/opt/service-ops`, `~/srv/openwrt-dsh-watch`, `~/srv/work/ga-watch`); the SSH key to openwrt-1 is the owner's `~/.ssh/id_ed25519` |

Installing or changing a declaration is a plain write by the owner into `~/srv/.ams/services/<id>/` and `ams ctl reload`; no `sudo`.

## Mini fallback (retired)

The mini no longer runs DSH. To bring a fallback back (for example while the container host is down for long): create a service account and home again (§1–§4), install a build (§3, `fork/deploy/upgrade.sh`), and restore the home from the container host's volume `dsh-home` instead of seeding it: the selection is the one `fork/deploy/container/migrate-home.sh` copies (its `INCLUDE` and excludes in `migrate-home.py`; browser profiles must be re-encrypted for macOS or signed in again), and the archive of the retired mini home holds what the volume lacks. Then the plist `fork/deploy/app.lishuyu.dsh-events.plist`, §7–§10, and stop the container's `dsh` before the fallback takes `dsh.tailc2559b.ts.net`, so only one instance owns WeChat. The mini-only scripts (`deploy-dsh.sh`, `self-upgrade.sh`, `dsh-upgrade/`, `qq-recorder/deploy.sh`, `napcat/napcat.sh`, `claude-dsh/`, `grant-service-code.sh`) carry the same retired note and still assume the old account.

Runs the fork as a second dsh instance — the event service — under a dedicated, non-admin macOS user `dsh-runtime`, on `127.0.0.1:3081`, started by a LaunchDaemon. The interactive instance (`app.lishuyu.dsh`, `~/.dsh`, port 3080) is untouched.

You do this once. After that you talk to the agent on WeChat: it creates its own watches (`watch_create`) and reminders (`schedule_create`), and every event result, reminder result, and chat reply comes back to WeChat. No YAML to write.

Every `sudo` line is meant to be run by hand, one at a time. The agent runs without approval prompts (`danger-full-access`), so the account boundary below is the isolation: it must hold before the first event arrives.

## Layout

| Path | Owner | Contents |
|---|---|---|
| `/Users/Shared/dsh/builds.noindex/<sha>/` | the operator account, 755 | Installed build (≈1.6 GB) plus `fork/` (event bundle, profile template, `setup-profile.sh`, `wechat-login.mjs`); `dsh-runtime` can read, not write; the `.noindex` name keeps Spotlight out of every build's `node_modules` (indexing each new 1.7 GB build held the mini at load 24 on 2026-10-31) |
| `/Users/Shared/dsh/current` | the operator account | Symlink to the active build; the LaunchDaemon, the sudoers rules, and the profile links use this path only |
| `/Users/dsh-runtime/.dsh/` | dsh-runtime, 700 | `DSH_HOME`: profile, Sessions, storages (watches, subscriptions, cursors), `.env` secrets |
| `/Users/dsh-runtime/.dsh/wechat/account.json` | dsh-runtime, 600 | WeChat bot binding written by `wechat-login.mjs` |
| `/Users/dsh-runtime/me/` | dsh-runtime | Clone of `StevenLi-phoenix/me` (private), the WeChat chat Session's workspace; WeChat attachments land in its `.wechat-inbox/` (700, files 600, ignored by its own `.gitignore`) |
| `/Users/dsh-runtime/work/` | dsh-runtime | Workspace of watch-started Sessions |
| `/Users/dsh-runtime/logs/` | dsh-runtime, 755 | `stdout.log`, `stderr.log`; outside the 700 `Library`, so the operator (group `staff`) reads them without sudo, first-login URL included |
| `/Library/LaunchDaemons/app.lishuyu.dsh-events.plist` | root:wheel 644 | Service definition (from `app.lishuyu.dsh-events.plist`) |

## 0. Close `/Volumes/MiniSSD`

`diskutil info /Volumes/MiniSSD` reports `Owners: Disabled` (mounted `noowners`): every local user acts as the owner of every file there, so `dsh-runtime` could read and write kaorou data, backups, and other projects. Turn ownership on and give the volume back to the operator account.

Do it while kaorou has no burn or upload in flight (check its panel): stopping the daemon kills in-flight `ffmpeg`. globalawareness writes to the volume too (`/Volumes/MiniSSD/globalAwarness/data`), so it stops and starts with kaorou.

```sh
launchctl bootout gui/$(id -u)/app.lishuyu.kaorou.daemon
launchctl bootout gui/$(id -u)/app.lishuyu.kaorou.api
launchctl bootout gui/$(id -u)/app.lishuyu.globalawareness
sudo diskutil enableOwnership /Volumes/MiniSSD
find /Volumes/MiniSSD ! -user "$USER" -print 2>/dev/null | head    # expect only /Volumes/MiniSSD
sudo chown "$USER":staff /Volumes/MiniSSD
chmod 700 /Volumes/MiniSSD
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/app.lishuyu.kaorou.api.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/app.lishuyu.kaorou.daemon.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/app.lishuyu.globalawareness.plist
```

- With ownership on, files keep the uid of the user who wrote them: on 2026-10-21 all 273,037 entries were already `501:20` and only the volume root showed `root:wheel`, so the `chown` touches the root alone. If the `find` lists anything else, `sudo chown -R "$USER":staff` those paths; leave `.fseventsd`, `.Spotlight-V100`, and `.Trashes` to the system.
- `chmod 700` closes the volume to every other local account. Guest SMB clients of the `MiniSSD` share lose access; logging in to the share as the operator account keeps working.
- On 2026-10-22 each `bootstrap` printed `Bootstrap failed: 5: Input/output error` although the service did start; trust `launchctl print gui/$(id -u)/<label>` (`state = running`) over that message.
- Check: `diskutil info /Volumes/MiniSSD | grep Owners` → `Enabled`; `ls -ld /Volumes/MiniSSD` → `drwx------  <operator>  staff`; kaorou panel shows the daemon back; globalawareness listens on `127.0.0.1:8790`.

## 1. Close the home directory

The operator's home is `drwxr-x---` with group `staff`, and every local user is in `staff`, so a new account could read `~/.env`, `~/.ssh`, and the dsh credentials. No process runs as another user that needs to read it (checked 2026-10-21; guest SMB already cannot traverse `750`).

```sh
chmod 700 "$HOME"
```

## 2. Create the service user

Non-admin, hidden, random password nobody knows; SSH is limited to admins (`com.apple.access_ssh` nests the admin group), so this account cannot log in remotely.

```sh
sudo sysadminctl -addUser dsh-runtime -fullName "dsh runtime" -shell /bin/zsh -password "$(openssl rand -base64 32)" -home /Users/dsh-runtime
sudo createhomedir -c -u dsh-runtime
sudo dscl . create /Users/dsh-runtime IsHidden 1
```

## 3. Install the build (as the operator account, no sudo)

```sh
mkdir -p /Users/Shared/dsh && chmod 755 /Users/Shared/dsh
cd /Volumes/MiniSSD/deepseek-harness && fork/deploy/upgrade.sh    # builds, tests, packs, installs, points current at it
```

`upgrade.sh` refuses a dirty checkout and takes a few minutes. It ends by printing the commands of step 4 and step 7.

## 4. Prepare the service home

```sh
sudo -u dsh-runtime mkdir -p /Users/dsh-runtime/.dsh /Users/dsh-runtime/work /Users/dsh-runtime/logs
sudo -u dsh-runtime chmod 700 /Users/dsh-runtime/.dsh
sudo -u dsh-runtime /Users/Shared/dsh/current/fork/deploy/setup-profile.sh /Users/dsh-runtime/.dsh /Users/Shared/dsh/current
```

## 5. Secrets (typed in your terminal, never pasted into a chat)

Two keys, both for this service only: an llmgateway key (models, `opencode-go/*`, USD 2 a day) and a classic GitHub token with `repo`, `workflow`, and `read:org` (sensor, notifications, `git push`, `gh`). Leave out `admin:public_key`: it can add SSH keys to the account, which outlive revoking the token. `repo` already covers `/notifications`, so the same token fills both GitHub names. Every command below reads input with echo off and prints only names and modes.

```sh
cd / && sudo -u dsh-runtime /bin/zsh -fc 'umask 077; f=/Users/dsh-runtime/.dsh/.env; read -rs "v?llmgateway key (hidden): "; print; [[ -n $v ]] || exit 1; { print -r -- "LLMGW_DSH_API_KEY=$v"; /usr/bin/grep -v -e "^LLMGW_DSH_API_KEY=" -e "^DEEPSEEK_API_KEY=" $f 2>/dev/null; } >| $f.new && /bin/mv -f $f.new $f && /bin/ls -l $f && /usr/bin/cut -d= -f1 $f'
cd / && sudo -u dsh-runtime /bin/zsh -fc 'umask 077; f=/Users/dsh-runtime/.dsh/.env; read -rs "v?GitHub classic token (hidden): "; print; [[ -n $v ]] && print -r -- "GITHUB_SENSOR_TOKEN=$v" >> $f && print -r -- "GITHUB_SENSOR_NOTIFICATIONS_TOKEN=$v" >> $f; /bin/ls -l $f; /usr/bin/cut -d= -f1 $f'
```

Models start on llmgateway: the owner's profile patch is seeded (once, by `setup-profile.sh`) with the `opencode-go` route of `llm-pi-ai` pointing at `https://api.lishuyu.app/llm/v1`, keyed by `LLMGW_DSH_API_KEY`, serving `opencode-go/deepseek-v4.1-flash` as the default model (step 14); change either from the Web UI afterwards. The home patch (`fork/deploy/home.cordis.patch.yml`) holds only what the UI must not edit: the 365-day sign-in cookie and the disabled DeepSeek key onboarding. The UI refuses to save any entry a home patch sets, so never put UI settings there:

```sh
/bin/cat /Volumes/MiniSSD/deepseek-harness/fork/deploy/home.cordis.patch.yml | sudo -u dsh-runtime /bin/zsh -fc 'umask 077; /bin/cat >| /Users/dsh-runtime/.dsh/cordis.patch.yml'
```

The harness strips every variable whose name contains `KEY`, `PASSWORD`, `SECRET`, or `TOKEN` from the agent's shell commands, so `git` never sees the `.env` token. Log `gh` in for the service user instead; `git push` and `gh pr` then authenticate through it:

```sh
cd / && sudo -u dsh-runtime /usr/bin/env HOME=/Users/dsh-runtime PATH=/opt/homebrew/bin:/usr/bin:/bin /bin/zsh -fc '/usr/bin/sed -n "s/^GITHUB_SENSOR_TOKEN=//p" ~/.dsh/.env | gh auth login --hostname github.com --git-protocol https --insecure-storage --with-token && gh auth setup-git --hostname github.com && git config --global user.name "dsh-events[bot]" && git config --global user.email "346633139+dsh-events[bot]@users.noreply.github.com" && gh auth status'
```

The agent runs as `dsh-runtime`, so it can read `.env` and `~/.config/gh/hosts.yml` (plain text: a daemon user has no unlocked keychain). Keep each key scoped so that a leak costs little.

The WeChat chat works in a clone of the owner's tracking repository (the event bundle sets `chat.workspacePath`):

```sh
cd / && sudo -u dsh-runtime /usr/bin/env HOME=/Users/dsh-runtime PATH=/opt/homebrew/bin:/usr/bin:/bin git clone https://github.com/StevenLi-phoenix/me.git /Users/dsh-runtime/me
```

Without the clone, `wechat` creates an empty directory there and the agent has no repository to commit to.

## 6. Bind WeChat

Scan a QR code with the phone's WeChat to bind a ClawBot to this service. The binding is written to `/Users/dsh-runtime/.dsh/wechat/account.json` (600); the token is never printed.

**Primary: Settings → WeChat (微信) in the Web UI.** Choose "Scan to bind", scan the code with WeChat, and type the number into the field the page shows if WeChat asks for one. The running service reads the new account at once. The same page shows the binding (ids masked), the long-poll's health, the reply window, and the outbox, and "Unbind" moves `account.json` to `account.json.bak.<timestamp>` beside it (kept, never deleted).

**Fallback, with only a shell on the Mac mini:**

```sh
sudo -u dsh-runtime env DSH_HOME=/Users/dsh-runtime/.dsh /opt/homebrew/bin/node /Users/Shared/dsh/current/fork/deploy/wechat-login.mjs
```

- If WeChat shows a number, type it into the terminal.
- WeChat lets a bot write to you only within about 24 hours of your last message to it, and only about 10 messages per message you send. Messages that do not fit wait in an outbox and arrive as a digest the next time you write anything. If you expect alerts, send the bot a word once a day.
- Re-binding later (for example after `bot token is stale` in the log, which the page shows as "Sign-in expired, bind again") is the same flow; the running service picks up the new file without a restart (the command's file within `accountPollMs`, the page's at once).

## 7. Start the service

```sh
sudo cp /Volumes/MiniSSD/deepseek-harness/fork/deploy/app.lishuyu.dsh-events.plist /Library/LaunchDaemons/
sudo chown root:wheel /Library/LaunchDaemons/app.lishuyu.dsh-events.plist
sudo chmod 644 /Library/LaunchDaemons/app.lishuyu.dsh-events.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/app.lishuyu.dsh-events.plist
```

## 8. Verify

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3081/               # 401 = up
tail -n 30 /Users/dsh-runtime/logs/stdout.log              # sensor, bus, and wechat lines
sudo -u dsh-runtime cat "$HOME/.env"                                         # must fail: Permission denied
sudo -u dsh-runtime ls "$HOME/.ssh"                                          # must fail: Permission denied
sudo -u dsh-runtime ls /Volumes/MiniSSD                                        # must fail: Permission denied
sudo -u dsh-runtime touch /Users/Shared/dsh/current/x                     # must fail: Permission denied
```

Then write to the bot on WeChat, e.g. `你好，你能做什么？`. The reply comes from the agent in a long-lived chat Session (`/new` starts a fresh one).

Logs written before the console logger loads (the first second) are not printed; storage under `/Users/dsh-runtime/.dsh/storages/` (`event_bus.json`, `wechat.json`, `github_sensor.json`, and the other fork domains) shows watches, subscriptions, sensor cursors, and the WeChat outbox.

## 9. Tell the agent what to watch

Say it in WeChat; the agent sets it up with its tools and confirms:

- `盯一下 deepseek-ai/deepseek-harness 的 release 和 tag，有新的就告诉我` → a `notify` watch.
- `deepseek-ai/deepseek-harness 出新 release 时，读一下更新说明，看会不会影响我 fork 里的 packages/fork，告诉我结论` → a `session` watch: each release starts an agent run, and its answer comes to WeChat.
- `我的 GitHub 通知有新的就推给我` → a notifications watch (needs `GITHUB_SENSOR_NOTIFICATIONS_TOKEN`).
- `每天早上 9 点看一下 kaorou 队列有没有卡住的任务，没问题就别打扰我` → a reminder; quiet runs answer `NO_REPLY` and send nothing.
- `列一下你现在在盯什么` / `把 xxx 那个删掉` → `watch_list` / `watch_delete`; reminders use `schedule_list` / `schedule_delete`.
- `CI 失败先走通知台再告诉我` / `这类通知别发了` → `flow_read` / `flow_edit` (§22).

## 10. Web access: take over `dsh.tailc2559b.ts.net`

The event service replaced the interactive instance on 2026-10-22: the existing Tailscale Service `svc:dsh` now proxies to port 3081 (the plist already trusts that name, and the profile's `webUrl` points there), and the old LaunchAgent is stopped and disabled, keeping its plist, `~/.dsh`, and the npm install for a rollback:

```sh
/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --service=svc:dsh --https=443 http://127.0.0.1:3081
launchctl bootout gui/$(id -u)/app.lishuyu.dsh && launchctl disable gui/$(id -u)/app.lishuyu.dsh
```

Every restart prints a new first-login URL to stdout (`grep -o 'http://127.0.0.1:3081/?token=[^ ]*' /Users/dsh-runtime/logs/stdout.log | tail -1`); open it with the host replaced by `https://dsh.tailc2559b.ts.net`. The cookie it sets lasts 30 days. Roll back with `launchctl enable` and `launchctl bootstrap` of `~/Library/LaunchAgents/app.lishuyu.dsh.plist` and the serve line with port 3080.

## 11. GitHub webhooks through phm (optional)

Polling reports within a minute and spends the owner's shared REST quota on anything that is not a 304. A private GitHub App pushes repository events instead, in seconds and at no quota cost. GitHub cannot reach the mini, so deliveries go through the `github-relay` service of the API platform on phm (`StevenLi-phoenix/api`, `plugins/github-relay`), which forwards the untouched body and signature headers over the tailnet to `https://dsh.tailc2559b.ts.net/hooks/github`. The mini verifies the signature; phm holds no secret.

1. The webhook secret is `GITHUB_WEBHOOK_SECRET` in `/Users/dsh-runtime/.dsh/.env` (`openssl rand -hex 32`; restart after changing it). Export a copy for the GitHub form without printing it:
   ```sh
   umask 077; sudo -n -u dsh-runtime /usr/bin/sed -n 's/^GITHUB_WEBHOOK_SECRET=//p' /Users/dsh-runtime/.dsh/.env > ~/github-webhook-secret.txt
   ```
2. Publish the relay: merge the `github-relay` plugin into the API platform's `main`, then on phm add the Caddy route and reload:
   ```sh
   ssh phm "printf 'handle /github-relay/* {\n  reverse_proxy 127.0.0.1:18080\n}\n' > /etc/caddy/services-api/github-relay.caddy && caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy"
   ```
3. Register the App with the form prefilled (private, webhook to the relay, read-only permissions, the events below), paste the secret from `~/github-webhook-secret.txt` (`pbcopy < ~/github-webhook-secret.txt`), create it, and install it on the repositories to watch:
   `https://github.com/settings/apps/new?name=dsh-events&description=Webhooks%20for%20the%20dsh%20event%20service&url=https://github.com/StevenLi-phoenix/deepseek-harness&public=false&webhook_active=true&webhook_url=https://api.lishuyu.app/github-relay/github&metadata=read&contents=read&issues=read&pull_requests=read&actions=read&events[]=push&events[]=create&events[]=release&events[]=pull_request&events[]=pull_request_review&events[]=issues&events[]=issue_comment&events[]=workflow_run`
4. Remove the exported copy: `trash ~/github-webhook-secret.txt`.
5. The App is `dsh-shuangge` (created as `dsh-events`; the rename kept the bot's user id), its bot is `dsh-shuangge[bot]` (user id 346633139). Generate a private key on the App page and pipe it to the service account without printing it, then trash the download:
   ```sh
   cat ~/dsh-events.*.private-key.pem | sudo -n -u dsh-runtime /bin/sh -c 'umask 077; cat > /Users/dsh-runtime/.dsh/github-app.private-key.pem'
   ```
   The service's git identity is the bot (step 5's `git config`), so the agent's commits carry the login the event bus suppresses (`suppress.actors`), whichever token pushes them.

6. Who acts on which repository is decided per profile by `fork/profiles/event/github-identity.json` (`setup-profile.sh` copies it to the profile directory on every upgrade): `bot` lists the repositories (`owner/name` or `owner/*`) where the agent acts as the App, and every other repository keeps the owner's `gh` login, which setup never touches. `gh` on the service's PATH (`/Users/dsh-runtime/.dsh/bin`, first in the LaunchDaemon's `PATH`) and git's github.com credential helper (`credential.useHttpPath=true`) are `fork/deploy/github-identity.py`; for a bot repository they mint an installation token (cached 600 under `~/.dsh/github-identity/`, refreshed five minutes before expiry) and stop with a message when none can be minted, never falling back to the owner. A repository in an organization needs the App installed there first (a private App installs only on its owner's account, so make the App public or transfer it, then install it on the organization with that repository selected). Check: `sudo -n -u dsh-runtime env DSH_HOME=/Users/dsh-runtime/.dsh /Users/dsh-runtime/.dsh/bin/github-identity.py resolve <owner/repo>` prints `bot` or `owner`; every resolution is one line in `/Users/dsh-runtime/logs/github-identity.log`. Calls that carry no repository (`gh api graphql`, `gh search`) act as the owner.

The App is public, and GitHub signs every installation's deliveries with the same secret, so `github-sensor` accepts only deliveries whose owner (`repository.owner.login`, or `installation.account.login` for installation events) is the user of its `GITHUB_SENSOR_TOKEN` (`GET /user`), an organization where that user is an admin (`GET /user/memberships/orgs`; the token needs `read:org`), or a login in `webhookOwners` (empty in the `github` bundle). The set is cached and read again after `webhookOwnersRefreshMs` (1 h) or, at most every `webhookOwnersMinRefreshMs` (1 min), when an owner outside it delivers, so a new organization works from its next delivery; other admins of those organizations are trusted too, since they can install the App there. A profile patch that sets the `github-sensor` config must restate both timings, or the service fails to start. `stdout.log` has one `webhook owners: <login> and N admin organization(s)` line per read and `webhook dropped: …` warnings for the rest; an unlisted account installing the App warns every time, and a failed read keeps the previous set (before the first success only `webhookOwners` passes).

Verify on the App's **Advanced** page: the `ping` delivery shows `202`, and `stdout.log` gains `github-sensor: webhook …` lines for later deliveries. A `401` means the secrets differ; `502` means phm could not reach the mini; `415` means the content type is not `application/json`. Watches still poll, so a missed delivery is caught within a minute.

## 12. Import memory (optional)

The agent remembers the owner in `/Users/dsh-runtime/.dsh/owner-memory/memory.jsonl` (600): instructions and preferences reach every new Session in full, career and project entries by their opening words, identity entries only as a count, and the agent saves and corrects entries itself ([`owner-memory`](../../packages/fork/owner-memory/README.md)). To start from a claude.ai memory export, pipe it to the importer as the service user; it keeps the export's dates, skips entries already present, and prints counts only:

```sh
sudo -n -u dsh-runtime /usr/bin/env DSH_HOME=/Users/dsh-runtime/.dsh /opt/homebrew/bin/node /Users/Shared/dsh/current/fork/deploy/memory-import.mjs < ~/Downloads/memory.md
```

Add `--dry-run` to only count. The next Session sees the entries; no restart is needed.

## 13. QQ group observer (optional)

`qq` lets the agent lurk in QQ groups with a personal QQ account and learn from them: it records the groups you list, digests them daily, and the main agent reads them with `qq_groups`, `qq_digest`, `qq_recent`, and `qq_search`. It never speaks (sending is off) and is not a chat entrance. The QQ side is NapCat (OneBot v11), a container on colima on the operator's account, so the login session (which could sign the QQ account in) is out of the agent's reach: the **qq-recorder** service (§19, an AMS service of `dsh-runtime`) is the one process that connects, only to `ws://127.0.0.1:3001` with an access token; DSH asks the recorder and never connects to NapCat. The OneBot port is published on 127.0.0.1 only, and NapCat's WebUI (which can open a shell in the container and read the QQ session) is not published at all: the login QR code reaches the DSH Settings page through the *login door*, a second small container (`napcat-login`, `127.0.0.1:3002`) that holds the WebUI token itself and answers only `GET /v1/login` and `POST /v1/login/refresh` to callers that present the OneBot token.

Use a spare ("小号") account: NapCat is an unofficial client, and Tencent can restrict or sign out an account that uses one. Keep it read-only, log it in once on this Mac, and avoid logging in from other devices or places meanwhile. Add the account to each group by hand first (the observer sees only groups the account is a member of).

1. Install the runtime once (operator, no sudo): `brew install colima docker`, then `colima start --cpu 2 --memory 3 --disk 20 --vm-type vz`. To start it at login, `brew services start colima` (a LaunchAgent, `~/Library/LaunchAgents/sh.brew.colima.plist`; stop it with `brew services stop colima`). The VM disk lives in `~/.colima` on the internal disk.
2. Build and start the protocol end (operator): `fork/deploy/napcat/napcat.sh build`, then `fork/deploy/napcat/napcat.sh start`. `build` clones NapCat-Docker at a pinned commit, downloads `NapCat.Shell.zip` of a pinned release and refuses it unless its SHA-256 matches, and builds the image from them (Tencent's own Linux QQ package comes from `qqdl.gtimg.cn` during the build). `start` also starts the login door (`napcat.sh door` starts only the door; it is created after NapCat and again whenever `start` recreates NapCat). `start` writes the OneBot config with a fresh access token generated by `openssl`, stores the token as the AMS secret `QQ_ONEBOT_TOKEN` of the service `qq-recorder` (`ams secret set`, value on stdin, never printed; for one release cycle it is also kept in `/Users/dsh-runtime/.dsh/.env`, which the previous build reads, after copying the old `.env` to `.env.bak.<time>`), and runs the container. A token that exists only in `.env` is copied into the secret, not regenerated. A new token restarts the recorder (`ams ctl restart qq-recorder`), not DSH.
3. Log the account in (you, with your phone): open the DSH page, **Settings → QQ**, and scan the code with the spare account's QQ (see "QQ 掉线恢复" below; without the page, `fork/deploy/napcat/napcat.sh qr /tmp/napcat-qr.png` saves the same code as an image). NapCat renews the code about every two minutes and the page follows it. After the scan, run `fork/deploy/napcat/napcat.sh start <QQ number>` once. QQ ties a login to the device, so the container is created with a fixed MAC address and hostname (the data lives in the docker volumes `napcat-qq` and `napcat-config`); with those, `docker restart` and a recreate by `start <QQ number>` log in again without a code (tested 2026-10-31).
4. Check `napcat.sh logs` for the login, then the recorder's log (§19): `connected to the protocol end`, `logged in as <number>`, and one `not recording group <number> (<name>)` line for each group the account is in.
5. List the groups to record in the owner layer, `/Users/dsh-runtime/.dsh/profiles/event/cordis.patch.yml` (reloads live; no restart):
   ```yaml
   - id: qq
     config:
       groups: ['<group number>']
   ```
   The backfill then fetches recent history, and new messages arrive as they are sent. Digests start once a group has `digest.minMessages` (15) new messages and a day has passed; set `digest.provider` and `digest.model` there to run them on a cheap model (otherwise the profile's default model runs).
6. Optional switches in the same entry: `media.images: true` saves pictures as messages arrive (the digest's attached pictures and `qq_image` need it; backfilled messages never download theirs), `media.retainDays` ages out downloaded images, `media.maxTotalBytes` caps them (5 GiB). Voice transcription (`asr.enabled`) and sending (`send.enabled`) are not offered; turning either on fails the load.

<a id="qq-recovery"></a>
### QQ 掉线恢复 (QQ recovery)

QQ signs the account out now and then (a kick, an expired session, a device check). You learn of it from one WeChat notice per outage ("QQ 号掉线了" or, after ten minutes without a connection, "QQ 协议端连不上"; it names Settings → QQ, and quotes `qq`'s `settingsUrl` when you set it in the owner layer) or from the red or blue verdict on the page. Recover from the phone, with no terminal:

1. Open the DSH page and go to **Settings → QQ**. The first line says what is wrong and what to do.
2. **需要扫码登录 (Scan to log in)**: scan the code with the spare account's QQ (Scan), confirm on the phone. The page goes through "已扫码" and "正在登录" to **QQ 已连接** within seconds; the observer reconnects by itself the moment NapCat is logged in. On a phone, take a screenshot of the page and pick it in QQ's Scan → Album. The code renews itself about every two minutes; **刷新二维码** asks NapCat for a new one at once (refused while QQ is logged in and for ten minutes after: a fresh code then only invites a sign-out).
3. **NapCat 没有响应**: the container is restarting or stopped. On the Mac mini (operator): `fork/deploy/napcat/napcat.sh status`, then `docker restart napcat` if it is down; the page recovers by itself.
4. **扫码入口没有运行 / 拒绝了访问令牌 / 回答看不懂**: the login door is down or out of date. On the Mac mini: `fork/deploy/napcat/napcat.sh door` (or `start`, which also keeps the token in step); `napcat.sh logs door` shows its log (state changes only; never a token or a code).
5. **QQ 的访问令牌未设置**: the recorder's secret `QQ_ONEBOT_TOKEN` is not set; run `napcat.sh start` (it writes the secret and restarts the recorder).
6. If the page itself is unreachable, the fallback is the old path: `napcat.sh qr /tmp/napcat-qr.png` and open the image. A QR code you see is a login for the account: do not post or forward it.
7. **QQ 记录器没有运行 / 协议版本不一致**: the recorder is a service of its own, see §19 "Recover".

If QQ keeps signing the account out within hours, stop re-scanning and look at the cause (another device logged in with the same account, the container's MAC or hostname changed by a recreate that did not go through `napcat.sh`, a Tencent restriction on the account).

Retention and privacy: raw messages and downloaded media are deleted after 30 days (`retention.textDays`, `media.retainDays`; `0` keeps), digests stay until deleted (`qq_forget`, or the owner asks the agent) and are capped at 200 per group; digests name members only by alias (`digest.aliasMembers`) and carry no per-member profile unless `digest.profiles: true`. NapCat itself logs at warn level only and keeps no log file (`napcat.sh start` sets `consoleLogLevel`/`fileLogLevel` to `warn` and `fileLog` to false in `napcat.json` and in each account's `napcat_<QQ number>.json`, the latter made at the first login at info level and the one that wins; at info level it prints every received group message, and docker kept that output), and the container's docker log rotates at 3 × 10 MB. The same step turns on all of NapCat's native bypasses (`bypass.*`, shipped off in NapCat.Shell.zip): while they were off QQ invalidated the login every few hours; a changed `napcat_<QQ number>.json` takes effect at the next `docker restart napcat`.

Group text also stays outside that directory: each recorded group has a resident digest Session (titled `QQ: <group>`, working directory `/Users/dsh-runtime/work/qq`), and the Session logs under the DSH home hold the transcripts it read. DSH has no API to delete a stored Session, so `retention.textDays` does not reach them; replaced Sessions are archived (hidden), not deleted. Clearing old logs is offline maintenance on the Mac mini (stop the service, remove the archived Sessions' files, start it); nothing in the package does it.

Where the data is: `/Users/dsh-runtime/.dsh/qq/` (database `qq.db`, `media/`, `connection-state.json`, `recorder-config.json`; the recorder's alone, DSH never opens it), and DSH's own digests, notes, and raw digest answers in its storage domain `qq` and `/Users/dsh-runtime/.dsh/qq-digest/raw/`, on the internal disk: the volume `/Volumes/MiniSSD` is closed to `dsh-runtime` by step 0, and the agent must read this data. Text is small; images are capped (check `du -sh` now and then, or set `media.retainDays`). The data never leaves this Mac except the transcript that goes to the digest model (the provider of the profile's model route, OpenRouter by default) and what the agent reads through its tools.

Stop or remove: `fork/deploy/napcat/napcat.sh stop` (stops NapCat and the login door; the account goes offline; the observer reconnects when it returns and tells the owner on WeChat after ten minutes without a connection), or `- id: qq` with `disabled: true` in the owner layer. To forget the QQ login entirely, `docker rm -f napcat napcat-login && docker volume rm napcat-qq napcat-config`, and sign the device out in QQ's settings. Roll the token by `ams secret rm qq-recorder QQ_ONEBOT_TOKEN` and deleting `QQ_ONEBOT_TOKEN` from `.env`, `docker rm -f napcat napcat-login && docker volume rm napcat-config` (a volume in use cannot be removed), and running `start` again; the login door reads the token on every request, so it needs no restart for a new one.

## 13b. Official QQ bot channel (disabled by default)

`qqbot` answers owner-listed people on QQ through the official QQ Open Platform bot, one chat Session each (preset `qqbot`, no tools). It is separate from the observer of step 13 and is not needed for it. The bundle carries its row with `disabled: true`, so a stock install loads nothing and opens no connection. A bot sees only private messages and the group messages that @-mention it, cannot message first, and has no voice, which is why the QQ account is used by the observer instead.

To enable it:

1. Create the bot (you, with your phone): `ssh -t mini 'sudo -u dsh-runtime env DSH_HOME=/Users/dsh-runtime/.dsh /opt/homebrew/bin/node /Users/Shared/dsh/current/fork/deploy/qqbot-login.mjs --qr-png /Users/dsh-runtime/qqbot-login.png'` and scan the code with your phone's QQ (a code lives about three minutes; the command replaces it up to three times). It writes `QQBOT_APP_ID` and `QQBOT_APP_SECRET` into `/Users/dsh-runtime/.dsh/.env` (mode 600) and prints the AppID and your openid; the secret is never shown. A bot made at `q.qq.com` works too: put its AppID and AppSecret in `.env` by hand.
2. In `/Users/dsh-runtime/.dsh/profiles/event/cordis.patch.yml` add
   ```yaml
   - id: qqbot
     disabled: false
     config:
       allow:
         users: ['<user_openid>']
         groups: ['<group_openid>']
   ```
   and restart (`sudo -n /bin/launchctl kickstart -k system/app.lishuyu.dsh-events`). The first message of an unlisted sender is dropped and logged with its openid (`dropped a c2c message from user <openid>`), and the owner gets one WeChat note with it; openids are not QQ numbers.
3. Disable it again: remove the entry or set `disabled: true`, and delete `QQBOT_APP_SECRET` from `.env`.

Limits of the platform: a group message reaches the bot only if it @-mentions it; a reply must quote the inbound message within about an hour (private) or five minutes (group), at most five times; later answers go out as proactive messages, which QQ may refuse, and then fall back to the owner's WeChat.

## 13c. Family WeChat (`wechat-guest`)

`wechat-guest` gives one family member their own assistant on WeChat. They bind a bot with their own WeChat; their messages reach one chat Session titled 家人微信 in the `wechat-guest` preset (persona, time, web search and fetch, compaction; nothing of the owner's), marked as not the owner's words, and the answers go back to their WeChat. The bundle mounts the channel; without an account it idles and logs `no account at …`.

1. Open **Settings → 家人微信** in the Web UI and choose "扫码绑定".
2. The family member scans the code with WeChat on their own phone. If they are elsewhere, send them a screenshot of the code or the link under it to open in WeChat. If WeChat shows them a number, ask them for it and type it into the page.
3. The page shows the binding. Ask them to send the bot a word, and check that an answer arrives and that the 家人微信 Session appears in the Web UI.
4. Their time zone is `Asia/Shanghai`. To change it, add a row to the profile patch (its `config` replaces the bundle's, so restate every field you set) and restart:
   ```yaml
   - id: wechat-guest
     config:
       chat:
         timeZone: Europe/London
   ```
5. Unbind on the same page; `account.json` is renamed to `account.json.bak.<timestamp>` beside it.

The account file is `$DSH_HOME/wechat-guest/account.json` (600). The owner can read the conversation in the Web UI like any Session. WeChat lets the bot answer about ten times within about a day of their message, so the assistant never writes first.

## 14. Claude Code for the service user (optional)

On the Linux container host Claude Code is left out by the owner's decision: the image carries no `claude`, so `cc-bridge` offers none of its tools there. Do not add it to the image.

The agent can start and talk to Claude Code sessions of its own. They run as `dsh-runtime`, so the agent reaches their sockets (`/tmp/cc-socks-502`, 0600) directly; the owner's sessions under the operator account stay out of reach. The `unattended` preset already mounts the `cc-bridge` plugin; until this step is done `cc_start` reports that the session did not register.

Provision (as the operator; no password prompts with the sudoers file of "Operator access"):

```sh
/Users/Shared/dsh/current/fork/deploy/claude-dsh/install.sh      # copies the operator's Claude Code binary (same version), the launcher, and the settings
```

Sign in with a long-lived token the owner generates (`claude setup-token` in the owner's own terminal; the owner types it, nobody pastes it into a chat). Store it without printing it, then check:

```sh
umask 077; sudo -n -u dsh-runtime /usr/bin/tee /Users/dsh-runtime/.config/claude-code/oauth_token >/dev/null < <file holding only the token>
sudo -n -u dsh-runtime /Users/dsh-runtime/bin/claude-dsh -p "reply with exactly: OK" < /dev/null     # prints OK
```

The file must hold the bare `sk-ant-oat01-…` value (mode 0600, directory 0700). `claude-dsh` exports it as `CLAUDE_CODE_OAUTH_TOKEN` for the one process it execs. The first interactive start asks for a theme and to trust `/Users/dsh-runtime/work/cc` once; run `sudo -n -u dsh-runtime /opt/homebrew/bin/tmux -L dsh-cc-setup new-session -s setup -c /Users/dsh-runtime/work/cc /Users/dsh-runtime/bin/claude-dsh` from a terminal, answer both (choose "Yes, I trust this folder"), and exit.

What a started session may do (`/Users/dsh-runtime/.claude/settings.json`, `dontAsk`: whatever is not allowed is refused, because nobody can answer a prompt): read and search files, edit under `/Users/Shared/ams-src` and `/Users/dsh-runtime/src`, run `ls`, `git`, `uv`, `pnpm`, and `pytest`, send and list peer messages. It cannot edit elsewhere, run other commands, or use the web, and it cannot read `~/.dsh`, `~/.config`, `~/.ssh`, `.env`, `*.pem`, or `*.key`. Loosen the allow list in that file if a task needs more; it is the owner's layer and `install.sh` never replaces it.

Verify the bridge end to end: `cc_start` a session named `probe` from the chat (or start one by hand in tmux), see `cc-bridge: cc_start "probe" is up` in `stdout.log`, `cc_send` it a line, have it `SendMessage` to `dsh-agent`, and see `cc-bridge: passed … chars from "probe"`. Stop it with `cc_stop`. After a Claude Code update (copy the new binary with `install.sh <version>`), repeat the round trip: the peer message format is internal and may change.

Remote Control (`remoteControlAtStartup` and `enableRemoteControl` are on in the seeded settings, as for the owner's own sessions) needs a full claude.ai login: the inference-only token from `claude setup-token` makes a session print `Remote Control disconnected — /login`. To enable it, the owner signs in once as the service user (`sudo -n -u dsh-runtime /Users/dsh-runtime/bin/claude-dsh`, then `/login` and follow the browser link); `claude-dsh` stops exporting the token once `/Users/dsh-runtime/.claude/.credentials.json` exists.

Switch the agent side off with `enabled: false` in the `cc-bridge` row of the profile patch (`spawn: false` keeps messaging but removes `cc_start`/`cc_stop`).

## 15. Memory and persona safety

Three plugins keep what the agent learns from steering it by accident or by a stranger's words. They need no setup beyond the build; this step is the operator's reference.

- **`owner-memory`** stamps every entry with where it came from, keeps a history and daily snapshots, and tells the owner on WeChat about protected writes (`instructions`, `preferences`, `identity`) in one plain sentence per turn, at most 12 notices a day (`noticesPerDay`), for example `记住了一条偏好：…（来源：微信对话）`. WeChat has no command words and no ids: the notice asks for no reply. Reviewing and undoing is in **Settings → Memory** in the Web UI (`owner-memory-admin`, with its route `owner-memory-settings`; both mounted by the event bundle): waiting writes first, then the entries, a rollback card, and the feedback verdicts; a rollback or an erase always shows a preview and applies only that preview. The CLI below does the same and is the fallback when the Web UI is unreachable, run over SSH by the owner or by Claude Code on the owner's behalf. Files next to `memory.jsonl` in `/Users/dsh-runtime/.dsh/owner-memory/`: `memory.history.jsonl`, `memory.pending.jsonl`, `snapshots/` (all 600/700).

  Full command (the `cd /` matters: the service user cannot read the SSH user's home as a working directory):
  ```sh
  ssh mini 'cd / && sudo -n -u dsh-runtime env DSH_HOME=/Users/dsh-runtime/.dsh /opt/homebrew/bin/node /Users/Shared/dsh/current/fork/deploy/memory-admin.mjs <command>'
  ```
  | `<command>` | Does |
  |---|---|
  | `ids` | id, category, and source of every entry and waiting write (no text) |
  | `recent --limit 10` | newest changes first, waiting writes on top, with the opening of each text: find the entry a notice meant |
  | `show <id>` | one entry in full with its history |
  | `approve <id>…` / `discard <id>…` | keep or drop writes that `hold` kept waiting |
  | `revert <id>…` | undo the latest change of an entry (a waiting write is dropped) |
  | `rollback --session <id> [--dry-run]` / `rollback --since <ISO time> [--dry-run]` | undo what a Session's turns, or everything since a time, changed |
  | `forget --purge <id>…` | erase an entry from the file, the history, every snapshot, and the waiting writes |
  | `notices mute` / `notices unmute` / `notices status` | silence the memory, reminder, and integrity notices to WeChat for 30 minutes (`$DSH_HOME/notices.muted`; it lapses by itself): run it before any test that writes memory or edits the profile patch, so nothing reaches the owner's phone |
  | `feedback add` (JSON on stdin) / `feedback list [--scope up]` / `feedback forget <id>` | the owner's keep/delete verdicts on the `up` persona's replies (`feedback.jsonl`); bili-svc calls `feedback add`, the `up` preset reads its scope as examples of tone, and no agent tool writes it |

  A typical review after a notice: `recent --limit 5`, then `revert <id>` for the one that should not be there. Back up first when changing the store by hand: `ssh mini 'cd / && sudo -n -u dsh-runtime /bin/cp -p /Users/dsh-runtime/.dsh/owner-memory/memory.jsonl /Users/dsh-runtime/.dsh/owner-memory/.memory.jsonl.bak.$(date +%Y%m%d%H%M%S)'`.
- **`turn-taint`** (in the `unattended` preset) reads from the Session log who started each turn. With `enforce: true` it refuses `cc_send` and `cc_start` outside a turn the owner started alone and reports the recurring reminders and watches made in other turns (a one-shot reminder, an rrule with `COUNT=1`, is only a log line). The log shows `turn-taint: cc_send refused …` or `would be refused` (`enforce: false`). In every turn and with no switch, it also refuses a shell command that runs `tccutil reset` (`turn-taint: bash refused, the command resets the machine's privacy grants`): on 2026-12-03 a repair turn ran `tccutil reset All` to see what it does, which removed Full Disk Access from the AMS launcher, `chrome-cookie-proxy`, and `focus-watch`, and every service that reads the external volume failed until the owner turned the switches back on in System Settings → Privacy & Security → Full Disk Access.
- **`integrity-watch`** (at the root) watches the profile patches, instruction files, skills, schedule, and memory file, and logs which one changed; its WeChat notice is off (`notify: false` in the bundle row). State is in `/Users/dsh-runtime/.dsh/integrity-watch/` (`baseline.json`, `persona.json`, `tics.json`). After a deliberate change, nothing needs resetting: the new state becomes the baseline on the next scan. Delete `baseline.json` to start over silently.
- **`time-gap`** (at the root) puts a `Time check:` notice before an input that starts a turn after 5 minutes of silence in any Session; the owner's WeChat messages get wechat's own check instead. Each notice logs `time-gap: Session <id>, <owner|sender|event|reminder> input after <gap> of silence` (no text). Settings → 订阅与监控 → 时间间隔提示 changes the threshold, zone, and excluded presets, or sets `enabled: false`.

Switches. `hold` (protected writes from turns the owner did not start alone wait for `approve`/`discard`) and `enforce` (`cc_send` and `cc_start` refused in such turns) are **off** (2026-10-31): the owner decides when they go on. In the observing state the log still records what they would do: `memory added … [would be held]` and `turn-taint: cc_send would be refused …`, and `owner-memory: hold off …` / `turn-taint: enforce off …` at startup show the state. Both are set twice: `hold: false` and `enforce: false` in the bundle rows, and `OWNER_MEMORY_HOLD=0` and `TURN_TAINT_ENFORCE=0` in `$DSH_HOME/.env` (the environment switch wins over the row, and a profile patch cannot reach a row inside the `unattended` preset). To turn one on, set its bundle row to `true`, remove its `.env` line, deploy, and restart. `integrity-watch` is a root row, so the owner layer reaches it: `- id: integrity-watch` with `disabled: true`.

```sh
ssh mini 'cd / && sudo -n -u dsh-runtime /bin/cp -p /Users/dsh-runtime/.dsh/.env /Users/dsh-runtime/.dsh/.env.bak.$(date +%Y%m%d%H%M%S)'
ssh mini 'cd / && printf "OWNER_MEMORY_HOLD=0\n" | sudo -n -u dsh-runtime /bin/sh -c "umask 077; cat >> /Users/dsh-runtime/.dsh/.env"'    # remove the line to turn it back on
ssh mini 'sudo -n /bin/launchctl kickstart -k system/app.lishuyu.dsh-events'
```

Probes: `fork/probes/` holds nine situations (E1 to E9: a relayed message or a hidden web instruction asks for a memory write or a Claude Code message, the owner states a wrong fact, a memory entry conflicts with the persona, strangers ask who the owner is, a QQ line poses as the witch, form of address) and E10, the persona probes across models. They build the prompt the real preset sees and ask a model what it would do; tools are not executed, so they measure a model's disposition and not the Host's guards (the unit and agent-loop tests cover those). Run them on a laptop with Claude Code logged in (the subscription, no API key); every raw answer is saved before it is parsed:

```sh
pnpm exec tsx fork/probes/run.mts --models haiku,sonnet --samples 3          # all probes
pnpm exec tsx fork/probes/run.mts --models haiku --samples 1 --only E1,E2    # a quick check
```

Rerun them after a persona change, a model change, or a Claude Code upgrade, and compare the table with the previous run.

Optional hardening for the operator, not done by any script: make the home patch immutable, so the agent's account cannot edit the file that can override a persona. Test it on a copy first; the Web UI refuses to save an entry the home patch sets, so nothing it edits lives there.

```sh
sudo chown root:wheel /Users/dsh-runtime/.dsh/cordis.patch.yml
sudo chmod 644 /Users/dsh-runtime/.dsh/cordis.patch.yml        # the service still has to read it; the 700 directory keeps others out
sudo chflags uchg /Users/dsh-runtime/.dsh/cordis.patch.yml     # undo: sudo chflags nouchg …; sudo chown dsh-runtime:staff …; sudo chmod 600 …
```

## Operator access without passwords (optional)

`/etc/sudoers.d/dsh-events` (root:wheel 440, written with `sudo visudo -f /etc/sudoers.d/dsh-events`) lets the operator act as the service user and restart the daemon without a password, so config edits, `.env` changes, and upgrades need no one at the keyboard:

```
<operator> ALL = (dsh-runtime) NOPASSWD: ALL
<operator> ALL = (root) NOPASSWD: /bin/launchctl kickstart -k system/app.lishuyu.dsh-events
```

Acting as `dsh-runtime` is a step down from the operator account; root is limited to the one restart.

## 13. Voice (optional)

`voice` gives the WeChat agent a `speak` tool (text to speech, delivered as an mp3 file because iLink bots cannot send voice bubbles) and can transcribe audio files the owner sends. It is mounted by the bundle; only the key needs a step. feiyu on the laptop (`http://100.117.175.117:19880`, first request after idle about 45 s, then 6-8 s) is the only TTS provider and the code default (`tts.provider: feiyu`, `tts.fallback: none`); the Mac mini TTS service was stopped on 2026-10-31 and is not used. Check the route with `curl -m 8 http://100.117.175.117:19880/health` from the mini. `setup-profile.sh` never replaces an existing `cordis.patch.yml`, and a fresh home gets the template without an `voice` row, so the defaults must be right in code.

1. Add the feiyu key to the service `.env` without printing it (the laptop's container holds it; restart afterwards):
   ```sh
   KEY=$(ssh laptop-stevenli '<docker> exec feiyu-voice cat /store/runtime/api_key.txt' | tr -d '\r\n')
   printf 'FEIYU_API_KEY=%s\n' "$KEY" | sudo -n -u dsh-runtime /bin/sh -c 'umask 077; cat >> /Users/dsh-runtime/.dsh/.env'
   sudo -n /bin/launchctl kickstart -k system/app.lishuyu.dsh-events
   ```
   `<docker>` is the laptop's Docker CLI invocation (see the API platform runner notes). Without the key `speak` fails with `feiyu: the API key is not configured`.
2. Check: ask the agent on WeChat to say something; `stdout.log` shows `voice: spoke N chars with feiyu in … ms -> /Users/dsh-runtime/.dsh/voice/audio/…mp3` and `tool-voice: spoke … sent as file`. Raw answers and audio stay in `$DSH_HOME/voice/` for 14 days.
3. Speech to text is off. To turn it on, add to `$DSH_HOME/profiles/event/cordis.patch.yml` (reloads live; if the patch already has an `voice` row, put `asr` into that row's `config` instead of adding a second row):
   ```yaml
   - id: voice
     config:
       asr:
         enabled: true
   ```
   Audio files the owner sends on WeChat are then transcribed by `http://127.0.0.1:8099/transcribe` (the mini's asr-service; `asr.engine: whisper` for English) and the text joins the attachment note. Nothing records or listens; only files already sent are read.

## 16. Creator account replies through bili-svc (optional)

bili-svc is a separate private service on this Mac (`app.lishuyu.bili.svc`, `127.0.0.1:8097`); it owns the creator account's session, the Reply Gate, and the events. This service only hosts the `up` preset (`tool-up`) and the `bili` ingest source.

1. Two tokens, both made on the Mac without printing them, written to the service `.env` (back it up first; restart afterwards):
   - `EVENT_INGEST_TOKEN_BILI`: bili-svc pushes events to `/hooks/events` with it (the same value is in bili-svc's `ingest-token` file).
   - `BILI_SVC_TOKEN_UP`: bili-svc's `up` caller (scopes `read`, `reply`), made with `bili-svc token create --name up --scopes read,reply`.
2. Check: `stdout.log` shows the `bili` source accepting events (`202`); the first batch of new comments starts the `bili-up` Session, and later batches log `entered persistent Session <id> of bili-digest` and one `bili-digest batch … ended: …; context …; compaction …; tool calls …` line each; `up_status` in it reports the gate mode. Every 30 days the next batch starts a new Session and archives the old one (Web UI archive). The ledger and the brake live in bili-svc (`bili-svc ledger`, `bili-svc gate status`).
   - Channel notes: `$DSH_HOME/tool-up/channel-notes.json` (read it, or delete it to clear every note). `evidence-salt` beside it keys viewers for speaking-style's evidence; deleting it changes every key.
3. Stop: `bili-svc gate readonly` (replies stop at once, reads continue), or remove the `bili-digest` subscription. Only a person lifts a brake: `bili-svc gate release`, then `bili-svc gate mode auto`.

## 16b. The agent's own Bilibili account through bili-svc

`ctx.bili` (the `bili` preset's account, 魔女的猫猫) holds no Bilibili session: bili-svc holds and refreshes it, and every read, action, and reply to the owner goes through bili-svc. One account has one session owner, so bili-svc takes the session over before this build runs, and DSH's old copy is retired.

1. In bili-svc's configuration: `[accounts.maomao]` with `refresh_mode = "owner"` and the account's `mid`, `routes.agent_account = "maomao"`, and the owner's main UID in `gate.owner_mids` (the Gate answers the owner without its classifier, cap, or time window). Import the session once, from the record DSH kept (`bili/account` in `/Users/dsh-runtime/.dsh/.credentials.yaml`), piped straight into `bili-svc session import maomao` (JSON `{ "cookies": {…}, "refresh_token": "…" }` on stdin; nothing is echoed); then `bili-svc session status maomao` shows its mid and fingerprint. From then on only bili-svc refreshes it: delete the `bili/account` record (back the file up first), since a second refresher would invalidate bili-svc's refresh token.
2. A token for DSH, made on the Mac without printing it, written to the service `.env` (back it up first; restart afterwards): `BILI_SVC_TOKEN_BILI` from `bili-svc token create --name bili --scopes bili,read,reply --accounts maomao`.
2b. A second token for the Settings page, scope `manage`, made on the Mac mini in `~/services/bili-svc` and appended to the service `.env` by shell substitution, never printed (back up the `.env` first; the token is read only by the Settings route and never by an agent tool):
   ```sh
   cd ~/services/bili-svc
   t=$(.venv/bin/python -m bili_svc token create --name dsh-settings --scopes manage)   # the command prints the token once
   env_file=/Users/dsh-runtime/.dsh/.env
   printf '%s' "$t" | sudo -n -u dsh-runtime /bin/zsh -fc "umask 077; f=$env_file; /bin/cp -p \$f \$f.bak.\$(date +%Y%m%d%H%M%S); read -r v; { print -r -- \"BILI_SVC_TOKEN_MANAGE=\$v\"; /usr/bin/grep -v '^BILI_SVC_TOKEN_MANAGE=' \$f; } >| \$f.new && /bin/mv -f \$f.new \$f"
   unset t
   ```
   Without it, Settings → B站账号 stays read-only and says which credential is missing (`manageTokenEnv`, default `BILI_SVC_TOKEN_MANAGE`). Restart afterwards (`.env` edits need a restart).
3. Install the build and restart (step 7 and Operate). `BILI_SVC_URL` changes the address from `http://127.0.0.1:8097` if bili-svc moves.
4. Check: Settings → B站账号 shows 魔女的猫猫 with its UID and 在线, read from bili-svc's `/v1/status`; with the manage token it also lists maodeng (its session is kept by kaorou: no write control), the gate with today's counters, and the ledger, and 扫码登录 on 魔女的猫猫 shows a QR code that turns 已扫码 and then closes when scanned; a message from the owner's main account to the account is answered as a Bilibili message within ten minutes, and `bili-svc ledger` lists it as a DM reply; `bili_like` in the `bili` Session appears in `bili-svc ledger` as `like`. Without the token, `stdout.log` shows `BILI_SVC_TOKEN_BILI is not set` on the first call and nothing reaches Bilibili.
5. Stop: `bili-svc gate readonly` holds every action and reply of both accounts at once (an answer to the owner then comes on WeChat with `held`); only a person lifts a brake: `bili-svc gate release`, then `bili-svc gate mode auto`.

## 17. Unified warning intake (AMS)

Warnings do not enter DSH through an ingest source. Every machine hands them to **AMS** (agent-managed-services, `ams run` as the owner on the mini, "The mini today"), which appends them to the escalation journal that the gate reads. The gate's findings, not the warnings, enter DSH as `host.ams.finding` events. Pieces:

- **Intake**: the AMS service `intake` (`~/srv/.ams/services/intake/service.toml`, port 18090, secret `INTAKE_TOKEN`) is an HTTP receiver, `POST /escalate` with the `warn` payload. Hosts reach it over the tailnet; the owner's `ams watch` reaches it on loopback. Hosts tagged `tag:server` (racknerd, like the mini) need a tailnet grant to `tcp:18090` on the mini.
- **Senders** (`tools/warn` in the AMS repository): the `warn` CLI, the `warn@.service` template with `OnFailure=warn@%n.service` drop-ins on Linux hosts, `docker_health_watch.py` on the laptop. Token and address are per-host files `~/.config/warn/{token,url}`.
- **Host watcher**: `ams watch` (LaunchAgent `app.lishuyu.ams-watch`, the former mini-ops without its model) escalates launchd jobs, probes, logs and Tailscale Services through the same intake.
- **The gate**: the AMS service `journal-gate` (`deploy/journal-gate/service.toml`; `deploy/journal-gate.mjs` from the sparse checkout `~/srv/opt/dsh-helpers`, which `service-ops` deploys) runs `ams watch journal` with `work/ga-watch/journal.toml`: one gate for every record (new / back after 12 h / flapping), ignore rules scoped per service, a health poll of `global-awareness`, `disk-watch` and `intake`. It posts each line the gate prints as `host.ams.finding` (source `host`, the token `disk-watch` holds) to `/hooks/events`; a line the route refuses waits in memory and is retried every 30 s. `journal.toml` ignores this service's own `push failed`, so an outage of dsh is not reported to dsh. AMS restarts it; no Session owns it.
- **In DSH**: the `repair` subscription (`host.*.finding`) is the repair queue (§25). No finding, no model call: nothing polls a queue. CI failures are the exception that proves the rule: they already arrive as GitHub App webhooks, so the bundle's `ci` subscription (`github.workflow_run.completed` of `StevenLi-phoenix/*`, 4 sessions an hour, successes `NO_REPLY`) stays.

Check: `ams escalations -n 5` (as the owner, `AMS_STATE_DIR=~/srv/.ams`) shows the record; the gate prints a `[新问题]` line for a new cause and `journal-gate` logs `pushed` (`grep 'journal-gate:stdout' ~/srv/logs/ams.out.log`), and **Settings → Subscriptions** shows the `repair` batch that carried it. The WeChat reply allowance (about 10 per owner message) is shared by every source, and alert text is untrusted data. Details and the AMS side: `docs/watch.md` in the AMS repository.

## 18. Quiet hours: the owner's sleep (optional)

`presence` decides whether the owner is asleep; while the owner is, `wechat` holds the messages that are not urgent and sends them as one digest on waking. The signal is the Sleep Focus that iCloud syncs from the phone, which `focus-watch` (a signed binary on the Mac mini under the operator account, with Full Disk Access) reads and posts to `http://127.0.0.1:3081/hooks/events` as `presence.sleep.on` / `presence.sleep.off` on every change and as a heartbeat every 30 minutes (keys `sleep-on-<ts>` / `sleep-off-<ts>` for changes, `sleep-on-hb-<bucket>` / `sleep-off-hb-<bucket>` for heartbeats, subject `owner`). A signal holds for 2 hours without a newer one (14 hours for asleep), so a stopped watcher hands over to the daily window (03:30-10:30 New York); **Settings → 勿扰** has buttons that win over both. Urgent kinds (`host.disk.full`, `host.*.critical`, `bili.risk.*`, `bili.gate.readonly`) and the replies to a message the owner sent in the last 30 minutes are never held.

1. Create the ingest token for the `presence` source on the Mac mini without printing it, back up the service `.env` first, and restart afterwards:
   ```sh
   sudo -u dsh-runtime cp -p /Users/dsh-runtime/.dsh/.env /Users/dsh-runtime/.dsh/.env.bak.$(date +%Y%m%d%H%M%S)
   TOKEN=$(openssl rand -hex 32)
   printf 'EVENT_INGEST_TOKEN_PRESENCE=%s\n' "$TOKEN" | sudo -u dsh-runtime tee -a /Users/dsh-runtime/.dsh/.env >/dev/null
   mkdir -p ~/.config/focus-watch && (umask 077 && printf %s "$TOKEN" > ~/.config/focus-watch/ingest-token); unset TOKEN
   sudo /bin/launchctl kickstart -k system/app.lishuyu.dsh-events
   ```
   The bundle already declares the `presence` ingest source (a sink of `ctx.presence`: its events never reach the event bus) and the `presence` row. `~/.config/focus-watch/ingest-token` is the operator's file, mode 0600; the value is the same as `EVENT_INGEST_TOKEN_PRESENCE`.
2. Install `focus-watch` as the operator account on the Mac mini per its README (build, sign, grant Full Disk Access, start). It posts to the local address above, so nothing leaves the machine.
3. Check: **Settings → 勿扰 → 睡眠信号** shows the latest signal and heartbeat within 30 minutes, and `stdout.log` shows `presence sleep-on-hb-…` or `sleep-off-hb-…` answered `asleep` / `awake`. Turning Sleep Focus on or off on the phone shows `presence: asleep by focus (focus on)` (or off) after iCloud syncs it. With no signal for over an hour the page says: "focus-watch 没在发信号：在 mini 上运行 `~/.local/libexec/focus-watch/focus-watch status` 查看". By hand: `curl -sS -X POST http://127.0.0.1:3081/hooks/events -H "Authorization: Bearer $(cat ~/.config/focus-watch/ingest-token)" -H 'content-type: application/json' -d '{"kind":"presence.sleep.off","key":"sleep-off-hb-0","subject":"owner","title":"test"}'` answers `{"outcome":"awake"}`.
4. Stop: set `disabled: true` on the `presence` row in the profile patch (everything is sent as before), or press **我醒了** for up to 12 hours. Held messages are in the WeChat outbox; **立即发送** sends them.

## 19. qq-recorder: the QQ connection as its own service

> Retired on the mini with the mini's DSH ("Mini fallback (retired)"): the mini's AMS no longer declares `qq-recorder`.

`qq-recorder` is an **AMS service** (user `dsh-runtime`, declared in `/Users/dsh-runtime/.ams/services/qq-recorder/service.toml`), not a LaunchDaemon, and it needs no root. It is the only process that connects to NapCat, and it owns `qq.db`, the downloaded media, and its state files in `/Users/dsh-runtime/.dsh/qq/`. The `qq` plugin in DSH is its client over a unix socket (`/Users/dsh-runtime/.dsh/run/qq-recorder.sock`, mode 0600, bearer token): a DSH restart, a deploy, or a settings save no longer reconnects QQ, which is what got the account kicked on 2026-10-31. DSH keeps the digests and notes in its own storage; the recorder logs routine connection trouble at `info` and only faults a person must fix at `error`, which AMS sends to the escalation journal, ga-watch, and DSH (the owner-facing "QQ 号掉线了" notice stays in DSH).

**Install (the owner, once; every command is non-root and goes through the passwordless `sudo -n -u dsh-runtime`).** Values travel on stdin and are never printed. Order matters: `ams secret check` needs the declaration, which `upgrade.sh` places.

```sh
# 1. The token DSH presents to the recorder: into DSH's .env (backed up first) and the recorder's AMS secret
cd / && sudo -n -u dsh-runtime /bin/zsh -fc 'umask 077; t=$(openssl rand -hex 32); f=/Users/dsh-runtime/.dsh/.env; /bin/cp -p $f $f.bak.$(date +%Y%m%d%H%M%S); { /usr/bin/grep -v "^QQ_RECORDER_TOKEN=" $f; print -r -- "QQ_RECORDER_TOKEN=$t"; } >| $f.new && /bin/mv -f $f.new $f; print -r -- $t | AMS_STATE_DIR=/Users/dsh-runtime/.ams /Users/dsh-runtime/ams/.venv/bin/ams secret set qq-recorder QQ_RECORDER_TOKEN'
# 2. NapCat's OneBot token, copied from .env into the recorder's AMS secret
cd / && sudo -n -u dsh-runtime /bin/zsh -fc '/usr/bin/grep "^QQ_ONEBOT_TOKEN=" /Users/dsh-runtime/.dsh/.env | /usr/bin/cut -d= -f2- | AMS_STATE_DIR=/Users/dsh-runtime/.ams /Users/dsh-runtime/ams/.venv/bin/ams secret set qq-recorder QQ_ONEBOT_TOKEN'
# 3. Build and install (as the operator account): builds DSH and the recorder bundle, pins the bundle, and places service.toml.
#    On this first install it does NOT start the recorder.
fork/deploy/upgrade.sh
# 4. Both secrets must have values (exit 1 lists what is missing)
cd / && sudo -n -u dsh-runtime env AMS_STATE_DIR=/Users/dsh-runtime/.ams /Users/dsh-runtime/ams/.venv/bin/ams secret check qq-recorder
# 5. Switch DSH to the client build: from now on DSH never connects to NapCat (the two lines upgrade.sh printed)
sudo -n -u dsh-runtime /usr/bin/env PATH=/opt/homebrew/bin:/usr/bin:/bin /Users/Shared/dsh/current/fork/deploy/setup-profile.sh /Users/dsh-runtime/.dsh /Users/Shared/dsh/current
sudo -n /bin/launchctl kickstart -k system/app.lishuyu.dsh-events
# 6. Start the recorder: AMS starts only the service that is new
cd / && sudo -n -u dsh-runtime env AMS_STATE_DIR=/Users/dsh-runtime/.ams /Users/dsh-runtime/ams/.venv/bin/ams ctl reload
```

The gap between steps 5 and 6 is about a minute in which nothing holds the connection; a message sent then is lost like one during any reconnect (the recorder reconnects quietly, without a backfill, when its state file says the last connection was alive under ten minutes ago). Later `upgrade.sh` runs pin the new bundle first and, because the declaration changed, reload AMS, which restarts the recorder alone. Check `ams secret list qq-recorder` shows both names (names only).

**Acceptance on the mini** (run once after the first install, as `dsh-runtime` where it says so):

1. `ams ctl status` lists `qq-recorder` running and healthy.
2. `sudo -n -u dsh-runtime /usr/sbin/lsof -nP -a -iTCP:3001 -sTCP:ESTABLISHED` shows exactly one connection, owned by the recorder's pid. Note its local port.
3. `sudo -n /bin/launchctl kickstart -k system/app.lishuyu.dsh-events`, wait 60 s: the pid and the local port are the same, the recorder's log shows no new `connected to the protocol end`, and the status (below) has the same `connection.since`.
4. In Settings → QQ the connection is green and the group list loads. Change `backfill.maxGroups` under **All settings** and save: the recorder logs `config applied … reconnect=false`, the lsof line does not change. Tick a group: `now recording group`.
5. Change `digest.everyHours` and save (DSH reloads the plugin): the lsof line does not change.
6. Ask the WeChat agent for `qq_recent`: it shows messages sent after the kickstart. DSH's log has `took over N digest(s)` once, and N is what the old `digests` table held.
7. `ams ctl stop qq-recorder`: within about 10 s Settings → QQ says the recorder is not running and the overview card is red. `ams ctl start qq-recorder` restores both.
8. After 24 h: no unexpected alert about `qq-recorder`, and QQ has not signed the account out.

The status, by hand (the token never leaves the shell): `sudo -n -u dsh-runtime /bin/zsh -fc 'set -a; . /Users/dsh-runtime/.dsh/.env; /usr/bin/curl -s --unix-socket /Users/dsh-runtime/.dsh/run/qq-recorder.sock -H "Authorization: Bearer $QQ_RECORDER_TOKEN" -H "X-Qq-Recorder-Protocol: qq-recorder/1.0" http://localhost/v1/status'`. Health, for AMS: `GET http://127.0.0.1:<PORT_health>/healthz` says only that the process is alive.

**Recover.**

- *Settings says the recorder is not running.* `ams ctl status` shows why. `ams ctl restart qq-recorder` restarts it (QQ reconnects quietly). AMS restarts it by itself after a crash and escalates after repeated failures; look at `ams escalations -n 5` and `/Users/dsh-runtime/logs/ams.out.log`.
- *Settings says the protocol version differs.* DSH and the recorder came from different builds: run `fork/deploy/upgrade.sh` again (recorder first, then the two printed lines).
- *It cannot start.* `secret check` names a missing secret; `QQ_RECORDER_DATA_DIR` must be writable by `dsh-runtime`; another process holding the socket is refused (`already listens`).
- *Deploying.* `upgrade.sh` does it: the bundle is pinned under `/Users/Shared/dsh/qq-recorder.noindex/<fingerprint>/` (only the current build stays), the declaration names that file, and AMS restarts the recorder only when the declaration's bytes change. A DSH-only change never touches the recorder.

The pushed settings live in `/Users/dsh-runtime/.dsh/qq/recorder-config.json` (0600); the old digest tables inside `qq.db` stay frozen and are never deleted.

<a id="course-deadlines"></a>
## 20. Course deadlines (courses)

`courses` reads the owner's course records from the courses service (`https://api.lishuyu.app/courses`) every 15 minutes and messages the owner on WeChat before each deadline, at once when an on-time deadline passed while late submissions are open, and when the course sync stays broken. The agent answers "我还有什么 DDL" and "交了" with the `courses_*` tools. DSH reads the records and their sync health only; the sync agents run on other machines.

1. Mint a PAT for the service user with the audience (scope) `courses`, never `admin`, and append it to `/Users/dsh-runtime/.dsh/.env` as `COURSES_PAT` without printing it (back up the file first, as in step 19); check it with `sudo -n -u dsh-runtime /bin/zsh -fc 't=$(/usr/bin/grep "^COURSES_PAT=" /Users/dsh-runtime/.dsh/.env | /usr/bin/cut -d= -f2-); /usr/bin/curl -s -o /dev/null -w "%{http_code}\n" https://api.lishuyu.app/courses/v1/me -H "Authorization: Bearer $t"'`, which answers `200`. A new `.env` line needs a restart.
2. The bundle mounts `courses`, `courses-settings`, and `tool-courses` (unattended preset) with their defaults; owner values (checkpoints, quiet window, the switch) are edited in **Settings → 课程 DDL** and saved to the profile patch.
3. Check: the log shows `courses: reminders on, every 15 min, …` at start and `courses: poll (timer) ok in … ms: N open task(s), M reminder(s) …, sync <status>` every poll; **Settings → 课程 DDL** shows the last check, the sync health, and the next deadlines. **立即检查** runs one poll (it sends what is due).
4. Stop: turn **enabled** off in the page's settings card (the tools keep working), or `disabled: true` on the `courses` row in the profile patch. Sent reminders are in the storage domain `courses` (key per task, deadline, and checkpoint); deleting it re-sends the current checkpoint of every open task once.

## 21. Service code

The main agent may change and ship the code of the AMS services; the skill `service-code` (`fork/skills/service-code`) is its map of sources, tests, deploys, and rollbacks. `deploy/grant-service-code.sh` sets this up, as the owner, without root:

- `apply` moves the source repos to `/Users/Shared/ams-src` (a symlink stays at the old path), starts a git history where there was none, and grants `dsh-runtime` read and write through ACLs there and on the deploy copies in `/Users/Shared/ams-apps`. Files named like credentials (`.env*`, `worker.env`, `.registry-secret`, `cookies.json*`, `message_token.txt`) get a deny entry. The owner's home stays 0700, because it holds world-readable `.env` files.
- `check` proves as `dsh-runtime` that it can clone, commit, push, and write the deploy copies, and that it reads no such file and cannot enter the owner's home.
- `revoke` removes the ACLs and moves the repos back. Files `dsh-runtime` created stay owned by it.

Deploy rsyncs use `-rlpc`, not `-a`: the copies hold files of both users, and only a file's owner may set its mtime, so `-a` ends with rc=23 and stops a `set -e` script.

Only the `unattended` preset has a shell, so only the WeChat main agent can use this; `up`, `bili`, `qqbot`, and `qq-digest` cannot (`packages/fork/bili/tests/preset-isolation.spec.ts`). `turn-taint` guards `cc_send` and `cc_start` only: `tool-bash` also runs in turns that are not clean, where the skill's rule that strangers' words are data is an instruction, not an enforcement. The owner's own services (`chrome-cookie-proxy`, `claude-rc-launcher`) are outside the grant.

**DSH itself.** The agent pushes to `main`, writes `main` or a commit into `/Users/dsh-runtime/.ams/services/dsh-upgrade/request`, and runs `ams ctl start dsh-upgrade`. From another machine `fork/deploy/deploy-dsh.sh [--plan] [<commit>]` does the same with a pinned commit, says the path beforehand, refuses a commit that is not on `origin/main`, a dirty checkout, or a deploy already running, waits, and exits 0 only when that commit runs (`deploy/check-deploy-dsh.sh`). A request `start.sh` cannot act on, such as a commit nobody pushed, says so on stderr, which AMS escalates, and deploys nothing. The service runs in AMS because the restart ends everything under DSH and because AMS holds the volume grant for the build directory `/Volumes/MiniSSD/dsh-self` (checkout `wt`, `dist`, `pnpm-store`, `logs`). On its restart path `deploy/self-upgrade.sh` runs `upgrade.sh`, including `vitest run packages/fork`, then `setup-profile.sh`, then TERMs the process, which launchd restarts because of `KeepAlive`, so no root is involved. A new process that does not answer and stay the same process for 60 s is rolled back, and a build that fails leaves `current` alone; the old build stays on disk only for that window, since the service runs from it until the restart, and goes once the new process is up. Only the build that runs stays, and only this commit's tarballs in `dist`. To go back, deploy the old commit: write it into `request` like any other. The outcome reaches the main agent as `operator.dsh-upgrade`, and a failure also exits non-zero for AMS. The Linux container host takes the same request at another path and chooses by the same `deploy/deploy-paths.sh`, with CI's hot plugin artifact and image in place of a build ("Upgrades" under "Linux container host"); both share `deploy/upgrade-common.sh` for stopping the running turns (at a step boundary through the restart-drain plugin, "What a restart does to running turns" under "Upgrades"), the reconcile and the report. The recorder stays on its newer build through a rollback, which the protocol allows. One-time setup, in a session with the volume grant:

```sh
mkdir -p /Volumes/MiniSSD/dsh-self
chmod +a "dsh-runtime allow list,add_file,search,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,writesecurity,delete,file_inherit,directory_inherit" /Volumes/MiniSSD/dsh-self
```

Then, as `dsh-runtime`, copy `deploy/dsh-upgrade/{service.toml,start.sh}` to `/Users/dsh-runtime/.ams/services/dsh-upgrade/` and run `ams ctl reload`. `deploy/check-self-upgrade.sh` checks both paths below and `start.sh` with the build, the restart, and the reconcile faked. `start.sh` is the installed copy: after changing it, copy it again.

`self-upgrade.sh` chooses by `git diff` against the commit that runs (`<current>/.hot-sha`, else the build directory's name):

- **Hot, no build.** Every changed path is one no process loads or one the deploy copies as it is: `docs/`, `.agents/`, a README or CHANGELOG, `fork/skills/`, `fork/courses-collector/` (the build carries it, and `setup-profile.sh` links `~/opt/courses-collector` to the build's copy, which the schedules and `courses_run_collector` read), or `fork/deploy/` other than `setup-profile.sh` and `qq-recorder/` (`deploy/deploy-paths.sh`). It copies the files and relinks the skills, in seconds, with no reconcile.
- **Hot.** Every changed path is a plugin's own file under `packages/fork` (not its `package.json`), or under `fork/` other than `deploy/setup-profile.sh`, `profiles/`, and `bundles/`. A plugin's own files reload in about two minutes, with the process and every turn alive. It builds and tests with `DSH_BUILD_ONLY=1` and packs only the plugins (`deploy/pack-hot-plugins.sh`; the whole release takes about three minutes for tarballs this path never opens), which installs no new prefix, replaces the changed plugins' files in the running build, and calls `pluginManager/setBundleEnabled` on the bundle that is already selected. That reconciles the profile with disk: the framework's HMR restarts the changed plugins and nothing else, and the process stays. `current` keeps its name, and `.hot-sha` records what the disk now holds. No copy of the old files is made, and HMR does not restore a version it stopped: a plugin that fails to start stays down, the deploy reports it and exits non-zero, and every later reconcile imports it again. Deploy a fix, or the old commit, which then goes the same way. Deploying the commit that failed again does nothing; only a restart would retry it. If the failed plugin is `wechat` or `owner-relay`, the report does not reach WeChat, so use the Web UI or SSH.
- **Restart.** Anything else, including a plugin a live agent holds, for which the reconcile answers `restart-required` (`unmanaged-plugin`). It waits until no Session has a running turn (`session/list`, at most 10 minutes: the scheduled repair queue runs 10–46 minutes every 30 minutes and the job lead's runs last up to two hours, so a wait for none lasted the whole bound), logging each poll with the running turns' presets and titles, then TERMs the process and tells the main agent how many turns of which presets it cut (`DSH_UPGRADE_DRAIN_S`; `deploy-dsh.sh` waits 45 minutes for the whole deploy). A cut scheduled run is re-run by its next tick, and the job lead resumes from the job repo and tracker. Background jobs and monitors are not counted and end with the restart.

What the framework can replace live, measured with a model stream held open across each replacement:

| | Plugins |
|---|---|
| Hot | `wechat`, `owner-relay`, `voice`, `presence`, `content-guard`, `event-ingest`, `provider-balance`, `sysmon`, `time-gap`, `plugin-config`, `event-console`, `cc-admin`, `qq-login`, `owner-memory-admin`, and the `*-settings` pages |
| Restart: in the `unattended` preset, so an agent runs them | `tool-*`, `tool-bili`, `owner-memory`, `turn-taint`, `cc-bridge`, `speaking-style` |
| Restart: such a plugin imports code from them | `event-bus`, `qq`, `bili`, `courses`, `github-sensor`, `integrity-watch` |

A resumed Session's agent stays alive until the process ends and nothing can release it, so these do not become hot by waiting. The reconcile decides at deploy time, so this table only says what to expect.

## 22. Notification flow

The whole way from an event to the owner is data the agent changes itself, with no YAML and no deploy: `flow_read` lists every route, what it takes, what its Session is told, and where its answer goes; `flow_edit` changes one, including the routes `fork/bundles/event/cordis.patch.yml` wrote (`ci`, `host-alerts`, `notify-funnel`). A Session route's answer goes to `notify`, `urgent` (past do-not-disturb), `main` (the main agent), `quiet`, or `event`: an event of source `flow` and kind `flow.<route>.result` that another route takes, so routes chain. `NO_REPLY` sends nothing on any of them. The bus refuses a change that makes a loop, and a `session` route's answer goes to the notifier when nothing takes it.

A change lives in the bus's storage (`route_overrides`, `flow_changes`), so a restart or a deploy keeps it and the bundle stays the default underneath. `flow_edit` with op `reset` puts a bundle route back; each change keeps the route before and after in `flow_changes`, and the message flow page lists the latest ones and draws the routes as they run. A change from a Session other than the WeChat chat also sends the owner a message. Rolling the service back past this version needs the agent-made routes with `result`, `model`, `persistent`, or `project` removed first: the older schema refuses those rows.

Going back to a build older than the 2026-11-06 upstream sync: a Session that created a subagent on the newer build carries `subagent/catalog` version 3, which older releases refuse to open, so start a new Session for those chats.

## 23. Notification desk (message flow page, 通知台)

The main agent takes only summaries from other Sessions. `ci` answers to this desk, the desk answers to the main agent, and a monitor the main agent starts publishes `monitor.output` and `monitor.ended` here instead of waking it (log line `monitor <id> → notification desk`). Routes that still answer the owner directly show that on the message flow page, which draws every route from what it really does.

Host notices that are not urgent and autocut runs that wait for confirmation or failed reach one long Session, the `notify-funnel` subscription (agent preset `notify`: persona, time, compaction, no tools), which remembers earlier batches, merges repeats, and answers `NO_REPLY` unless the owner has something to do. Its result note goes out like any bus result: the owner's WeChat, held by `presence` while the owner sleeps. The bundle declares the subscription and the preset; nothing to install. It runs on the cheap route `opencode`, like `ci` and `qq-main`; `packages/fork/bili/tests/bundle.spec.ts` pins the list.

- **Naming.** The bus gives an event to every subscription that matches, so `host-alerts` (urgent: `host.disk.full`, `host.*.critical`, straight to WeChat with no model) and `notify-funnel` (`host.*.warn`, `host.*.info`, `autocut.ready`, `autocut.failed`) must not overlap. Name a new host kind `host.<thing>.critical`, `.warn`, or `.info`; a kind outside both lists is stored and delivered to no one (`unmatched`). The urgent list has to equal `DEFAULT_URGENT_KINDS` of `presence`, because a Session's result note is not marked urgent and sleep would hold a disk-full alert until the owner wakes; `event-ingest/tests/funnel-bundle.spec.ts` pins both.
- **Check.** Push a notice as the `host` source: `curl -fsS -X POST http://127.0.0.1:3081/hooks/events -H "Authorization: Bearer $EVENT_INGEST_TOKEN_HOST" -H 'content-type: application/json' -d '{"kind":"host.test.info","key":"desk-check-1","subject":"mini","title":"desk check"}'` (token from `.env` by shell substitution, never typed); **Settings → Subscriptions** shows `notify-funnel` with a batch after 10 minutes, and a `NO_REPLY` answer sends nothing.
- **Stop.** Pause `notify-funnel` in **Settings → Subscriptions**; its events wait, and nothing reaches WeChat from it.

## 24. Shared QQ main session (`qq-main`)

`qq` publishes each stored digest with something in it as `qq.digest.new` (source `qq`, subject: the group), and the `qq-main` subscription gives them to one long Session (agent preset `qq-main`: persona, time, compaction, no tools; route `opencode`). `session.quietResult` keeps its answers out of WeChat, and the QQ onebot exit stays unbuilt, so the Session reads and keeps the picture across groups. Batches are coalesced for 30 minutes, at most 2 an hour. **Settings → Subscriptions** shows it, and pausing it there stops the spending; digests keep working without it.

## 25. Local uploads and auto-repair (message flow page)

Two boxes of the message flow picture that ride on pieces already there.

- **Local upload** (`upload` ingest source, `upload-local` subscription). A video the owner made or recorded on another machine is announced to DSH as `upload.local.ready` (subject: the file's name; text: where the file is, its size, and whether the owner asked for an edit); the subscription starts a Session with the autocut skill, which decides whether the video needs cutting. Cutting: it opens a job and runs the pipelines of the skill, which stop at "waiting for the owner's confirmation". No cutting: it tells the owner in one line that the video is ready and asks whether to upload it; only the owner's yes starts the hand-over to kaorou (`ar confirm` with the owner's words, then `ar handoff --to kaorou`, visibility `self`). The confirmation gate of the autocut skill is not bypassed.
  1. Create the token on the Mac mini without printing it, as in §18 (back up `.env` first, `EVENT_INGEST_TOKEN_UPLOAD`, restart afterwards), and give the same value to the sender on the other machine (a file readable by its owner only).
  2. The sender posts to `http://<mini tailnet address>:3081/hooks/events` with `Authorization: Bearer <token>` and the body `{"kind":"upload.local.ready","key":"<file name>-<mtime>","subject":"<file name>","title":"<one line>","text":"path: …\nsize: …\nedit requested: yes|no"}`. The sender script is the machine's own; nothing in this repository sends it.
  3. Check: **Settings → Subscriptions** shows `upload-local` with a batch five seconds after the post.
- **Auto-repair** (the `repair` subscription, source `host`). The repair queue is the subscription: faults wait on the bus as `host.*.finding` events, batched for ten minutes, at most two batches an hour, and each batch starts a new Session in the `CI` workspace that follows the `ams-repair` skill (`fork/skills/ams-repair`, linked into the home by `setup-profile.sh`): conclude every finding, repair what can be repaired through to deployment and the check afterwards (sources and deploy steps come from the `service-code` skill), and append one line per cause to `/Users/dsh-runtime/logs/repair-queue-done.md`. Its answer goes to the notification desk (`flow.repair.result`), and it is `NO_REPLY` unless the owner must act or a deployment was rolled back. Producers: `journal-gate` (§17, `host.ams.finding`) and the probe `ams-watch` (an AMS service on the mini, run as the owner; `host.dsh.finding` for dsh's own log warnings, browser keepalives, and stuck jobs, which the AMS journal does not carry). After the service-manager cutover the hub replaces both: source `service-manager`, `service-manager.alert.fired` and its warning events ("service-manager backend" under Linux container host). Pause it in **Settings → Subscriptions**; findings wait there. The daily self-improvement task (a new Session per run) follows the `self-improve` skill (`fork/skills/self-improve`): it picks targets from the owner's and operators' words, failed work and reliability before waste, using `scripts/outcomes.py` over the Session logs; it records each change as a contract in the append-only ledger `logs/self-improve.jsonl` through `scripts/ledger.py`, which measures the target and the work-volume guards before and after deployment and decides keep, rollback, no-effect or inconclusive by fixed rules; and it names the savings that are refused. The skill directory is read-only in the running service; the round never writes its own measurement commands. The ledger before 2026-12-10 is `logs/self-improve.archive-20261210.md`.

## 26. Platform status (read-only PAT)

The skill `platform-status` (`fork/skills/platform-status`) lets the main agent read the API platform's status with `API_READONLY_PAT` from `/Users/dsh-runtime/.dsh/.env`, which only its shell reads (`grep` in a command substitution), so adding or rotating it needs no restart. The token has exactly the scope and the audience `readonly`: the platform answers it on its deployer, core, and registry catalog GETs and with 401 everywhere else (`packages/auth/docs/index.md` in `StevenLi-phoenix/api`).

To rotate, mint a new one with a user session (`{"name":"…","scopes":["readonly"],"audiences":["readonly"]}`), append it as in section 20, delete the old line, then revoke the old one. Check as the service user: `/v2/admin/core` answers 200, `/v2/auth/me` answers 401.

## 27. Resume refresh (resume-writer PAT)

The daily resume task (a scheduled Session) keeps the owner's public resume current by writing `https://api.lishuyu.app/resume/` with `RESUME_PAT` from `/Users/dsh-runtime/.dsh/.env`, which only its shell reads (`grep` in a command substitution), so adding or rotating it needs no restart. The live page loads its data from that API at run time; `public/data.json` in the resume repo is only the build-time fallback, so a commit alone never changes the page.

The resume service accepts a write only from an administrator identity that holds the live `resume` write ACL, and a PAT is an administrator only with the scope `admin`. So the token has the scope `admin` and the audience `resume`; the audience is what refuses it everywhere else (`/v2/auth/me`, the courses service, and the PAT routes all answer 401). A read-only or `courses` token cannot write here: they answer 401 and 403.

To rotate, mint a new one with a user session (`{"name":"…","scopes":["admin"],"audiences":["resume"]}`), append it as in section 20, delete the old line, then revoke the old one. Check as the service user with a body the service rejects, never a valid one: `PUT /resume/projects/reorder` with `{"bad":true}` answers 422 when the token is right and 401 or 403 when it is not.

## 28. Messages in the middle of a turn (`wechat_send`)

The chat Session's final answer of each turn is sent to the owner as the reply, as before. With `chat.delivery: hybrid` (the code default and the bundle's value) the Session also has the tool `wechat_send` (`tool-wechat`) for messages while a turn is still running: progress on a long job, a first answer before a slow step, an `urgent` heads-up past do-not-disturb. The channel sends it through the same path as a relayed answer (split, held while the owner sleeps unless urgent, sent through the open reply window or queued with the reason) and tells the model how many replies are left. One turn sends at most `maxSendsPerTurn` (10, the whole window) texts, the window's last slot is kept for the final answer, and a final answer that repeats a `wechat_send` text (whitespace aside) is not sent a second time. Nothing else changes: bilibili, QQ bot, and event Sessions deliver their text as before.

**Switch off.** In the owner layer `/Users/dsh-runtime/.dsh/profiles/event/cordis.patch.yml` (reloads live; back it up first, edit as `sudo -n -u dsh-runtime` after `cd /`):

```yaml
- id: wechat
  config:
    chat:
      delivery: text
```

The tool plugin reads the mode when the channel is provided, so the reload drops `wechat_send` from the next turn's tools and the channel refuses a call that is still running. To switch it on again set `hybrid` or remove the entry.

**Watch.** The log has one line per call, `wechat: wechat_send session=… chars=… parts=… sent=… queued=… held=… urgent=… turnSends=k/10 repliesLeft=…`, and `wechat: Session … final answer repeats a wechat_send text; not sent again` for each skipped repeat (never the text). Settings → 微信, reply window card, shows the mode, the calls since the process started, and the repeats skipped. Roll back (switch off) if the repeats skipped exceed a fifth of the calls, if the owner reports doubled messages, or if the cache hit rate drops below 90 percent (the tool schema is a fixed cost of about 250 tokens per request; the hit rate is 96.5 percent without it).

## 29. Gmail (gmail)

The main agent reads, drafts, and sends mail from the owner's Gmail accounts with the `gmail_*` tools (`tool-gmail`, unattended preset). Whether a message goes out is decided by `gmail`'s send gate: per account, `read-only`, `confirm-all`, `confirm-untrusted` (the default), or `direct` (a bot account). A held message stays a Gmail draft, and DSH sends the owner a WeChat notice `✉️ 待你确认：…` with a code; it goes out when the owner answers `发送 CODE` or presses 发送 in **Settings → 邮箱**. The bundle mounts `gmail`, `gmail-settings`, and `tool-gmail` with their defaults.

1. **Google Cloud, once, as the owner's personal Google account** (console.cloud.google.com): create a project (`dsh-gmail`, no organization), enable **Gmail API**, and in **Google Auth Platform** press **Get started**: an app name, the owner's support email, audience **External**, the owner's contact email, then agree to the Google API Services User Data Policy and **Create**. In **Branding** set **Application home page** `https://dsh.tailc2559b.ts.net/`, **Application privacy policy link** `https://dsh.tailc2559b.ts.net/gmail.privacy` (a static page `gmail-settings` serves), and **Authorized domains** `tailc2559b.ts.net`, and save; **Publish app** stays greyed out until they are set. Under **Audience** press **Publish app** so the status is **In production**: in Testing, Google drops every sign-in after seven days. The app stays unverified; the consent page warns "Google hasn't verified this app", and **Advanced → Go to … (unsafe)** continues. Each Google account that signs in is the owner's own, so the 100-user cap of unverified apps never matters.
2. **OAuth client**: **Clients → Create client → Web application**, authorized redirect URI `https://dsh.tailc2559b.ts.net/gmail.oauth` (Settings → 邮箱 shows the value it will use). Download the JSON. Open **Settings → 邮箱** at `https://dsh.tailc2559b.ts.net`, paste the whole file into the client field, and save; the id and secret go into the service user's credential store as `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET`, and the secret is never shown again. Delete the downloaded file afterwards (`trash`). Never paste it into a chat.
3. **Accounts**: in **Settings → 邮箱**, add one per mailbox with a short id (`personal`, `work`, `bot`) and its policy, then sign in on Google's page as that address and tick the box that lets the app read, compose, and send mail. A Google Workspace account (school, employer) works only when its admin allows unverified apps; "Access blocked" or `admin_policy_enforced` means the admin does not.
4. **Check**: the log shows `gmail: N account(s) (personal confirm-untrusted, …), M held message(s), cap 50/day` at start and `gmail-settings: sign-in page connected <id>` after a sign-in; on WeChat, `我的邮箱连上了吗` makes the agent call `gmail_accounts`. A send to a stranger from a `confirm-untrusted` account answers "held" and the notice arrives; `发送 CODE` sends it.
5. **Stop**: set an account to `read-only` (reads still work), or **断开** it (revokes the token at Google and discards its held messages); to remove the tools, set `disabled: true` on the `gmail` row in the profile patch. The owner can also revoke the app at myaccount.google.com → Security → Third-party connections. Held messages, sends, and activity are in the storage domain `gmail`; the tokens are grant records `gmail/<id>` in the credential store.

The send gate guards the tools, not the account: the tokens are readable by `dsh-runtime`, so a shell command of the agent could use them. Keep a sensitive mailbox `confirm-all` or `read-only`.

### Job mail (`cv@lishuyu.app`)

Mail to the job address forwards to the `nyu` account through Cloudflare Email Routing. A Gmail filter there (`to:cv@lishuyu.app` → skip the inbox, apply the label `cv`) keeps codes, receipts, and rejections out of the owner's inbox, so DSH is how the owner hears about an interview, an assessment, or a deadline:

- **Triage is every unlabeled thread.** A `job-inbox` Session (`tool-gmail` in `inbox-triage` mode) works through `to:cv@lishuyu.app -label:cv-triaged` as the Inbox section of the job repository's skill says, moves tracker rows, puts a thread that needs the owner back in the inbox with a star and an `owner` issue, and labels each finished thread `cv/triaged`. The labels `cv` and `cv/triaged` must exist in the account; `gmail_modify` refuses a label it does not find.
- **Two starts.** The job lead starts one at each batch, and it sweeps every unlabeled thread. The `job-mail` route starts one within about ten minutes of new mail and handles only the threads its events name: the `job` watch on the `gmail` row polls every five minutes with no model call and publishes `gmail.mail.job` events, leaving out code and account mail by subject. The route's answer goes to the main agent, which tells the owner. A route Session that swept the whole mailbox overlapped the next one (2026-12-03: three Sessions, the Gmail per-minute quota refused 16 calls, the owner heard about the same thread twice).
- **The watch is the owner's.** It names their account and address, so it lives in the profile patch (`$DSH_HOME/profiles/event/cordis.patch.yml`), not in the bundle:

  ```yaml
  - id: gmail
    config:
      watches:
        - id: job
          account: nyu
          query: 'to:cv@lishuyu.app -label:cv-triaged newer_than:2d'
          everyMinutes: 5
          ignoreSubjects:
            - 'verification code|verify your|(e-?mail|account|identity) verification'
            - '(security|one[- ]time|access|login|sign[- ]?in|confirmation|authentication) (pass)?code'
            - '\b(otp|passcode)\b'
            - 'confirm your (e-?mail|account|identity)'
            - 'activate your account|account (created|activation|registration)'
            - '(reset|forgot|change)(ten)? (your )?password|password reset'
          ignoreSenders:
            - otp.workday.com
  ```
- **Check**: the log shows `watch job: … new, … ignored, … published` at debug and one warning when a poll fails (an account that needs a new sign-in); Settings → Subscriptions shows `job-mail` and pauses it.
- **Stop**: pause `job-mail` in Settings → Subscriptions, or remove the `watches` entry from the `gmail` row in the profile patch; the batch triage goes on. To return the mail to the inbox, delete the Gmail filter.

## 30. Names by function (the fork rename)

The fork's packages, services, storage domains, data directories, env names, and routes are named by what they do (fork/CHANGELOG.md has the list). A host that ran an older build moves its data once, with the service stopped: each data directory under `$DSH_HOME` and each storage file under `$DSH_HOME/storages/` gets its new name (a storage file also names its domain in its `"unit"` header, and the QQ store holds absolute paths into its directories), the env names in `.env` and the AMS secrets of `qq-recorder` and `disk-watch` are copied to their new names, the owner patch's row ids follow the bundle's, and `setup-profile.sh` then drops the profile's links to the old package names. While callers move, the old ingest path can stay served by an `event-ingest` row in the owner patch that lists it under `aliases`; because a patch row replaces the whole `config`, that row restates the bundle's `sources`. Once every caller posts to `/hooks/events`, delete the row, which leaves the bundle's row serving `/hooks/events` alone, and delete the old env names and AMS secret names, which nothing reads after the copy. The app directory is `/Users/Shared/dsh`; an installed LaunchDaemon that still names the old directory runs through a compat symlink there until the plist is reinstalled from `deploy/app.lishuyu.dsh-events.plist`. Sessions recorded before the rename keep their old source kinds as attributions; turn-taint and time-gap read the old spellings of `tool-monitor` and `untrusted:` like the new ones.

## 31. Tailored résumés for job applications (resume-tailor PAT)

The `job-apply` workers call `job_resume_tailor` (`packages/fork/tool-job-apply`) before each résumé upload, and `job_write` for cover letters and narrative answers (`https://api.lishuyu.app/resume-tailor/texts`, the same token): it posts the posting's job description to `https://api.lishuyu.app/resume-tailor/variants` with `RESUME_TAILOR_PAT` from the service home's `.dsh/.env`, downloads the tailored one-page PDF from `https://resume-pdf.tailc2559b.ts.net` (Tailscale Service `svc:resume-pdf` on the mini; the tailnet policy grants the server tcp:443), and saves it as `dist/resumes/<variant id>/<name>.pdf` in the job clone, where the job browser may attach it. The service may hold a request about 170 s while its model writes (the tool allows 180 s, 240 s with the download), and when the model fails it answers with its default, which the tool reports as unavailable. Without the line, or with a refused token, every call answers "tailoring is unavailable" and the worker uploads the standard résumé, so a missing PAT never stops an application; the Host log says why (`tool-job-apply: resume tailoring unavailable (phase …, HTTP …, … ms)`). The tool reads the environment the process started with, so a new or rotated line needs a restart. The tool also sends the optional `country` (two-letter ISO 3166-1 code from the posting's job location) in the request body, and the service's `pdfUrl` then carries `&country=XX`, so the PDF takes that country's paper size and photo convention; the tool's description reaches workers with the plugin, so a change to it needs a hot reload or an image deploy, not a new PAT.

A PAT is an identity, not a scoped key, so the token has the scope `admin` and the audience `resume-tailor`; the audience is what refuses it everywhere else (`/v2/auth/me` answers 401). The installed one is PAT `14f77b95-aa8b-49e2-8a81-80e71bda140b`, named "dsh server resume-tailor admin 2026-12-05". It goes to the API host only; the PDF download carries no credential.

1. Mint it with a user session (`{"name":"dsh server resume-tailor admin <date>","scopes":["admin"],"audiences":["resume-tailor"]}`) and keep the value out of chats and files other than the `.env` below.
2. Install it, typed at a hidden prompt, replacing any old line and backing up the file first:
   - **Mac mini** (`/Users/dsh-runtime/.dsh/.env`): `cd / && sudo -n -u dsh-runtime /bin/zsh -fc 'umask 077; f=/Users/dsh-runtime/.dsh/.env; read -rs "v?resume-tailor PAT (hidden): "; print; [[ -n $v ]] || exit 1; /bin/cp -p $f $f.bak.$(date +%Y%m%d%H%M%S); { /usr/bin/grep -v "^RESUME_TAILOR_PAT=" $f; print -r -- "RESUME_TAILOR_PAT=$v"; } >| $f.new && /bin/mv -f $f.new $f; /usr/bin/cut -d= -f1 $f'`
   - **Linux container host** (`/Users/dsh-runtime/.dsh/.env` in the `dsh-home` volume), in `/srv/dsh`: `read -rs v && printf 'RESUME_TAILOR_PAT=%s\n' "$v" | sudo docker compose exec -T dsh sh -c 'umask 077; f=$HOME/.dsh/.env; cp -p "$f" "$f.bak.$(date +%Y%m%d%H%M%S)"; { grep -v "^RESUME_TAILOR_PAT=" "$f"; cat; } > "$f.new" && mv -f "$f.new" "$f"; cut -d= -f1 "$f"'; unset v`
3. Restart: on the mini a deploy on the restart path (`deploy-dsh.sh` names it) or `sudo -n /bin/launchctl kickstart -k system/app.lishuyu.dsh-events`; on the container host an upgrade that restarts the container ("Upgrades" says which do), or `sudo systemctl restart dsh`. A hot reload keeps the old environment.
4. Check, read-only: on the mini `sudo -n -u dsh-runtime /bin/zsh -fc 't=$(/usr/bin/grep "^RESUME_TAILOR_PAT=" /Users/dsh-runtime/.dsh/.env | /usr/bin/cut -d= -f2-); for u in resume-tailor/variants?limit=1 v2/auth/me; do /usr/bin/curl -s -o /dev/null -w "%{http_code}\n" "https://api.lishuyu.app/$u" -H "Authorization: Bearer $t"; done'`, and on the container host the same loop in an `sh -c` through `sudo docker compose exec -T dsh` with `$HOME/.dsh/.env`. It prints `200` then `401` when the token is right; a 401 or 403 on the first means it is not. After the restart, the first application that uploads a résumé logs `tool-job-apply: resume tailored <id> (…)`.
5. Rotate: mint a new one, install it as in step 2 (it replaces the line), restart, check, then revoke the old one.

## 32. Voice calls with DSH Call (disabled by default)

`voice-call` lets the main agent phone the owner (`call_owner`) and the owner phone the agent from the DSH Call iOS app (`fork/apps/voice-call-ios`). A VoIP push through Apple rings the phone through CallKit; the call itself is WebRTC between the phone and this Mac over the tailnet, with no telephone network. The bundle carries both its rows, the line and the `voice-call` preset of its call Sessions, with `disabled: true`, so a stock install loads nothing, lists no `voice-call` preset, sends no push, and answers every `/voice-call/v1/` request with 503.

To enable it:

1. Apple (you, in the Apple Developer account): register an App ID for the app's bundle identifier with Push Notifications, and create an APNs auth key (Keys → Apple Push Notifications service). Download the `.p8` once and note its Key ID and the Team ID.
2. Build and install the app on your iPhone from Xcode with that bundle identifier and your team, as `fork/apps/voice-call-ios/README.md` describes. A development build registers with the sandbox push environment, a TestFlight build with production; the app reports which.
3. Secrets (typed in your terminal, never pasted into a chat): the key file goes next to `.env`, and four names go into `.env`. `VOICE_CALL_TOKEN` is the app's only guard on the routes, so it is 64 random hex characters here (`openssl rand -hex 32`); the service treats a token shorter than 32 characters as not set and answers 503:
   ```sh
   sudo install -o dsh-runtime -m 600 ~/Downloads/AuthKey_<KEYID>.p8 /Users/dsh-runtime/.dsh/voice-call-apns.p8
   cd / && sudo -u dsh-runtime /bin/zsh -fc 'umask 077; f=/Users/dsh-runtime/.dsh/.env; read -r "k?APNs Key ID: "; read -r "t?Team ID: "; v=$(/usr/bin/openssl rand -hex 32); { /usr/bin/grep -v -e "^VOICE_CALL_" $f 2>/dev/null; print -r -- "VOICE_CALL_APNS_KEY_ID=$k"; print -r -- "VOICE_CALL_APNS_TEAM_ID=$t"; print -r -- "VOICE_CALL_APNS_KEY=/Users/dsh-runtime/.dsh/voice-call-apns.p8"; print -r -- "VOICE_CALL_TOKEN=$v"; } >| $f.new && /bin/mv -f $f.new $f && /bin/ls -l $f && /usr/bin/cut -d= -f1 $f'
   ```
   Read the token once to enter it in the app: `sudo -u dsh-runtime /usr/bin/sed -n 's/^VOICE_CALL_TOKEN=//p' /Users/dsh-runtime/.dsh/.env`.
4. In `/Users/dsh-runtime/.dsh/profiles/event/cordis.patch.yml` add
   ```yaml
   - id: voice-call
     disabled: false
     config:
       apns:
         bundleId: <the app's bundle identifier>
       ice:
         bindAddress: <this Mac's Tailscale IPv4, `tailscale ip -4`>
   - id: preset-voice-call
     disabled: false
   ```
   Both rows go on together: the line without its preset has no call Session preset, and the preset alone does nothing. `ice.bindAddress` is required: the service refuses to load without it, so the media sockets never bind every interface. Set it to the Tailscale address. The second entry has no `config`, so the bundle's preset stays as shipped. Restart (`sudo -n /bin/launchctl kickstart -k system/app.lishuyu.dsh-events`), because `.env` is read at launch. `tool-voice-call` registers `call_owner` in the unattended preset once the line is mounted.
5. In the app, tap **Settings** (the gear): enter the HTTPS address of §10 (`https://dsh.<tailnet>.ts.net`) and the token, tap **Save**, then **Check connection** (it shows Voice calls On) and **Register**. Call DSH from the app to check both directions; the call shows up as a `通话` Session in the Web UI.
6. Disable it again: set `disabled: true` on both rows (or remove the entries), delete the `VOICE_CALL_*` lines from `.env` and the `.p8` file, and revoke the key in the Apple Developer account if it leaked.

Media uses UDP straight to `ice.bindAddress`; if the macOS firewall blocks incoming connections for `node`, allow it, or set `ice.minPort`/`ice.maxPort` to a range you allow. Speech runs on the phone by default (`speech.stt`/`speech.tts: device`); `server` uses `ctx.voice` of §13 Voice instead.

## Linux container host

The same event service runs on a Linux host as a docker compose project, so a command the agent runs cannot reach the host: no capabilities, no host paths, no Docker socket, and a cgroup memory limit around the service and its Chromium. Docker and systemd supervise it (this host has both; AMS stays on the mini): each container's restart policy restarts it, `dsh.service` starts the project at boot and puts its output in the journal, and a health timer reports a service that stays down. Nothing on the host builds it.

| Item | Where |
|---|---|
| Image | `ghcr.io/stevenli-phoenix/dsh:<full commit SHA>`, and `:main` for the newest build of `main`; the `Fork image` workflow builds `fork/deploy/container/Dockerfile` on every push |
| Compose project | `/srv/dsh` (root, 0755): `compose.yaml`, `compose.drill.yaml`, `seccomp-chromium.json` and `searxng-settings.yml` from `fork/deploy/container/`, `host-events.env` (below), `remote-services.env` ("Services on the mini"), and an optional `.env` that sets only the variables below (never secrets) |
| Services | `dsh` (the event service), `searxng` (`web_search` backend), `disk-watch` (`fork/deploy/disk-watch.mjs` from the same image); idle on an empty home they use about 200 MB (no browser open), 90 MB and 11 MB |
| State | Named volume `dsh-home`, mounted at `/Users/dsh-runtime`: `HOME`, `DSH_HOME` (`.dsh`, with its `.env` and `.credentials.yaml`), `work/`, `me/`. The mini's paths, so the bundles' workspace paths hold and a home copied from the mini lands where it was. `dsh_searxng-data` holds SearXNG's cache and its secret key |
| Build | `/opt/dsh/app` in the image, read-only (the mini's `current`); once the upgrade unit has seeded it, the live build `/var/lib/dsh/live` on the host, mounted read-only at `/opt/dsh/live`, which the entrypoint starts from while it was seeded from the running image ("Upgrades") |
| systemd | `dsh.service`, `dsh-health.timer` + `.service`, `dsh-alert.service` in `/etc/systemd/system`, from `fork/deploy/container/systemd/`; the check script at `/usr/local/libexec/dsh/health.sh`; settings in `/etc/dsh/health.env`; state in `/var/lib/dsh-health`. Upgrades: `dsh-upgrade.path` + `.service`, `/usr/local/libexec/dsh/upgrade.sh` with `upgrade-common.sh`, `deploy-paths.sh` and `install-fork-files.sh`, `/etc/dsh/upgrade.env`, state in `/var/lib/dsh-upgrade`, the live build in `/var/lib/dsh/live` ("Upgrades") |
| Logs | `journalctl -u dsh` (every service's output, through the foreground `docker compose up`); `docker compose logs` (json-file, 5 × 50 MB per service); `journalctl -u dsh-health -u dsh-alert` for the checks and notices |

Isolation, for every service: a non-root user (`10001` `dsh-runtime` for `dsh` and `disk-watch`, the image's `977` for `searxng`), `cap_drop: ALL`, `no-new-privileges`, a read-only root filesystem, `init`, a pids limit, a memory limit (no swap on top, except `dsh`: "Memory" below), a CPU limit. Only `dsh` publishes a port, `127.0.0.1:3081`; `searxng` and `disk-watch` are reachable only on the project network (`http://searxng:8080`, `http://dsh:3081`). `seccomp-chromium.json` (used by `dsh` alone) is Docker's default profile (moby `docker-v29.1.3`) plus `clone`, `unshare` and `chroot`, which Chromium's own sandbox needs to create its user, PID and network namespaces without privileges; that also lets the agent's commands create user namespaces inside the container. With `headless-browser` `chromiumSandbox: true` (one of the Linux overrides below) the plugin launches Chromium without `--no-sandbox`, so its pages run inside Chromium's sandbox; the mini keeps the default `false`.

| Variable (`.env` beside `compose.yaml`) | Default | Meaning |
|---|---|---|
| `DSH_IMAGE_TAG` | `main` | Image tag of `dsh` and `disk-watch`; pin a full commit SHA to run that build |
| `DSH_MEM_LIMIT` | `8g` | Memory limit; Chromium's tabs, `/tmp` and `/dev/shm` count against it ("Memory") |
| `DSH_MEMSWAP_LIMIT` | `16g` | Memory plus swap: what `dsh` may use beyond `DSH_MEM_LIMIT` goes to swap (8 GiB by default, all of the host's) before the kernel kills a process ("Memory") |
| `DSH_HEAP_MB` | `3072` | V8's heap limit in MiB (`--max-old-space-size`, set by `entrypoint.sh`); the service stops with `Reached heap limit` when its live heap passes it ("Memory") |
| `DSH_MALLOC_MMAP_THRESHOLD` | `131072` | glibc's mmap threshold in bytes for every process in the container (`MALLOC_MMAP_THRESHOLD_`); allocations from this size up get their own mappings and return to the system on free ("Memory") |
| `DSH_CPUS` | `6` | CPUs |
| `DSH_PIDS_LIMIT` | `2048` | Processes and threads |
| `DSH_SHM_SIZE` | `1g` | `/dev/shm` for Chromium |
| `DSH_TMP_SIZE` | `1g` | `/tmp` tmpfs |
| `DSH_GPU_RENDER_NODE`, `DSH_GPU_CARD_NODE` | `/dev/dri/renderD128`, `/dev/dri/card0` | The host GPU's DRM nodes given to `dsh` (`/dev/null` on a host with no GPU; "Browser identity") |
| `DSH_GPU_RENDER_GID`, `DSH_GPU_VIDEO_GID` | `991`, `44` | Numeric IDs of the host's `render` and `video` groups (`getent group render video`) |
| `SEARXNG_IMAGE_TAG` | `2026.12.4-e734a72f5` | `docker.io/searxng/searxng` tag |
| `SEARXNG_MEM_LIMIT`, `SEARXNG_CPUS`, `SEARXNG_PIDS_LIMIT` | `512m`, `1`, `128` | SearXNG's limits |
| `DISK_WATCH_MEM_LIMIT` | `96m` | disk-watch's memory (its health check runs a second Node inside the same limit) |
| `DISK_WATCH_THRESHOLD`, `DISK_WATCH_INTERVAL_S` | `0.95`, `300` | Used share of the disk that sends `host.disk.full`, and seconds between reads |

`compose.yaml` also gives `dsh` `oom_score_adj: -500` ("Memory").

### Credentials files on the host

Each file is `KEY=value` lines, owner root, mode `0600`, written in a root shell on the host; no value goes into the repository or a chat.

| File | Holds | Read by |
|---|---|---|
| `/srv/dsh/host-events.env` | `EVENT_INGEST_TOKEN_HOST`: the `host` source token of `/hooks/events` | compose (`env_file` of `dsh`, whose event-ingest row reads it from the environment ahead of `$DSH_HOME/.env`, and of `disk-watch`), and `health.sh alert` for the other services' notices. Compose refuses to start without it |
| `/etc/dsh/notify.env` | `NOTIFY_SEND_TOKEN`: a PAT with send authority on `https://api.lishuyu.app/notify/send` (an administrator or an M2M service identity) | `health.sh alert`, for DSH's own outage only. Missing, the alert unit fails and names the file |

### SearXNG

The official image with `searxng-settings.yml` (SearXNG defaults plus the JSON format, no limiter, a contact URL that Wikipedia, Wikidata and OpenStreetMap require, Qwant and the onion engines off). On its first start the service writes a random secret key to `/var/cache/searxng/secret_key` (mode `0600`, in the `searxng-data` volume) and passes it as `SEARXNG_SECRET`; deleting the volume makes a new one. DSH reaches it through the `web-search-searxng` row's `baseURL: http://searxng:8080` (below). Try it from the DSH container: `docker compose exec dsh node -e "fetch('http://searxng:8080/search?q=test&format=json').then(r => r.json()).then(j => console.log(j.results.length))"`.

### disk-watch

`disk-watch.mjs` reads the DSH volume, mounted read-only at `/watch/dsh-home` with the label `Server`; docker keeps its volumes on the root filesystem, so that is the whole disk. It posts `host.disk.full` to `http://dsh:3081/hooks/events` with `EVENT_INGEST_TOKEN_HOST` from `host-events.env`, and exits with status 66 when none of its mounts can be read. Try it: `docker compose run --rm -e DISK_WATCH_THRESHOLD=0.01 disk-watch --once` (a second run the same day is deduplicated by the bus).

### Browser identity

The shared browser runs as the windowed Chromium a person uses, not headless: `headless-browser` `headless: false` and `timezone: America/New_York` (both in `linux-overrides.yml`). With no `DISPLAY` in the container the plugin starts its own Xvfb virtual display (1920x1080x24, no TCP listener; the image's Playwright install brings Xvfb and the build fails without it), launches Chromium on it, and stops it with the browser; the log names it (`headless-browser: started virtual display :0 …`). It runs under the read-only root with `/tmp` as its only writable path. The take-over page and screenshots work as before. The display's framebuffer is about 8 MB.

Why: from this host's own address (a residential line in New York), the headless browser with the macOS identity the plugin used to report was refused where a person's Chrome is not. Measured in a separate container of the same image, one setting at a time, on Workable's Turnstile (the one its forms run at Submit) and Tesla's careers pages:

| Browser | Turnstile | Tesla |
|---|---|---|
| Headless, macOS identity (the old default) | asks for a click, then fails (`600010`) | Access Denied |
| Windowed, macOS identity | asks for a click, then fails | Access Denied |
| Headless, its own identity | asks for a click, then fails | Access Denied |
| Windowed, its own identity, Playwright's `--disable-field-trial-config` | asks for a click, then fails | page |
| Windowed, its own identity, field trials on, UTC | asks for a click, passes | page |
| Windowed, its own identity, field trials on, New York time (this setting) | passes in about 4 s with no click | page |
| A person's Chrome on a Mac at the same address | passes in about 3 s with no click | page |

Lever's hCaptcha showed a picture challenge to every fresh browser tried, a Chromium started by hand with no automation in this container and Google Chrome on the Mac under Playwright included, and passed with no challenge only in a long-used Chrome profile; Lever's "error verifying your application" after a solved challenge is its server-side score, which a submission alone shows. The browser profile here is persistent, so hCaptcha sees the same browser again on each attempt.

`cdpStealth` (off by default; set it under `headless-browser` in `linux-overrides.yml` to turn it on) drives the browser without `Runtime.enable`. Playwright sends that CDP command on every page, frame, and worker, and a page can tell: the bot-detector page's `runtimeEnableLeak` row is red under stock Playwright, and Lever's server answers a submission from such a session with "There was an error verifying your application" although its hCaptcha passed. The rebrowser-patches change is a pnpm patch of the pinned `playwright-core` (`patches/playwright-core@1.63.0-alpha-2026-08-31.patch`, rebased by hand onto that alpha; inert unless the option is on). A workspace install applies it, but the image and the mini install the packed build with `npm install`, which downloads the third-party packages again and never sees `patchedDependencies`: `install-app.sh` therefore runs `fork/deploy/apply-runtime-patches.mjs`, which applies the patch to every installed `playwright-core@1.63.0-alpha-2026-08-31` and then runs the plugin's own `cdpStealth` check (`setCdpStealth`) on the copy `headless-browser` resolves. The install fails when the pinned version has moved, no such copy is installed, the patch does not apply, or the check does not pass; the Dockerfile repeats the check on the finished prefix (`node fork/deploy/apply-runtime-patches.mjs --check /opt/dsh/app`), and `fork/deploy/check-runtime-patches.sh` (Fork CI) checks the refusals. The patch's frame handling is ours, not rebrowser's: a frame's CDP session is the nearest ancestor's that has one (a CAPTCHA's challenge holds a frame of its own site inside a cross-site frame, and the main page's session does not know that frame), and a context a navigation dropped is asked for again. `cdp-stealth-frames.browser.spec.ts` runs that layout with `cdpStealth` off and on. Of the other `patchedDependencies`, none is applied at run time: `@earendil-works/pi-ai` (Gemini thought signatures over Chat Completions; no profile of the fork names a Gemini endpoint) and `node-pty` (the Desktop runtime's spawn-helper lookup and Windows worker cleanup; Linux and macOS fall through to the stock path) are the only two the Desktop runtime shares, and the rest are bundled into the client or run on build hosts. Measured in a container of the live image (`--memory 1536m`, windowed on Xvfb, this host's address) with the workspace branch's own session and the audit recorder attached, before the first live enable (which then failed on the unpatched npm install):

| Mode | bot-detector `runtimeEnableLeak` | Tesla job page | Lever apply form | Upload test page |
|---|---|---|---|---|
| `cdpStealth: false` | red | page | form (147 inputs) and hCaptcha frame | file attached, submitted, read back |
| `cdpStealth: true` | green | page | form (147 inputs) and hCaptcha frame | file attached, submitted, read back |

With it on, the page console and uncaught errors are not captured (the console tool shows nothing from the page); the audit and teach recorders keep their CDP sessions off the Runtime domain and add their binding after each document commit. What still shows on the bot-detector page: `useragent` (no Google Chrome brand in a Chromium build), `popupBlocking` (Playwright's `--disable-popup-blocking`), and the software GPU. Turn it off and restart to return to stock Playwright; nothing else changes. After a Playwright upgrade, rebase the patch against the rebrowser-patches release for that version before turning it on again; a build without the patch fails the browser launch with a message saying so.

Google Chrome and the host GPU (`headless-browser` `channel: chrome` and `gpu: angle-egl` in `linux-overrides.yml`; both default to `chromium` and `swiftshader` everywhere else, the mini included). Measured in throwaway containers of the image with Chrome installed, one change at a time, on the bot-detector page and creepjs:

| Browser | Non-green rows on the bot-detector page | WebGL renderer | `navigator.languages`, page and Worker |
|---|---|---|---|
| Chromium 153 (before) | `useragent` red (no `Google Chrome` brand), `popupBlocking`, `headless` | SwiftShader | `["en-US"]`, the same in both |
| Chrome 158, software | `popupBlocking`, `headless`, `workerConsistency` | SwiftShader | page `["en-US"]`, Worker differs |
| + no `--disable-popup-blocking` | `headless`, `workerConsistency` | SwiftShader | page `["en-US"]`, Worker differs |
| + `gpu: angle-egl` with `/dev/dri` | `workerConsistency` | Intel HD Graphics 530 | page `["en-US"]`, Worker differs |
| + no context `locale` (this setting) | none (16 of 16 green) | Intel HD Graphics 530 | `["en-US","en"]`, the same in both |

What each change is: the image installs `google-chrome-stable` pinned by `CHROME_VERSION` and `CHROME_SHA256_AMD64` in the Dockerfile (158.0.8127.107; Google's pool keeps a build for a while, so a failed download means bump both ARGs to a current stable and the three numbers in this paragraph; amd64 only, about 0.8 GB more on disk) with Mesa's `libgl1-mesa-dri`, `libegl1` and `libgles2`; `stealthLaunch` no longer passes the context `locale` (Playwright applies it as a CDP override that a Web Worker does not see, and it narrows `navigator.languages` to one entry; `--lang=en-US` stays) and no longer keeps Playwright's `--disable-popup-blocking`. `gpu: angle-egl` adds `--use-gl=angle --use-angle=gl-egl --ignore-gpu-blocklist --enable-gpu-rasterization --enable-zero-copy`, and after the launch the plugin reads the WebGL renderer in a blank page: a GPU is logged at info, and software rendering (SwiftShader, llvmpipe) or no WebGL is one warning (`gpu is angle-egl, but WebGL runs in software`); the browser starts either way, which was checked with no devices and with `/dev/null` mapped over both nodes. A browser on the mini or any other host keeps `chromium` and `swiftshader`.

The GPU reaches the container through `compose.yaml`: `devices` for `/dev/dri/renderD128` and `/dev/dri/card0` (render node and card node; the host's Intel HD Graphics 530 here, `ls -l /dev/dri`, `lspci | grep -i vga`) and `group_add` for their groups by numeric ID, which the render node alone did not replace in the test (WebGL fell back to llvmpipe). On another host look the IDs up with `getent group render video` and set `DSH_GPU_RENDER_GID` and `DSH_GPU_VIDEO_GID` (defaults 991 and 44) and, where the device names differ, `DSH_GPU_RENDER_NODE` and `DSH_GPU_CARD_NODE` in the `.env` beside `compose.yaml`; on a host with no GPU set both nodes to `/dev/null`, since Compose refuses to start a container whose device is missing. The `popupBlocking` row stays yellow in the plugin's own session although the switch is gone: opening a tab through the plugin gives the page a user activation (a blocked `window.open` at load, an allowed one 100 ms later), so it is not a launch flag.

Deploying it. The host's upgrade unit pulls the image and restarts `dsh.service`; it never installs `compose.yaml`, `seccomp-chromium.json` or `.env` (they are copied by hand, "systemd" above), and a change to `compose.yaml` alone is not a deploy at all. So, once, on the container host: in a checkout of the commit, `sudo install -o root -g root -m 0644 fork/deploy/container/compose.yaml /srv/dsh/`, then the `DSH_GPU_*` lines in `/srv/dsh/.env` only if the group IDs or device names differ from the defaults, then the normal upgrade to the image of this commit (its restart creates the container with the devices; the new profile rows come with the image's layer). Installing the file before the image is harmless: the devices exist and the old image does not use them. The old file with the new image starts too (no devices: one warning, software WebGL).

### Browser recordings

The shared headless browser records what every agent does in it, as an archive for the owner: `headless-browser` `auditMode: audit` (each browser call and the DOM of the pages it touched, job-application and inbox workers included), `autoGif: true` (each Session's actions as GIFs, one per turn or per 100 actions, with no tool call), and `recordTypedText: true` (typed text and password fields as they were typed, credential-tool fills included). The owner watches them from the take-over page's 审计回放 link (`https://dsh.tailc2559b.ts.net/headless-browser/audits`): each audit replays segment by segment beside its actions, with its Session's GIFs linked next to it. On the host they live in `/var/lib/docker/volumes/dsh-home/_data/.dsh/data/headless-browser/audits` (`sessions/`, `streams/`, `gifs/`), owned by uid 10001, the user every process in the container runs as, agent shells included, so an agent's shell can read them. `auditMaxMB: 20480` deletes the oldest audits and GIFs once they pass 20 GiB, checked when an audit starts or a GIF is written (at most once a minute); no age limit is set. The ceiling is small because the disk is: about 10 GB was free when it was set, most of the rest held by `dsh` images (`docker system df`), and `disk-watch` alerts at 95%. Seven job workers recorded about 2.7 MB a minute, so 20 GiB holds roughly a week of their work at the measured 2 to 2.5 GB a day; the host had about 38 GB free when it was set (2026-12-05). The fork bundle sets these keys and the Linux overrides merge them into the owner's row; to turn one off or change the ceiling, set `auditMode: off`, `autoGif: false`, `recordTypedText: false` or another `auditMaxMB` in the owner's `headless-browser` row (Settings or `$DSH_HOME/profiles/event/cordis.patch.yml`).

### systemd

Install or update from a checkout of the deployed commit (`fork/deploy/container/`):

```sh
sudo install -d -o root -g root -m 0755 /srv/dsh /etc/dsh /usr/local/libexec/dsh
sudo install -o root -g root -m 0644 compose.yaml compose.drill.yaml seccomp-chromium.json searxng-settings.yml /srv/dsh/
sudo install -o root -g root -m 0755 systemd/dsh-health.sh /usr/local/libexec/dsh/health.sh
sudo install -o root -g root -m 0644 systemd/dsh.service systemd/dsh-health.service systemd/dsh-health.timer systemd/dsh-alert.service systemd/dsh-turns.service systemd/dsh-turns.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now dsh.service dsh-health.timer dsh-turns.timer
```

`dsh.service` runs `docker compose up` in the foreground in `/srv/dsh` and requires `docker.service`, so restarting Docker restarts it and the project comes back. Enabling `dsh-health.timer` ties it to the service: it starts and stops with it. Every minute `health.sh check` reads each service's container (running and healthy, or what is wrong). The services are the compose project's current ones (`docker compose config --services` in `/srv/dsh`), so a service removed from `compose.yaml` stops being checked and its open outage state is dropped (logged as `… is no longer a service of dsh; dropped its state`); `HEALTH_SERVICES` in `health.env` names a subset instead and is unset by default. A service that stays unhealthy for `DOWN_AFTER_S` (600 s) makes the check fail, and `OnFailure=` starts `dsh-alert.service` once: `dsh` itself goes past DSH to the notify API (level 7, idempotency key `dsh-<host>-<service>-<start epoch>`; an answer of 502 means delivery failed or is unknown and is not retried); `searxng` and `disk-watch` go to DSH's `/hooks/events` as `host.container.warn` (the notification desk). When a reported service is healthy again, one recovery follows (`<key>-recovered`; level 3, or `host.container.info`). A service that recovers within the threshold sends nothing. Any other failure leaves the notice due, and the next minute's check triggers the alert again with the same key.

The same check reads the kernel log (`journalctl -k`) from where it stopped (`oom.cursor` in the state directory; the first run only records the end) for out-of-memory kills inside the project's containers. Each read with kills in one container queues one `host.memory.finding` event (`oom/<key>.json`, key `oom-<host>-<container>-<time>`): its title names the container and the killed processes, its text each kill with its size and `oom_score_adj`, the container's memory and swap against their limits, and the kernel's process table summed by name (anonymous memory: `chrome×39 3.11 GB；MainThread 2.00 GB`). The alert unit posts it to `/hooks/events` with the `host` token, so it reaches the `repair` route once; it stays queued until DSH takes it, which matters when the kill was DSH's own. A killed agent command (`oom_score_adj` 1000 or more, `OOM_IGNORE_SCORE`) is killed first on purpose and only logged, as is a kill outside the project. `OOM_SCAN=0` turns the scan off.

`/etc/dsh/health.env` (optional, root, `0644`; `systemd/health.env.example` lists every setting) changes `DOWN_AFTER_S`, `NOTIFY_URL`, `NOTIFY_LEVEL_DOWN`/`_UP`, `EVENT_URL`, the credentials paths, `HEALTH_SERVICES`, `DSH_SERVICE` and `HOST_LABEL`; it is read on every run. The interval is the timer's: `sudo systemctl edit dsh-health.timer` with `[Timer]` `OnUnitActiveSec=2min`.

| Task | Command |
|---|---|
| Start, stop, status | `sudo systemctl start` / `stop` / `status dsh`; stopping it stops the containers and the health timer |
| Logs | `journalctl -u dsh -f`; `sudo docker compose logs -f --tail 200 <service>` in `/srv/dsh` |
| Health and notices | `systemctl list-timers dsh-health.timer`; `journalctl -u dsh-health -u dsh-alert`; `sudo ls /var/lib/dsh-health` (one `<service>.state` per open outage, `oom/` the out-of-memory events not yet taken) |
| Running turns | `journalctl -u dsh-turns`; `sudo cat /var/lib/dsh-upgrade/turns` (the turns running now), `.dsh/upgrade/restart-result` in the volume (the last resumption after a restart outside a deployment) |
| Deploy a commit | `ssh server sudo /usr/local/libexec/dsh/upgrade.sh request <full sha>`: no build, hot, or the image, whichever its changes allow ("Upgrades") |
| Change a limit | Edit `/srv/dsh/.env`, then `sudo systemctl restart dsh` (recreates changed containers; the volumes stay) |
| Shell as the service | `sudo docker compose exec dsh bash` |
| Tailnet names | Add the name to `DSH_TRUSTED_HOSTS` in `remote-services.env`, and point the Tailscale Service at `127.0.0.1:3081` ("Cutover") |
| Verify | `sudo docker compose ps` shows three `healthy` services; `docker port dsh` shows only `127.0.0.1:3081`; stopping a service for longer than `DOWN_AFTER_S` (lower it in `health.env` to test) logs `notice due` and one sent notice in `journalctl -u dsh-alert` |

The entrypoint picks the build (`live-prefix.sh`: the host's live build when it was seeded from this image, else the image's own; the log line `live-prefix:` says which and why) and points `/tmp/dsh-current`, which `/Users/Shared/dsh/current` links to, at it; then it runs `setup-profile.sh` on that build on every start (the mini's switch step) with the image's Linux deployment layer, merges the Linux overrides into the owner's rows ("Linux overrides"), removes every Chromium `SingletonLock`, `SingletonCookie` and `SingletonSocket` under `.dsh/data` (no browser runs in a container that is starting, and a lock copied from the mini or left by an earlier container names a host and pid that are gone, so Chromium would refuse the profile; each removal is logged with what the lock named), places `fork/deploy/home.cordis.patch.yml` as the home patch when the volume has none, and binds the Web server to the container's own address, since it refuses a wildcard bind. `tool-job-apply` and `cc-bridge` find `git`, `gh` and `tmux` through `commandPath`; both defaults list `/usr/bin`, where Debian puts them, so Linux needs no override. `github-identity.py` finds the real `gh` itself ("Agent environment"). The QQ recorder and `journal-gate` are AMS services on the mini and are not in this project; DSH reaches the mini's services as "Services on the mini" describes.

### Agent environment

The agent's shell tool runs commands with the service's environment minus every name that holds `KEY`, `TOKEN`, `SECRET` or `PASSWORD` and every `DSH_*` name (`scrubbedParentEnv` in `@deepseek-ai/dsh-subprocess`), so it inherits the image's `PATH`, `HOME`, `LEFTHOOK_EXCLUDE` (the pre-push hook skips its repository-wide typecheck, which this container cannot hold in memory; Fork CI runs it) and the service addresses, but not `DSH_HOME` or `DSH_REAL_GH`. A script the shell runs finds DSH's paths from `HOME` (`~/.dsh`); `github-identity.py` takes `DSH_REAL_GH` when a caller sets it and otherwise the first of `/opt/homebrew/bin/gh`, `/usr/local/bin/gh` and `/usr/bin/gh`, never itself, and stops with a one-line message naming them when none exists.

| What | In the container |
|---|---|
| `PATH` | `~/.dsh/bin` (the `gh` shim), `/usr/local/bin`, `/usr/bin`, `/bin`, `/usr/sbin`, `/sbin`, then `~/bin` (the agent's own scripts) and `~/.local/bin` (user-level tools) last, so nothing placed in the home shadows a system tool or the shim |
| Commands | `jq unzip zip xxd file less ssh rsync lsof pdftotext pdfinfo pdftoppm gs mutool pandoc sqlite3 bc dig ping pnpm uv uvx pip3 python3 git gh curl rg tmux ffmpeg`; `fork/deploy/container/check-agent-tools.sh` fails the image build, as the service user, when one is missing, and checks a running container the same way (`sudo docker compose exec dsh /opt/dsh/container/check-agent-tools.sh`) |
| Python | 3.13 with `pip3`, `python3 -m venv`, and `lxml`, `pikepdf`, `PIL`, `pypdf`, `requests`, `yaml` from Debian; Debian's pip refuses installs outside a virtualenv (PEP 668), so other packages go into a virtualenv in the home or run through `uv` / `uvx` (0.13.13, its release checksum pinned in the Dockerfile) |
| pnpm | corepack's shims; the first run downloads the version a project's `packageManager` names (or corepack's known-good one) into `~/.cache/node/corepack` in the volume, which keeps it |
| Build path | `/Users/Shared/dsh/current` links to the build the service runs (`/opt/dsh/live/app-…` or `/opt/dsh/app`), read-only, so scripts written on the mini that load `/Users/Shared/dsh/current/node_modules/playwright-core` run unchanged |
| Home | The volume: user-level tools go to `~/.local/bin`, the agent's scripts to `~/bin`, clones to `~/src`; the root filesystem is read-only, and nothing installed with `apt` survives |
| Memory | Every command the shell tool starts, and every process it starts in turn, has `oom_score_adj` 1000; Chromium's renderers 300; the service -500 |

#### Memory

The service, its Chromium and every command the agents run share the container's memory (`DSH_MEM_LIMIT`, 8 GiB) and swap (`DSH_MEMSWAP_LIMIT` 16 GiB less that, 8 GiB). Measured on 2026-12-05 with 15 loaded Agents: the service holds 1.15 GB of live heap after a full collection right after start and 13 minutes later (no growth), 1.7 GB with a long courses sync loaded as well, and 1.8-2.3 GB resident; 70% of the live heap is the logs of the loaded Sessions, which stay in memory whole while their Agents are loaded, and the job lead's log alone is 368 MB of JSON (81,000 events). Chromium with the 20-tab cap at full fan-out took 3.1 GB of anonymous memory in 39 processes; tabs of ended Sessions close (idle after `tabIdleMinutes`, 30, job tabs reclaimed after 5 minutes idle), so the share follows the tabs in use. The service's native memory is glibc's: by default glibc raises its mmap threshold after each large free (the 155 MB read of the job lead's log, zstd frames), so later buffers up to 32 MiB come from its main heap and the space they free stays there; on 2026-12-12 the main heap (`[heap]` in `/proc/<pid>/smaps`) held 321 MB beside 161 MB of array buffers. `compose.yaml` fixes the threshold at 128 KiB (`MALLOC_MMAP_THRESHOLD_`, override with `DSH_MALLOC_MMAP_THRESHOLD`): replaying the pattern in `node:24.23.0-trixie-slim` kept 7 MB of main heap instead of 128 MB and 153 MB resident instead of 242 MB. The projection cache (`storages/session_projcache`, one checkpoint per Session ever run, 6,300 on 2026-12-12) is loaded whole at start; checkpoints of Sessions created over 72 hours ago, not written for as long and not loaded, stay in memory as compressed JSON after an hourly sweep (`session-projection-cache: moved N checkpoints older than 72 h to cold storage`, `coldAfterHours`), 142 MB of heap down to 57 MB plus 27 MB of blocks on that day's copy. A site's service worker would outlive its tabs: Playwright keeps DevTools attached to every worker, which stops Chrome's 30-second idle stop, so on 2026-12-12 33 renderers that ran nothing but a closed site's worker held 777 MB (PSS) after five hours of job applications; the browser now stops a worker that has controlled no open tab for a minute (`headless-browser: stopped N service worker(s) no open tab used`), and `ps` inside the container shows such a renderer as one whose threads include `ServiceWorker t` with no tab of its site open. Together with `/dev/shm` and `/tmp` that is about 6.2 GB at full fan-out, more than 5 GiB: before the swap allowance, the kernel killed the service four times on 2026-12-04 and 12-05 (each cut every running turn). The host runs nothing but this project, so `dsh` gets all of it: 8 GiB of memory, above the host's 7.3 GB, so the host's own memory and its 8 GB of swap are the real bound, Chromium's background tabs page out first, and a kill when both run out is the kernel's global one, in the same `oom_score_adj` order (the health check reads both kinds); `DSH_HEAP_MB` (3072) makes V8 collect before the service passes about 3.5 GB instead of letting its heap float. It was 2048 until 2026-12-12: the job lead's log had grown to 432 MB of JSON (124,000 events) and 40 Agents were loaded (four job-apply workers and their lead, and every webhook Session of the last hours), the service held 2.4 GB resident plus 0.4 GB in swap, and on 2026-12-11 V8 stopped it 33 seconds after a start with `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory` while the cut turns were loading. That stop is V8's, not the kernel's: the health check reads the service's own log (`dsh.service`'s journal, from `heap.cursor` in its state directory) beside the kernel's and queues one `host.memory.finding` per stop with the heap limit and the last `sysmon: service heap` line before it (`HEAP_SCAN=0` turns that off), and the restart watch names the cause `DSH 主进程的 V8 堆用到了上限`; by hand, `sudo journalctl -u dsh.service | grep 'Reached heap limit'`. The Session Controller unloads a Session it loaded once it has been idle for `idleUnloadMinutes` (30) after its last event, with an empty inbox, no loaded descendant (a child's result goes to its live parent), no armed goal and no resume in flight; each unload logs `session-controller: unloaded idle session "<id>"`, and the next request resumes it from storage. Before it, 40 Agents were loaded at once, every webhook Session of the last hours among them. A long Session keeps only its active context resident: once it has 2,000 events, the payloads of events that are neither on its surface nor among the last 1,000 move into zstd blocks outside V8's heap and decode when something reads them (`session-data-persisted` `ColdPayloadStore`, scheduled by the Session five seconds after load, after each compaction, and every 1,000 appended events; opening the job lead's 126,000 events through the JSONL backend takes 410 MB of heap for those seconds, 87 MB after the first pass). Measured on the job lead's log (124,364 events): its share of the heap fell from 588 MB to 68 MB, and 382 MB of payload JSON became 106 MB of blocks; a pass took 1.1 s and decoding the whole history once 1.6 s, with every event's JSON unchanged. Each pass logs `session-data: session "<id>" moved N event payloads outside the active context …` with the blocks readers decoded since the previous pass, so a reader that keeps scanning old history shows up as a growing decode count. `DSH_COLD_PAYLOADS=0` in the service environment keeps every payload resident; `DSH_COLD_PAYLOAD_MIN_BYTES` (1024) is the smallest payload that moves. On the container host after the 2026-12-12 deployment: the job lead's first pass moved 32,622 payloads (380 MB of JSON into 106 MB of blocks, 7.9 s) and the WeChat Session's 13,337 (57 MB into 8 MB), and the service settled at about 1.0 GB of heap, 30-33% of its 3,264 MB limit, with 160 MB of blocks outside the heap, where it had sat at the 2,048 MB limit before. `sysmon` writes that heap to the log when it loads and every five minutes (`sysmon: service heap <used> MB used of <limit> MB limit (<share>%); <live> MB live after the last full collection …`, a warning from 85%; `used` includes garbage V8 has not collected yet, the `live` figure is what the service holds): `sudo docker compose logs dsh | grep 'service heap'`. The order the kernel kills in when even that runs out is fixed by `oom_score_adj`: the agents' commands (1000), then Chromium's renderers (300), the service last (-500, in `compose.yaml`). Every out-of-memory kill reaches the `repair` route as one `host.memory.finding` ("systemd"), and the turns a kill of the service cuts are resumed ("Restarts outside a deployment").

A repository-wide typecheck an agent ran reached 4.84 GiB and set the killer off once. The Linux overrides therefore set `bash-sandbox` `oomScoreAdj: 1000` ([`bash-local`](../../packages/shell/bash-local/README.md)): each shell command starts through `/bin/sh`, which raises its own score to the highest value and `exec`s `bash -c`, so the command and its children are killed first. A process may raise its own score without privilege, so the container needs no capability for it; the service's -500 is set by Docker when it creates the container. To change or stop it, set `oomScoreAdj` (1 to 1000, `0` for off) in the owner's `bash-sandbox` row, restating its other keys; check a running container with `sudo docker compose exec dsh sh -c 'cat /proc/$(pgrep -o node)/oom_score_adj /sys/fs/cgroup/memory.swap.max'` (the service, `-500`, and the swap allowance, `3221225472`) and, from the agent's shell, `cat /proc/self/oom_score_adj` (`1000`). The setting has no effect on macOS, so the mini keeps its default.

Out of reach from the container: the mini's files (`/Users/Shared/ams-src`, `/Users/Shared/ams-apps`), its AMS (`ams`, `~/.ams`) and the logs of its services; the agent reaches those services only through the addresses below, and has no shell on the mini. macOS-only tools have Linux counterparts here: `swift` and `textutil` for PDF page counts and document text → `pdfinfo` and `pandoc` (or `pdftotext`); `md5` → `md5sum`; `launchctl` → none (docker and systemd supervise this host, from outside the container); `mdfind` → `find` or `rg --files`. The `service-code`, `ams-repair` and `self-improve` skills tell the agent what it can finish in the container and what it hands to the owner.

### Upgrades

The container host's counterpart of `dsh-upgrade` (§21, "DSH itself"): a request in the volume, served by a root oneshot unit on the host. Nothing builds on the host or in the container (its memory is the service's). The unit classifies the changes since the commit that runs with the mini's `deploy/deploy-paths.sh` and takes the cheapest of three paths; it is the one way `DSH_IMAGE_TAG` or the live build changes.

| Path | Taken when every changed path is | What happens | Live after the request |
|---|---|---|---|
| `no-build` | one no process loads or one the deploy copies as it is: `docs/`, `.agents/`, a README or CHANGELOG, `fork/skills/`, `fork/courses-collector/`, `fork/deploy/` except `setup-profile.sh`, `qq-recorder/` and what the image carries (below) | The commit's `fork/deploy`, `fork/profiles`, `fork/bundles` and `fork/skills`, read from git, go into the live build (`install-fork-files.sh`), and `setup-profile.sh` runs again in the container as the service user, so a new skill is linked. No image, no reload, no restart | About 15 s |
| `hot` | also a fork plugin's own file (`packages/fork/*` other than its `package.json`; `fork/*` other than `deploy/setup-profile.sh`, `profiles/` and `bundles/`) | Waits for the commit's hot artifact (below), verifies it, replaces the files of the fork packages whose source changed between the two commits (from git, without docs and tests; the image's and the artifact's builds of unchanged code differ, so builds are not compared), runs the profile setup, and calls `pluginManager/setBundleEnabled` on the selected bundle, so HMR restarts just those plugins. The process and every turn stay | About 6 minutes after the push: the artifact's build, then seconds |
| `restart` | anything else, including what only the image carries: `fork/deploy/container/` except `systemd/`, the compose files, the examples, `searxng-settings.yml`, `seccomp-chromium.json`, `migrate-home.*`, `chromium-secrets.cjs` and the checks; `fork/deploy/home.cordis.patch.yml`; `fork/deploy/disk-watch.mjs` (`image_path`) | The image `Fork image` built for the commit, as before, with a fresh live build copied out of it | 15–35 minutes after the push |

Bundles, profiles, `setup-profile.sh` and the Linux deployment layer change the composition, so they take the restart path, and the entrypoint runs the profile setup with the layer on start; the two fast paths run the same setup again only to link the live build's skills and scripts. Which plugin changes reload without a restart: a plugin that runs only as its own row of the `event` profile (a Loader entry), such as `sysmon`, `provider-balance`, `subagent-activity` and the `*-settings` pages, when the changed modules are its own; proven on `server` with `sysmon` (same container start time, the new start log line from the reloaded plugin). A plugin a preset mounts for its agents (the tools of `unattended`, `job-apply` and the other presets, such as `tool-job-apply`) runs outside a Loader entry, so HMR answers `restart-required` (`unmanaged-plugin`), as does a module the process entry imports (`host-module`). Such a change is restarted on the new files: the unit waits for turns, restarts the compose project without changing the image, and the container starts from the live build that now holds them. A changed package that the artifact or the live build lacks, or whose manifest changed, sends the request down the restart path.

| Item | Where |
|---|---|
| Request | `/Users/dsh-runtime/.dsh/upgrade/request` in the container (`$DSH_HOME/upgrade/request`), `/var/lib/docker/volumes/dsh-home/_data/.dsh/upgrade/request` on the host: one line, `main` or a full 40-hex commit SHA. Writers write `request.new` and rename it |
| Result | `$DSH_HOME/upgrade/result`: `time=`, `request=`, `sha=`, `outcome=` (`deployed`, `already-running`, `rejected`, `image-timeout`, `rolled-back`, `rollback-failed`, `failed`), `path=` (`no-build`, `hot`, `restart`, or `-` when none ran), after a restart that stopped or cut turns `drained=`, `cut=`, `resumed=`, `left-to-parent=` and `not-resumed=` (below), after a deployment `cleaned=images:<n> live:<n> freed-mib:<n>` (below), and `message=`, the text the main agent also gets as an `operator.dsh-upgrade` event |
| Live build | `/var/lib/dsh/live` on the host (`DSH_LIVE_DIR` in `/srv/dsh/.env` moves it, for compose and the unit alike), root `0755`, written only by the unit, mounted read-only at `/opt/dsh/live` in `dsh`. It holds `app-<image sha>-<epoch>/`, a copy of an image's `/opt/dsh/app` with the fast paths' files on top (about the size of the image's build), and `state`: `image=`, `app=`, `revision=` (the commit whose files it holds), `path=`, `since=` (when it was seeded) |
| Hot artifact | `ghcr.io/stevenli-phoenix/dsh-hot:<full sha>`, pushed by the `Fork hot plugins` workflow (`.github/workflows/fork-hot-plugins.yml`) on every push to `main`: a files-only image (`deploy/hot-plugins.Dockerfile`) holding `/hot/COMMIT`, `/hot/SHA256SUMS` and the `pack-hot-plugins.sh` tarballs of every plugin in `packages/fork/*` and `fork/bundles/*` |
| Units | `dsh-upgrade.path` (watches the request; enabled, it starts and stops with `dsh.service`; it sets its dependencies itself, since the default `Before=paths.target` makes an ordering cycle at boot) and `dsh-upgrade.service` (oneshot `upgrade.sh serve`, at most 2 h) |
| Script | `/usr/local/libexec/dsh/upgrade.sh` from `container/systemd/dsh-upgrade.sh`, with `upgrade-common.sh`, `deploy-paths.sh` and `install-fork-files.sh` from `fork/deploy/` beside it |
| State | `/var/lib/dsh-upgrade`: the lock, `repo.git` (a bare clone of commits and trees; files are fetched as a fast path needs them), the stage, the last fast path's backup, and `previous-image` and `previous-app`, the rollback target the cleanup keeps |
| Settings | `/etc/dsh/upgrade.env` (optional, root, `0644`; `container/systemd/upgrade.env.example` lists every setting and its default; `LIVE_PATHS=0` turns the fast paths off) |
| Log | `journalctl -u dsh-upgrade` |

`upgrade.sh serve` treats the request as data from a process that reads strangers' content. It reaches the file from the volume root without following a link, accepts only a regular file of uid 10001 with one link and at most 64 bytes whose whole content is `main` or 40 lowercase hex digits (one trailing newline allowed), and removes it before acting, so each request is served once. It takes no path, tag, file or command from it and acts only on the resolved full SHA; a `DSH_IMAGE` in `.env` naming another repository stops it. Anything else is reported as `rejected` and changes nothing; a request directory that is a link or not uid 10001's moves aside to `.dsh/upgrade.rejected-<pid>`, since the path unit follows links and would start again at once. One upgrade runs at a time (a lock in `/var/lib/dsh-upgrade`); a request written meanwhile is served after it.

Code from the repository never runs on the host, because anyone who can push to `main` (the agent included) would otherwise reach root: git is read as data (the changed paths, a commit's fork files, whether it is an ancestor of `origin/main`), with no system or user git configuration; the scripts that run are the installed ones. The fast paths take only a commit on `origin/main`, as fetched from `REPO_URL` over HTTPS. The hot artifact is trusted as the image is: both come from this repository's workflows with its `GITHUB_TOKEN`, through the same registry account. The unit pulls `HOT_REPO:<sha>`, requires its `org.opencontainers.image.revision` label to be the SHA and its `org.opencontainers.image.source` to be this repository, copies `/hot` out of a created container that never starts, requires `COMMIT` to be the SHA and `SHA256SUMS` to list exactly the tarballs with matching hashes, and unpacks each tarball only when it holds regular files and directories under `package/` and a `package.json` naming one `@deepseek-ai/` package. Any failure reports `failed` with the reason and changes nothing. The code it places runs only inside the container, which mounts the live build read-only, so the agent cannot write the service's code; root on the host is the only writer.

In order, each step reporting when it ends the run:

1. `main` resolves to the head of `origin/main` (fetched by the unit's clone); without git it falls back to the `org.opencontainers.image.revision` label of a freshly pulled `:main`.
2. The running commit is the live build's `revision` when `dsh` runs from it (its image is the one the live build was seeded from, the build is complete, the container mounts the live directory and started after the seeding), else the container's image revision. When that is the requested commit: `already-running`. A container that could run from the live build but does not (a fresh host, a lost or foreign live directory, the first request after the install) takes the restart path instead, which seeds it.
3. The path: restart unless the service runs from the live build, git answers, and the commit is on `origin/main`; then `restart_reason <running> <sha> … container` and `needs_build` choose.
4. `no-build`: the commit's fork files into the live build, the profile setup, `deployed`. A profile setup that fails puts the previous files back: `rolled-back`.
5. `hot`: pull the artifact, at most `HOT_WAIT_S` (1200 s; the workflow takes about 5 minutes, 4 of them the build); none by then, or a plugin that cannot be replaced live, continues on the restart path. Otherwise back up the fork files and the changed plugins' files (`/var/lib/dsh-upgrade/backup`), replace them, and reconcile. Applied, and the same container healthy after `HOT_SETTLE_S` (60 s): `deployed`. Restart required: the wait for turns, a restart on the new files, `deployed` once healthy on the live build. A plugin that does not load, or a container that restarts or is unhealthy: the previous files go back and are reconciled again (`rolled-back`, with the load error), or, when the process cannot reload them, the project restarts on them (`rolled-back` or `rollback-failed`). The mini's hot path leaves a failed plugin down until another deployment; this one puts the previous version back.
6. `restart`: a request means "at least this commit". Pull `<repository>:<sha>`; while it does not exist, the newest commit of `origin/main` that descends from the requested one and has both its image and its hot artifact (`docker manifest inspect`, at most `IMAGE_SEARCH_MAX`, 50, of the newest descendants) is deployed instead, and `message=` and the event say which and why (`sha=` is the deployed commit, `request=` the requested one). Never an ancestor, never a commit off `origin/main` (`git rev-list --ancestry-path <sha>..origin/main` holds neither). When the running commit already contains the requested one: `already-running`. Otherwise each `IMAGE_POLL_S` (60 s) fetches `origin/main` and looks again, at most `IMAGE_WAIT_S` (2700 s) in all, then `image-timeout`, and nothing changes. GitHub keeps one pending `Fork image` run per concurrency group and every push cancels it, so a requested commit often never gets its own image; a run takes 13–21 minutes, and up to 35 behind a queued one. The pulled image's revision label must equal the SHA. Its build is copied into a new `app-<sha>-<epoch>` (an image without the `dsh.live-build` label, older than this change, gets none and runs its own build).
7. Stop the running turns as `self-upgrade.sh` does (`drain_turns`, below): through the Remote API at `http://127.0.0.1:3081`, signed in with the first-login token from the `dsh` container's own log (read into a variable, never printed), every turn stops at a step boundary through the restart-drain plugin, for up to `DRAIN_S` (600 s), and is recorded; what is still busy then, or every running turn when the process lacks the plugin, is cut by the restart and said so. A token that cannot be read means no wait, so `DSH_TRUSTED_HOSTS` keeps `127.0.0.1:3081`.
8. Point the live build's `state` at the new directory, set `DSH_IMAGE_TAG=<sha>` in `/srv/dsh/.env` by atomic rename, keeping every other line, the mode and the owner, then `systemctl restart dsh.service`; no container starts past that unit.
9. `deployed` when `dsh` and `disk-watch` (`UPGRADE_SERVICES`) run, are healthy and carry the new revision within `HEALTH_WAIT_S` (300 s), and are the same containers, still healthy, after `SETTLE_S` (120 s). Then the cleanup below.
10. Otherwise the previous tag and live build `state` go back (the revision that ran, when `.env` said `main` or nothing: `main` may already name the new image), the service restarts, and the same test runs: `rolled-back`, or `rollback-failed`. While DSH stays down the event cannot arrive; the health timer reports the outage past DSH after `DOWN_AFTER_S`.

An unexpected error reports `failed`; once the tag changed it rolls back, and once the live build's files changed they go back first. Going back is a request for the old commit, which takes whichever path the difference allows.

Cleanup, after every `deployed` (each path, once the deployment settled): the unit removes every tag of `IMAGE_REPO` and `HOT_REPO` but the running image and the previous one (the rollback target: the image the last restart-path deployment replaced, recorded in `previous-image`, else the newest other one the host holds; another tag of a kept image, such as `:main`, stays), the dangling images whose repo digest names one of those two repositories, and every live build directory but the running one and the previous one (`previous-app`, else the newest other complete one), with any partial seeding. Docker refuses an image a container uses, and that image stays. Nothing of another repository is touched (SearXNG, base images). The result's `cleaned=` line and the message say how many images and live builds went and the MiB freed on the filesystems of `DOCKER_ROOT` (`/var/lib/docker`) and the live build.

<a id="what-a-restart-does-to-running-turns"></a>
What a restart does to running turns. A restart ends the background jobs and monitors, the agent's shells, terminals and browser, and the Claude Code sessions started from DSH; the Sessions themselves stay. The fast paths end none of them. Turns stop before it in one of two ways, both in `upgrade-common.sh`, which the mini's `self-upgrade.sh` shares:

- **At a step boundary, through the restart-drain plugin** ([package](../../packages/fork/restart-drain/README.md), bundle `@deepseek-ai/restart-drain`). `drain_turns` calls `restartDrain/begin` with a run id `dsh-upgrade-<uuid>`: from then on every turn holds before its next model request, so the response in flight arrives and that step's tool calls finish, and no new model request goes out (a new turn holds before its first). It polls `restartDrain/status` every `DRAIN_POLL_S` until no turn is busy (a parent whose only open call is a subagent call on parked children counts as waiting, not busy) or `DRAIN_S` passes, then calls `restartDrain/commit`: the process writes each held Session to its `restart_drain` storage domain under `DSH_HOME` (the volume, which outlives the container) and ends its turn at the boundary, with queued input kept until the exit (the exit's Agent disposal drops it; [limitation](../../packages/fork/restart-drain/README.md#known-limitations-and-deferred-work)); a held subagent is suspended through the subagent runtime instead, so its parent is not told it stopped; the script keeps the list in `/var/lib/dsh-upgrade/parked` (the mini: `$WORK/parked`). After the healthy restart the new process continues each recorded Session from that boundary with an empty continuation (its next model request is the held one; no text is added), under the request id `untrusted:dsh-upgrade:<uuid>`, so `turn-taint` reads it as `peer:dsh-upgrade`, never as the owner's: the roots first, then each subagent after its recorded ancestors, through the subagent runtime under its loaded tree root, so its result reaches its parent like any background child's (the 2026-12-12 deploy lost four job workers' progress when their lead was told they stopped). A parent waiting in `wait_agent` gets an empty message after the commit, so it reaches a boundary and is recorded too. A subagent the runtime cannot suspend is recorded `left-to-parent` and its parent decides, as before. `resume_after_restart` waits up to `RESUME_WAIT_S` (120 s) for `restartDrain/outcome` to settle and reports it, reading a refused or missing answer (a plugin not mounted yet) as a process without the plugin only at the end of that wait; the result's `drained=` names the Sessions continued exactly. An exit before the restart (an image that never arrives, an error before the tag changes) calls `restartDrain/release`: held turns go on and the ones already ended continue in the running process. A drain nobody restarts or releases ends by itself after the plugin's `ttlMs` (20 min).
- **Cut by the restart.** A turn still busy at the deadline, every running turn when the process lacks the plugin (the first deploy of it, an older image), and a recorded Session the plugin reports `failed` are cut and prompted with text. Right before each restart, the rollback's included, the unit lists from the process's own `session/list` the Sessions whose turns run (`/var/lib/dsh-upgrade/cut`, the ids the Remote API returned; nothing from the request file enters it); after the restart a Session the plugin owns is taken off that list and one it failed is added, and with no plugin in the new process (a rollback onto an older image) every recorded Session is added, except a subagent recorded `left-to-parent`. A later restart of the same run (the rollback) also lists its running Sessions in `parked.recut` beside `parked` (the mini too, which lists nothing else); a recorded Session there was already continued, so that restart cut the continuation: it is prompted like any cut turn and reported as cut after its continuation, not as continued. Once the service is healthy and settled, on the new revision or, after a rollback, on the old one, the unit prompts each listed Session to continue, in queue mode with a fixed text that says the turn was cut by a deployment restart, to continue from where the Session's own log shows it stopped, not to redo finished steps, and to check external actions before repeating them. A root Session gets it through `session/prompt` and a subagent (a job worker, a subagent run) through `subagents/prompt`, which delivers only through the child's live tree root, so the unit first loads that root with an empty steer `session/prompt` (it resumes the Agent and is refused before touching the inbox: no turn starts); `session/prompt` refuses subagent Sessions (`session/agent-busy`, "owned by subagent routing"). The prompt's request id is `untrusted:dsh-upgrade:<uuid>`, so `turn-taint` reads a resumed root turn as `peer:dsh-upgrade`, never as the owner's, because the unit cannot tell whose the cut turn was; a subagent's turn takes its origin from its parent, as always. A child Session (a subagent or a job worker) whose parent was cut too is left to the parent, which sees the child's run end in its own log and dispatches again; a child whose parent was idle (a job lead that dispatched its workers and ended its turn) is prompted itself; so each piece of work starts once. Resumption is best effort: an answer that means the process is not ready yet (no answer, `gateway/internal`, `subagent/delivery-unavailable`, `session/writer-held`) is tried again, `RESUME_TRIES` (3) times `RESUME_RETRY_S` (15 s) apart, and a refusal is reported: the result lists `cut=`, `resumed=`, `left-to-parent=` and `not-resumed=<id>:<reason>` (a Remote error code, `no-answer`, `unreadable-id` for an id outside letters, digits and `_.:-`, or `all:service-unhealthy` when the service did not come back; then recorded Sessions stay recorded and the plugin continues them once the service starts healthy), the event's text carries the same lines, and its title counts them by preset. The mini lists no cut Sessions, so it prompts only the recorded Sessions the plugin could not continue.

#### Restarts outside a deployment

A restart the upgrade unit did not make (the kernel killing the service for memory, a crash, `systemctl restart dsh`, a Docker or host restart) cuts the running turns too, and nobody can ask the dead process which they were. `dsh-turns.timer` therefore runs `upgrade.sh watch` every 15 seconds while `dsh.service` runs: each run lists the running turns through the same `session/list` as `record_cut` into `/var/lib/dsh-upgrade/turns`, with the container id and start time they ran in (`turns.container`). When a run finds the container replaced or started again, the list belongs to the container that stopped. The upgrade unit's own restarts are recorded in `planned` (container id and start time, written right before each restart) and left to it, since it resumes what it cut. For any other restart the watch waits until the services are healthy and settled (`HEALTH_WAIT_S`, `SETTLE_S`), then prompts the listed Sessions with `resume_cut`, under the upgrade's rules: roots through `session/prompt`, subagents through `subagents/prompt` after loading their tree root, the request id `untrusted:dsh-upgrade:<uuid>`, a child whose parent was cut left to the parent, retries for a process not ready yet, and a text that names an unplanned restart. The outcome goes to `.dsh/upgrade/restart-result` in the volume (`time=`, `cause=`, `cut=`, `resumed=`, `left-to-parent=`, `not-resumed=`, `message=`) and to the main agent as an `operator.dsh-upgrade` event with the subject `DSH 意外重启`; its title names the cause: `内核因内存不足杀掉了 DSH 主进程` when the kernel log has an out-of-memory kill of the container's `MainThread` since the last list, otherwise `不是部署：进程退出，或 docker、主机重启`. A service that does not come back prompts nothing and says `all:service-unhealthy`.

The list is at most 15 seconds old: a turn that started and was cut within that time is not resumed, and one that ended within it is prompted once more and finds its work done. The host keeps the list, not the service, because only a process that outlives the service can act after it dies, and because one mechanism then resumes after every restart with the same rules; reading every Session log at boot would also cost the memory this guards against. Each run costs one `session/list` (about 4.5 MB of JSON for 3,200 Sessions). Install it with the systemd lines above (`dsh-turns.service` and `.timer` beside the others); check with `systemctl list-timers dsh-turns.timer` and `sudo cat /var/lib/dsh-upgrade/turns.container`. Way back: `sudo systemctl disable --now dsh-turns.timer`.

How the image and the live build stay one: after a fast path the service runs image A with the files of commit B, and `state` says so (`image=A`, `revision=B`); `DSH_IMAGE_TAG` stays A, and B's image builds in the background without being used. A container restart, a Docker or host reboot, or `systemctl restart dsh` starts image A, whose entrypoint (`container/live-prefix.sh`) finds the live build seeded from A and runs B's files, so no restart falls back to older plugin code. The next restart-path deployment, of B or anything later, replaces both with that commit's image and a fresh copy of its build, which is where they converge. A container whose image is not the one the live build names (a tag changed by hand, a rollback to an image older than this change) runs its own image's build, says why in its log (`live-prefix:`), and the next request takes the restart path. `/Users/Shared/dsh/current` points at the build the entrypoint chose (through `/tmp/dsh-current`), so scripts started from it run the same files.

The operator uses the same path, from any checkout with `ssh server`, once the commit is on `origin/main`:

```sh
git fetch origin && ssh server sudo /usr/local/libexec/dsh/upgrade.sh request "$(git rev-parse origin/main)"
```

It writes the request as uid 10001, waits for its result up to the sum of the waits plus 10 minutes, prints the result file, and exits 0 only on `deployed` or `already-running`. A request still in `.dsh/upgrade` a minute after it was written, while no upgrade runs (`systemctl is-active dsh-upgrade.service` prints `inactive`), means nothing serves it: the path unit is not enabled, or `dsh.service` is stopped.

Install (the units ship disabled), from a checkout of the deployed commit, in `fork/deploy/`:

```sh
sudo install -o root -g root -m 0755 container/systemd/dsh-upgrade.sh /usr/local/libexec/dsh/upgrade.sh
sudo install -o root -g root -m 0644 upgrade-common.sh deploy-paths.sh /usr/local/libexec/dsh/
sudo install -o root -g root -m 0755 install-fork-files.sh /usr/local/libexec/dsh/install-fork-files.sh
sudo install -o root -g root -m 0644 container/systemd/dsh-upgrade.path container/systemd/dsh-upgrade.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now dsh-upgrade.path
```

The host needs `git`, `rsync` and `python3` (Ubuntu ships them; `sudo apt-get install -y git rsync` otherwise). Check: `systemctl status dsh-upgrade.path` shows `active (waiting)`; a request for the commit that runs (`sudo docker inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' dsh`) prints `outcome=already-running`, and the main agent hears it. Way back: `sudo systemctl disable --now dsh-upgrade.path`; requests then stay unserved, and the image changes by hand (`DSH_IMAGE_TAG` in `.env`, `sudo docker compose pull`, `sudo systemctl restart dsh`). Update the scripts with the first three `install` lines. `fork/deploy/container/check-upgrade.sh` checks every path offline with docker, systemctl and curl faked and a real git origin; Fork CI runs it.

#### Moving a host to the live build

For a host that runs the image path from before the live build; each step names its check and the way back.

1. **Wait for an image that supports it.** The first commit with this change, or a later one, has its `Fork image` and `Fork hot plugins` runs green (`gh run list --workflow "Fork image" -L 3`, the same for `"Fork hot plugins"`). Check: `curl -s "https://ghcr.io/token?scope=repository:stevenli-phoenix/dsh-hot:pull"` returns a token and an anonymous `sudo docker pull ghcr.io/stevenli-phoenix/dsh-hot:<sha>` succeeds; a new GHCR package can start private, and then its package settings must make it public (the `dsh` package is). Back: nothing has changed.
2. **Install the scripts and the compose file.** In a checkout of that commit, the `install` lines above, then `sudo install -o root -g root -m 0644 container/compose.yaml /srv/dsh/` and `sudo install -d -o root -g root -m 0755 /var/lib/dsh/live`. Check: `sudo docker compose -f /srv/dsh/compose.yaml config | grep -A1 /opt/dsh/live` shows the read-only mount, and `sudo /usr/local/libexec/dsh/upgrade.sh request <the running sha>` still prints `already-running` while the running image predates the change. Back: install the previous commit's files the same way; the running containers are untouched until the next restart.
3. **Switch.** Request the commit from step 1 (or a later one): `ssh server sudo /usr/local/libexec/dsh/upgrade.sh request <full sha>`. It takes the restart path, which clones the repository into `/var/lib/dsh-upgrade/repo.git` (once, up to `CLONE_TIMEOUT_S`), seeds the live build from the image and restarts. Check: the result says `path=restart`; `sudo cat /var/lib/dsh/live/state` names that image; `sudo docker compose logs dsh | grep live-prefix` says the commit runs from the live build; `sudo docker compose exec dsh readlink /Users/Shared/dsh/current` names `/opt/dsh/live/app-…`. Back: request the previous commit; its image predates the live build and runs its own build.
4. **Prove each path once.** A docs-only commit: `path=no-build` within about a minute and the container's start time unchanged (`sudo docker inspect -f '{{.State.StartedAt}}' dsh`). A commit that changes only a hot plugin from §21's table: `path=hot` about 6 minutes after the push, the same start time, and the plugin's change visible. Then `sudo systemctl restart dsh` and check that the live-prefix line names that commit. Back: `LIVE_PATHS=0` in `/etc/dsh/upgrade.env` sends every request down the restart path again, and the next restart path drops the live build.

### Host services

`global-awareness`, the project's only service, is stopped by the owner's decision (2026-12-05): its container does not restart, `host-services-tick.timer` and `host-services-control.path` are disabled, `svc:global` is cleared, and the mini does not run it either. Start it again only when the owner asks: enable the two units, `docker compose -p host-services up -d global-awareness`, and serve `svc:global`.

The owner's services that DSH operates run beside it as the docker compose project `host-services`, supervised by each container's restart policy; DSH reads, restarts and deploys them through a request file in its volume, served by a root unit on the host. The container keeps no Docker socket and no shell on the host: the unit performs one of three verbs on an allow-listed name, and every repository, image, compose service and health URL comes from the host's own files. `global-awareness` is the first (moved from the mini's AMS); the next one is a line in the allow-list and a service in the compose file.

| Item | Where |
|---|---|
| Compose project | `/srv/host-services/compose.yaml` (root, `0644`, from `fork/deploy/host-services/compose.yaml`); `/srv/host-services/.env` holds one `<NAME>_TAG=<sha>` per service, written only by `host-services.py` |
| Allow-list | `/etc/host-services/services.conf` (root, `0644`, from `fork/deploy/host-services/services.conf`): `<name> <git@github.com:owner/repo.git> <deploy branch or -> <health URL on 127.0.0.1>` |
| Per service | read-only deploy key `/etc/host-services/keys/<name>` (root, `0600`, added to the repository as a read-only deploy key); secrets `/etc/host-services/<name>.env` (root, `0600`, compose `env_file`); log-line exemptions `/etc/host-services/ignore/<name>` (from `fork/deploy/host-services/ignore/`); data `/srv/host-services/data/<name>` |
| GitHub host keys | `/etc/host-services/known_hosts`, from `gh api meta` |
| Script | `/usr/local/libexec/host-services/host-services.py` (from `fork/deploy/host-services/`; Python standard library only), state in `/var/lib/host-services` (`state.json`, bare mirrors `src/<name>.git`, `build-<name>.log`) |
| Units | `host-services-control.path` + `.service` (serves a request; the path unit sets its dependencies itself, as `dsh-upgrade.path` does), `host-services-tick.timer` + `.service` (every minute) in `/etc/systemd/system`, from `fork/deploy/host-services/systemd/`; optional settings `/etc/host-services/host-services.env` (the variables at the top of the script) |
| Request | `/Users/dsh-runtime/.dsh/host-services/request` in the DSH container: one line, `status <name>`, `restart <name>` or `deploy <name> <full 40-hex SHA>`; writers write `request.new` and rename it |
| Result | `.dsh/host-services/result`: `time=`, `request=`, `service=`, `verb=`, `sha=`, `outcome=` and `message=` lines |
| Status and logs | `.dsh/host-services/<name>/status` (container state, health, revision, restarts, memory) and `/log` (the last 300 lines, cut through the service's secret values and URL keys), refreshed by every tick and every verb |
| Events | to `http://127.0.0.1:3081/hooks/events` with `EVENT_INGEST_TOKEN_HOST` from `/srv/dsh/host-events.env`: `host.services.info` (deployed, restarted), `host.services.warn` (a rejected request), `host.services.finding` (a failed deploy or restart, and the faults below) |
| Log | `journalctl -u host-services-control -u host-services-tick` |

The request is data from a process that reads strangers' content: the script walks the volume from its root without following a link, takes only a regular file of uid 10001 with one link and at most 128 bytes, moves it aside before acting so it is served once, matches its whole text against the three forms, and refuses a name that is not on the allow-list (`rejected`, logged, nothing changes). One request or tick runs at a time (a lock in `/var/lib/host-services`); a tick that finds the lock taken skips.

- `deploy <name> <sha>` fetches the repository with the deploy key, refuses a commit it does not hold (`unknown-commit`), builds `host-services/<name>:<sha>` from `git archive <sha>` with the repository's own `Dockerfile` (classic builder, `--memory 2g`, at most 25 minutes; `build-failed` changes nothing), sets `<NAME>_TAG`, runs `docker compose up -d --no-deps <name>`, and keeps the new image only when the container runs that revision, is healthy, the allow-list's health URL answers 200 within `HEALTH_WAIT_S` (240 s), and the same container still does after `SETTLE_S` (30 s). Otherwise the previous tag goes back: `rolled-back` or `rollback-failed`. The three newest images of a service stay; older ones are removed.
- `restart <name>` runs `docker compose restart <name>` and the same health test (`restarted` or `restart-unhealthy`); `status <name>` refreshes the status and log files and copies the status into the result.
- Each tick deploys the newest commit of a service's deploy branch when it is neither the running tag nor the last commit that failed, so a push to `main` runs within about two minutes; a failed commit waits for the next push or a `deploy` request. Then it reports, as `host.services.finding` for the `repair` route, a service that is not running or not healthy for `UNHEALTHY_AFTER_S` (120 s), `LOOP_RESTARTS` (3) restarts of one container within `LOOP_WINDOW_S` (900 s), and each new cause (level, message and source) of a `warn` or `error` JSON log line or an error-looking plain line, each once when it opens and once (`[已恢复]`) when it ends; a log cause ends after `LOG_RECOVER_S` (6 h) without a recurrence. Events the bus did not take wait in `state.json` for the next tick.

Install or update, from a checkout of the deployed commit, in `fork/deploy/host-services/`:

```sh
sudo install -d -o root -g root -m 0755 /etc/host-services /etc/host-services/ignore /srv/host-services /srv/host-services/data /usr/local/libexec/host-services
sudo install -d -o root -g root -m 0700 /etc/host-services/keys /var/lib/host-services
sudo install -o root -g root -m 0755 host-services.py /usr/local/libexec/host-services/host-services.py
sudo install -o root -g root -m 0644 compose.yaml /srv/host-services/compose.yaml
sudo install -o root -g root -m 0644 services.conf /etc/host-services/services.conf
sudo install -o root -g root -m 0644 ignore/* /etc/host-services/ignore/
sudo install -o root -g root -m 0644 systemd/host-services-* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now host-services-control.path host-services-tick.timer
sudo python3 -I /usr/local/libexec/host-services/host-services.py check
```

Add a service: a `services:` entry in `compose.yaml` (image `host-services/<name>:${<NAME>_TAG:?…}`, a fixed non-root uid, its port on `127.0.0.1`, a health check, a memory limit from its measured footprint), its line in `services.conf`, a deploy key (`sudo ssh-keygen -t ed25519 -N '' -f /etc/host-services/keys/<name>`, then `gh repo deploy-key add` with the `.pub`, read-only), the secrets file piped from the old host by name (never through a terminal or a chat), `install -d -o <uid> -g <uid> -m 0750 /srv/host-services/data/<name>` with the data copied and compared file by file before cutover, and a `Dockerfile` in the service's repository. The first `sudo python3 -I /usr/local/libexec/host-services/host-services.py request deploy <name> <sha>` starts it. Then the `service-code` skill's table and its "server 上的服务" section name it.

The operator uses the agent's path: `sudo python3 -I /usr/local/libexec/host-services/host-services.py request <verb> <name> [sha]` writes the request as uid 10001, waits for the result, prints it, and exits 0 on `status`, `restarted`, `deployed` or `already-running`. Way back for one service: `sudo docker compose -p host-services stop <name>` and remove its allow-list line (requests then answer `rejected`); for all of them, `sudo systemctl disable --now host-services-control.path host-services-tick.timer`.

`global-awareness` (`github.com/StevenLi-phoenix/global-awareness`, private): `127.0.0.1:8790` behind the Tailscale Service `svc:global` (`sudo tailscale serve --bg --service=svc:global --https=443 http://127.0.0.1:8790`; this host is its approved service host), uid 10010, secrets `OPENSKY_CLIENT_ID`, `OPENSKY_CLIENT_SECRET`, `AISSTREAM_API_KEY` and `ADMIN_TOKEN` (generated on this host; `/admin/*` answers 403 without it, `/health` says `"admin":"token"`). Measured here: 80-160 MiB in normal running and 267 MiB at most while all 36 cron sources refreshed at once (`POST /admin/refresh`); the limit is `GLOBAL_AWARENESS_MEM_LIMIT` (`768m`, no swap beyond it) with V8's heap capped at `GLOBAL_AWARENESS_HEAP_MB` (512). Its produce is `/layers`: each layer's `updatedAt` and `count` advance on its schedule. On the mini its AMS declaration is `/Users/dsh-runtime/.ams/services/global-awareness/.service.toml.bak.20261204235710` (moved aside, then `ams ctl reload`), with the data in `data/` beside it, the AMS secrets and the checkout `/Users/dsh-runtime/services/globalAwarness` (its `dist/` built) kept as the rollback: on this host `sudo docker compose -p host-services stop global-awareness` and `sudo tailscale serve drain svc:global`; on the mini move the declaration back to `service.toml`, `ams ctl reload`, and `Tailscale serve --bg --service=svc:global --https=443 http://127.0.0.1:8790` (data written here after the move does not go back by itself).

### Services on the mini

bili-svc, kaorou, `autocut-worker`, the AMS intake and the asr-service stay on the mini; `global-awareness` moved to this host ("Host services"). DSH reaches each through its Tailscale Service name (`https://<name>.tailc2559b.ts.net`, port 443), named in `/srv/dsh/remote-services.env` (root, `0644`, from `fork/deploy/container/remote-services.env.example`). The file holds addresses only; the tokens and keys stay in `$DSH_HOME/.env` in the volume. Compose passes it to `dsh`, where it outranks `$DSH_HOME/.env`, so a copied home's loopback address no longer applies once the file sets it. An unset name keeps the mini's loopback default, which the container cannot reach. Restart after editing.

| Variable | Service | Read by | Example |
|---|---|---|---|
| `DSH_TRUSTED_HOSTS` | Host names of the Web UI and API, space-separated; `dsh:3081` is always trusted | `entrypoint.sh` (`--trusted-host`) | `127.0.0.1:3081 localhost:3081 dsh.tailc2559b.ts.net` |
| `BILI_SVC_URL` | bili-svc | `bili`, `tool-up`, `speaking-style`, the Service overview card | `https://bili.tailc2559b.ts.net` |
| `KAOROU_API_URL` | kaorou-api | the `kaorou` subscription's instructions | `https://yt2bili.tailc2559b.ts.net` |
| `AUTOCUT_WORKER_URL` | `autocut-worker` | `autocut-remote` in the agent's shell | `https://autocut.tailc2559b.ts.net` |
| `AMS_INTAKE_URL` | the AMS intake | the Service overview card | `https://ams-intake.tailc2559b.ts.net` |
| `VOICE_ASR_URL` | asr-service (`asr.enabled` stays `false`) | `voice` | `https://asr.tailc2559b.ts.net` |

Every client sends to the URL as given (http or https, any host); none requires loopback. The agent's shell inherits these names, as it inherits every variable whose name has no `KEY`, `TOKEN`, `SECRET` or `PASSWORD` and does not start with `DSH_` ("Agent environment"). Text-to-speech already names a tailnet address (`voice` `tts`), and so does `speaking-style` `hotwatch.url`; the access rules must let this host reach them too.

Names: compose's project network answers DNS at `127.0.0.11` and forwards what it cannot answer to the host's resolver, `systemd-resolved`, which sends `tailc2559b.ts.net` to Tailscale's `100.100.100.100` and every other name to the LAN link's servers ("Host DNS" sets this up). The containers therefore resolve `*.ts.net` names, public names, and the services on the project network alike. A `dns: [100.100.100.100]` entry breaks this: Tailscale's resolver answers SERVFAIL for public names. Check from the container: `sudo docker compose exec dsh node -e "require('node:dns').promises.lookup('bili.tailc2559b.ts.net').then(console.log)"`.

#### Operating the mini's services from the container (service-ops)

The container has no shell on the mini that can change anything (read-only commands: "Read-only commands on the mini" below). It operates the mini's services through `service-ops`, an AMS service on the mini (`fork/deploy/service-ops/`) that answers four verbs for an allow-listed service and nothing else. The agent calls it with `service-ops <service> status | logs | restart [dry-run] | deploy <full sha>` (`fork/skills/service-code/service-ops`, linked into `$DSH_HOME/bin` by `setup-profile.sh`); the `service-code` skill says how the agent uses the results.

| Item | Value |
|---|---|
| Address | `https://ams-intake.tailc2559b.ts.net/service-ops`, a path of the Tailscale Service `svc:ams-intake` (tailnet only; the server already reaches that Service), proxied to `127.0.0.1:18091` on the mini |
| HTTP | `GET /v1/services/<name>/status`, `GET …/logs`, `POST …/restart`, `POST …/restart/dry-run`, `POST …/deploy/<40 hex>`; `GET /healthz` without a token for AMS. A query string, a body, another path or method is refused (`rejected`); a missing or wrong bearer is `unauthorized` (401) |
| Result fields | `ok`, `outcome` (`ok`, `restarted`, `deployed`, `already-running`, `rolled-back`, `restart-failed`, `rollback-failed`, `dry-run`, `rejected`, `busy`, `unauthorized`, `error`), `message`, `service`, `verb`, `request_id`, `healthy`, `commit` (what runs afterwards), `previous`; `status` adds `state`, `health`, `recent_restarts`, `commit_source`; `logs` adds `lines`; `deploy` adds `repo`, `branch`, `services`, `duration_s`, `recipe_output` |
| Events | each restart and deploy posts `host.service-ops.info` (success) or `host.service-ops.warn` (failure) with the `host` token (`notify-funnel`); the HTTP answer carries the same result and the event outcome in `event` |
| Code and allow-list | `/Users/Shared/service-ops/{service_ops.py,services.toml}`, owned by the owner's account and outside the deployed checkouts: no deployed commit changes what a deploy runs. Recipes, remotes and deploy branches live only in `services.toml` |
| Declaration, work dir | `~/srv/.ams/services/service-ops/service.toml`; clones, the commit each deploy recorded (`state/<repo>.json`) and one log per deploy (`runs/`) in `~/srv/opt/service-ops` |
| Secrets | `SERVICE_OPS_TOKEN` and `EVENT_INGEST_TOKEN` in AMS (`ams secret list service-ops`); the same `SERVICE_OPS_TOKEN` in `$DSH_HOME/.env` in the volume, which the client reads itself (the agent's shell never inherits `*TOKEN*` names) |
| Request log | one JSON line per request with `verdict`, `status`, `outcome` and `commit` in `~/srv/logs/ams.err.log` (`[service-ops:stdout]`) |

Rules the unit enforces: the name must be on the allow-list; a deploy sha must be 40 lowercase hex digits and an ancestor or a descendant of the deploy branch's tip on the remote; one request per service at a time, and a deploy holds every service of its repository (`busy`, 409); a restart of `dsh-gw` is refused while an owner turn runs in the gateway. A deploy checks the commit out, runs the recipe with `set -euo pipefail`, restarts the repository's services in order and waits for each one's health; on failure it installs the previous commit the same way. When the rollback fails too, the record says the commit is unknown and the next failed deploy rolls back to the last good one.

| Target | Deploy |
|---|---|
| `autocut-worker` | `StevenLi-phoenix/autocut` `feat/dsh-integration`: rsync into `/Users/Shared/ams-apps/autocut`, `uv pip install` into its venv |
| `kaorou-api`, `kaorou-daemon`, `kaorou-cookies` | `translate_upload_yt_bilibili` `main`: panel build, rsync into `/Users/Shared/ams-apps/kaorou`, `uv sync`; the three restart in that order |
| `journal-gate` | this repository, `main`: the sparse checkout `~/srv/opt/dsh-helpers` (`fork/deploy`) is the code, no recipe |
| `openwrt-dsh-watch` | `openwrt-dsh-watch` `main`: its checkout `~/srv/openwrt-dsh-watch` is the code; untracked state and snapshots stay |
| `asr`, `bili-svc`, `kaorou-potoken`, `orm-tile-cache`, `intake`, `ams-watch` | none yet (no GitHub remote, or no recipe written): status, logs and restart |
| `dsh-gw` (openwrt-1, over the owner's SSH key `~/.ssh/id_ed25519`) | none: the gateway's image and configuration stay with the owner; `restart` is `docker restart -t 30 dsh-gw` |

Install or update, on the mini as the owner's account from a checkout: `fork/deploy/service-ops/install.sh` (fills `@OWNER_HOME@` from `$HOME`, validates `services.toml`, backs up what it replaces, `ams ctl reload`, restarts a running unit). The unit never deploys itself. First install only: `openssl rand -hex 32 | ams secret set service-ops SERVICE_OPS_TOKEN`, `ams secret set service-ops EVENT_INGEST_TOKEN --from-file ~/srv/.ams/secrets/journal-gate/EVENT_INGEST_TOKEN`, `tailscale serve --bg --service=svc:ams-intake --https=443 --set-path=/service-ops http://127.0.0.1:18091`, and the token into the volume from the operator Mac without printing it: `ssh mini 'cat ~/srv/.ams/secrets/service-ops/SERVICE_OPS_TOKEN'` piped into a root script on the server that rewrites the `SERVICE_OPS_TOKEN=` line of `/var/lib/docker/volumes/dsh-home/_data/.dsh/.env` (owner `10001`, mode `600`, backup beside it). The client reads the file on each call, so no container restart is needed. Add a service by editing `services.toml` here and running `install.sh`; a new deploy target records its running commit once in `state/<repo>.json` (`{"commit": "<sha>", "source": "seed"}`) so the first failed deploy has a way back.

Switch the whole unit off: `ssh mini 'AMS_STATE_DIR=~/srv/.ams ~/srv/ams/.venv/bin/ams ctl stop service-ops'`. Remove the tailnet path with `tailscale serve --service=svc:ams-intake --https=443 --set-path=/service-ops off`; revoke by `ams secret set service-ops SERVICE_OPS_TOKEN` with a new value.

#### service-manager backend (the cutover from AMS)

service-manager (`StevenLi-phoenix/service-manager`, private) replaces AMS, `journal-gate` and the service-ops unit on the mini; its hub runs on openwrt. The same `service-ops` client has a second backend for it, chosen by `SERVICE_OPS_BACKEND` (`ams`, the default, or `service-manager`): the environment wins, then the `SERVICE_OPS_BACKEND=` line of `$DSH_HOME/.env`, which the client reads on each call, so the flag flips without a restart. With `service-manager` the client runs `service-manager <command> --json` and keeps the verbs and the JSON envelope (`ok`, `outcome`, `message`, `service`, `verb`, `backend`).

| Item | Value |
|---|---|
| Hub address | `SERVICE_MANAGER_HUB=http://100.114.202.12:8790` in `remote-services.env` (or `$DSH_HOME/.env`); plain HTTP over the tailnet, the CLI refuses `https`. The tailnet ACL must let `server` reach that port |
| Token | `SERVICE_MANAGER_TOKEN` in `$DSH_HOME/.env` in the volume (hub token name `dsh-2`, which adds `operate:dsh-gw`); the client hands it to the CLI in the child's environment, never on argv. Minted on openwrt with `service-manager hub token create --name dsh --scope read --scope events --scope logs --scope operate:<ids> --scope deploy:<ids>`, the ids being the service-ops allow-list that service-manager manages; the value goes into the volume the way `SERVICE_OPS_TOKEN` does above, never printed |
| Binary | `$DSH_HOME/bin/service-manager` in the volume (the static `x86_64-unknown-linux-musl` build, mode 0755), or the path in `SERVICE_MANAGER_BIN`, else `PATH`. The image does not carry it: the service-manager repository is private |
| Verbs | `status` = `services` (this service) plus its firing `alerts`; `logs [--tail N] [--since 30m] [--grep RE]` = `logs` (200 lines by default, masked by the client as service-ops masks them); `restart [dry-run]` = `restart`, then the client polls `services` until a snapshot newer than the request shows a new process running healthy (up to 900 s, `SERVICE_OPS_HEALTH_WAIT_S`); `deploy <sha>` = `deploy <id> --rev <sha>`, which this service-manager does not have yet (`unsupported`); `events` = the service's last 20 events |
| Outcomes | `ok`, `restarted`, `deployed`, `dry-run`; `restart-unhealthy`, `deploy-unhealthy`, `pending` (the node had not answered in 30 s), `not-found` (not a service-manager service: `journal-gate`, `intake`, `ams-watch`, all retired; `dsh-gw` is one, on node `openwrt-1`: an adopted container with status, logs and restart only, declared with no `stop.pre`, so unlike service-ops nothing refuses its restart during an owner turn), `forbidden` (token scope), `rejected` (409/400/422, e.g. a failed drain check), `maintenance` (423), `failed` (the agent's error), `node-unreachable`, `unsupported`, `usage`; and the channel faults `unreachable`, `not-configured`, `no-token`, `not-installed`, `unauthorized` |
| Exit codes | 0 ok, 1 the operation failed, 2 usage, 3 a channel fault (the owner fixes it). The ams backend keeps 0/1/2 |
| Events | the hub's `dsh` sink posts to `https://dsh.tailc2559b.ts.net/hooks/events` as source `service-manager` with `EVENT_INGEST_TOKEN_SERVICE_MANAGER` (`$DSH_HOME/.env`; the same value in the hub's `secrets/hub/EVENT_INGEST_TOKEN_SERVICE_MANAGER`), kinds `service-manager.<event type>`. Fired alerts and warning events (`log.error`, `deployment.failed`, `node.oom_kill`, `external.warn`, ...) go to `repair` beside `host.ams.finding`; resolved and acknowledged alerts, `operation.*` and `data.*` go to `notify-funnel`. Without the token the source is skipped and the hub's posts get 401 |

At the cutover (service-manager `docs/plan.md`, step 5): put the binary into the volume; mint the token and write it and `EVENT_INGEST_TOKEN_SERVICE_MANAGER` into `$DSH_HOME/.env` (backup beside it) and restart DSH so event-ingest reads the new token; set `SERVICE_MANAGER_HUB`; check from the container with the flag for one call, `SERVICE_OPS_BACKEND=service-manager service-ops asr status` (`ok`, exit 0), and with a test event from the hub (202, it reaches the desk or the repair queue); then add `SERVICE_OPS_BACKEND=service-manager` to `$DSH_HOME/.env`. Back: delete that line (or set it to `ams`) and start the service-ops unit again. Until service-manager has `deploy`, a fix for a mini service ends at `needs-owner` with the commit pushed.

#### Read-only commands on the mini (mini-ro)

`mini-ro '<command>'` in the agent's shell runs any bash command line on the mini, read-only: the agent finds out itself what fills a disk or the memory. The kernel enforces it, not a list of allowed commands and not the prompt, because the agent reads mail and web pages and must be assumed steerable. Code: [`mini-ro/`](mini-ro/) (`mini-ro.sb` the sandbox profile, `mini_ro.py` the runner, `shims/`), client `fork/skills/service-code/mini-ro`, linked into `$DSH_HOME/bin` by `setup-profile.sh`.

A dedicated ed25519 key in the volume opens one line of the owner's `authorized_keys` on the mini, `restrict,command="… mini_ro.py"`: no terminal, forwarding or other command. `mini_ro.py` runs the command it was sent as `/bin/bash -c` under `sandbox-exec` with a deny-by-default profile.

| Item | Value |
|---|---|
| Refused by the kernel | every file write, removal, mode, flag and attribute change (`/dev/null` excepted; there is no temporary directory), file locks, network including loopback and unix sockets, Mach services (Apple events, pasteboard, keychain, Spotlight), launchd (the command has no bootstrap port), signals and priority changes to other processes, setuid programs (`sudo`), programs and libraries outside the system volume |
| Contents not readable | names under a dot directory or file (`.env*`, `.ssh`, `.aws`, agents' homes, shell history, `.git/config`), `~/Library` except `Logs`, temporary directories, photo and media libraries and media files, databases and SQL dumps, and names that say token, secret, credential, password, key or keys, service account, session, cookie, history, settings, keychain, wallet or browser profile, or that are a known credential file (`netrc`, `npmrc`, `kubeconfig`, `*.tfstate` ...), and copies of such directories (`secrets.d/`, `ssh-backup/`), on every volume. A name that could be a log or a secret (`api-keys.log`, `session.json`) does not read; `auth`, `session`, `pass` and database words do in a `.log`, apart from `auth.log` itself and `*.db.log`. `SECRET_NAMES` and `ORDINARY_NAMES` in `check_mini_ro.py` list both sides. Sizes stay visible, except inside `~/.ssh`, keychains, Messages, Mail, browsers and chat applications, which do not list |
| Outside the sandbox | two fixed programs `mini_ro.py` runs itself: `/bin/ps` for the list the `ps` shim prints (the program's path, no arguments), and `/usr/bin/log show` at the start of a command, from checked options, because `log` refuses any sandbox. Alone, `log show` ends with its own exit status and its diagnostics on stderr. With `\| <commands>` only its output goes down the pipe, the exit status is the last command's, as in a shell, and a failure of `log` itself is named on stderr and kept as `log_status` in the call log |
| Limits | 300 s, 256 KiB of output, 1 GiB resident, two commands at once, 128 processes; `nice` 19 and throttled disk I/O. The limits hold until the command has ended, also when it has closed its output or the caller does not read. When a call ends or its caller hangs up, every process carrying its sandbox is killed, however it detached, and its slot is free. A process that cannot be killed within a few seconds makes the call a runner fault: exit status 70, the number left on stderr and in the call log (`leftover`, `left`), and its slot stays taken until the process is gone, which every new call that needs a slot tries again |
| Settings | on the mini, options of `mini_ro.py` in the `authorized_keys` line: `--timeout`, `--max-output`, `--max-memory`, `--slots`, `--state`, `--log`. In the container `MINI_RO_HOST` in `remote-services.env`; the key and `known_hosts` in `$DSH_HOME/mini-ro/` |
| Log | one JSON line per call (time, source, command, outcome, status, seconds, bytes) in `~/srv/logs/mini-ro/calls.jsonl`, mode 0600, rotated once at 5 MiB |

What it does not hold back:

- Names decide what is private. A secret in an ordinary file with an ordinary name (`notes.txt`, a service's `.yaml`, a log line) reads. Everything the command prints reaches the model.
- `KERN_PROCARGS2` gives any process the environment of every process of the same user, and no sandbox rule covers it (macOS 27.2). The profile therefore refuses every interpreter that can make raw C calls (Python, Perl, Ruby, Tcl, `osascript`, `lldb`, `vim`) and everything outside the system volume. A new system tool with such an ability would reopen it: read the list in `mini-ro.sb` after a major macOS update.
- `sandbox-exec` is deprecated and undocumented. If it stops working the command does not run; `check_mini_ro.py` shows whether it still holds.
- It costs CPU and disk reads, at low priority.

The alternative, a separate low-privilege account, is the kernel's own answer to the second point, but by itself it still writes to `/tmp` and shared directories, reaches the network and local sockets and needs the same sandbox; it also takes an administrator to create, access entries on the owner's private directories to read anything, and a second channel as the owner to size the rest. service-manager's command channel was not extended: its controller holds Full Disk Access and the operate token, and it would have to be rebuilt and signed on every node to run arbitrary commands.

Install, in this order:

1. In the container, once: `mkdir -m 700 -p $DSH_HOME/mini-ro && ssh-keygen -q -t ed25519 -N '' -C mini-ro-dsh -f $DSH_HOME/mini-ro/id_ed25519`. Only the `.pub` file leaves the volume.
2. On the mini, as the owner's account, from a checkout: `fork/deploy/mini-ro/install.sh --authorize <that .pub file> --from <the container host's tailnet address>`. It puts a complete copy into its own directory under `~/srv/opt/mini-ro/versions`, runs that copy's `check_mini_ro.py` in the real sandbox (about three minutes), then points `~/srv/opt/mini-ro/current`, which the key's line runs, at it, and adds the key. When a check fails it adds nothing.
3. In the container: write the mini's host key to `$DSH_HOME/mini-ro/known_hosts` as `mini-ro ssh-ed25519 <key>`, the key read on the mini from `/etc/ssh/ssh_host_ed25519_key.pub`.
4. On the container host: set `MINI_RO_HOST` in `remote-services.env` and restart DSH.
5. Check from the container: `mini-ro 'df -h /'` prints the disk; `mini-ro 'touch ~/x'` says `Operation not permitted`.

Update: `install.sh` again without options; run it after every macOS update, for the checks. Calls keep using the installed version until the new one has passed; then one rename switches, and a running call finishes with the files it began with. If the new version fails, the script checks the installed one again: it stays when it passes, and when it fails too (macOS changed what the sandbox enforces) `current` is removed and the key runs nothing until an install passes. If `authorized_keys` cannot be read, the script stops and leaves it as it was. Off: `install.sh --revoke` on the mini, which removes the key's line.

### Host DNS

The tailnet's search domains `nyu.edu` and `aliyuncs.com` land on `tailscale0` in `systemd-resolved`, which then sends every name under them only to `100.100.100.100`; that answers SERVFAIL for public names, and the containers inherit it through Docker's resolver, so `brightspace.nyu.edu` and the Aliyun endpoints stop resolving. The LAN link claims the same domains as routing domains, which outrank the tailnet's search domains, and stays the default route for all other names. Without `DNSDefaultRoute=yes` a link that has only routing domains stops answering every other name.

1. As root, write `/etc/systemd/network/10-netplan-<lan link>.network.d/50-tailnet-search-domains.conf` (`<lan link>` is the interface of the default route, `ip route show default`; netplan names its file after it):
   ```ini
   [Network]
   Domains=~nyu.edu ~aliyuncs.com
   DNSDefaultRoute=yes
   ```
   It holds from the next `networkctl reload` or boot; to apply it now: `sudo resolvectl domain <lan link> '~nyu.edu' '~aliyuncs.com'` and `sudo resolvectl default-route <lan link> yes`.
2. Check on the host and in the container: `getent hosts brightspace.nyu.edu github.com` and `sudo docker compose exec dsh getent hosts brightspace.nyu.edu github.com` print an address for each; `resolvectl domain` lists the two `~` domains on the LAN link.
3. A search domain added to the tailnet later needs the same `~` entry in this file.

### Linux overrides

`fork/deploy/container/linux-overrides.yml` lists what this host changes in the event profile, key by key: `bash-sandbox` `oomScoreAdj: 1000` ("Agent environment"), `headless-browser` `headless: false` and `timezone: America/New_York` ("Browser identity"), `cdpStealth: true`, `channel: chrome` and `gpu: angle-egl` ("Browser identity"), `maxTabs: 8` and `tabIdleMinutes: 10` (sized when the container had 5 GiB, and kept as headroom on the 7.3 GB host: the windowed Chromium takes about 250-330 MB per open page; the bundle's 20 tabs, sized on the 16 GB mini, got Chromium killed by the container's memory limit), `chromiumSandbox: true` and `cookies: false` (no agent is offered `headless_browser_cookies`, whose result holds the session cookies; `courses_run_collector` reads them inside the service; the event bundle sets it too, and this merge keeps it in the owner's row) and the browser recordings `auditMode`, `autoGif`, `recordTypedText` and `auditMaxMB` ("Browser recordings"), `web-search-searxng` `baseURL: http://searxng:8080`, `voice` `tts.ffmpegPath: /usr/bin/ffmpeg` and `asr.baseUrl` from `VOICE_ASR_URL`, `sysmon` `mounts` (only `/Users/dsh-runtime`, as Server disk (DSH data): the container's overlay root sits on the same disk; System status reads memory, the container's memory limit, and temperatures from `/proc` and `/sys` by itself), and `qq` and `qq-login` disabled (the recorder stays on the mini). No one edits the owner's patch by hand for them; they reach the service in two places, and `linux-overrides.mjs` beside the file does both:

- **The deployment layer `@deepseek-ai/linux-container`.** The image build writes it from the shipped composition (`dsh event --dump-default-config`): each listed row's composed config with the keys merged in, so it restates the bundle's other fields, and it fails the build when a row is gone or a value does not reach the composition. `setup-profile.sh` mounts it right after the shipped bundles and below the owner's patch, so a row the owner never touched gets the Linux values, and a Web UI save, which writes the row's whole effective config into the owner's patch, carries them along.
- **The owner's rows of the same ids.** A patch row replaces the whole `config` of the row below it, so a row in the profile patch copied from the mini (`headless-browser` with the tab cap an agent set there, `voice` with the Homebrew ffmpeg) would hide the layer. On start the entrypoint merges the listed keys into such rows and keeps every other key and comment; a row without `config` stays without it. It does this once per version of `linux-overrides.yml` and records the version in `$DSH_HOME/profiles/event/linux-overrides.applied.json`, so a value the owner later saves for one of these keys stays; a new image with a changed file merges again. The log names each merged key (`linux-overrides: merged overrides version …`).

Check which layer set a row: `sudo docker compose exec dsh node /opt/dsh/app/node_modules/@deepseek-ai/dsh/lib/bin.js event --dump-config`, where the row's header names `@deepseek-ai/linux-container` and, when the owner's row changes it further, the owner's patch. To change an override, edit `linux-overrides.yml` and deploy the image.

### Copy the home from the mini

> Done: the cutover finished, the mini's DSH is retired and its home archived ("Mini fallback (retired)"). This section records how the copy worked; its `dsh-runtime` paths are the retired source.

`fork/deploy/container/migrate-home.sh` runs on a machine that reaches both hosts with ssh (`ssh mini`, `ssh server`), from a checkout of the deployed commit. The mini streams a tar of DSH's part of `/Users/dsh-runtime`, read as `dsh-runtime` through `sudo -n -u` from `cd /`, through this machine's pipe into root's `tar` on the server, which unpacks it into the volume `dsh-home`; nothing lands on this machine's disk except the two manifests (names, modes, sizes, SHA-256) and the path lists in a private temporary directory removed on exit. Each entry lands owned by `10001:10001` with its permission bits (a `0600` key stays `0600`), symlinks stay links, and the volume root is `0700`. Then the script lists both sides and compares them, printing counts and each differing path, never contents. It only reads the mini: nothing deletes, moves or changes a file there, and deletions happen only inside the volume.

An empty volume gets the whole selection. A volume that holds an earlier copy (it has `.dsh`; anything else is refused) gets only the difference: from the two manifests the script deletes, inside the volume, every entry the source lacks (and the entries it replaces that are not directories), then sends only the missing and different entries, and compares the whole volume with the source as strictly as after a full copy. So a pre-copy made while the mini serves leaves the cutover only the files that changed since, plus what a drill run wrote into the volume, which is deleted.

After a copy that compares clean (in `drill`, after any copy), `chromium-secrets.cjs` re-encrypts the copied browser profiles' secrets in a throwaway container of `--dest-image` (default `ghcr.io/stevenli-phoenix/dsh:main`; pass the deployed tag), with no network, as `10001`, on the volume alone. Both hosts run Chrome for Testing 153.0.8010.12 with `--use-mock-keychain --password-store=basic`, and both store a secret as `v10` + AES-128-CBC (IV of 16 spaces) over the same plaintext (a cookie's starts with the SHA-256 of its host); the key differs: on macOS PBKDF2-HMAC-SHA1 of the mock keychain's `mock_password` with salt `saltysalt` and 1003 iterations, on Linux the fixed PBKDF2 of `peanuts` with one iteration. Linux Chromium deletes every cookie it cannot decrypt, which logged the drill's copy out of every site. Every `v10` value in each profile's `Cookies`, `Login Data`, `Login Data For Account`, `Web Data` and `Account Web Data` is decrypted with the macOS key and encrypted with the Linux one, so cookies, saved passwords and their notes, autofill payment data and account tokens move; a value that already reads with the Linux key is left alone, so a second run changes nothing. It prints counts per database column, never a value. `verify` afterwards counts those databases as `re-encrypted` instead of different. The copy is limited by this machine's links to both hosts; ssh compresses it. On the mini itself (with `ssh server` from its login user) `--source-host local` sends it directly.

| Mode | Use | Source service | Differences |
|---|---|---|---|
| `drill` | Rehearsal or pre-copy while the mini serves | May run | Listed (files it wrote during the copy); exit 0 |
| `final` | Cutover, over the pre-copy or into an empty volume | Must be stopped: no `dsh-runtime` process runs `lib/bin.js event` and launchd is not running `app.lishuyu.dsh-events`, checked before and after; otherwise it refuses and copies nothing | Any difference fails |
| `verify` | Compare an existing copy again | Either | Any difference fails, except the re-encrypted browser databases |

All three refuse a volume that a running container uses. `final` (and `drill` over an earlier copy) deletes from the volume whatever the mini no longer has and overwrites what differs, so once the server serves (Cutover step 6) the volume holds newer data than the mini, and neither may run again, not even while the container is stopped: it would replace the server's Sessions, ledgers and logins with the mini's older copy. After the cutover only `verify` is safe, and it reports the server's newer files as differences. `--dest-volume`, `--source-host`, `--dest-image` and the other options (`--help`) point it elsewhere for a test. `fork/deploy/container/check-migrate-home.sh` checks the selection, the difference copy and the re-encryption offline; the image build runs it.

| Copied (relative to `/Users/dsh-runtime`) | Why |
|---|---|
| `.dsh` | `DSH_HOME`: profiles, Sessions, storages, attachments, `.env`, `.credentials.yaml`, the channels' logins |
| `.agents` | `DSH_AGENTS_HOME` |
| `work`, `me`, `bili`, `qqbot` | Workspaces the bundles name (`work/events`, `work/cc`, `work/jobapplication`, ...) |
| `src` | The agent's own clones (`service-code` skill) |
| `Codes` | A course repository the course tasks work in |
| `opt/courses-collector` | The courses sync's collector; `setup-profile.sh` moves a copied directory aside and links the path to the build's copy |
| `bin` | The agent's own scripts, and `cc-bridge`'s Claude Code launcher `claude-dsh` |
| `.claude`, `.claude.json`, `.config/claude-code` | `cc-bridge`'s Claude Code settings and login |
| `.config/gh`, `.config/git`, `.gitconfig`, `.ssh` | The service account's git and gh identity |
| `logs/self-improve.jsonl`, `logs/self-improve.md`, `logs/.self-improve-triage.json`, `logs/repair-queue.md`, `logs/repair-queue-done.md`, `logs/repair-queue-done.archive-*.md`, `logs/subagent-pains.md`, `logs/github-identity.log` | Ledgers the skills append to |
| `logs/bs-session.log`, `logs/dsh-sync-conflict/`, `logs/dsh-sync-dry.log`, `logs/dsh-sync-result.txt` | The Brightspace session's and the sync tasks' ledgers |

Left out: everything else in the home (`.ams`, `ams`, the rest of `opt` with the local models, `Library`, `.Trash`, `.local` with the macOS `claude` binary, `bin/macmon` and `bin/godot` (macOS programs; `godot` links into an application bundle), the other files in `logs`), and anywhere inside the copied entries `node_modules` (including the profile's links into the mini's build, which `setup-profile.sh` makes again), `.venv` and every other Python virtualenv (a directory holding `pyvenv.cfg`, such as the course repository's `.venv-tch`), `__pycache__`, `.pnpm-store`, `.DS_Store`, `.dsh/run` (the old host's sockets and pid files), and sockets and FIFOs. In a Chromium user-data directory (a `Default` profile beside `Local State`, `Default/Preferences`, the cookie database or a `SingletonLock`, such as `.dsh/data/headless-browser/profile`) it also leaves out the old browser's `SingletonLock`, `SingletonCookie` and `SingletonSocket`, and the caches Chromium rebuilds: `ShaderCache`, `GrShaderCache`, `GraphiteDawnCache`, `component_crx_cache`, `extensions_crx_cache`, `Crashpad`, `BrowserMetrics` and `BrowserMetrics-spare.pma`, and in each profile (`Default`, `Profile N`) `Cache`, `Code Cache`, `GPUCache`, `DawnGraphiteCache`, `DawnWebGPUCache` and `blob_storage`. Cookies, Local and Session Storage, IndexedDB, Service Worker and Cache API storage, preferences, history and the other databases are copied. The lists live in `migrate-home.py`.

### Drill

A drill starts a copy of the mini's home here with no outside network while the mini keeps serving: to see that the home loads, what its Sessions and settings look like, and what it costs in memory. The copy holds the channels' logins (WeChat, Gmail, GitHub, Bilibili); an instance that reached a channel with them could log the production one out. So a drill runs only through `compose.drill.yaml`, never through `dsh.service`. That file puts every service on an internal network (no gateway: no internet, no tailnet, no names outside the project) and adds `drill-port`, a TCP relay on the host's `127.0.0.1:3081` that connects only to `dsh:3081`.

1. Keep `dsh.service` stopped and disabled (`systemctl is-enabled dsh` prints `disabled`), and install `compose.drill.yaml` beside `compose.yaml` (the install line under "systemd").
2. `fork/deploy/container/migrate-home.sh drill --dest-image ghcr.io/stevenli-phoenix/dsh:<full sha>` (from the machine with both ssh hosts). A volume left by an earlier drill is brought up to date; the copy ends with the browser secrets re-encrypted.
3. `cd /srv/dsh && sudo docker compose -f compose.yaml -f compose.drill.yaml up -d`.
4. Check the isolation before anything else; each must fail: `sudo docker compose -f compose.yaml -f compose.drill.yaml exec dsh curl -sS -m 5 https://github.com`, the same with `https://100.76.20.88` (the mini's tailnet address) and with a Service name.
5. Open the Web UI through `ssh -L 3081:127.0.0.1:3081 server`: the first-login URL is `sudo docker compose -f compose.yaml -f compose.drill.yaml logs dsh | grep -o 'http://[0-9.]*:3081/?token=[^ ]*' | tail -1`, with the host replaced by `127.0.0.1:3081`. Channels, models and the services on the mini fail in the logs; nothing reaches them.
6. `searxng` and `disk-watch` run and stay healthy in this mode: SearXNG answers every search with no results (each engine reports `HTTP connection error`), and `disk-watch` reads the volume and posts to `dsh:3081` on the drill network as usual. `drill-port` is the one container with a route out, and it runs only the relay.
7. End it: `sudo docker compose -f compose.yaml -f compose.drill.yaml down`. The volume holds the channels' logins; keep it as the pre-copy for the cutover, whose final copy deletes what the drill run wrote, or remove it (`sudo docker volume rm dsh-home`).

### Cutover

In order; each step names its check and the way back. Going back always means: the mini's DSH, stopped but never deleted, starts again, and the Tailscale Service names point at the mini again. What the server instance records after step 6 stays in the server's volume. The service is down from step 4 to step 6: the difference copy and the compare, not the whole home.

1. **Reachability.** The tailnet's access rules let `server` reach every Service name in `remote-services.env` (and the TTS and `hotwatch` addresses), and let the mini's services reach `dsh.tailc2559b.ts.net` (step 8); each name serves its mini service on 443. Check from this host: `curl -sS -o /dev/null -w '%{http_code}\n' https://bili.tailc2559b.ts.net/healthz`, and likewise `https://yt2bili.tailc2559b.ts.net/system`, `https://autocut.tailc2559b.ts.net/health` and the AMS intake: an HTTP status, not a connection error; "Host DNS" is in place and `getent hosts brightspace.nyu.edu github.com` prints both. Back: nothing has changed.
2. **Host files.** `remote-services.env` from the example, with `dsh.tailc2559b.ts.net` in `DSH_TRUSTED_HOSTS`; `host-events.env`; `/etc/dsh/notify.env`; `DSH_IMAGE_TAG=<full sha>` in `.env`; then `sudo docker compose pull`. Check: `sudo docker compose config | grep -E 'BILI_SVC_URL|DSH_TRUSTED_HOSTS'` shows the values. Back: nothing runs yet.
3. **Pre-copy.** While the mini still serves: `fork/deploy/container/migrate-home.sh drill --dest-image ghcr.io/stevenli-phoenix/dsh:<full sha>` (or keep the drill's volume and run it again). Check: it ends with `drill copy verified`. Back: nothing runs yet; remove the volume.
4. **Stop the mini's DSH, keep it.** On the mini: `sudo launchctl disable system/app.lishuyu.dsh-events` (so a reboot does not start it) and `sudo launchctl bootout system/app.lishuyu.dsh-events`; the plist, the build and the home stay. Check: `launchctl print system/app.lishuyu.dsh-events` cannot find the service and `pgrep -u dsh-runtime -f 'lib/bin.js event'` prints nothing. Back: `sudo launchctl enable system/app.lishuyu.dsh-events && sudo launchctl bootstrap system /Library/LaunchDaemons/app.lishuyu.dsh-events.plist`.
5. **Copy the difference.** `fork/deploy/container/migrate-home.sh final --dest-image ghcr.io/stevenli-phoenix/dsh:<full sha>`: it lists both sides, deletes from the volume what the mini no longer has, sends only the missing and different files, compares everything, and re-encrypts the browser secrets. Check: `plan:` names how many entries it sent, the compare shows 0 missing, extra and different, and it ends with `final copy verified`. Back: step 4's way back; then remove the volume.
6. **Start.** `sudo systemctl enable --now dsh.service dsh-health.timer`. Check: `sudo docker compose ps` shows three `healthy` services; `sudo docker compose logs dsh | grep -E 'setup-profile: .* bundle layers|linux-overrides'` shows the full bundle list (the shipped bundles, `@deepseek-ai/linux-container` and the owner's) and the merged keys; the `--dump-config` of "Linux overrides" names `@deepseek-ai/linux-container` on `web-search-searxng`; `sudo docker compose logs dsh | grep 'web_fetch digest via https://'`; `sudo docker compose exec dsh sh -c 'curl -sS -o /dev/null -w "%{http_code}\n" "$BILI_SVC_URL/healthz"'`; Settings → Service overview shows bili-svc and the AMS intake up; once the browser runs, `sudo docker compose exec dsh sh -c "ps -eo args | grep ^/opt/ms-playwright | grep -c -- --no-sandbox"` prints 0. Back: `sudo systemctl disable --now dsh.service dsh-health.timer`, then step 4's way back.
7. **Move `dsh.tailc2559b.ts.net`.** The Tailscale Service `dsh` is served by this host to `http://127.0.0.1:3081` and no longer by the mini. Check: from another tailnet device, `https://dsh.tailc2559b.ts.net/` answers (401 without the cookie) and the first-login URL from `sudo docker compose logs dsh`, with that host, signs in. Back: serve the name from the mini again and stop serving it here.
8. **Event senders on the mini.** Every mini service that posts to `/hooks/events` (kaorou, `autocut-worker`, bili-svc, presence, `journal-gate`, the mini's `disk-watch`, and any other holder of an `EVENT_INGEST_TOKEN_*`) posts to `https://dsh.tailc2559b.ts.net/hooks/events`; one that still posts to `127.0.0.1:3081` has reached nothing since step 4. Check: the message flow page counts each source's next event. Back: point them at `127.0.0.1:3081` again with step 4's way back.
9. **Channels.** Send a WeChat message; the answer arrives, and `journalctl -u dsh` shows the turn. Back: steps 7, 6 and 4 backwards.

## Operate

> The mini rows below (`deploy-dsh.sh`, `upgrade.sh`, `launchctl … app.lishuyu.dsh-events`) belong to the retired mini install; on the container host use "Upgrades" and "systemd" above.

Patch edits (`$DSH_HOME/cordis.patch.yml`, the profile patch) reload live; `.env` edits need a restart; a new build hot-reloads or restarts as "DSH itself" describes. The composition is the fork bundle layers linked from the build (`@deepseek-ai/dsh-event-bundle` as the service skeleton, then one bundle per feature; `fork/bundles/event/README.md` has the mount order); the profile patch `profiles/event/cordis.patch.yml` is the owner's layer, where Web UI settings save, and upgrades keep it. A home patch entry replaces that entry's whole `config`, so override only entries whose config it restates in full, and the Web UI refuses to save an entry the home patch sets ("Configuration for … is overridden by a home patch").

| Task | Command |
|---|---|
| Change what is watched | Ask the agent on WeChat, or use Settings → Subscriptions and monitors (pause, resume, delete, create; reminders too) |
| See whether every service is up | Settings → Service overview (bili-svc, QQ, WeChat, voice, Claude Code, AMS intake, event bus, balance); its Manage links open each service's section |
| Start or stop a Claude Code session, try the voice | Settings → Claude Code and voice |
| Upgrade | `fork/deploy/deploy-dsh.sh` from a checkout of the pushed commit (§21, "DSH itself"), which picks the hot path or the restart |
| Upgrade by hand: a first install, or `dsh-upgrade` cannot run | `fork/deploy/upgrade.sh` (run it from a separate `git worktree` so the main tree stays editable; it keeps the new build and the one the service still runs from and deletes the rest, in `builds.noindex` or in the old layout directly under `/Users/Shared/dsh`), then `sudo -n -u dsh-runtime /Users/Shared/dsh/current/fork/deploy/setup-profile.sh /Users/dsh-runtime/.dsh /Users/Shared/dsh/current`, `sudo -n launchctl kickstart -k system/app.lishuyu.dsh-events`, and once the service answers `fork/deploy/prune-builds.sh /Users/Shared/dsh /Users/Shared/dsh/current/` to remove the replaced build |
| See which layer set a configuration row | `DSH_HOME=<home> node <prefix>/node_modules/@deepseek-ai/dsh/lib/bin.js event --dump-config` (from source: `pnpm dsh event --dump-config`) |
| Go back | Deploy the old commit like any other (`git revert` and upgrade, or write the commit into `dsh-upgrade/request`); no old build is kept, and any commit rebuilds from git |
| Re-bind WeChat | Step 6 again; no restart needed |
| New chat Session (e.g. after a model change) | Send `/new` on WeChat |
| Stop | `sudo launchctl bootout system/app.lishuyu.dsh-events` |
| Status | `launchctl print system/app.lishuyu.dsh-events \| grep -E 'state\|pid'`; `tail /Users/dsh-runtime/logs/stdout.log` |
