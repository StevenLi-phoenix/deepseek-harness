### Fixed
- The courses collector's materials area (2026-12-24) saves the files an assignment folder hands out: it looked for `Id` where Brightspace sends `FileId`, so every one was skipped as `no_id` and never archived, while the area still counted as checked.
