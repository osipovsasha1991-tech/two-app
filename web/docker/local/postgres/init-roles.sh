#!/bin/sh
set -eu

psql --set=ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set=migrator_password="$TWO_LOCAL_DB_MIGRATOR_PASSWORD" \
  --set=runtime_password="$TWO_LOCAL_DB_RUNTIME_PASSWORD" \
  --file=/usr/local/share/two-local-roles.sql
