### Removed
- The `Build PR preview` workflow is gone from the fork (2026-12-16): it uploaded every pull request's Web preview to Cloudflare Pages, which no fork review opened, and Fork CI's `build` and `typecheck` jobs already run the same build and aggregate type checks.
