#!/usr/bin/env bash
# Builds static Linux binaries of hive5-core (x86_64 and aarch64, musl) for headless runners and
# (optionally) publishes them to the R2 bucket behind https://hive5.run/download/* (PLQ-506).
# apps/landing/public/runner.sh (https://hive5.run/runner.sh) installs them on a VPS.
#
#   packaging/core/release.sh                 # build + check only, into $HIVE5_DIST/core/<release>/
#   packaging/core/release.sh --upload        # build + check, then upload to R2 and move core/LATEST
#   packaging/core/release.sh --upload-only   # upload the newest release already in $HIVE5_DIST/core
#
# Steps:
#   1. `cargo build --release --locked` of crates/hive5-core in a `rust:1-alpine` container per
#      architecture (docker --platform linux/amd64 and linux/arm64; the other one runs emulated,
#      which is slow but needs no cross toolchain). musl links statically: the binary runs on any
#      Linux distribution (glibc or not). Built in /build inside the container, so no host paths
#      end up in the binary.
#   2. Checks: `--version` runs in a plain debian:stable-slim container, `file` says statically
#      linked, `strings` shows no /home/, user name, host name or ts.net.
#   3. Writes $HIVE5_DIST/core/<release>/hive5-core-<triple> and SHA256SUMS, where <release> is
#      `<crate version>-g<commit>` (a clean checkout is required for --upload).
#   4. With --upload: `npx wrangler r2 object put` of both binaries and SHA256SUMS into
#      $HIVE5_R2_BUCKET/core/<release>/, then core/LATEST (one line: <release>) last, so a client
#      never sees a release whose files are not there yet. A release already published with
#      other checksums is refused (released files are cached as immutable).
#
# Environment:
#   HIVE5_DIST        output dir (default: hive-dist next to the main checkout, e.g. ~/plq/hive-dist)
#   HIVE5_R2_BUCKET   R2 bucket (default hive5-downloads, the DOWNLOADS binding in apps/landing/wrangler.toml)
#   DOCKER            docker command (default docker; on a host where your user is not in the
#                     docker group wrap the whole release in `sg docker -c '...'`)
#   HIVE5_CORE_ARCHS  architectures to build (default "x86_64 aarch64")
#
# Uploading needs a logged-in Wrangler (`npx wrangler login`) or CLOUDFLARE_API_TOKEN.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../.." && pwd)
main_checkout=$(cd "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)
dist=${HIVE5_DIST:-$(dirname "$main_checkout")/hive-dist}/core
bucket=${HIVE5_R2_BUCKET:-hive5-downloads}
docker=${DOCKER:-docker}
archs=${HIVE5_CORE_ARCHS:-x86_64 aarch64}

upload=0
build=1
for arg in "$@"; do
  case "$arg" in
    --upload) upload=1 ;;
    --upload-only) upload=1; build=0 ;;
    -h | --help) sed -n '2,33p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "error: unknown argument $arg" >&2; exit 2 ;;
  esac
done

# Release names runner.sh accepts: <semver>[-<build>] (apps/landing/public/runner.sh)
release_re='^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z][0-9A-Za-z.]{0,39})?$'

host_data() {
  local user host
  user=$(id -un)
  host=$(hostname -s 2>/dev/null || hostname)
  strings -a "$@" | grep -E -i -e '/home/' -e '/Users/' -e "(^|[^a-z])$user([^a-z]|$)" -e 'ts\.net' -e "(^|[^a-z])$host([^a-z]|$)" || true
}

build_one() { # <arch> <out file>
  local arch=$1 out=$2 platform
  case $arch in
    x86_64) platform=linux/amd64 ;;
    aarch64) platform=linux/arm64 ;;
    *) echo "error: unknown arch $arch" >&2; return 1 ;;
  esac
  echo "[core] building hive5-core for $arch ($platform) ..."
  mkdir -p "$(dirname "$out")"
  # shellcheck disable=SC2016 # expanded by the container shell
  $docker run --rm --platform "$platform" \
    -v "$repo/crates/hive5-core:/src:ro" \
    -v "hive5-core-cargo-$arch:/usr/local/cargo/registry" \
    -v "$(dirname "$out"):/out" \
    rust:1-alpine sh -euc '
      apk add --no-cache musl-dev >/dev/null
      mkdir -p /build && cp -r /src/. /build/ && rm -rf /build/target
      cd /build && cargo build --release --locked
      strip target/release/hive5-core
      install -m 0755 target/release/hive5-core "/out/$1"' sh "$(basename "$out")"
}

