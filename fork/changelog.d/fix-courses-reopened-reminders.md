### Fixed
- `courses` deadline reminders (2026-12-24) include submitted work the owner reopened: the poller treated any `submitted` task as done, while the courses service still lists a reopened one, so a task to hand in again passed its deadline without a word.
