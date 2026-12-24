### Fixed
- `mini-ro` `ps` (2026-12-24): `ps aux --sort=-%mem` listed by CPU and `ps axo pid,rss,comm` ignored the columns, both with exit status 0. A `--` option is now refused with the flags to use (`-m` memory, `-r` CPU), as the macOS `ps` refuses it, and `o` takes columns without a dash too.
