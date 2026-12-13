#!/usr/bin/env node
// Create or bind the QQ bot of the event service: shows a QR code for the phone's QQ, and after the scan writes
// QQBOT_APP_ID and QQBOT_APP_SECRET into <DSH_HOME>/.env (mode 600). Prints the AppID and the scanner's openid
// (the first entry for qqbot's allow.users), never the AppSecret. Options: --qr-png <file> also saves the code as
// an image, --timeout-min <n> sets the wait (default 10), --env-file <file> overrides the target.
// Run it as the service user (the container's) from an installed build, so the file belongs to that user:
//   ssh -t server 'cd /srv/dsh-event && sudo docker compose exec dsh-event node /opt/dsh/app/fork/deploy/qqbot-login.mjs'
// Restart the service afterwards: .env is read at launch.
import { runLoginCli } from '@deepseek-ai/dsh-qqbot'

process.exitCode = await runLoginCli()
