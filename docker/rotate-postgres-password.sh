#!/usr/bin/env bash
# Move the compose Postgres from the default password to a generated secret (docs: docker/README.md).
#
#   docker/rotate-postgres-password.sh            # once: generate + apply, keep existing data
#   docker/rotate-postgres-password.sh --rotate   # generate a NEW password and apply it
#
# 1. POSTGRES_PASSWORD is generated into .env (mode 0600) unless it is already there;
# 2. the running hive-postgres gets it with ALTER USER (the data volume is kept — POSTGRES_PASSWORD
#    of the image only matters when the volume is initialised);
# 3. DATABASE_URL / TEST_DATABASE_URL in .env that point at the compose Postgres (127.0.0.1:5442)
#    are updated, so local development and tests keep working.
# Then recreate the containers: sg docker -c 'docker compose up -d --build'
#
# The password is never printed and never passed on a command line (only through stdin).
set -euo pipefail

cd "$(dirname "$0")/.."
ENV_FILE=.env
CONTAINER=${HIVE_POSTGRES_CONTAINER:-hive-postgres}
PG_USER=${POSTGRES_USER:-hive}
PG_PORT=${HIVE_POSTGRES_HOST_PORT:-5442}

docker_cmd() {
  if docker info >/dev/null 2>&1; then docker "$@"; else sg docker -c "docker $(printf '%q ' "$@")"; fi
}

[ -f "$ENV_FILE" ] || { echo "Brak pliku $ENV_FILE (skopiuj .env.example)" >&2; exit 1; }
[[ "$PG_USER" =~ ^[a-z_][a-z0-9_]*$ ]] || { echo "Invalid POSTGRES_USER" >&2; exit 1; }

current=$(sed -n 's/^POSTGRES_PASSWORD=//p' "$ENV_FILE" | tail -n 1)
if [ -n "$current" ] && [ "${1:-}" != "--rotate" ]; then
  password=$current
  echo "POSTGRES_PASSWORD is already in $ENV_FILE; applying it to the database."
else
  # hex: safe inside URLs and SQL literals without escaping
  password=$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')
fi
[[ "$password" =~ ^[A-Za-z0-9._~-]{16,}$ ]] || { echo "POSTGRES_PASSWORD in $ENV_FILE must have ≥ 16 characters [A-Za-z0-9._~-]" >&2; exit 1; }

# ---- 2. apply to the running database (stdin only) ------------------------------------------
if ! docker_cmd inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -q true; then
  echo "The container $CONTAINER is not running; start it: sg docker -c 'docker compose up -d hive-postgres'" >&2
  exit 1
fi
printf "ALTER USER %s WITH PASSWORD '%s';\n" "$PG_USER" "$password" \
  | docker_cmd exec -i "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U "$PG_USER" -d postgres >/dev/null
echo "The password of the user $PG_USER in $CONTAINER was changed."

# ---- 3. update .env atomically (keeps mode 0600) ---------------------------------------------
umask 077
tmp=$(mktemp "$ENV_FILE.XXXXXX")
trap 'rm -f "$tmp"' EXIT
PG_PASSWORD="$password" PG_USER="$PG_USER" PG_PORT="$PG_PORT" awk '
  BEGIN { pw = ENVIRON["PG_PASSWORD"]; user = ENVIRON["PG_USER"]; port = ENVIRON["PG_PORT"]; done = 0 }
  /^POSTGRES_PASSWORD=/ { if (!done) { print "POSTGRES_PASSWORD=" pw; done = 1 }; next }
  /^(TEST_)?DATABASE_URL=postgres(ql)?:\/\// {
    line = $0
    pat = "//" user ":[^@]*@(127\\.0\\.0\\.1|localhost):" port "/"
    if (match(line, pat)) {
      host = substr(line, RSTART, RLENGTH)
      sub(/:[^:@]*@/, ":" pw "@", host)
      line = substr(line, 1, RSTART - 1) host substr(line, RSTART + RLENGTH)
    }
    print line; next
  }
  { print }
  END { if (!done) { print ""; print "# compose Postgres (docker/rotate-postgres-password.sh)"; print "POSTGRES_PASSWORD=" pw } }
' "$ENV_FILE" > "$tmp"
chmod 600 "$tmp"
mv "$tmp" "$ENV_FILE"
trap - EXIT
echo "Zaktualizowano $ENV_FILE (POSTGRES_PASSWORD, DATABASE_URL, TEST_DATABASE_URL)."
echo "Teraz: sg docker -c 'docker compose up -d --build'"
