### Fixed
- `tool-job-apply` job-lead roster (2026-12-21): the lead can call `wait_agent` again (as the job-lead preset's `wait: true` and its persona say); the tool guard refused every call (52 in the last 7 days after the 12-19 revert), so the lead gave up waiting and ended its turn. Apply and inbox presets still refuse it.
