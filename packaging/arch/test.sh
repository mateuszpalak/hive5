#!/usr/bin/env bash
set -euo pipefail

image=${HIVE5_ARCH_IMAGE:-archlinux:latest}
docker=${DOCKER:-docker}
pkg=${1:?usage: test.sh path/to/hive5-<ver>-<rel>-x86_64.pkg.tar.zst}
pkgdir=$(cd "$(dirname "$pkg")" && pwd)
pkgname=$(basename "$pkg")

"$docker" run --rm -v "$pkgdir:/pkg:ro" -e PKG="/pkg/$pkgname" "$image" bash -euo pipefail -c '
  step() { echo; echo "== $*"; }
  pacman -Syu --noconfirm >/dev/null

  step "pacman -U $PKG"
  pacman -U --noconfirm "$PKG"
  pacman -Qi hive5 | grep -E "^(Name|Version|Depends On|Optional Deps|Installed Size)"

  step "file list"
  pacman -Ql hive5
  for f in /usr/bin/hive-desktop /usr/bin/hive5-core /usr/lib/hive5/hive-desktop /usr/lib/hive5/hive5-core \
           /usr/lib/hive5/package-manager \
           /usr/share/applications/Hive5.desktop /usr/share/icons/hicolor/128x128/apps/hive-desktop.png \
           /usr/share/licenses/hive5/NOTICE; do
    test -e "$f" || { echo "missing $f"; exit 1; }
  done
  test "$(readlink /usr/bin/hive5-core)" = /usr/lib/hive5/hive5-core
  test -x /usr/lib/hive5/hive5-core && test -x /usr/lib/hive5/hive-desktop && test -x /usr/bin/hive-desktop
  grep -qxE "Exec=hive-desktop %[uU]" /usr/share/applications/Hive5.desktop
  grep -qx "MimeType=x-scheme-handler/hive5" /usr/share/applications/Hive5.desktop
  # nothing outside /usr
  if pacman -Qlq hive5 | grep -v "^/usr/"; then echo "files outside /usr"; exit 1; fi
  pacman -Qkk hive5

  step "ldd"
  for b in /usr/lib/hive5/hive-desktop /usr/lib/hive5/hive5-core; do
    echo "$b: $(ldd "$b" | wc -l) libraries"
    if ldd "$b" | grep "not found"; then echo "missing libraries for $b"; exit 1; fi
  done
  # Tauri dlopens the tray library (libayatana-appindicator3 or libappindicator3)
  ls /usr/lib/libayatana-appindicator3.so.1
  if ldd /usr/lib/libayatana-appindicator3.so.1 | grep "not found"; then exit 1; fi
  /usr/bin/hive5-core --version

  step "desktop-file-validate"
  pacman -S --noconfirm --needed desktop-file-utils >/dev/null
  cat /usr/share/applications/Hive5.desktop
  desktop-file-validate /usr/share/applications/Hive5.desktop && echo "valid"

  step "hive5:// handler (system)"
  update-desktop-database /usr/share/applications
  grep "^x-scheme-handler/hive5=" /usr/share/applications/mimeinfo.cache
  XDG_CURRENT_DESKTOP= xdg-mime query default x-scheme-handler/hive5 | tee /tmp/handler
  grep -qx Hive5.desktop /tmp/handler

  step "no in-app update: the app reads the package manager next to its binary"
  grep -qx pacman /usr/lib/hive5/package-manager

  pacman -S --noconfirm --needed xorg-server-xvfb dbus >/dev/null
  useradd -m tester
  su tester -c "mkdir -p ~/.config && mkdir -p -m 700 /tmp/xdg-tester"

  step "WEBKIT_DISABLE_DMABUF_RENDERER as the web process gets it"
  expect_in_webkit() {
    local want=$1 command=$2 pid="" got i
    su tester -c "cd ~ && export XDG_RUNTIME_DIR=/tmp/xdg-tester && \
      dbus-run-session -- xvfb-run -a -s \"-screen 0 1280x800x24\" timeout -s TERM 30 $command" > /tmp/env.log 2>&1 &
    for i in $(seq 1 100); do
      pid=$(pgrep -n -u tester WebKitWebProces || true)
      [[ -n "$pid" ]] && break
      sleep 0.2
    done
    [[ -n "$pid" ]] || { echo "no web process for: $command"; tail -n 25 /tmp/env.log; exit 1; }
    sleep 1
    got=$(su tester -c "cat /proc/$pid/environ" | tr "\\0" "\\n" | grep "^WEBKIT_DISABLE_DMABUF_RENDERER=" || echo unset)
    echo "$command -> $got"
    pkill -u tester || true
    wait || true
    for i in $(seq 1 50); do
      pgrep -u tester >/dev/null || break
      sleep 0.2
    done
    if pgrep -u tester >/dev/null; then pkill -KILL -u tester || true; sleep 1; fi
    [[ "$got" == "WEBKIT_DISABLE_DMABUF_RENDERER=$want" ]] || { echo "expected value \"$want\""; exit 1; }
  }
  expect_in_webkit 1 "hive-desktop"
  expect_in_webkit 1 "/usr/lib/hive5/hive-desktop hive5://join"
  expect_in_webkit 0 "env WEBKIT_DISABLE_DMABUF_RENDERER=0 hive-desktop"
  expect_in_webkit "" "env WEBKIT_DISABLE_DMABUF_RENDERER= hive-desktop"

  step "launch under Xvfb (normal user, 15 s)"
  su tester -c "cd ~ && export XDG_RUNTIME_DIR=/tmp/xdg-tester && \
    dbus-run-session -- xvfb-run -a -s \"-screen 0 1280x800x24\" \
    timeout -s TERM 15 hive-desktop > /tmp/app.log 2>&1; echo \"exit \$?\" >> /tmp/app.log" || true
  tail -n 25 /tmp/app.log
  # 124 = still running when timeout stopped it
  tail -n1 /tmp/app.log | grep -qx "exit 124" || { echo "the app exited early"; exit 1; }
  if grep -Ei "error while loading shared libraries|panicked|segmentation fault" /tmp/app.log; then exit 1; fi
  echo "per-user handler written by the app:"
  cat /home/tester/.local/share/applications/hive-desktop-handler.desktop
  su tester -c "XDG_CURRENT_DESKTOP= xdg-mime query default x-scheme-handler/hive5" | tee /tmp/user-handler
  grep -qx hive-desktop-handler.desktop /tmp/user-handler

  step "pacman -R hive5"
  pkill -u tester || true
  pacman -R --noconfirm hive5
  for f in /usr/bin/hive-desktop /usr/bin/hive5-core /usr/lib/hive5 /usr/share/applications/Hive5.desktop; do
    if test -e "$f"; then echo "left behind: $f"; exit 1; fi
  done
  echo "removed cleanly"
  echo; echo "ALL CHECKS PASSED"
'
