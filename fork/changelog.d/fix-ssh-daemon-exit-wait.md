### Fixed
- The environment-ssh reconnect test waits up to 15 s for the first daemon to leave the process table after disposal instead of checking once (2026-12-10, #80): disposal awaits the SSH client and the end of its output, not the daemon's removal, so a loaded Linux runner found it alive and failed an unrelated PR's CI.
