### Fixed
- `tool-job-apply` jobtracker reads (2026-12-17): roll back the 2026-12-13 size-fallback change (PR #141), which the self-improve ledger measured as a guard regression — the job batch's turns per day fell from 529.9 to 39.5 and failed turns rose from 0.9% to 6.3% after deployment (entry `si-20261213-1`) — restoring the previous single-answer read.
