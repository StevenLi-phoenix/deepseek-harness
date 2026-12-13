#!/usr/bin/env node
// Bind a WeChat bot to the event service: shows a QR code, asks for the number WeChat may show,
// and writes <DSH_HOME>/wechat/account.json (mode 600). Prints the bot and owner ids, never the token.
// Run it as the service user (the container's) from an installed build, so the account file belongs to that user:
//   ssh -t server 'cd /srv/dsh-event && sudo docker compose exec dsh-event node /opt/dsh/app/fork/deploy/wechat-login.mjs'
// The running service picks the new account up within 30 seconds; no restart is needed.
import { runLoginCli } from '@deepseek-ai/dsh-wechat'

process.exitCode = await runLoginCli()
