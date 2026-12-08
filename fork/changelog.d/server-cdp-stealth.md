### Changed
- The container host's browser runs with `cdpStealth` on (`linux-overrides.yml`, 2026-12-08): pages get no `Runtime.enable`, to test whether Lever's post-submit "error verifying your application" was the CDP leak. Setting it to `false` returns to stock Playwright; the page console is not captured while it is on.
