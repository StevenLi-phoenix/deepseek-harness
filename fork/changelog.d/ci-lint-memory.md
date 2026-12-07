### Fixed
- Fork CI's `lint` job no longer hangs until someone cancels it (2026-12-07): tsgolint, the Go type checker under Oxlint, grew to 13-15 GB on the 16 GB hosted runner and starved it (a 20-job probe lost 3 of 5 jobs unbounded and none of 15 with `GOMEMLIMIT` of 7 or 9 GiB), so the job sets `GOMEMLIMIT=7GiB` and its time limit is 15 minutes (a backstop).
