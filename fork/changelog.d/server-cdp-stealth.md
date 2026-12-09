### Changed
- The container host's browser keeps `cdpStealth` off (`linux-overrides.yml`, 2026-12-08): turned on, every browser launch failed because the image's playwright-core is not the patched build (PR #57), so it is off until the image ships the patch.
