### Fixed
- The `job_issue` `limit` parameter schema now states its range, an integer from 1 through 50 (default 30) (2026-12-29): the job-lead model passed 60/100/200 and got `Issue limit must be an integer from 1 through 50.` 80 times in three days (23 turn steps), learning the bound only from the refusal; the bound sits beside the parameter it constrains, validation is unchanged.
