# The hot plugin artifact of one commit (fork/deploy/RUNBOOK.md, "Linux container host", "Upgrades"): the tarballs
# pack-hot-plugins.sh makes from a build of that commit, with COMMIT (the full SHA) and SHA256SUMS (one `<sha256>  <tarball>`
# line per tarball), as an image of files only. The `Fork hot plugins` workflow builds it from the pack directory and pushes
# ghcr.io/<owner>/dsh-event-hot:<full commit SHA>; the container host's upgrade unit pulls it, checks the revision label, COMMIT
# and every checksum, and copies the files out without running anything from it.
FROM scratch
ARG DSH_COMMIT
LABEL org.opencontainers.image.source="https://github.com/StevenLi-phoenix/deepseek-harness" \
      org.opencontainers.image.description="DSH fork hot plugin tarballs" \
      org.opencontainers.image.revision="${DSH_COMMIT}"
COPY . /hot/
