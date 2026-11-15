#!/usr/bin/env bash
# Online client demo (Owner decision DEMO-ONLINE-1, 2026-11-15): one Render free web service runs
# the database release and the idempotent tenant/operations bootstrap, then the API on loopback and
# operations-web on $PORT. The API trusts the routed-host header only from loopback, so the
# trusted-proxy boundary of the deployed design stays inside the container. Never prints secrets.
set -Eeuo pipefail
cd "$(dirname "$0")/../.."

fail() {
  echo "Demo start: $*" >&2
  exit 1
}
for name in DATABASE_URL JWT_PRIVATE_KEY_PEM TOKEN_HMAC_KEY_BASE64 ENCRYPTION_KEY_BASE64 \
  PASSWORD_PEPPER BOOTSTRAP_ADMIN_PASSWORD; do
  [[ -n "${!name:-}" ]] || fail "missing environment $name"
done
# Supabase pooler: encrypt the connection (libpq `require` semantics) unless the URL says otherwise,
# so the Owner can paste the dashboard's session-pooler string as is.
if [[ "$DATABASE_URL" =~ ^postgres(ql)?://[^/]*\.supabase\.com[:/] && "$DATABASE_URL" != *sslmode=* ]]; then
  [[ "$DATABASE_URL" == *\?* ]] && sep='&' || sep='?'
  export DATABASE_URL="${DATABASE_URL}${sep}sslmode=require&uselibpqcompat=true"
fi
export APP_ENV="${APP_ENV:-staging}"
[[ "$APP_ENV" == "staging" ]] || fail "APP_ENV must be staging for the online demo"
export NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
export DB_POOL_MAX="${DB_POOL_MAX:-4}"
host="${DEMO_HOSTNAME:-${RENDER_EXTERNAL_HOSTNAME:-}}"
[[ -n "$host" ]] || fail "missing DEMO_HOSTNAME (or Render external hostname)"
host="${host,,}"
if [[ "${DEMO_DRY_RUN:-}" == "1" ]]; then
  # Non-secret summary for checks: never the URL, user or password.
  [[ "$DATABASE_URL" == *sslmode=require* ]] && tls=require || tls=as-given
  echo "Demo dry run: host=$host app_env=$APP_ENV db_tls=$tls"
  exit 0
fi
api_port=4000

export BOOTSTRAP_COMPANY_CODE="${BOOTSTRAP_COMPANY_CODE:-TBPSR}"
export BOOTSTRAP_COMPANY_NAME="${BOOTSTRAP_COMPANY_NAME:-TB Putra SR (Demo)}"
export BOOTSTRAP_ADMIN_USERNAME="${BOOTSTRAP_ADMIN_USERNAME:-admin}"
export BOOTSTRAP_OPERATIONS_HOSTNAME="$host"
export TOKEN_HMAC_KEY_ID="${TOKEN_HMAC_KEY_ID:-demo-hmac-1}"
export ENCRYPTION_KEY_ID="${ENCRYPTION_KEY_ID:-demo-enc-1}"
export PASSWORD_PEPPER_ID="${PASSWORD_PEPPER_ID:-demo-pepper-1}"
if [[ -z "${JWT_PUBLIC_KEY_PEM:-}" ]]; then
  JWT_PUBLIC_KEY_PEM="$(node infra/demo/public-key.mjs)" || fail "invalid JWT_PRIVATE_KEY_PEM"
  export JWT_PUBLIC_KEY_PEM
fi

address='{"line1":"Alamat demo","city":"Demo"}'
export OPERATIONS_BOOTSTRAP_COMPANY_CODE="$BOOTSTRAP_COMPANY_CODE"
export OPERATIONS_BOOTSTRAP_ACTOR_USERNAME="$BOOTSTRAP_ADMIN_USERNAME"
export OPERATIONS_BOOTSTRAP_BRANCH_CODE="${DEMO_BRANCH_CODE:-PST}"
export OPERATIONS_BOOTSTRAP_BRANCH_NAME="${DEMO_BRANCH_NAME:-Toko Pusat}"
export OPERATIONS_BOOTSTRAP_BRANCH_ADDRESS_JSON="$address"
export OPERATIONS_BOOTSTRAP_WAREHOUSE_CODE="${DEMO_WAREHOUSE_CODE:-GDG}"
export OPERATIONS_BOOTSTRAP_WAREHOUSE_NAME="${DEMO_WAREHOUSE_NAME:-Gudang Utama}"
export OPERATIONS_BOOTSTRAP_WAREHOUSE_ADDRESS_JSON="$address"
export OPERATIONS_BOOTSTRAP_STOCK_LOCATION_CODE="${DEMO_STOCK_LOCATION_CODE:-RAK-UTAMA}"
export OPERATIONS_BOOTSTRAP_STOCK_LOCATION_NAME="${DEMO_STOCK_LOCATION_NAME:-Rak Utama}"

job() {
  local label="$1"
  shift
  echo "Demo start: $label"
  node "$@" || fail "$label failed"
}
job "database release" packages/database/dist/cli.js release
job "tenant bootstrap" tools/bootstrap-tenant/dist/index.js
job "operations bootstrap" tools/bootstrap-operations/dist/index.js

pids=()
stop() {
  for pid in "${pids[@]}"; do kill -TERM "$pid" 2>/dev/null || true; done
  wait || true
}
trap 'stop; exit 0' TERM INT

ready() {
  local port="$1" path="$2" deadline=$((SECONDS + 300)) line
  while ((SECONDS < deadline)); do
    # Braces keep the stderr redirect local; a bare `exec ... 2>/dev/null` would silence the script.
    if { exec 3<>"/dev/tcp/127.0.0.1/$port"; } 2>/dev/null; then
      printf 'GET %s HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n' "$path" >&3
      IFS= read -r line <&3 || line=''
      exec 3<&- 3>&-
      [[ "$line" == *" 200 "* ]] && return 0
    fi
    sleep 1
  done
  return 1
}

API_PORT="$api_port" API_ALLOWED_ORIGINS="https://$host" \
  TRUSTED_PROXY_CIDRS='127.0.0.1/32,::1/128' TRUSTED_HOST_HEADER=x-tbpsr-routed-host \
  JWT_ISSUER="${JWT_ISSUER:-https://$host}" JWT_AUDIENCE="${JWT_AUDIENCE:-tbpsr-operations}" \
  NODE_OPTIONS="--max-old-space-size=${DEMO_API_HEAP_MB:-200}" \
  node apps/api/dist/main.js &
pids+=("$!")
ready "$api_port" /health/ready || {
  stop
  fail "API not ready"
}
if [[ "${DEMO_WORKER:-off}" == "on" ]]; then
  WORKER_HEALTH_PORT=4001 NODE_OPTIONS="--max-old-space-size=96" node apps/worker/dist/main.js &
  pids+=("$!")
fi
(
  cd apps/operations-web
  INTERNAL_API_BASE="http://127.0.0.1:$api_port" OPERATIONS_API_AUTH_MODE=DIRECT \
    NODE_OPTIONS="--max-old-space-size=${DEMO_WEB_HEAP_MB:-160}" \
    exec node node_modules/next/dist/bin/next start --hostname 0.0.0.0 --port "${PORT:-3000}"
) &
pids+=("$!")
echo "Demo start: READY on https://$host"

set +e
wait -n
status=$?
echo "Demo start: a process stopped (exit $status); stopping all" >&2
stop
exit 1
