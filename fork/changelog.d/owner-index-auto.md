### Added
- `job_issue` keeps the owner's to-do index current (2026-12-07): an owner or question issue it opens gets a line in deadline order, and closing it ticks the line with the outcome; the index number comes from `indexIssue` or the answers.md rule, and concurrent writes re-read `updated_at` and retry. Bots had left eight new owner issues out of jobapplication #752 in one day.
