### Fixed
- `tool-job-apply`: `job_repo` reads `employers-blacklist.md` and `employer-limits.md` (2026-12-24). The job skill tells every worker to read both before applying, and the tool refused them, so the employers to skip and the portal caps never reached a worker. Both stay read-only.
