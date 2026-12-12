### Fixed

- `headless-browser` moves an unreadable `keepalive.json` aside to `keepalive.json.unreadable-<time>` (2026-12-12): the 0-byte file an in-place write left on 2026-12-05 was never rewritten, since a store with no records writes nothing, so every start on the Linux host (71 in 8 days) warned it was not valid JSON.
