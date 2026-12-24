### Fixed
- `courses` deadline reminders (2026-12-24) cover tasks that show only a closing date, such as a quiz with an availability end and no due date: the poller left out every task without `due_at`, so such a task closed without one reminder. It counts down to the closing time at the usual checkpoints, and the message says so.
