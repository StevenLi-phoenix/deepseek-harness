# syntax=docker/dockerfile:1
# The fork event service as a Linux image (fork/deploy/RUNBOOK.md, "Linux container host").
# The build stage runs the mini's install chain (fork/deploy/upgrade.sh): build, pack, install-app.sh into a fresh prefix,
# install-fork-files.sh, check-setup-profile.sh; then the home copy's offline check and the Linux deployment layer. The
# runtime stage holds only that prefix, the system tools the plugins run, and the Chromium the headless-browser plugin
# launches. Fork image CI (.github/workflows/fork-image.yml) builds it from the
# repository root:  docker build -f fork/deploy/container/Dockerfile --build-arg DSH_COMMIT=<full sha> .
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
      org.opencontainers.image.revision="${DSH_COMMIT}"
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
# What the plugins and the agent's shell run: git and gh (job tools, github-identity.py with python3 and openssl), tmux
# (cc-bridge), ffmpeg (voice), zstd, ps (headless-browser finds its Chromium), ripgrep, curl (the kaorou subscription's
# and the skills' HTTP checks of the services on the mini), and CJK fonts for Chinese pages.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git gh tmux ffmpeg zstd python3 openssl procps ripgrep fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /opt/dsh/app /opt/dsh/app
# The Chromium build of the playwright-core that headless-browser pins, with its system libraries.
RUN cli=$(node -e "const { createRequire } = require('node:module'); const { dirname, join } = require('node:path'); \
      const pkg = createRequire('/opt/dsh/app/node_modules/@deepseek-ai/dsh-headless-browser/package.json'); \
      console.log(join(dirname(pkg.resolve('playwright-core')), 'cli.js'))") \
 && node "$cli" install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* \
 && chmod -R a+rX "$PLAYWRIGHT_BROWSERS_PATH"
# The service account keeps the mini's name, uid aside, and its home path: the fork bundles name /Users/dsh-runtime/...
# workspaces, and a home copied from the mini lands at the same paths.
RUN groupadd --system --gid 10001 dsh-runtime \
 && useradd --system --uid 10001 --gid 10001 --home-dir /Users/dsh-runtime --no-create-home --shell /bin/bash dsh-runtime \
 && install -d -o 10001 -g 10001 -m 700 /Users/dsh-runtime
COPY fork/deploy/container/entrypoint.sh fork/deploy/container/healthcheck.mjs fork/deploy/container/linux-overrides.mjs fork/deploy/container/linux-overrides.yml /opt/dsh/container/
COPY --from=build /opt/dsh/container/linux-layer /opt/dsh/container/linux-layer
COPY fork/deploy/home.cordis.patch.yml /opt/dsh/container/home.cordis.patch.yml
ENV HOME=/Users/dsh-runtime \
    DSH_HOME=/Users/dsh-runtime/.dsh \
    DSH_AGENTS_HOME=/Users/dsh-runtime/.agents \
    DSH_REAL_GH=/usr/bin/gh \
    PATH=/Users/dsh-runtime/.dsh/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
    LANG=C.UTF-8
USER 10001:10001
WORKDIR /Users/dsh-runtime
EXPOSE 3081
ENTRYPOINT ["/opt/dsh/container/entrypoint.sh"]
