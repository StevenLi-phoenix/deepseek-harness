### Fixed
- `mini-ro` (2026-12-24): the rules that keep files with secret names from reading cover more credential, key, token, session and dump names, and the checks list them next to the log paths that must read. Logs and notes whose name only contains such letters (`metrics.log`, `restore.log`) read now. Takes effect when `fork/deploy/mini-ro/install.sh` is run on the mini again.
