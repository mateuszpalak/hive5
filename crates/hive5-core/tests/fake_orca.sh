#!/bin/sh
# Fake `orca` CLI for the Orca integration tests (docs/HIVE5-CORE.md §17.9, PLQ-544, PLQ-545, PLQ-546).
#
# It answers the commands the adapter uses with JSON recorded from Orca 1.4.269
# (`tests/fixtures/orca/`, personal paths and content replaced, extra agents and worktrees added in
# the same shape, `status.json` cut to three capabilities). Anything else (close, rename …) is
# refused with exit code 2, so a test sees it in the log.
#
#   FAKE_ORCA_MODE   up (default) | down (Orca not running) | stale (the terminal is gone) |
#                    huge (prints more than the adapter reads) | garbage (not JSON) |
#                    exported (`terminal list` also has a terminal the export opened earlier) |
#                    working (the handed-off agent is still at work, PLQ-546)
#   FAKE_ORCA_LOG    every call's argv is appended here, one line per call
set -u
dir=$(cd "$(dirname "$0")" && pwd)/fixtures/orca
mode=${FAKE_ORCA_MODE:-up}
if [ -n "${FAKE_ORCA_LOG:-}" ]; then
  printf '%s\n' "$*" >>"$FAKE_ORCA_LOG"
fi

fail() {
  cat "$dir/$1"
  exit 1
}

case "$mode" in
  huge)
    head -c 3000000 /dev/zero | tr '\0' 'a'
    exit 0
    ;;
  garbage)
    echo 'Orca says hello'
    exit 0
    ;;
esac

case "$*" in
  "status --json")
    if [ "$mode" = down ]; then cat "$dir/status-down.json"; else cat "$dir/status.json"; fi
    ;;
  "agent list --json")
    [ "$mode" = down ] && fail runtime-unavailable.json
    cat "$dir/agent-list.json"
    ;;
  "terminal list --json")
    [ "$mode" = down ] && fail runtime-unavailable.json
    if [ "$mode" = exported ]; then cat "$dir/terminal-list-exported.json"; else cat "$dir/terminal-list.json"; fi
    ;;
  "worktree list --json")
    [ "$mode" = down ] && fail runtime-unavailable.json
    cat "$dir/worktree-list.json"
    ;;
  "terminal create --worktree=path:"*" --title="*" --command="*" --json")
    [ "$mode" = down ] && fail runtime-unavailable.json
    cat "$dir/terminal-create.json"
    ;;
  "terminal send --terminal "*" --text="*" --json")
    [ "$mode" = down ] && fail runtime-unavailable.json
    [ "$mode" = stale ] && fail terminal-handle-stale.json
    cat "$dir/terminal-send.json"
    ;;
  "terminal read --terminal "*" --screen --json")
    [ "$mode" = down ] && fail runtime-unavailable.json
    [ "$mode" = stale ] && fail terminal-handle-stale.json
    cat "$dir/terminal-read-screen.json"
    ;;
  "repo list --json")
    [ "$mode" = down ] && fail runtime-unavailable.json
    cat "$dir/repo-list.json"
    ;;
  "agent installed --json")
    [ "$mode" = down ] && fail runtime-unavailable.json
    cat "$dir/agent-installed.json"
    ;;
  "worktree create --repo=id:"*" --name="*" --no-parent --agent="*" --prompt="*" --json")
    [ "$mode" = down ] && fail runtime-unavailable.json
    cat "$dir/worktree-create.json"
    ;;
  "agent list --worktree=id:"*" --json")
    [ "$mode" = down ] && fail runtime-unavailable.json
    if [ "$mode" = working ]; then cat "$dir/agent-list-worktree-working.json"; else cat "$dir/agent-list-worktree.json"; fi
    ;;
  "agent read orca_session_id:"*" --limit 40 --json")
    [ "$mode" = down ] && fail runtime-unavailable.json
    cat "$dir/agent-read.json"
    ;;
  *)
    echo "fake orca: refusing '$*'" >&2
    exit 2
    ;;
esac
