### Fixed
- `tool-job-apply`: the `skill` tool returns the whole job skill (2026-12-24). It read `SKILL.md` through `job_repo`'s 64 KiB file read, and the file passed that size on 2026-12-05, so `job-apply` workers lost its end: the hard rules, write-through logging, git discipline and half of the reporting rules.
