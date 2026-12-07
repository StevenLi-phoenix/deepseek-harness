### Fixed
- `job_issue` close records the outcome (2026-12-07): it takes the outcome as `text`, posts it as a comment and closes only once that comment landed; before, a close ignored its `text`, so DSH closed jobapplication #784 with no outcome on GitHub.
