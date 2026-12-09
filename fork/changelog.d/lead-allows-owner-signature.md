### Fixed
- The job application lead can run `owner_signature_verify` (2026-12-08): the job tools' call guard admits only its own roster, and the lead's roster lacked the verifier even after the job-lead preset listed the plugin, so the call failed with "This job preset cannot run that tool".
