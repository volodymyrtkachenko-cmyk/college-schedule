#!/usr/bin/env bash
# Піднімає ізольований FastAPI-бекенд для E2E: SQLite з демо-даними, без cron і зовнішніх імпортів.
set -euo pipefail

FRONTEND_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKEND_DIR="$(cd "$FRONTEND_DIR/../backend" && pwd)"
TMP_DIR="$FRONTEND_DIR/e2e/.tmp"
mkdir -p "$TMP_DIR"
DB_PATH="$TMP_DIR/e2e.sqlite3"

PYTHON_BIN="${E2E_PYTHON:-}"
if [[ -z "$PYTHON_BIN" ]]; then
  if [[ -x "$FRONTEND_DIR/../.venv/bin/python" ]]; then
    PYTHON_BIN="$FRONTEND_DIR/../.venv/bin/python"
  else
    PYTHON_BIN="python3"
  fi
fi

export DATABASE_URL="sqlite+aiosqlite:///$DB_PATH"
export RUN_CRON=false
export RUN_MIGRATIONS=false
export RUN_SCHEMA_BOOTSTRAP=false
export AUTO_IMPORT_ENABLED=false
export ENVIRONMENT=development
export TEACHER_PIN="${TEACHER_PIN:-e2e-teacher-pin}"
export ADMIN_PASSWORD="${ADMIN_PASSWORD:-e2e-admin-password}"
export BACKEND_CORS_ORIGINS="http://127.0.0.1:${E2E_WEB_PORT:-3100},http://localhost:${E2E_WEB_PORT:-3100}"

cd "$BACKEND_DIR"
PYTHONPATH="$BACKEND_DIR" "$PYTHON_BIN" "$FRONTEND_DIR/e2e/backend/seed.py" "$DB_PATH"
exec "$PYTHON_BIN" -m uvicorn app.main:app --host 127.0.0.1 --port "${E2E_API_PORT:-8010}" --log-level warning
