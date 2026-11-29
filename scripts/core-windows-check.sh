#!/usr/bin/env bash
# Type-check hive5-core (and its tests) for Windows from Linux, in a throwaway container: the
# named-pipe transport, ConPTY terminals and the Windows daemon bootstrap are cfg(windows) code
# that the Linux build never compiles. CI runs the real thing on windows-latest (ci.yml).
set -euo pipefail
cd "$(dirname "$0")/.."
docker_cmd() {
  if docker info >/dev/null 2>&1; then docker "$@"; else sg docker -c "docker $(printf '%q ' "$@")"; fi
}
docker_cmd run --rm \
  -v "$PWD/crates/hive5-core:/src:ro" \
  -v hive5-core-win-target:/target \
  -v hive5-core-root-cargo:/usr/local/cargo/registry \
  -e CARGO_TARGET_DIR=/target \
  -w /src \
  rust:1-bookworm \
  sh -c 'set -e
    (apt-get update -qq && apt-get install -y -qq gcc-mingw-w64-x86-64 >/dev/null) 2>&1 | tail -1
    rustup target add x86_64-pc-windows-gnu >/dev/null 2>&1
    cargo check --locked --target x86_64-pc-windows-gnu --all-targets'
