### Fixed
- `main`'s checks pass again after `plugin-compat` was deleted (2026-12-07): `scripts/ci-workflow.spec.ts` still asserted the two deleted workflows and a failover note still linked `plugin-compat.yml`, so `static` (markdown links) and the coverage shard holding that spec failed on every pull request.
