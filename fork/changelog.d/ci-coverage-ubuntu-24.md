### Fixed
- Fork CI's coverage shards run on `ubuntu-24.04`: on `ubuntu-latest`'s new 26.04 image, Playwright's `install --with-deps chromium` asks for font packages 26.04 does not carry and the shard failed before any test ran, turning `main` and pull requests red at random (2026-12-10).
