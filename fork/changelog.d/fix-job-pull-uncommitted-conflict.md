### Fixed
- `tool-job-apply` `job_repo` pull and sync (2026-12-24): when an uncommitted edit and a pulled commit change the same lines, the pull is undone with the edit kept and the answer names the file; before, it reported success and left conflict markers in `answers.md`, `TODO.md` or the log, which the next commit pushed.
