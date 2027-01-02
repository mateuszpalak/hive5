#!/usr/bin/env bash

print_help() {
  cat <<'HELP'
Builds static Linux binaries of hive5-core (x86_64 and aarch64, musl) for headless runners and
(optionally) publishes them as a GitHub release that https://hive5.run/download/* redirects to (PLQ-506).
apps/landing/public/runner.sh (https://hive5.run/runner.sh) installs them on a VPS, and
Settings -> Devices -> "Add VPS" gives a command that runs it. Release steps: docs/RUNNER-VPS.md
("Releasing hive5-core").

  packaging/core/release.sh                 # build + check only, into $HIVE5_DIST/core/<release>/
  packaging/core/release.sh --upload        # build + check, then publish on GitHub and move core/LATEST
  packaging/core/release.sh --upload-only   # upload the newest release already in $HIVE5_DIST/core

Steps:
  1. `cargo build --release --locked --target <arch>-unknown-linux-musl` of crates/hive5-core for
     every architecture in ONE Rust Alpine container (the image pinned by digest in
     packaging/core/Dockerfile) of the host's own platform: clang + lld
     cross-compile against a musl sysroot of the target architecture taken from Alpine's own
     packages (`apk --arch`, checked against Alpine's keys for that architecture), so no
     emulation (binfmt / QEMU) is needed (PLQ-579). musl links
     statically: the binary runs on any Linux distribution (glibc or not). Built in /build inside
     the container, so no host paths end up in the binary.
  2. Checks: `file` says statically linked and the right architecture; `--version` says the
     crate version and runs in a plain debian:stable-slim container (an architecture this docker
     cannot run, e.g. aarch64 on an x86_64 host without QEMU, gets a note instead); `strings`
     shows no home folder or checkout of the build computer, no other /home/ or /Users/ path, no
     user name, host name or ts.net (host-data.sh; the macOS folders hive5-core itself names may
     follow a bare /Users, because the linker puts string constants next to each other).
  3. Writes $HIVE5_DIST/core/<release>/hive5-core-<triple> and SHA256SUMS, where <release> is
     `<crate version>-g<commit>` (a clean checkout is required for --upload).
  4. With --upload: only a commit that is on origin/main (reviewed and merged) is published.
     Both binaries and SHA256SUMS go into the GitHub release `core-v<release>` (never marked
     Latest: that is the desktop app's), then LATEST (one line: <release>) into the pointer
     release `core-latest` last, so a client never sees a release whose files are not there
     yet. https://hive5.run/download/core/<release>/<file> redirects to the asset and
     /download/core/LATEST serves the pointer (apps/landing/src/downloads.ts). A release already published with
     other checksums is refused (released files are cached as immutable).

Environment:
  HIVE5_DIST        output dir (default: hive-dist next to the main checkout, e.g. ~/plq/hive-dist)
  HIVE5_GITHUB_REPO GitHub repository of the releases (default mateuszpalak/hive5)
  DOCKER            docker command (default docker; on a host where your user is not in the
                    docker group wrap the whole release in `sg docker -c '...'`)
  HIVE5_CORE_SIGNING_KEY
                    private key that signs SHA256SUMS before publishing (default
                    ~/.hive5-release/core-signing-key.pem, made by create-signing-key.sh)
  HIVE5_CORE_ARCHS  architectures to build (default "x86_64 aarch64")

Publishing needs a logged-in GitHub CLI (`gh auth login`) or GH_TOKEN with contents: write.
HELP
}
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../.." && pwd)
main_checkout=$(cd "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)
dist=${HIVE5_DIST:-$(dirname "$main_checkout")/hive-dist}/core
docker=${DOCKER:-docker}
archs=${HIVE5_CORE_ARCHS:-x86_64 aarch64}
# shellcheck disable=SC1091
source "$repo/packaging/github-release.sh"
# shellcheck disable=SC1091
source "$here/host-data.sh"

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

release_re='^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z][0-9A-Za-z.]{0,39})?$'

build_all() {
  local out=$1
  shift
  local builder
  builder=$(sed -n 's/^FROM //p' "$here/Dockerfile")
  [[ "$builder" == *@sha256:* ]] || { echo "error: packaging/core/Dockerfile must pin the build image by digest" >&2; return 1; }
  echo "[core] building hive5-core for $* (musl, one $builder container, no emulation) ..."
  mkdir -p "$out"
  # shellcheck disable=SC2016 # expanded by the container shell
  $docker run --rm \
    -v "$repo/crates/hive5-core:/src:ro" \
    -v "hive5-core-cargo-$(uname -m):/usr/local/cargo/registry" \
    -v "$out:/out" \
    "$builder" sh -euc '
      apk add --no-cache musl-dev clang lld llvm >/dev/null
      mkdir -p /build && cp -r /src/. /build/ && rm -rf /build/target
      cd /build
      for arch in "$@"; do
        triple=$arch-unknown-linux-musl
        sysroot=/sysroot-$arch
        # musl headers and libc.a of the target architecture, from the Alpine packages
        mkdir -p "$sysroot/etc/apk/keys" && cp /etc/apk/repositories "$sysroot/etc/apk/"
        cp "/usr/share/apk/keys/$arch/"* "$sysroot/etc/apk/keys/"
        apk add --root "$sysroot" --arch "$arch" --initdb --no-cache --no-scripts musl-dev >/dev/null
        rustup target add "$triple" >/dev/null 2>&1
        T=$(printf %s "$triple" | tr a-z- A-Z_)
        t=$(printf %s "$triple" | tr - _)
        cc_flags="--target=$arch-alpine-linux-musl --sysroot=$sysroot"
        env "CC_$t=clang" "CFLAGS_$t=$cc_flags" "AR_$t=llvm-ar" \
          "CARGO_TARGET_${T}_LINKER=clang" \
          "CARGO_TARGET_${T}_RUSTFLAGS=-C link-arg=--target=$arch-alpine-linux-musl -C link-arg=--sysroot=$sysroot -C link-arg=-fuse-ld=lld" \
          cargo build --release --locked --target "$triple"
        llvm-strip "target/$triple/release/hive5-core"
        install -m 0755 "target/$triple/release/hive5-core" "/out/hive5-core-$triple"
      done' sh "$@"
}

check_one() {
  local arch=$1 f=$2 version=$3 platform elf kind hits out
  case $arch in
    x86_64) platform=linux/amd64 elf='x86-64' ;;
    aarch64) platform=linux/arm64 elf='ARM aarch64' ;;
    *) echo "error: unknown arch $arch" >&2; return 1 ;;
  esac
  kind=$(file "$f")
  grep -q 'statically linked\|static-pie linked' <<<"$kind" || { echo "error: $f is not statically linked: $kind" >&2; return 1; }
  grep -qF "$elf" <<<"$kind" || { echo "error: $f is not a $arch binary: $kind" >&2; return 1; }
  if $docker run --rm --platform "$platform" debian:stable-slim true >/dev/null 2>&1; then
    out=$($docker run --rm --platform "$platform" -v "$f:/hive5-core:ro" debian:stable-slim /hive5-core --version)
    echo "$out"
    [[ "$out" == "hive5-core $version "* ]] || { echo "error: $f says '$out', expected hive5-core $version" >&2; return 1; }
  elif [[ "$arch" == "$(uname -m)" ]]; then
    echo "error: cannot run a $platform container to check $f" >&2
    return 1
  else
    echo "[core] note: this docker cannot run $platform (no emulation): $(basename "$f") was not started here"
  fi
  hits=$(host_data "$f" "$repo" "$main_checkout")
  if [[ -n "$hits" ]]; then
    echo "error: host data in $f:" >&2
    echo "$hits" | head -n 20 >&2
    return 1
  fi
  echo "[core] $(basename "$f"): static $arch, no host data"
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
  # shellcheck disable=SC2086 # a list of architectures
  build_all "$out" $archs
  for arch in $archs; do
    check_one "$arch" "$out/hive5-core-$arch-unknown-linux-musl" "$version"
  done
  (cd "$out" && sha256sum -- hive5-core-* >SHA256SUMS && cat SHA256SUMS)
  echo "$release" >"$dist/LATEST"
fi

[[ $upload == 1 ]] || { echo "[core] built into $out (not uploaded; pass --upload to publish)"; exit 0; }

commit=$(git -C "$repo" rev-parse HEAD)
git -C "$repo" fetch -q origin main || { echo "error: could not fetch origin/main" >&2; exit 1; }
git -C "$repo" merge-base --is-ancestor "$commit" origin/main || {
  echo "error: HEAD ($commit) is not on origin/main; publish only merged code (git checkout origin/main)" >&2
  exit 1
}
release=$(head -n1 "$dist/LATEST")
[[ "$release" == *"-g$(git -C "$repo" rev-parse --short=10 HEAD)" ]] || {
  echo "error: $dist/LATEST ($release) was not built from HEAD; build it again from this checkout" >&2
  exit 1
}
[[ "$release" =~ $release_re && "$release" != *dirty* ]] || { echo "error: no publishable release in $dist (got '$release')" >&2; exit 1; }
out="$dist/$release"
(cd "$out" && sha256sum -c SHA256SUMS)
for f in "$out"/hive5-core-*; do
  [[ -n "$(host_data "$f" "$repo" "$main_checkout")" ]] && { echo "error: host data in $f" >&2; exit 1; }
done

public=https://hive5.run/download/core/$release
if remote=$(curl -fsSL "$public/SHA256SUMS" 2>/dev/null); then
  if [[ "$remote" != "$(cat "$out/SHA256SUMS")" ]]; then
    echo "error: core/$release is already published with other checksums; commit and build again" >&2
    exit 1
  fi
  echo "[core] core/$release is already published with the same checksums; uploading again"
fi

signing_key=${HIVE5_CORE_SIGNING_KEY:-$HOME/.hive5-release/core-signing-key.pem}
public_key=$(sed -n "/^  signing_key='/,/'\$/p" "$repo/apps/landing/public/runner.sh" | sed "s/^  signing_key='//; s/'\$//")
signature=()
if [[ -n "$public_key" ]]; then
  if ! openssl dgst -sha256 -verify <(printf '%s\n' "$public_key") -signature "$out/SHA256SUMS.sig" "$out/SHA256SUMS" >/dev/null 2>&1; then
    [[ -f "$signing_key" ]] || { echo "error: no signing key at $signing_key; runners refuse an unsigned release" >&2; exit 1; }
    echo "[core] signing SHA256SUMS with $signing_key ..."
    openssl dgst -sha256 -sign "$signing_key" -out "$out/SHA256SUMS.sig" "$out/SHA256SUMS"
  fi
  openssl dgst -sha256 -verify <(printf '%s\n' "$public_key") -signature "$out/SHA256SUMS.sig" "$out/SHA256SUMS" >/dev/null \
    || { echo "error: the signature does not match the public key in runner.sh" >&2; exit 1; }
  signature=("$out/SHA256SUMS.sig")
else
  echo "[core] note: runner.sh has no signing key yet, so this release is not signed (packaging/core/create-signing-key.sh)"
fi

gh_require
gh_release_ensure "core-v$release" "$commit" "hive5-core $release" "Static Linux binaries of hive5-core for headless runners. Install with https://hive5.run/runner.sh (docs/RUNNER-VPS.md)." release
gh_release_upload "core-v$release" "$out"/hive5-core-* "$out/SHA256SUMS" "${signature[@]}"
gh_release_ensure core-latest "$commit" "hive5-core: latest release pointer" "Holds LATEST, the name of the newest hive5-core release, served at https://hive5.run/download/core/LATEST." pointer
gh_release_upload core-latest "$dist/LATEST"
echo "[core] published https://hive5.run/download/core/$release (core/LATEST updated)"
