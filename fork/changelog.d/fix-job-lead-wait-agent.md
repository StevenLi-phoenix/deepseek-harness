### Fixed
- `tool-job-apply` job-lead roster (2026-12-17): the lead can call `wait_agent` now, as its persona and the job-lead preset's `tool-subagent-control` (`wait: true`) say; the tool guard had refused every call since 2026-12-02 (45 calls, 30 in the last 7 days), so the lead gave up waiting and ended its turn. Apply and inbox presets still refuse it, since they do not install the wait tool.
