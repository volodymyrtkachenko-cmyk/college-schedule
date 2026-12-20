#!/usr/bin/env bash
# Збирає (за потреби) і запускає production-сервер Next.js, націлений на локальний E2E-бекенд.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

export NEXT_PUBLIC_API_URL="http://127.0.0.1:${E2E_API_PORT:-8010}"
export NEXT_PUBLIC_SITE_URL="http://127.0.0.1:${E2E_WEB_PORT:-3100}"
export NEXT_TELEMETRY_DISABLED=1

if [[ "${E2E_SKIP_BUILD:-0}" != "1" ]]; then
  npm run build
fi
exec npx next start -H 127.0.0.1 -p "${E2E_WEB_PORT:-3100}"
