# syntax=docker/dockerfile:1
# The fork event service as a Linux image (fork/deploy/RUNBOOK.md, "Linux container host").
# The build stage runs the mini's install chain (fork/deploy/upgrade.sh): build, pack, install-app.sh into a fresh prefix,
# install-fork-files.sh, check-setup-profile.sh; then the home copy's offline check and the Linux deployment layer. The
# runtime stage holds only that prefix, the system tools the plugins and the agent's shell run, and the Chromium the
# headless-browser plugin launches. Fork image CI (.github/workflows/fork-image.yml) builds it from the repository root:
#   docker build -f fork/deploy/container/Dockerfile --build-arg DSH_COMMIT=<full sha> .
ARG NODE_VERSION=24.23.0
ARG DEBIAN_RELEASE=trixie

FROM node:${NODE_VERSION}-${DEBIAN_RELEASE} AS build
# The Web client records the commit it was built from; without .git in the context it comes from here.
ARG DSH_COMMIT
# CI=true keeps install-lefthook.mjs from installing Git hooks; the telemetry switch keeps build-time CLI runs quiet.
ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    DSH_TELEMETRY_DISABLED=1 \
    DSH_CLIENT_COMMIT_HASH=${DSH_COMMIT}
RUN test -n "${DSH_COMMIT}" || { echo "Dockerfile: pass --build-arg DSH_COMMIT=<commit sha>" >&2; exit 1; }
# install-fork-files.sh copies with /usr/bin/rsync; check-migrate-home.sh runs the copy helper with python3.
RUN apt-get update \
 && apt-get install -y --no-install-recommends rsync python3 \
 && rm -rf /var/lib/apt/lists/* \
 && corepack enable
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm run build:official
RUN pnpm run release:pack --family vendor --out /dist/vendor \
 && pnpm run release:pack --family dsh --out /dist/dsh
RUN fork/deploy/install-app.sh /dist /opt/dsh/app \
 && fork/deploy/install-fork-files.sh /src /opt/dsh/app \
 && fork/deploy/check-setup-profile.sh /opt/dsh/app \
 && node fork/deploy/apply-runtime-patches.mjs --check /opt/dsh/app \
 && fork/deploy/container/check-migrate-home.sh
# The deployment layer of this host (fork/deploy/container/linux-overrides.mjs): the shipped composition's rows that
# linux-overrides.yml changes, with its keys merged in; then the same composition with the layer must carry every value.
RUN node fork/deploy/container/linux-overrides.mjs --self-test --prefix /opt/dsh/app \
 && home=$(mktemp -d) \
 && fork/deploy/setup-profile.sh "$home/.dsh" /opt/dsh/app >/dev/null \
 && (cd "$home" && DSH_HOME="$home/.dsh" node /opt/dsh/app/node_modules/@deepseek-ai/dsh/lib/bin.js event --dump-default-config) > "$home/composed.yml" \
 && node fork/deploy/container/linux-overrides.mjs layer "$home/composed.yml" /opt/dsh/container/linux-layer --prefix /opt/dsh/app \
 && fork/deploy/setup-profile.sh "$home/.dsh" /opt/dsh/app /opt/dsh/container/linux-layer >/dev/null \
 && (cd "$home" && DSH_HOME="$home/.dsh" node /opt/dsh/app/node_modules/@deepseek-ai/dsh/lib/bin.js event --dump-default-config) > "$home/layered.yml" \
 && node fork/deploy/container/linux-overrides.mjs verify "$home/layered.yml" --prefix /opt/dsh/app \
 && rm -rf "$home"

FROM node:${NODE_VERSION}-${DEBIAN_RELEASE}-slim AS runtime
ARG DSH_COMMIT
LABEL org.opencontainers.image.source="https://github.com/StevenLi-phoenix/deepseek-harness" \
      org.opencontainers.image.description="DSH fork event service" \
      org.opencontainers.image.revision="${DSH_COMMIT}" \
      dsh.live-build="1"
ARG TARGETARCH
ARG UV_VERSION=0.13.13
ARG UV_SHA256_AMD64=f5721ccf97321af0b405ca7d615a830a332848e3dfb293bcd93e95c829ab37a9
ARG UV_SHA256_ARM64=0fde2c32458c8679c6abfd391a99a3c313527d777859ac2331aa9882bff0aa9e
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
# What the plugins run: git and gh (job tools, github-identity.py with python3 and openssl), tmux (cc-bridge), ffmpeg
# (voice), zstd, ps (headless-browser finds its Chromium), ripgrep, curl (the kaorou subscription's and the skills' HTTP
# checks of the services on the mini), and CJK fonts for Chinese pages.
# What the agent's shell runs in its tasks (check-agent-tools.sh, run below, fails the build without any of them): JSON,
# archives and bytes (jq, unzip, zip, xxd, file, less), ssh and rsync, lsof, PDFs (poppler's pdftotext, pdfinfo and
# pdftoppm; ghostscript; mupdf's mutool; pandoc), sqlite3, bc, dig and ping, and Python with pip, venv and the modules
# its scripts import (lxml, pikepdf, PIL, pypdf, requests, yaml). Debian's pip refuses system-wide installs (PEP 668);
# the agent installs more into a virtualenv or with uv.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git gh tmux ffmpeg zstd python3 openssl procps ripgrep fonts-noto-cjk \
      jq unzip zip xxd file less openssh-client rsync lsof poppler-utils ghostscript mupdf-tools pandoc sqlite3 bc dnsutils iputils-ping \
      python3-pip python3-venv python3-lxml python3-pikepdf python3-pil python3-pypdf python3-requests python3-yaml \
 && rm -rf /var/lib/apt/lists/*
# pnpm: corepack's shims in /usr/local/bin, which download the pnpm a project's packageManager names (or corepack's
# known-good version) into $HOME/.cache/node/corepack on first use, verified against the npm registry's signatures. A
# version prepared in the image would sit on the read-only root filesystem, where corepack cannot add the other
# versions projects pin; the home volume keeps each download across restarts.
# uv and uvx: a pinned release, checked against its SHA-256 before it is unpacked.
RUN corepack enable \
 && case "${TARGETARCH:-amd64}" in \
      amd64) uv_arch=x86_64; uv_sha=${UV_SHA256_AMD64} ;; \
      arm64) uv_arch=aarch64; uv_sha=${UV_SHA256_ARM64} ;; \
      *) echo "Dockerfile: no uv checksum for ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
 && curl -fsSLo /tmp/uv.tar.gz "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${uv_arch}-unknown-linux-gnu.tar.gz" \
 && echo "${uv_sha}  /tmp/uv.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/uv.tar.gz -C /usr/local/bin --strip-components=1 "uv-${uv_arch}-unknown-linux-gnu/uv" "uv-${uv_arch}-unknown-linux-gnu/uvx" \
 && rm /tmp/uv.tar.gz
COPY --from=build /opt/dsh/app /opt/dsh/app
# The Chromium build of the playwright-core that headless-browser pins, with its system libraries, Xvfb among them: the
# windowed browser draws into a virtual display the plugin starts (RUNBOOK, "Browser identity"), so the build fails
# without it.
RUN cli=$(node -e "const { createRequire } = require('node:module'); const { dirname, join } = require('node:path'); \
      const pkg = createRequire('/opt/dsh/app/node_modules/@deepseek-ai/dsh-headless-browser/package.json'); \
      console.log(join(dirname(pkg.resolve('playwright-core')), 'cli.js'))") \
 && node "$cli" install --with-deps chromium \
 && command -v Xvfb \
 && rm -rf /var/lib/apt/lists/* \
 && chmod -R a+rX "$PLAYWRIGHT_BROWSERS_PATH"
# Google Chrome, pinned to one version and checked against its SHA-256 (the deb from Google's pool; bump both ARGs and the
# RUNBOOK's "Browser identity" together), for headless-browser `channel: chrome`: its navigator.userAgentData carries the
# `Google Chrome` brand that Playwright's Chromium lacks. Plus Mesa's GL/EGL drivers, which `gpu: angle-egl` loads on the
# host GPU's DRM nodes (compose.yaml `devices`). Google ships Chrome for Linux on amd64 only; other builds skip it, and a
# profile that asks for `channel: chrome` fails its browser launch there.
ARG CHROME_VERSION=158.0.8127.107-1
ARG CHROME_SHA256_AMD64=fad824640cf22c30d0107952e4fa725da307e249e3401ffce67106e9229d6c78
RUN if [ "${TARGETARCH:-amd64}" != amd64 ]; then \
      echo "Dockerfile: no Google Chrome build for ${TARGETARCH}; channel: chrome is unavailable in this image" >&2; \
    else \
      curl -fsSLo /tmp/chrome.deb "https://dl.google.com/linux/chrome/deb/pool/main/g/google-chrome-stable/google-chrome-stable_${CHROME_VERSION}_amd64.deb" \
      && echo "${CHROME_SHA256_AMD64}  /tmp/chrome.deb" | sha256sum -c - \
      && apt-get update \
      && apt-get install -y --no-install-recommends /tmp/chrome.deb libgl1-mesa-dri libegl1 libgles2 \
      && rm -rf /var/lib/apt/lists/* /tmp/chrome.deb \
      && /opt/google/chrome/chrome --version | grep -F "${CHROME_VERSION%-*}"; \
    fi
# The service account keeps the mini's name, uid aside, and its home path: the fork bundles name /Users/dsh-runtime/...
# workspaces, and a home copied from the mini lands at the same paths.
# Scripts written on the mini load the build from /Users/Shared/dsh/current (its playwright-core, for one); here that
# path links to /tmp/dsh-current, which the entrypoint points at the build the service runs: the host's live build
# (/opt/dsh/live, mounted read-only by compose.yaml; live-prefix.sh) or this image's. In the image it names this image's
# build, for the check below and for the services that do not start through the entrypoint.
RUN groupadd --system --gid 10001 dsh-runtime \
 && useradd --system --uid 10001 --gid 10001 --home-dir /Users/dsh-runtime --no-create-home --shell /bin/bash dsh-runtime \
 && install -d -o 10001 -g 10001 -m 700 /Users/dsh-runtime \
 && install -d -m 755 /Users/Shared/dsh /opt/dsh/live \
 && ln -s /opt/dsh/app /tmp/dsh-current \
 && ln -s /tmp/dsh-current /Users/Shared/dsh/current
COPY fork/deploy/container/entrypoint.sh fork/deploy/container/live-prefix.sh fork/deploy/container/healthcheck.mjs fork/deploy/container/linux-overrides.mjs fork/deploy/container/linux-overrides.yml fork/deploy/container/check-agent-tools.sh /opt/dsh/container/
# The commit this image was built from, which a live build must have been seeded from to be used (live-prefix.sh).
RUN printf '%s\n' "${DSH_COMMIT}" > /opt/dsh/container/revision
COPY --from=build /opt/dsh/container/linux-layer /opt/dsh/container/linux-layer
COPY fork/deploy/home.cordis.patch.yml /opt/dsh/container/home.cordis.patch.yml
# PATH: the gh shim in .dsh/bin, then the system directories, then the agent's own scripts (~/bin) and user-level tools
# (~/.local/bin) last, so nothing placed in the home shadows a system tool or the shim.
ENV HOME=/Users/dsh-runtime \
    DSH_HOME=/Users/dsh-runtime/.dsh \
    DSH_AGENTS_HOME=/Users/dsh-runtime/.agents \
    DSH_REAL_GH=/usr/bin/gh \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    PATH=/Users/dsh-runtime/.dsh/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/Users/dsh-runtime/bin:/Users/dsh-runtime/.local/bin \
    LANG=C.UTF-8
# The pre-push hook's repository-wide typecheck needs more memory than this container's 5 GiB, which DSH and its browser
# share: the kernel killed it on 2026-12-04 and again on 2026-12-10, when the self-improvement round could not push its
# tested fix (issue #86). Fork CI runs the typecheck on every pull request; the hook's other jobs still run here.
ENV LEFTHOOK_EXCLUDE=typecheck
USER 10001:10001
# The agent's tool list, as the service user with a throwaway HOME: anything written to /Users/dsh-runtime here would
# be copied into a new home volume.
RUN home=$(mktemp -d) \
 && HOME="$home" /opt/dsh/container/check-agent-tools.sh \
 && rm -rf "$home"
WORKDIR /Users/dsh-runtime
EXPOSE 3081
ENTRYPOINT ["/opt/dsh/container/entrypoint.sh"]
