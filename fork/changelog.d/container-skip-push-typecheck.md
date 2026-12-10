### Fixed
- In the container the pre-push hook skips its repository-wide typecheck (`LEFTHOOK_EXCLUDE=typecheck` in the image), which the kernel killed in the 5 GiB container (2026-12-10): the first round of the rewritten self-improvement loop tested a fix and could not push it. Fork CI still runs the typecheck on every pull request (takes effect with the next image).
