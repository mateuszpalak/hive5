#!/usr/bin/env bash

print_help() {
  cat <<'HELP'
Builds a clean Arch Linux release of the Hive5 desktop app and (optionally) publishes it as a
GitHub release that https://hive5.run/download/* redirects to (PLQ-501).

  packaging/arch/release.sh                 # build + test only, into $HIVE5_DIST
  packaging/arch/release.sh --upload        # build + test, then publish on GitHub and move arch/LATEST
  packaging/arch/release.sh --upload-only   # upload the newest package already in $HIVE5_DIST

Steps:
  1. `npm run desktop:build -- --bundles deb` with RUSTFLAGS that remap the cargo home, the rustup
     home, the repository root and $HOME (`--remap-path-prefix`), so the binaries carry no host
     paths or user name. The cached sidecar binary is removed first, so it is rebuilt with the
     same flags.
  2. packaging/arch/build.sh on that .deb (makepkg + namcap + packaging/arch/test.sh).
  3. A check that `strings` on both binaries, and the web build they embed (apps/web/dist, stored
     compressed in hive-desktop, so `strings` alone cannot see it), show no /home/, no user name,
     no host name and no ts.net. VITE_HIVE_DEFAULT_SERVER_URL is unset for the build: a public
     package must not pre-fill anyone's server address.
  4. With --upload: <pkg> and <pkg>.sha256 go into the GitHub release `arch-<pkg without
     .pkg.tar.zst>` (never marked Latest), then LATEST (one line: the package file name) into
     the pointer release `arch-latest`. LATEST goes last, so a client never sees a name whose file is not there yet. A package name that is
     already published with different content is refused (released files are cached as
     immutable): bump pkgrel or the app version instead. --upload-only runs the check of step 3
     on the package it uploads too.

Environment:
  HIVE5_DIST        output dir (default: hive-dist next to the main checkout, e.g. ~/plq/hive-dist)
  HIVE5_GITHUB_REPO GitHub repository of the releases (default mateuszpalak/hive5)
  DOCKER            docker command (see packaging/arch/build.sh; use `sg docker -c '...'` if needed)
  HIVE5_SKIP_DEB=1  reuse the newest .deb in the bundle dir instead of rebuilding (debugging only)

Publishing needs a logged-in GitHub CLI (`gh auth login`) or GH_TOKEN with contents: write.
HELP
}
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../.." && pwd)
main_checkout=$(cd "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)
dist=${HIVE5_DIST:-$(dirname "$main_checkout")/hive-dist}
# shellcheck source=packaging/github-release.sh
source "$repo/packaging/github-release.sh"

upload=0
build=1
for arg in "$@"; do
  case "$arg" in
    --upload) upload=1 ;;
    --upload-only) upload=1; build=0 ;;
    -h | --help) print_help; exit 0 ;;
    *) echo "error: unknown argument $arg" >&2; exit 2 ;;
  esac
done

pkg_re='^hive5-[0-9][0-9A-Za-z._+]*-[0-9]+-x86_64\.pkg\.tar\.zst$'

host_paths() {
  local cargo_home=${CARGO_HOME:-$HOME/.cargo}
  local rustup_home=${RUSTUP_HOME:-$HOME/.rustup}
  printf '%s\n' "$HOME=/home/build" "$HOME/.cargo=/cargo" "$HOME/.rustup=/rustup" \
    "$cargo_home=/cargo" "$rustup_home=/rustup" "$repo=/hive5"
}

build_deb() {
  local flags=() line
  if [[ -n "${RUSTFLAGS:-}" ]]; then read -r -a flags <<<"$RUSTFLAGS"; fi
  while IFS= read -r line; do flags+=("--remap-path-prefix=$line"); done < <(host_paths)
  local IFS=$'\x1f'
  export CARGO_ENCODED_RUSTFLAGS="${flags[*]}"
  unset IFS
  unset RUSTFLAGS
  local cflags='' p
  while IFS= read -r line; do p=${line%%=*}; cflags+=" -ffile-prefix-map=$p=${line#*=}"; done < <(host_paths)
  export CFLAGS="${CFLAGS:-}$cflags" CXXFLAGS="${CXXFLAGS:-}$cflags"

  unset VITE_HIVE_DEFAULT_SERVER_URL

  echo "[release] rustflags: ${CARGO_ENCODED_RUSTFLAGS//$'\x1f'/ }"
  rm -f "$repo"/apps/desktop/src-tauri/binaries/hive5-core-*
  rm -f "$repo"/apps/desktop/src-tauri/target/release/bundle/deb/Hive5_*_amd64.deb
  (cd "$repo" && npm run desktop:build -- --bundles deb)
}

