### Changed
- The `service-code` skill reads a red pull request's failing job with `gh run view <id> --log-failed` and fixes from that log, instead of rerunning repository-wide checks in the container to find the cause (2026-12-10: a self-improve round could not get the CI log through the web, ran the repository lint locally, and `tsgolint` was killed for memory).
