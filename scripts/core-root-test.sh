#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker_cmd() {
  if docker info >/dev/null 2>&1; then docker "$@"; else sg docker -c "docker $(printf '%q ' "$@")"; fi
}
docker_cmd run --rm \
  -v "$PWD/crates/hive5-core:/src:ro" \
  -v hive5-core-root-target:/target \
  -v hive5-core-root-cargo:/usr/local/cargo/registry \
  -e CARGO_TARGET_DIR=/target \
  -w /src \
  rust:1-bookworm \
  sh -c 'cargo test --locked --test run_as "$@" -- --test-threads=1' -- "$@"
