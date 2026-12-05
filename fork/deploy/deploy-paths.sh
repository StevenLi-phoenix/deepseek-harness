# Which way a change reaches the running service, by the paths it touches. Sourced by self-upgrade.sh, which acts on it on the
# mini, by deploy-dsh.sh, which says beforehand what will happen there, and by the Linux container host's upgrade.sh
# (container/systemd/dsh-event-upgrade.sh, installed beside this file), which adds image_path.

# Whether a changed path needs no build: docs that no process loads, skills and scripts the deploy copies as they are, and the
# courses collector, which the agent copies into its home itself (fork/skills/service-code).
no_build_path() {
  case "$1" in
    fork/bundles/* | fork/profiles/* | fork/deploy/setup-profile.sh | fork/deploy/qq-recorder/*) return 1 ;;
    docs/* | .agents/* | fork/skills/* | fork/deploy/* | fork/courses-collector/* | fork/*.md | README.i18n.yaml | */README.i18n.yaml) return 0 ;;
    */*.md) case "${1##*/}" in README*.md | CHANGELOG*.md) return 0 ;; *) return 1 ;; esac ;;
    *.md) return 0 ;;
    *) return 1 ;;
  esac
}

# Whether a changed path reaches the process only through a plugin's own files, or not at all.
hot_path() {
  no_build_path "$1" && return 0
  case "$1" in
    packages/fork/*/package.json | fork/deploy/setup-profile.sh | fork/profiles/* | fork/bundles/*) return 1 ;;
    packages/fork/* | fork/*) return 0 ;;
    *) return 1 ;;
  esac
}

# Whether a changed path reaches the Linux container host's service only through its image: what the Dockerfile copies outside
# the build prefix (the entrypoint, the health check, the Linux overrides and their layer, the home patch) and the script the
# image's disk-watch service runs. The host-installed files (systemd/, compose files, settings), the operator's migration tools
# and the checks reach no container.
image_path() {
  case "$1" in
    fork/deploy/container/systemd/* | fork/deploy/container/compose*.yaml | fork/deploy/container/*.example \
      | fork/deploy/container/searxng-settings.yml | fork/deploy/container/seccomp-chromium.json \
      | fork/deploy/container/migrate-home.* | fork/deploy/container/chromium-secrets.cjs | fork/deploy/container/check-upgrade.sh \
      | fork/deploy/container/check-migrate-home.sh | fork/deploy/container/*.md) return 1 ;;
    fork/deploy/container/* | fork/deploy/home.cordis.patch.yml | fork/deploy/disk-watch.mjs) return 0 ;;
    *) return 1 ;;
  esac
}

# Prints why going from the running commit to another needs the restart path, or nothing when it can be replaced live. Leaves the
# changed paths in <paths file>. With `container`, a path the container host's image carries also needs the restart.
# usage: restart_reason <running commit> <target commit> <paths file> [container]
restart_reason() {
  local path named="" count=0 host=${4:-mini}
  git cat-file -e "$1^{commit}" 2>/dev/null || { echo "$1 is not in this checkout's history"; return 0; }
  git diff --no-renames --name-only "$1" "$2" >"$3"
  while IFS= read -r path; do
    if hot_path "$path" && ! { [ "$host" = container ] && image_path "$path"; }; then continue; fi
    count=$((count + 1))
    [ "$count" -gt 3 ] || named="$named${named:+, }$path"
  done <"$3"
  [ "$count" = 0 ] && return 0
  [ "$count" -le 3 ] || named="$named and $((count - 3)) more"
  echo "$named changed"
}

# Whether any of the changed paths in <paths file> needs the build. usage: needs_build <paths file>
needs_build() {
  local path
  while IFS= read -r path; do
    no_build_path "$path" || return 0
  done <"$1"
  return 1
}
