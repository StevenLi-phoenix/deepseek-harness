### Changed
- The `sysmon` heap line names the heap right after the latest full collection (2026-12-12): `used` counts garbage V8 has not collected yet, so the 500-900 MB it showed on the container host could not tell live data from garbage; `<live> MB live after the last full collection (<n> s ago)` can.
