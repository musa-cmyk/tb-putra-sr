#!/usr/bin/env bash
# DEMO-ONLINE-2 (Owner decision 2026-11-25): Vercel build of the client demo. Builds the API (run
# embedded in operations-web) and operations-web; for the production deployment only, applies the
# database migrations to the demo database first, like infra/demo/render-start.sh does at start.
# Preview deployments are skipped by the project's ignored-build step and never touch the
# database. Never prints secrets.
set -Eeuo pipefail
cd "$(dirname "$0")/../.."

[[ "${OPERATIONS_API_AUTH_MODE:-}" == "EMBEDDED" ]] || {
  echo "Vercel demo build: OPERATIONS_API_AUTH_MODE must be EMBEDDED" >&2
  exit 1
}
[[ "${APP_ENV:-}" == "staging" ]] || {
  echo "Vercel demo build: APP_ENV must be staging" >&2
  exit 1
}

pnpm turbo run build --filter=@tbpsr/database --filter=@tbpsr/api --filter=@tbpsr/operations-web

if [[ "${VERCEL_ENV:-}" == "production" ]]; then
  [[ -n "${DATABASE_URL:-}" ]] || {
    echo "Vercel demo build: missing DATABASE_URL" >&2
    exit 1
  }
  if [[ "$DATABASE_URL" =~ ^postgres(ql)?://[^/]*\.supabase\.com[:/] && "$DATABASE_URL" != *sslmode=* ]]; then
    [[ "$DATABASE_URL" == *\?* ]] && sep='&' || sep='?'
    export DATABASE_URL="${DATABASE_URL}${sep}sslmode=require&uselibpqcompat=true"
  fi
  echo "Vercel demo build: database release"
  node packages/database/dist/cli.js release
fi
echo "Vercel demo build: done"
