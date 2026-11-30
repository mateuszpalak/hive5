#!/bin/sh
# Hive5 desktop installer (https://hive5.run/install.sh), PLQ-501.
#
#   curl -fsSL https://hive5.run/install.sh | sh
#
# Arch Linux and Arch-based systems (Omarchy) on x86_64 for now. It reads the current package name
# from https://hive5.run/download/arch/LATEST, downloads the package and its .sha256, checks the
# checksum and installs it with `sudo pacman -U`. Nothing runs until the whole script has been
# downloaded: all work happens in main(), called on the last line.
#
# Environment:
#   HIVE5_BASE_URL   where to download from (default https://hive5.run), for testing a mirror

set -eu

main() {
  base_url=${HIVE5_BASE_URL:-https://hive5.run}
  base_url=${base_url%/}

  say() { printf '%s\n' "$*"; }
  fail() {
    printf 'hive5: %s\n' "$*" >&2
    exit 1
  }
  need() { command -v "$1" >/dev/null 2>&1 || fail "this installer needs '$1'; install it and run it again"; }

  # --- platform ------------------------------------------------------------------------------
  os_id=''
  os_like=''
  if [ -r /etc/os-release ]; then
    # shellcheck disable=SC1091
    os_id=$(. /etc/os-release && printf '%s' "${ID:-}")
    # shellcheck disable=SC1091
    os_like=$(. /etc/os-release && printf '%s' "${ID_LIKE:-}")
  fi
  # word match without unquoted expansion (no globbing of whatever os-release contains)
  is_arch=0
  case " $os_id $os_like " in
    *" arch "*) is_arch=1 ;;
  esac
  if [ "$is_arch" != 1 ]; then
    say "Hive5: this installer supports Arch Linux and Arch-based systems (such as Omarchy) for now."
    say "Detected: ${os_id:-unknown}${os_like:+ (like $os_like)}."
    say "Packages for other Linux distributions (Debian, Ubuntu, ...) are coming; see https://hive5.run"
    exit 1
  fi
  arch=$(uname -m)
  [ "$arch" = x86_64 ] || fail "the Arch package is built for x86_64 only (this machine: $arch)"

  need curl
  need sha256sum
  need pacman

  if [ "$(id -u)" = 0 ]; then
    sudo=''
  else
    command -v sudo >/dev/null 2>&1 || fail "installing needs root: run this as root or install sudo"
    sudo=sudo
  fi
  as_root() {
    if [ -n "$sudo" ]; then sudo "$@"; else "$@"; fi
  }
  pacman_failed() {
    fail "pacman did not install $latest (see above). If a dependency could not be found or downloaded, update the system first ('sudo pacman -Syu') and run this installer again."
  }

  # --- download -----------------------------------------------------------------------------
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/hive5-install.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 130' INT TERM

  # https only (redirects included); plain http only when HIVE5_BASE_URL itself is http (local tests)
  proto='=https'
  case $base_url in
    https://*) ;;
    http://*) proto='=http,https' ;;
    *) fail "HIVE5_BASE_URL must start with https:// (or http:// for a local mirror)" ;;
  esac
  fetch() { curl -fsSL --proto "$proto" --proto-redir "$proto" --retry 3 --connect-timeout 15 "$@"; }

  say "Hive5: checking the latest Arch package at $base_url ..."
  latest=$(fetch "$base_url/download/arch/LATEST") || fail "could not read $base_url/download/arch/LATEST"
  latest=$(printf '%s' "$latest" | tr -d '\r\n')
  # strict: hive5-<pkgver>-<pkgrel>-x86_64.pkg.tar.zst, nothing a shell or URL could misread
  if ! printf '%s\n' "$latest" | grep -Eqx 'hive5-[0-9][0-9A-Za-z._+]{0,63}-[0-9]{1,4}-x86_64\.pkg\.tar\.zst' \
    || printf '%s' "$latest" | grep -q '\.\.'; then
    fail "unexpected package name in LATEST: '$latest'"
  fi

  say "Hive5: downloading $latest ..."
  fetch -o "$tmp/$latest" "$base_url/download/arch/$latest" || fail "download failed: $base_url/download/arch/$latest"
  fetch -o "$tmp/$latest.sha256" "$base_url/download/arch/$latest.sha256" || fail "download failed: $latest.sha256"

  # the checksum file must name exactly this package (one line: <64 hex>  <name>)
  expected=$(sed -n '1p' "$tmp/$latest.sha256" | tr -d '\r')
  printf '%s\n' "$expected" | grep -Eqx "[0-9a-f]{64}  \*?$(printf '%s' "$latest" | sed 's/[.+]/\\&/g')" \
    || fail "unexpected content in $latest.sha256"
  printf '%s\n' "$expected" >"$tmp/$latest.sha256"
  (cd "$tmp" && sha256sum -c --status "$latest.sha256") || fail "checksum mismatch for $latest; nothing was installed"
  say "Hive5: checksum OK"

  # --- install ------------------------------------------------------------------------------
  # pacman resolves the dependencies from the sync databases, which a fresh system may not have yet
  [ -n "$(ls /var/lib/pacman/sync/*.db 2>/dev/null)" ] \
    || fail "pacman has no package databases yet; run 'sudo pacman -Syu' first, then this installer again"
  say "Hive5: installing with ${sudo:+sudo }pacman -U (pacman resolves the dependencies) ..."
  # pacman asks for confirmation on the terminal even when this script comes from a pipe
  if [ -r /dev/tty ] && [ -w /dev/tty ] && (: </dev/tty) 2>/dev/null; then
    as_root pacman -U --needed "$tmp/$latest" </dev/tty || pacman_failed
  else
    as_root pacman -U --needed --noconfirm "$tmp/$latest" || pacman_failed
  fi

  say ""
  say "Hive5 is installed."
  say "  Start it from your app launcher (Hive5) or run: hive-desktop"
  say "  On first start it asks for your Hive5 server address."
  say "  Optional: sudo pacman -S gst-plugins-good   (audio and video playback in the app)"
  say "  Uninstall: sudo pacman -R hive5"
}

main "$@"
