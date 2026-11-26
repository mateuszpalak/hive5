#!/bin/sh
# Runs once when the volume is initialised. Migrations also run CREATE EXTENSION IF NOT EXISTS;
# installing into template1 makes the extensions available in new (e.g. test) databases too.
set -e
for db in template1 "$POSTGRES_DB"; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$db" <<'SQL'
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
SQL
done
