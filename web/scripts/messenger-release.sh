#!/bin/sh
# Run in maintenance from the web directory. The operator supplies an independent DNS name.
set -eu
case "${1:-}" in
  before|after|rollback|apply-2026121401) ;;
  *) echo 'FAIL expected before, after, rollback or apply-2026121401' >&2; exit 1 ;;
esac
test "$#" -eq 2 && test -n "$2" || { echo 'FAIL missing approved database host' >&2; exit 1; }
export NODE_ENV=production
approved_host=$2
check_two() {
  ALLOW_PRODUCTION_READONLY_PREFLIGHT=1 PRODUCTION_OPERATION_DB_HOST="$approved_host" \
  PRODUCTION_OPERATION_DB_PORT=5432 PRODUCTION_OPERATION_DB_NAME=default_db \
  node scripts/messenger-preflight.mjs "$1"
}
if [ "$1" = apply-2026121401 ]; then
  check_two before
  ALLOW_PRODUCTION_MIGRATIONS=1 PRODUCTION_MIGRATIONS_DB_HOST="$approved_host" \
  PRODUCTION_MIGRATIONS_DB_PORT=5432 PRODUCTION_MIGRATIONS_DB_NAME=default_db \
  npm run db:migrate:production
  check_two after
else
  check_two "$1"
fi
echo "PASS $1"
