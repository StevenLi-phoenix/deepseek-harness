### Changed
- The self-improve ledger refuses to open an entry in a family that has no sessions in the logs, naming the family of the entry being retried, and its report tells the next round to reopen an entry that was opened that way (2026-12-10: a retry was opened under an artifact name instead of the family `微信`, so its baseline was empty and it could never be measured).
