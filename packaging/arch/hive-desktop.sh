#!/bin/sh
# Hive5 launcher for the Arch Linux package (packaging/arch/PKGBUILD), installed as
# /usr/bin/hive-desktop.
#
# WebKitGTK's DMA-BUF renderer can show a blank or flickering window on Wayland compositors such
# as Hyprland (Omarchy), so it is off unless the user chose otherwise:
#   unset                                 -> WEBKIT_DISABLE_DMABUF_RENDERER=1
#   WEBKIT_DISABLE_DMABUF_RENDERER=0 (or empty) -> unset, WebKit's default (DMA-BUF on)
#   any other value                       -> passed through unchanged
case "${WEBKIT_DISABLE_DMABUF_RENDERER-__unset__}" in
  __unset__) WEBKIT_DISABLE_DMABUF_RENDERER=1; export WEBKIT_DISABLE_DMABUF_RENDERER ;;
  0 | '') unset WEBKIT_DISABLE_DMABUF_RENDERER ;;
esac

exec /usr/lib/hive5/hive-desktop "$@"
