### Fixed
- `github-pr-steward` takes the events of `game-design-projects/donjon` (2026-12-21): the rename had reached the App's identity list but not this route, so no pull request event there woke it; a test keeps the two lists equal. Its instructions now say issues are not part of the task: it starts, edits and closes none.
