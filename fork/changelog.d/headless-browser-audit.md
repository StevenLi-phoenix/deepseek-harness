### Fixed
- A page embedded inside a frame a person cannot see (faded out or moved off the page) is left out of a read like the frame itself (2026-12-10): the read judged each frame by its own element only, so text in a nested frame under a hidden frame came through.
- The hosts a job page embeds (for a vendor's mailed code) include pages inside embedded pages (2026-12-10), and an upload button inside an embedded form page attaches to the file input its click added in that page, with the marks cleared on every failure and a wait that fails for any reason but running out reported as it is.
