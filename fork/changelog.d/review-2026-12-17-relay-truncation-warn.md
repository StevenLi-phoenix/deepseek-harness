### Changed
- `owner-relay` job lead forwards (2026-12-17): a forward cut to `jobLeadMaxForwardBytes` now logs a warning with the text's byte size, since a CJK `job_report` summary within its 6000-character bound can pass the 8192-byte cap.
