### Fixed
- The `sysmon` full-collection test no longer assumes V8 runs no collection of its own between two calls (2026-12-12): a major collection in the shared coverage worker failed it on pull request #120. Which `gc` entries count as full is a pure function checked with synthetic entries.
