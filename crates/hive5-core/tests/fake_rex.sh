#!/bin/sh
set -u
dir=$(cd "$(dirname "$0")" && pwd)/fixtures/rex
mode=${FAKE_REX_MODE:-up}

if [ "$#" -lt 5 ] || [ "$1" != "--autostart=false" ] || [ "$2" != "--color" ] || [ "$3" != "never" ] || [ "$4" != "--timeout" ]; then
  echo "fake rex: missing global flags in '$*'" >&2
  exit 2
fi
shift 5
if [ -n "${REX_SERVER:-}" ] || [ -n "${REX_BLOCK:-}" ]; then
  echo "fake rex: REX_SERVER / REX_BLOCK leaked into the call" >&2
  exit 2
fi
if [ -n "${FAKE_REX_LOG:-}" ]; then
  printf '%s\n' "$*" >>"$FAKE_REX_LOG"
fi
state=${FAKE_REX_STATE:-}

case "$mode" in
  down)
    exit 4
    ;;
  huge)
    head -c 3000000 /dev/zero | tr '\0' 'a'
    exit 0
    ;;
  garbage)
    echo 'Rex says hello'
    exit 0
    ;;
esac

case "$*" in
  "server status --json") cat "$dir/status.json" ;;
  "version --json") cat "$dir/version.json" ;;
  "block ls -A --json") cat "$dir/block-ls.json" ;;
  "window ls -A --json") cat "$dir/window-ls.json" ;;
  "ls --json")
    if [ -n "$state" ] && [ -e "$state/hive5" ]; then cat "$dir/ls-with-hive5.json"; else cat "$dir/ls.json"; fi
    ;;
  "window ls -s session:01a10cf3-2655-7e48-9b9c-43dd6612bef6 --json") cat "$dir/window-ls.json" ;;
  "capture -b block:"*" --format text --trim")
    [ "$mode" = gone ] && exit 3
    cat "$dir/capture.txt"
    ;;
  "send -b block:"*)
    [ "$mode" = gone ] && exit 3
    if [ -n "$state" ]; then cat >>"$state/sent"; else cat >/dev/null; fi
    ;;
  "new Hive5 -- "*" attach "*" --control --json")
    [ -n "$state" ] && : >"$state/hive5"
    cat "$dir/new.json"
    ;;
  "window new -s session:01a10cf3-2655-7e48-9b9c-43dd6612bef6 --focus=false "*" -- "*" attach "*" --control --json")
    cat "$dir/window-new.json"
    ;;
  *)
    echo "fake rex: refusing '$*'" >&2
    exit 2
    ;;
esac
