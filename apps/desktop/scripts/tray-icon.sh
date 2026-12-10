#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
rsvg-convert -w 36 -h 36 assets/tray-template.svg -o src-tauri/icons/tray/macos-template.png
