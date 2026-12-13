#!/usr/bin/env node
// Review and undo memory changes in <DSH_HOME>/owner-memory: waiting writes, per-Session rollback, and erasing an entry
// with every trace. `ids` prints ids, categories, and counts without text; `recent` and `show` print text so the owner can
// find the entry a notice meant. Run it as the service user from an installed build; on the Linux container host:
//   ssh server 'cd /srv/dsh-event && sudo docker compose exec dsh-event node /opt/dsh/app/fork/deploy/memory-admin.mjs ids'
// Commands: ids, recent [--limit n], show <id>, approve <id>..., discard <id>..., revert <id>..., rollback --session <id>|--since <ISO> [--dry-run], forget --purge <id>..., feedback add|list|forget (the owner's keep/delete verdicts on persona replies; `add` reads one JSON object on stdin)
import { runAdminCli } from '@deepseek-ai/dsh-owner-memory/cli'

process.exitCode = await runAdminCli()
