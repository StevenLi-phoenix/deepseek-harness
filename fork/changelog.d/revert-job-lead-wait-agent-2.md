### Fixed
- Reverted pull request #158: the job lead guard again refuses `wait_agent` (2026-12-25). The ledger's fixed rule measured the change as rollback after codex_login_expired errors made the job-apply family's turns per day fall from 39.9 to 12.0 and failed turns rise from 2.2% to 87.5%; the change is withdrawn as the rule requires.
