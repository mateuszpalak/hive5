#!/usr/bin/env bash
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
  password=$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')
fi
[[ "$password" =~ ^[A-Za-z0-9._~-]{16,}$ ]] || { echo "POSTGRES_PASSWORD in $ENV_FILE must have ≥ 16 characters [A-Za-z0-9._~-]" >&2; exit 1; }

if ! docker_cmd inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -q true; then
  echo "The container $CONTAINER is not running; start it: sg docker -c 'docker compose up -d hive-postgres'" >&2
  exit 1
fi
printf "ALTER USER %s WITH PASSWORD '%s';\n" "$PG_USER" "$password" \
  | docker_cmd exec -i "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U "$PG_USER" -d postgres >/dev/null
echo "The password of the user $PG_USER in $CONTAINER was changed."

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
