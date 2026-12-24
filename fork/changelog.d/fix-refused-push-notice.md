### Fixed
- `event-ingest` (2026-12-24): a push refused for its token, body, size or content type is logged with its caller, and the first one a day per source and status reaches the notification desk as `host.event-ingest.warn`; before, an unknown token left only an unattributed log line and a refused body left nothing, so a sender could lose every event unnoticed.
