### Fixed
- `event-bus` (2026-12-24): a route Session whose turn failed (key out of quota, provider error) reaches the next route or the main agent as `⚠️ <title> (error)` with the failure reason; before, `result: event` and `result: main` routes (`repair`, `ci`, `notify-funnel`, `job-mail`) passed on an empty or half-written answer that did not say the turn failed.