host_data() {
  local user host
  user=$(id -un)
  host=$(hostname -s 2>/dev/null || hostname)
  strings -a "$@" | grep -E -i -e '/home/' -e "(^|[^a-z])$user([^a-z]|$)" -e 'ts\.net' -e "(^|[^a-z])$host([^a-z]|$)" || true
}

check_clean() {
  local pkg=$1 tmp bad=0 hits web=$repo/apps/web/dist
  if [[ $build == 1 ]]; then
    hits=$(find "$web" -type f -print0 | xargs -0 node -e '
      const fs = require("fs");
      for (const f of process.argv.slice(1)) {
        let t = fs.readFileSync(f, "latin1");
        if (f.endsWith(".map")) { const j = JSON.parse(t); delete j.mappings; t = JSON.stringify(j); }
        process.stdout.write(t + "\n");
      }' | host_data)
    if [[ -n "$hits" ]]; then
      echo "[release] host data in $web (embedded in hive-desktop):" >&2
      echo "$hits" | cut -c1-200 | head -n 20 >&2
      bad=1
    else
      echo "[release] apps/web/dist: no host data"
    fi
  fi
  tmp=$(mktemp -d)
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" RETURN
  tar --zstd -xf "$pkg" -C "$tmp" usr/lib/hive5/hive-desktop usr/lib/hive5/hive5-core
  for b in "$tmp/usr/lib/hive5/hive-desktop" "$tmp/usr/lib/hive5/hive5-core"; do
    hits=$(host_data "$b")
    if [[ -n "$hits" ]]; then
      echo "[release] host data in $(basename "$b"):" >&2
      echo "$hits" | head -n 20 >&2
      bad=1
    else
      echo "[release] $(basename "$b"): no host data in strings"
    fi
  done
  return $bad
}

newest_pkg() {
  find "$dist" -maxdepth 1 -name 'hive5-*-x86_64.pkg.tar.zst' -printf '%T@ %f\n' | sort -rn | head -n1 | cut -d' ' -f2-
}

if [[ $build == 1 ]]; then
  if [[ "${HIVE5_SKIP_DEB:-0}" != 1 ]]; then build_deb; fi
  mkdir -p "$dist"
  HIVE5_ARCH_OUT=$dist "$here/build.sh"
  pkgname=$(newest_pkg)
  check_clean "$dist/$pkgname"
fi

[[ $upload == 1 ]] || { echo "[release] built into $dist (not uploaded; pass --upload to publish)"; exit 0; }

pkgname=$(newest_pkg)
if [[ -z "$pkgname" || ! "$pkgname" =~ $pkg_re ]]; then
  echo "error: no valid package in $dist (got '${pkgname:-}')" >&2
  exit 1
fi
(cd "$dist" && sha256sum -c "$pkgname.sha256")
[[ $build == 1 ]] || check_clean "$dist/$pkgname"

public=https://hive5.run/download/arch
if curl -fsI "$public/$pkgname" >/dev/null 2>&1; then
  remote_sum=$(curl -fsSL "$public/$pkgname.sha256" 2>/dev/null | cut -d' ' -f1 || true)
  if [[ "$remote_sum" != "$(cut -d' ' -f1 "$dist/$pkgname.sha256")" ]]; then
    echo "error: $pkgname is already published with different content; bump pkgrel in packaging/arch/PKGBUILD (or the app version) and build again" >&2
    exit 1
  fi
  echo "[release] $pkgname is already published with the same checksum; uploading again"
fi
printf '%s\n' "$pkgname" >"$dist/LATEST"

gh_require
tag=arch-${pkgname%.pkg.tar.zst}
gh_release_ensure "$tag" main "Hive5 for Arch Linux: $pkgname" "Arch Linux package of the Hive5 desktop app. Install with https://hive5.run/install.sh." release
gh_release_upload "$tag" "$dist/$pkgname" "$dist/$pkgname.sha256"
gh_release_ensure arch-latest main "Hive5 for Arch Linux: latest package pointer" "Holds LATEST, the newest package file name, served at https://hive5.run/download/arch/LATEST." pointer
gh_release_upload arch-latest "$dist/LATEST"
echo "[release] published https://hive5.run/download/arch/$pkgname (arch/LATEST updated)"
