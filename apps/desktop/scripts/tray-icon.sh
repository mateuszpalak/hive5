#!/bin/sh
# Renders the macOS menu-bar (tray) template image from assets/tray-template.svg (PLQ-492).
# The pentagon geometry is the one of apps/web/src/app/Logo.tsx: black on transparent, the inner
# pentagon cut out. tray-icon draws the image 18 pt tall, so 36 px is pixel-exact on Retina; the
# viewBox puts the glyph 30 px (15 pt) tall in the 36 px canvas.
# Needs rsvg-convert (librsvg): `brew install librsvg`.
set -eu
cd "$(dirname "$0")/.."
rsvg-convert -w 36 -h 36 assets/tray-template.svg -o src-tauri/icons/tray/macos-template.png
