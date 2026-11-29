#!/usr/bin/env bash
# Run the hive5-core tests that need a root daemon (per-session uids, docs/HIVE5-CORE.md §9) inside
# a throwaway container — the same setup as production (docker/hive-entrypoint.sh).
#
#   scripts/core-root-test.sh            # tests/run_as.rs (+ any extra cargo test args)
#
# Uses the rust:1-bookworm image (also the Dockerfile's build stage); the target dir lives in a
# named docker volume so nothing root-owned ends up in the checkout.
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
