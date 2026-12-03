#!/bin/sh
# Hive5 server container entrypoint (PID 1 is tini). Runs two processes:
#
#   hive5-core daemon  - as root (only to drop each agent session to its own unprivileged uid),
#                       with an EMPTY environment: no DATABASE_URL, SESSION_SECRET, GOOGLE_* …
#   hive-server       - Node, as the `node` user, restarted on its own when it exits, so agent
#                       sessions in the daemon survive hive-server restarts (and are re-attached).
#
# docs/HIVE5-CORE.md §11. D60 (PLQ-575): agents run on the devices of the people who pay for them,
# so by default the daemon is NOT started and the server starts no agent session. Only the
# transitional server mode (HIVE_LEGACY_SERVER_RUNTIME=1, to be removed one release later) starts
# it; without the hive5-core binary (or with HIVE5_CORE_ENABLED=0) that mode uses the in-process
# Agent SDK fallback.
set -eu

DATA=${HIVE_DATA_DIR:-/data}
CORE_STATE=${HIVE5_CORE_STATE_DIR:-$DATA/core}
CORE_SOCKET_DIR=${HIVE5_CORE_SOCKET_DIR:-/run/hive5-core}
CORE_SOCKET=$CORE_SOCKET_DIR/hive5-core.sock
CORE_BIN=${HIVE5_CORE_BIN:-/usr/local/bin/hive5-core}
NODE_UID=$(id -u node)
NODE_GID=$(id -g node)

