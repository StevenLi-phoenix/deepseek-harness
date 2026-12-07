### Changed
- The first coverage shard takes less (2026-12-07): it also runs the uninstrumented heavy suites beside its partitions, and in four runs it finished 3 to 6 minutes after the other ten (12 to 15 minutes against 6 to 9), because its test files ran 1.7 times their recorded time. It starts the file split with five minutes of file time already taken (`DSH_COVERAGE_FIRST_SHARD_RESERVE_MS`).
