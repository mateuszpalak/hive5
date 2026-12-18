#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
src=assets/installer
out=src-tauri/installer
icons=src-tauri/icons
mkdir -p "$out"
tmp=$(mktemp -d)
rsvg-convert -w 660 -h 400 "$src/dmg-background.svg" -o "$tmp/dmg.png"
rsvg-convert -w 1320 -h 800 "$src/dmg-background.svg" -o "$tmp/dmg@2x.png"
tiffutil -cathidpicheck "$tmp/dmg.png" "$tmp/dmg@2x.png" -out "$out/dmg-background.tiff"
for name in nsis-header nsis-sidebar wix-banner wix-dialog; do
  rsvg-convert "$src/$name.svg" -o "$out/$name.png"
  magick "$out/$name.png" -background white -alpha remove -alpha off -type TrueColor "BMP3:$out/$name.bmp"
  rm "$out/$name.png"
done
for size in 16 24 32 48 64 128 256; do
  magick "$icons/icon.png" -filter Lanczos -resize "${size}x${size}" "$tmp/$size.png"
done
magick "$tmp/16.png" "$tmp/24.png" "$tmp/32.png" "$tmp/48.png" "$tmp/64.png" "$tmp/128.png" "$tmp/256.png" "$icons/icon.ico"
rm -r "$tmp"
