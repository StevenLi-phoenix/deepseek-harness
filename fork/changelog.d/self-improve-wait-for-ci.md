### Changed
- The `self-improve` skill waits in the same round for its pull request's checks, merges when they pass, and deploys, and the ledger's report tells the next round the same for an undeployed change (2026-12-10: a round pushed the main chat's fix as #95 and ended while CI was still running, leaving the merge and deploy for the next day).
