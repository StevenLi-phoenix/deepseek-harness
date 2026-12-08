### Fixed
- The job application lead verifies signed owner envelopes (2026-12-08): the job-lead preset lists its own plugins and lacked `owner-signature`, so `owner_signature_verify` never reached it and a relayed owner message could only be treated as unverified text.
