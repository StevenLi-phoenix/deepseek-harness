### Fixed
- `bili` scouting (2026-12-24): a wake that the owner's messages stopped gets a whole hour for its turn once it goes on. The hour counted from the wake's first prompt, so after a longer talk the wake was recorded as `failed` within a minute of going on, and what that turn read, graded, and coined was not counted.