check_one() { # <arch> <file>
  local arch=$1 f=$2 platform hits
  case $arch in x86_64) platform=linux/amd64 ;; *) platform=linux/arm64 ;; esac
  file "$f" | grep -q 'statically linked\|static-pie linked' || { echo "error: $f is not statically linked: $(file "$f")" >&2; return 1; }
  $docker run --rm --platform "$platform" -v "$f:/hive5-core:ro" debian:stable-slim /hive5-core --version
  hits=$(host_data "$f")
  if [[ -n "$hits" ]]; then
    echo "error: host data in $f:" >&2
    echo "$hits" | head -n 20 >&2
    return 1
  fi
  echo "[core] $(basename "$f"): static, runs, no host data"
}

if [[ $build == 1 ]]; then
  version=$(sed -n 's/^version = "\(.*\)"$/\1/p' "$repo/crates/hive5-core/Cargo.toml" | head -n1)
  commit=$(git -C "$repo" rev-parse --short=10 HEAD)
  release="$version-g$commit"
  if [[ -n "$(git -C "$repo" status --porcelain -- crates/hive5-core)" ]]; then
    [[ $upload == 0 ]] || { echo "error: crates/hive5-core has uncommitted changes; commit first" >&2; exit 1; }
    release="$release.dirty"
  fi
  [[ "$release" =~ $release_re ]] || { echo "error: release name '$release' is not accepted by runner.sh" >&2; exit 1; }
  out="$dist/$release"
  rm -rf "$out"
  mkdir -p "$out"
  for arch in $archs; do
    f="$out/hive5-core-$arch-unknown-linux-musl"
    build_one "$arch" "$f"
    check_one "$arch" "$f"
  done
  (cd "$out" && sha256sum -- hive5-core-* >SHA256SUMS && cat SHA256SUMS)
  echo "$release" >"$dist/LATEST"
fi

[[ $upload == 1 ]] || { echo "[core] built into $out (not uploaded; pass --upload to publish)"; exit 0; }

release=$(head -n1 "$dist/LATEST")
[[ "$release" =~ $release_re && "$release" != *dirty* ]] || { echo "error: no publishable release in $dist (got '$release')" >&2; exit 1; }
out="$dist/$release"
(cd "$out" && sha256sum -c SHA256SUMS)
for f in "$out"/hive5-core-*; do
  [[ -n "$(host_data "$f")" ]] && { echo "error: host data in $f" >&2; exit 1; }
done

# Released files are immutable (cached for a year): never replace a published release with other bytes.
public=https://hive5.run/download/core/$release
if remote=$(curl -fsSL "$public/SHA256SUMS" 2>/dev/null); then
  if [[ "$remote" != "$(cat "$out/SHA256SUMS")" ]]; then
    echo "error: core/$release is already published with other checksums; commit and build again" >&2
    exit 1
  fi
  echo "[core] core/$release is already published with the same checksums; uploading again"
fi

put() { # <local file> <key> <content type> <cache control>
  echo "[core] r2 put $bucket/$2"
  (cd "$repo/apps/landing" && npx wrangler r2 object put "$bucket/$2" --remote --file "$1" --content-type "$3" --cache-control "$4")
}
for f in "$out"/hive5-core-*; do
  put "$f" "core/$release/$(basename "$f")" application/octet-stream 'public, max-age=31536000, immutable'
done
put "$out/SHA256SUMS" "core/$release/SHA256SUMS" 'text/plain; charset=utf-8' 'public, max-age=31536000, immutable'
put "$dist/LATEST" core/LATEST 'text/plain; charset=utf-8' 'public, max-age=60'
echo "[core] published https://hive5.run/download/core/$release (core/LATEST updated)"
