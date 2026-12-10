#!/bin/sh
case "${WEBKIT_DISABLE_DMABUF_RENDERER-__unset__}" in
  __unset__) WEBKIT_DISABLE_DMABUF_RENDERER=1; export WEBKIT_DISABLE_DMABUF_RENDERER ;;
  0 | '') unset WEBKIT_DISABLE_DMABUF_RENDERER ;;
esac

exec /usr/lib/hive5/hive-desktop "$@"
