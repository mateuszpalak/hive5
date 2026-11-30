#!/usr/bin/env bash
# Builds the Arch Linux package of the Hive5 desktop app (PLQ-499) from the Linux .deb, in an
# archlinux Docker container, so it works on any Linux host with Docker (e.g. Ubuntu).
#
#   npm run desktop:build -- --bundles deb      # the .deb with the hive5-core sidecar
#   npm run desktop:arch                         # = packaging/arch/build.sh
#
#   packaging/arch/build.sh [path/to/Hive5_<version>_amd64.deb] [--no-test]
#
# Steps: stage PKGBUILD + launcher + .install + NOTICE + .deb in a temp dir, set pkgver / _debver from the
# .deb name, install the runtime depends (so namcap can check them), refresh the checksums
# (updpkgsums), run makepkg as the non-root user `builder`, run namcap on the PKGBUILD and the
# package, then copy hive5-<ver>-<rel>-x86_64.pkg.tar.zst and its .sha256 to the output dir and run
# packaging/arch/test.sh on it (install / files / ldd / desktop-file-validate / hive5:// handler /
# launch under Xvfb / remove, in a fresh container) unless --no-test is given.
#
# Environment:
#   HIVE5_ARCH_OUT    output dir (default apps/desktop/src-tauri/target/release/bundle/arch, git-ignored)
#   HIVE5_ARCH_IMAGE  container image (default archlinux:latest)
#   DOCKER            docker command (default docker; on hosts where your user is not in the
#                     docker group run the script under `sg docker -c '...'`)
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../.." && pwd)
image=${HIVE5_ARCH_IMAGE:-archlinux:latest}
docker=${DOCKER:-docker}
out=${HIVE5_ARCH_OUT:-$repo/apps/desktop/src-tauri/target/release/bundle/arch}

deb=''
run_test=1
for arg in "$@"; do
  case "$arg" in
    --no-test) run_test=0 ;;
    -h | --help) sed -n '2,25p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) deb=$arg ;;
  esac
done
if [[ -z "$deb" ]]; then
  deb=$(ls -t "$repo"/apps/desktop/src-tauri/target/release/bundle/deb/Hive5_*_amd64.deb 2>/dev/null | head -n1 || true)
fi
if [[ -z "$deb" || ! -f "$deb" ]]; then
  echo "error: no Hive5_<version>_amd64.deb found; run \`npm run desktop:build -- --bundles deb\` first or pass its path" >&2
  exit 1
fi
deb=$(cd "$(dirname "$deb")" && pwd)/$(basename "$deb")

debname=$(basename "$deb")
debver=${debname#Hive5_}
debver=${debver%_amd64.deb}
# pkgver may not contain '-' (0.2.0-beta.1 -> 0.2.0_beta.1)
pkgver=${debver//-/_}
echo "[arch] $debname -> pkgver $pkgver"

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp "$here/PKGBUILD" "$here/hive-desktop.sh" "$here/hive5.install" "$repo/NOTICE" "$stage/"
cp "$deb" "$stage/$debname"
sed -i -e "s/^pkgver=.*/pkgver=$pkgver/" -e "s/^_debver=.*/_debver=$debver/" "$stage/PKGBUILD"
chmod -R a+rwX "$stage"

"$docker" run --rm -v "$stage:/build" -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" "$image" bash -euo pipefail -c '
  pacman -Syu --noconfirm --needed base-devel namcap pacman-contrib >/dev/null
  # runtime depends, so makepkg (no --nodeps) and namcap check against the real libraries
  (source /build/PKGBUILD; pacman -S --noconfirm --needed --asdeps "${depends[@]}" >/dev/null)
  useradd -m builder
  chown -R builder: /build
  su builder -c "cd /build && updpkgsums && makepkg -f --noconfirm"
  echo "[arch] namcap PKGBUILD"
  namcap /build/PKGBUILD
  echo "[arch] namcap package"
  namcap /build/hive5-*.pkg.tar.zst
  chown -R "$HOST_UID:$HOST_GID" /build
'

pkg=$(ls "$stage"/hive5-*-x86_64.pkg.tar.zst | head -n1)
mkdir -p "$out"
cp "$pkg" "$out/"
(cd "$out" && sha256sum "$(basename "$pkg")" > "$(basename "$pkg").sha256")
echo "[arch] built $out/$(basename "$pkg")"
cat "$out/$(basename "$pkg").sha256"

if [[ $run_test == 1 ]]; then
  DOCKER=$docker HIVE5_ARCH_IMAGE=$image "$here/test.sh" "$out/$(basename "$pkg")"
fi
