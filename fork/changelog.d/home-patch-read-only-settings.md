### Fixed
- Settings never write the home patch again (2026-12-15): since upstream `dsh-v0.3.0-rc.1` the config editor saved edits of an entry the home patch sets into `~/.dsh/cordis.patch.yml`; it now refuses them with a message naming the home patch, the Settings page shows those entries read-only, and an immutable (`chflags uchg`) home patch no longer matters to a save.