log() { printf '%s hive-entrypoint: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }

as_node() {
  exec setpriv --reuid="$NODE_UID" --regid="$NODE_GID" --init-groups --inh-caps=-all --bounding-set=-all -- "$@"
}

if [ "$(id -u)" != "0" ]; then
  # started as a non-root user (old compose files / `docker run --user`): no daemon, plain server
  log "not running as root, starting hive-server without hive5-core"
  exec "$@"
fi

# ---- filesystem layout ------------------------------------------------------------------------
# /data is traversable but not listable for session uids; per-user dirs are made theirs by the
# daemon (owner = session uid, group = node, mode 2770).
mkdir -p "$DATA" "$DATA/users" "$DATA/workspaces" "$DATA/repos"
chown node:node "$DATA" "$DATA/users" "$DATA/workspaces" "$DATA/repos"
chmod 0711 "$DATA" "$DATA/users" "$DATA/workspaces"
chmod 0700 "$DATA/repos"
# per-user dirs: traversable (each user's sessions reach their Claude login dir inside)
for d in "$DATA"/users/*/; do [ -d "$d" ] && chmod 0711 "$d"; done
# everything else hive-server keeps in /data (plugins, uploads, module data) stays node-only
for d in "$DATA"/*; do
  case "$d" in
    "$DATA/users" | "$DATA/workspaces" | "$DATA/repos" | "$CORE_STATE") ;;
    *) [ -d "$d" ] && chmod go-rwx "$d" || true ;;
  esac
done

if [ -f /run/secrets/hive-env ]; then
  perms=$(stat -c '%a' /run/secrets/hive-env)
  case "$perms" in
    *00) ;;
    *) log "WARNING: /run/secrets/hive-env is readable by other users (mode $perms); run 'chmod 600 .env' on the host" ;;
  esac
fi

# The secrets file is a bind mount with the host's owner and mode. When `node` cannot read it (a
# root-owned 0600 .env, e.g. on a VPS), hive-server gets a private node-owned copy instead
# (deploy/compose.yml mounts a tmpfs at /run/hive-secrets for it).
if [ -n "${HIVE_SECRETS_FILE:-}" ] && [ -f "$HIVE_SECRETS_FILE" ] \
  && ! setpriv --reuid="$NODE_UID" --regid="$NODE_GID" --init-groups -- test -r "$HIVE_SECRETS_FILE"; then
  mkdir -p /run/hive-secrets
  chown node:node /run/hive-secrets
  chmod 0700 /run/hive-secrets
  install -m 0600 -o node -g node "$HIVE_SECRETS_FILE" /run/hive-secrets/env
  log "secrets file $HIVE_SECRETS_FILE is not readable by node; using a private copy"
  export HIVE_SECRETS_FILE=/run/hive-secrets/env
fi

core_enabled=1
case "${HIVE5_CORE_ENABLED:-1}" in 0 | false | no | off) core_enabled=0 ;; esac
# D60 h2: the same rule as hive-server's config (apps/server/src/core/config.ts): only `1` turns it on
if [ "$(printf '%s' "${HIVE_LEGACY_SERVER_RUNTIME:-}" | tr -d '[:space:]')" = 1 ]; then
  log "WARNING: HIVE_LEGACY_SERVER_RUNTIME=1: agents may run on this server without an OS sandbox (transitional mode, D60; it will be removed)"
  [ -x "$CORE_BIN" ] || { [ "$core_enabled" = 1 ] && log "hive5-core binary not found at $CORE_BIN; agents use the in-process runtime"; core_enabled=0; }
else
  log "agents run on the devices of the people who pay for them (D60); the hive5-core session daemon is not started"
  core_enabled=0
fi

core_pid=""
server_pid=""
stopping=0

start_core() {
  run_as=true
  case "${HIVE5_CORE_RUN_AS:-1}" in 0 | false | no | off) run_as=false ;; esac
  # without per-session uids the daemon itself must not be root: it then runs as `node`
  if [ "$run_as" = true ]; then core_user=root; else core_user=node; fi
  mkdir -p "$CORE_STATE" "$CORE_SOCKET_DIR"
  if [ "$core_user" = node ]; then chown -R node:node "$CORE_STATE"; else chown root:root "$CORE_STATE"; fi
  # run-as sessions traverse the state dir to their HOME (homes/<uid>) and exchange dir
  # (srun/<id>); sessions/, the journal and uids.json stay 0700/0600 (docs/HIVE5-CORE.md §9.3)
  if [ "$core_user" = root ]; then chmod 0711 "$CORE_STATE"; else chmod 0700 "$CORE_STATE"; fi
  # the socket dir: daemon user + the node group (hive-server connects; peer uid is checked too)
  chown "$core_user:node" "$CORE_SOCKET_DIR"
  chmod 0750 "$CORE_SOCKET_DIR"
  required=false
  case "${HIVE5_CORE_REQUIRE_ISOLATION:-0}" in 1 | true | yes | on) required=true ;; esac
  # managed config (rewritten on every start; see docs/HIVE5-CORE.md §8.4)
  cat > "$CORE_STATE/config.json.tmp" <<EOF
{
  "workspaceRoots": ["$DATA/workspaces"],
  "maxSessions": ${HIVE5_CORE_MAX_SESSIONS:-32},
  "agentIdleTimeoutSec": 600,
  "allowUids": [$NODE_UID],
  "env": { "allow": [], "set": { "GIT_TERMINAL_PROMPT": "0", "DISABLE_AUTOUPDATER": "1" } },
  "isolation": {
    "runAs": { "enabled": $run_as, "uidRange": [20000, 29999], "sharedGid": $NODE_GID, "configRoots": ["$DATA/users"] },
    "sandbox": "${HIVE5_CORE_SANDBOX:-none}",
    "required": $required
  }
}
EOF
  chmod 0600 "$CORE_STATE/config.json.tmp"
  mv "$CORE_STATE/config.json.tmp" "$CORE_STATE/config.json"
  (
    # restart the daemon if it dies; never with the container's environment
    while [ ! -f /tmp/.hive-stopping ]; do
      if [ "$core_user" = root ]; then drop=""; home=/root; else drop="setpriv --reuid=$NODE_UID --regid=$NODE_GID --init-groups --inh-caps=-all --bounding-set=-all --"; home=/home/node; fi
      # shellcheck disable=SC2086
      env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME="$home" LANG=C.UTF-8 TZ="${TZ:-UTC}" \
        RUST_LOG="${HIVE5_CORE_LOG:-info}" \
        $drop "$CORE_BIN" daemon --foreground --state-dir "$CORE_STATE" --config "$CORE_STATE/config.json" \
        --socket "$CORE_SOCKET" --allow-uid "$NODE_UID" --workspace-root "$DATA/workspaces" &
      child=$!
      echo "$child" > /tmp/.hive5-core.pid
      wait "$child" || true
      [ -f /tmp/.hive-stopping ] && break
      log "hive5-core exited, restarting in 2 s"
      sleep 2
    done
  ) &
  core_pid=$!
  # wait (max 10 s) for the socket so hive-server re-attaches sessions on its first boot
  i=0
  while [ $i -lt 50 ] && [ ! -S "$CORE_SOCKET" ]; do
    sleep 0.2
    i=$((i + 1))
  done
  [ -S "$CORE_SOCKET" ] && log "hive5-core listening on $CORE_SOCKET" || log "WARNING: hive5-core socket did not appear; hive-server falls back if HIVE_AGENT_RUNTIME=auto"
}

stop_all() {
  [ "$stopping" = 1 ] && return
  stopping=1
  touch /tmp/.hive-stopping
  log "stopping"
  if [ -n "$server_pid" ]; then kill -TERM "$server_pid" 2>/dev/null || true; fi
  if [ -n "$server_pid" ]; then wait "$server_pid" 2>/dev/null || true; fi
  if [ -f /tmp/.hive5-core.pid ]; then
    # TERM = drain: running turns end as interrupted and resume after the next start
    kill -TERM "$(cat /tmp/.hive5-core.pid)" 2>/dev/null || true
  fi
  if [ -n "$core_pid" ]; then wait "$core_pid" 2>/dev/null || true; fi
  exit 0
}
trap stop_all TERM INT

rm -f /tmp/.hive-stopping /tmp/.hive5-core.pid
if [ "$core_enabled" = 1 ]; then
  export HIVE5_CORE_SOCKET="$CORE_SOCKET"
  start_core
else
  export HIVE5_CORE_SOCKET="${HIVE5_CORE_SOCKET:-$CORE_SOCKET}"
fi

# ---- hive-server (restarted on exit; the daemon and its sessions keep running) -----------------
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
  # crash loop protection
  if [ $(($(date +%s) - started)) -lt 30 ]; then backoff=$((backoff * 2)); [ $backoff -gt 30 ] && backoff=30; else backoff=1; fi
  log "hive-server exited ($code), restarting in ${backoff} s (agent sessions keep running in hive5-core)"
  sleep "$backoff" &
  wait $! || true
done
