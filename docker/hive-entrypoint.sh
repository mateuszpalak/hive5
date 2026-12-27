#!/bin/sh
set -eu

DATA=${HIVE_DATA_DIR:-/data}

log() { printf '%s hive-entrypoint: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }

as_node() {
  exec setpriv --reuid="$NODE_UID" --regid="$NODE_GID" --init-groups --inh-caps=-all --bounding-set=-all -- "$@"
}

default_gateway() {
  hex=$(awk '$2 == "00000000" { print $3; exit }' /proc/net/route 2>/dev/null)
  case "$hex" in
    ????????) printf '%d.%d.%d.%d' "0x${hex#??????}" "0x$(printf %s "$hex" | cut -c5-6)" "0x$(printf %s "$hex" | cut -c3-4)" "0x${hex%??????}" ;;
  esac
}

if [ "${HIVE_TRUST_PROXY_CUSTOM-unset}" = "" ]; then
  gateway=$(default_gateway)
  if [ -n "$gateway" ]; then export HIVE_TRUST_PROXY="loopback,$gateway"; else export HIVE_TRUST_PROXY=loopback; fi
  log "X-Forwarded-For is trusted from $HIVE_TRUST_PROXY; set HIVE_TRUST_PROXY for a proxy elsewhere"
fi

if [ "$(id -u)" != "0" ]; then
  log "not running as root, starting hive-server directly"
  exec "$@"
fi

NODE_UID=$(id -u node)
NODE_GID=$(id -g node)
mkdir -p "$DATA" "$DATA/users" "$DATA/workspaces" "$DATA/repos"
chown node:node "$DATA" "$DATA/users" "$DATA/workspaces" "$DATA/repos"
for d in "$DATA" "$DATA"/*; do
  [ -d "$d" ] && chmod go-rwx "$d" || true
done

if [ -d "$DATA/core" ]; then
  find "$DATA/users" "$DATA/workspaces" -xdev -uid +19999 -uid -30000 -exec chown -h node:node {} +
fi

if [ -f /run/secrets/hive-env ]; then
  perms=$(stat -c '%a' /run/secrets/hive-env)
  case "$perms" in
    *00) ;;
    *) log "WARNING: /run/secrets/hive-env is readable by other users (mode $perms); run 'chmod 600 .env' on the host" ;;
  esac
fi

if [ -n "${HIVE_SECRETS_FILE:-}" ] && [ -f "$HIVE_SECRETS_FILE" ] \
  && ! setpriv --reuid="$NODE_UID" --regid="$NODE_GID" --init-groups -- test -r "$HIVE_SECRETS_FILE"; then
  mkdir -p /run/hive-secrets
  chown node:node /run/hive-secrets
  chmod 0700 /run/hive-secrets
  install -m 0600 -o node -g node "$HIVE_SECRETS_FILE" /run/hive-secrets/env
  log "secrets file $HIVE_SECRETS_FILE is not readable by node; using a private copy"
  export HIVE_SECRETS_FILE=/run/hive-secrets/env
fi

server_pid=""
stopping=0

stop_all() {
  [ "$stopping" = 1 ] && return
  stopping=1
  log "stopping"
  if [ -n "$server_pid" ]; then kill -TERM "$server_pid" 2>/dev/null || true; fi
  if [ -n "$server_pid" ]; then wait "$server_pid" 2>/dev/null || true; fi
  exit 0
}
trap stop_all TERM INT

backoff=1
while [ "$stopping" = 0 ]; do
  started=$(date +%s)
  (as_node "$@") &
  server_pid=$!
  wait "$server_pid" && code=0 || code=$?
  server_pid=""
  [ "$stopping" = 1 ] && break
  if [ "${HIVE_SERVER_RESTART:-1}" = 0 ]; then
    log "hive-server exited ($code)"
    stop_all
  fi
  if [ $(($(date +%s) - started)) -lt 30 ]; then backoff=$((backoff * 2)); [ $backoff -gt 30 ] && backoff=30; else backoff=1; fi
  log "hive-server exited ($code), restarting in ${backoff} s"
  sleep "$backoff" &
  wait $! || true
done
