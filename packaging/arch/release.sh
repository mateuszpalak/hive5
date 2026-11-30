#!/usr/bin/env bash
# Builds a clean Arch Linux release of the Hive5 desktop app and (optionally) publishes it to the
# R2 bucket behind https://hive5.run/download/* (PLQ-501).
#
#   packaging/arch/release.sh                 # build + test only, into $HIVE5_DIST
#   packaging/arch/release.sh --upload        # build + test, then upload to R2 and move arch/LATEST
#   packaging/arch/release.sh --upload-only   # upload the newest package already in $HIVE5_DIST
#
# Steps:
#   1. `npm run desktop:build -- --bundles deb` with RUSTFLAGS that remap the cargo home, the rustup
#      home, the repository root and $HOME (`--remap-path-prefix`), so the binaries carry no host
#      paths or user name. The cached sidecar binary is removed first, so it is rebuilt with the
#      same flags.
#   2. packaging/arch/build.sh on that .deb (makepkg + namcap + packaging/arch/test.sh).
#   3. A check that `strings` on both binaries, and the web build they embed (apps/web/dist, stored
#      compressed in hive-desktop, so `strings` alone cannot see it), show no /home/, no user name,
#      no host name and no ts.net. VITE_HIVE_DEFAULT_SERVER_URL is unset for the build: a public
#      package must not pre-fill anyone's server address.
#   4. With --upload: `npx wrangler r2 object put` of <pkg> and <pkg>.sha256 into
#      $HIVE5_R2_BUCKET/arch/, then arch/LATEST (one line: the package file name). LATEST goes
#      last, so a client never sees a name whose file is not there yet. A package name that is
#      already published with different content is refused (released files are cached as
#      immutable): bump pkgrel or the app version instead. --upload-only runs the check of step 3
#      on the package it uploads too.
#
# Environment:
#   HIVE5_DIST        output dir (default: hive-dist next to the main checkout, e.g. ~/plq/hive-dist)
#   HIVE5_R2_BUCKET   R2 bucket (default hive5-downloads, the DOWNLOADS binding in apps/landing/wrangler.toml)
#   DOCKER            docker command (see packaging/arch/build.sh; use `sg docker -c '...'` if needed)
#   HIVE5_SKIP_DEB=1  reuse the newest .deb in the bundle dir instead of rebuilding (debugging only)
#
# Uploading needs a logged-in Wrangler (`npx wrangler login`) or CLOUDFLARE_API_TOKEN.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../.." && pwd)
# default: hive-dist next to the main checkout (also when this runs from a git worktree)
main_checkout=$(cd "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)
dist=${HIVE5_DIST:-$(dirname "$main_checkout")/hive-dist}
bucket=${HIVE5_R2_BUCKET:-hive5-downloads}

upload=0
build=1
for arg in "$@"; do
  case "$arg" in
    --upload) upload=1 ;;
    --upload-only) upload=1; build=0 ;;
    -h | --help) sed -n '2,30p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "error: unknown argument $arg" >&2; exit 2 ;;
  esac
done

# Package names the install script accepts (apps/landing/public/install.sh, src/downloads.ts).
pkg_re='^hive5-[0-9][0-9A-Za-z._+]*-[0-9]+-x86_64\.pkg\.tar\.zst$'

host_paths() {
  # prefix -> replacement; later flags win in rustc, so the most specific prefixes come last
  local cargo_home=${CARGO_HOME:-$HOME/.cargo}
  local rustup_home=${RUSTUP_HOME:-$HOME/.rustup}
  printf '%s\n' "$HOME=/home/build" "$HOME/.cargo=/cargo" "$HOME/.rustup=/rustup" \
    "$cargo_home=/cargo" "$rustup_home=/rustup" "$repo=/hive5"
}

build_deb() {
  local flags=() line
  # keep any RUSTFLAGS the caller set (whitespace-separated, as cargo reads them)
  if [[ -n "${RUSTFLAGS:-}" ]]; then read -r -a flags <<<"$RUSTFLAGS"; fi
  while IFS= read -r line; do flags+=("--remap-path-prefix=$line"); done < <(host_paths)
  # CARGO_ENCODED_RUSTFLAGS (0x1f-separated) keeps paths with spaces intact; it overrides RUSTFLAGS
  local IFS=$'\x1f'
  export CARGO_ENCODED_RUSTFLAGS="${flags[*]}"
  unset IFS
  unset RUSTFLAGS
  # C code compiled by build scripts (cc crate) honours CFLAGS: the same remapping for __FILE__
  local cflags='' p
  while IFS= read -r line; do p=${line%%=*}; cflags+=" -ffile-prefix-map=$p=${line#*=}"; done < <(host_paths)
  export CFLAGS="${CFLAGS:-}$cflags" CXXFLAGS="${CXXFLAGS:-}$cflags"

  # the public package asks for the server address on first run; never bake in a team's URL
  unset VITE_HIVE_DEFAULT_SERVER_URL

  echo "[release] rustflags: ${CARGO_ENCODED_RUSTFLAGS//$'\x1f'/ }"
  rm -f "$repo"/apps/desktop/src-tauri/binaries/hive5-core-*
  rm -f "$repo"/apps/desktop/src-tauri/target/release/bundle/deb/Hive5_*_amd64.deb
  (cd "$repo" && npm run desktop:build -- --bundles deb)
}

# Lines with host data (home paths, user name, host name, tailnet) in the strings of the given files.
host_data() {
  local user host
  user=$(id -un)
  host=$(hostname -s 2>/dev/null || hostname)
  strings -a "$@" | grep -E -i -e '/home/' -e "(^|[^a-z])$user([^a-z]|$)" -e 'ts\.net' -e "(^|[^a-z])$host([^a-z]|$)" || true
}

check_clean() {
  local pkg=$1 tmp bad=0 hits web=$repo/apps/web/dist
  if [[ $build == 1 ]]; then
    # the frontend is embedded brotli-compressed: check the build it was made from
    # (source maps without their base64 "mappings", which match short names by chance)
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

# Released files are immutable (cached for a year): never replace a published package with other bytes.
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

put() { # <local file> <key> <content type> <cache control>
  echo "[release] r2 put $bucket/$2"
  (cd "$repo/apps/landing" && npx wrangler r2 object put "$bucket/$2" --remote --file "$1" --content-type "$3" --cache-control "$4")
}
put "$dist/$pkgname" "arch/$pkgname" application/zstd 'public, max-age=31536000, immutable'
put "$dist/$pkgname.sha256" "arch/$pkgname.sha256" 'text/plain; charset=utf-8' 'public, max-age=31536000, immutable'
put "$dist/LATEST" arch/LATEST 'text/plain; charset=utf-8' 'public, max-age=60'
echo "[release] published https://hive5.run/download/arch/$pkgname (arch/LATEST updated)"
