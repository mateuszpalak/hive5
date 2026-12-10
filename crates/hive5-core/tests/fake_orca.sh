#!/bin/sh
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
