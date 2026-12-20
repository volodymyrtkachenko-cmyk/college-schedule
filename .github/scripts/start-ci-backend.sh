#!/usr/bin/env bash
# Starts an isolated backend for CI jobs that need a live API (frontend build, k6 smoke).
# Uses the job's own PostgreSQL service and synthetic seed data; never production services.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must point at the CI PostgreSQL service}"
export RUN_CRON=false AUTO_IMPORT_ENABLED=false ENVIRONMENT=development
export ADMIN_PASSWORD="${ADMIN_PASSWORD:-ci-only-$(openssl rand -hex 12)}"

cd "$(dirname "$0")/../../backend"
alembic upgrade head
# The first start seeds the permanent timetable from scripts/data when the DB is empty.
nohup uvicorn app.main:app --host 127.0.0.1 --port "${API_PORT:-8000}" --log-level warning \
  > "${RUNNER_TEMP:-/tmp}/ci-backend.log" 2>&1 &

for attempt in $(seq 1 60); do
  if curl -fs "http://127.0.0.1:${API_PORT:-8000}/api/groups" | grep -q '"id"'; then
    echo "CI backend is up with seeded groups (attempt ${attempt})."
    exit 0
  fi
  sleep 2
done
echo "::error::CI backend did not become ready"
tail -n 80 "${RUNNER_TEMP:-/tmp}/ci-backend.log" || true
exit 1
