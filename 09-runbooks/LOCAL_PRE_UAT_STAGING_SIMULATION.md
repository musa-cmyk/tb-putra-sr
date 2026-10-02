# Local Pre-UAT Staging Simulation

**Status:** ZERO-COST-3 ORCHESTRATION IMPLEMENTED — DOCKER-NATIVE VERIFICATION PENDING
**Authority:** `ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md`  
**Cloud resources:** PROHIBITED

## 1. Purpose and limits

This runbook designs a local, zero-cloud-cost environment that exercises the current TB Putra SR architecture before client UAT. It does not activate STG-6C and does not claim equivalence with Cloud Run IAM, Cloud SQL managed recovery, GCP networking, Secret Manager, Artifact Registry, Cloud Monitoring, or Pub/Sub IAM/service behavior.

Current repository baseline:

- `infra/docker/compose.yaml` already defines PostgreSQL `17.9`, API, operations-web, public-web, worker, outbox-dispatcher, and Caddy;
- existing commands provide `db:release`, `db:verify`, `bootstrap:tenant`, `bootstrap:operations`, and the PostgreSQL-native suite;
- the dispatcher has a locked `PUBSUB` sink using the official Google Node.js client; and
- ZERO-COST-2 adds the official Pub/Sub emulator and one-shot local topic initializer to Compose. Real-emulator acceptance remains pending until Docker is available and the integration test is executed.
- ZERO-COST-3 adds explicit Compose one-shot release/bootstrap jobs and root `local:preuat:*` commands. The scripts do not perform business UAT or cloud provisioning.

### 1.1 Windows PowerShell operator procedure (repository root)

Prerequisites: Docker Desktop with Compose v2, Node.js `24.20.0`, pnpm `11.19.0`, and a free local TCP port `443`. Use an ignored `.env`; do not paste its contents into logs or issue reports.

```powershell
Copy-Item .env.example .env
# Edit .env locally: replace every secret placeholder and supply every uncommented
# bootstrap input listed in Section 1.2. Never commit or share this file.
pnpm local:preuat:start
pnpm local:preuat:status
```

To stop without deleting PostgreSQL or Caddy volumes:

```powershell
pnpm local:preuat:stop
```

Run `pnpm local:preuat:start` again to restart with the retained PostgreSQL volume. It deliberately reruns `db:release`, `db:verify`, both idempotent bootstrap commands, and topic initialization. A changed/conflicting bootstrap input fails closed; it does not replace the existing company or administrative identity. There is **no** reset command in this slice. Never use `docker compose down -v` as the ordinary stop procedure.

### 1.2 Required local operator inputs

Set these names in ignored `.env` with operator-chosen local values; the example contains no credentials:

| Purpose | Required names and relationship |
|---|---|
| Local PostgreSQL | `POSTGRES_PASSWORD` (at least 16 URL-safe characters for the Compose URL); the services override `DATABASE_URL` with the internal `postgres:5432` address |
| Local mode/host | `NODE_ENV=development`, `APP_ENV=development`, `OPERATIONS_API_AUTH_MODE=DIRECT`, `BOOTSTRAP_OPERATIONS_HOSTNAME=ops.localhost`, `API_ALLOWED_ORIGINS=https://ops.localhost` |
| Tenant | `BOOTSTRAP_COMPANY_CODE`, `BOOTSTRAP_COMPANY_NAME`, `BOOTSTRAP_ADMIN_USERNAME`, `BOOTSTRAP_ADMIN_PASSWORD` (minimum 16 characters) |
| Operations hierarchy | `OPERATIONS_BOOTSTRAP_COMPANY_CODE` (same company code), `OPERATIONS_BOOTSTRAP_ACTOR_USERNAME` (same admin username), `OPERATIONS_BOOTSTRAP_BRANCH_CODE`, `OPERATIONS_BOOTSTRAP_BRANCH_NAME`, `OPERATIONS_BOOTSTRAP_BRANCH_ADDRESS_JSON`, `OPERATIONS_BOOTSTRAP_WAREHOUSE_CODE`, `OPERATIONS_BOOTSTRAP_WAREHOUSE_NAME`, `OPERATIONS_BOOTSTRAP_WAREHOUSE_ADDRESS_JSON`, `OPERATIONS_BOOTSTRAP_STOCK_LOCATION_CODE`, `OPERATIONS_BOOTSTRAP_STOCK_LOCATION_NAME` |
| Existing API security contract | Valid local `JWT_PRIVATE_KEY_PEM`, `JWT_PUBLIC_KEY_PEM`, `TOKEN_HMAC_KEY_BASE64`, `ENCRYPTION_KEY_BASE64`, `PASSWORD_PEPPER`, `PASSWORD_PEPPER_ID`, and the other required API variables already documented in `.env.example` |

Address inputs are JSON objects. The bootstrap creates only the existing company/System Administrator and one Branch → Warehouse → `WAREHOUSE` stock location; it does not create a Counter, stock, ledger entry, or demo business records. `GOOGLE_APPLICATION_CREDENTIALS` must be absent. The script prints stage names/results only, not supplied values. The Compose file's explicit jobs are profile-scoped `setup` services; release/bootstrap are not hidden inside the API, worker, or dispatcher startup.

### 1.3 Deterministic startup and status gates

`local:preuat:start` performs this order and stops at the first failed gate:

1. Validate local inputs and `docker compose config --quiet`.
2. Start PostgreSQL 17.9 and the Pub/Sub emulator; wait for both health checks.
3. Build the existing images and the four profile-scoped one-shot job images.
4. Run `db-release` → `db-verify` → `bootstrap-tenant` → `bootstrap-operations` as separate, disposable Compose jobs.
5. Recreate the idempotent Pub/Sub topic initializer and require exit code `0`.
6. Start API, worker, dispatcher, operations-web, public-web, and Caddy.
7. Require running containers, PostgreSQL/emulator health, completed topic initialization, API/worker/dispatcher/public `/health/ready`, and a TLS-validated `https://ops.localhost/login` response through Caddy.

`pnpm local:preuat:status` checks those same live dependencies and exits non-zero if any is not ready. It reads the Caddy local root CA inside the gateway container to validate the operations HTTPS probe; it does not weaken TLS or change browser cookie flags. Status is observational only: no migration, bootstrap, maintenance, dispatch, or publish is invoked. `local:preuat:stop` uses `docker compose stop` and never removes the named PostgreSQL/Caddy volumes.

### 1.4 Trust the Caddy local CA on Windows

After a successful first start, a browser may reject Caddy's locally issued certificate until its CA is trusted. Confirm the certificate came from your own running `gateway` container before importing it. From the repository root in PowerShell:

```powershell
New-Item -ItemType Directory -Force .local | Out-Null
docker compose --env-file .env -f infra/docker/compose.yaml cp gateway:/data/caddy/pki/authorities/local/root.crt .local/caddy-root.crt
Get-FileHash .local/caddy-root.crt -Algorithm SHA256
# After reviewing the fingerprint, trust only this local CA for the current Windows user:
Import-Certificate -FilePath .local/caddy-root.crt -CertStoreLocation Cert:\CurrentUser\Root
```

The `.local/` directory is ignored by Git and Docker build context. Browser refresh/CSRF cookies remain `Secure`; no HTTP downgrade is allowed. Remove the CA from the user trust store when the local environment is retired. Never import an unverified certificate supplied by another party.

### 1.5 ZERO-COST-3 verification boundary (2026-10-02)

The focused orchestration/configuration suite passed `7/7`; the selected API/worker/dispatcher/public health and tenant/operations bootstrap regression suite passed `30/30`; formatting and `git diff --check` passed. The Docker CLI is not installed in the execution environment used for this change. Therefore `docker compose config --quiet`, a clean first container startup, persisted-volume restart, actual job execution, TLS reachability, and real emulator/health checks are **PENDING-LOCAL-DOCKER**, not `LOCAL-PASS`. An operator with Docker must execute the Section 1.1 commands and retain the resulting non-secret status evidence before calling the environment ready for business UAT.

## 2. Target topology

```text
Browser
  |-- HTTPS --> Caddy --> operations-web -- DIRECT /api proxy --> API
  |-- HTTPS --> Caddy --> public-web (health + current fail-closed routes)
                                      |
API ---------------------------------+-- PostgreSQL 17
worker ------------------------------+
outbox-dispatcher -------------------+-- official Pub/Sub emulator

One-shot local operator commands:
  db:release / db:verify / bootstrap:tenant / bootstrap:operations
      |-- PostgreSQL 17

Local/CI test runner:
  PostgreSQL-native tests -----------> isolated PostgreSQL 17 test database
```

The local gateway remains `https://ops.localhost` and `https://public.localhost` unless a later local-only implementation contract explicitly changes it. The developer must trust the local Caddy CA for Secure cookie and CSRF browser testing. No public internet ingress or provider hostname is created.

## 3. Process contract

| Process | Local mode | Required verification |
|---|---|---|
| `operations-web` | `INTERNAL_API_BASE` targets local API; `OPERATIONS_API_AUTH_MODE=DIRECT` | Same-origin proxy preserves application authorization, cookies, CSRF, company, idempotency, If-Match, and routed host |
| `public-web` | Separate local runtime | Health routes pass; ordinary public routes preserve their current fail-closed behavior |
| `api` | Local secrets and local PostgreSQL URL only | `/health/live` and migration-aware `/health/ready` pass; no secret leakage |
| `worker` | Local PostgreSQL, configured local health port | Scheduling, expiry work, readiness, non-overlap, and graceful shutdown pass |
| `outbox-dispatcher` | `PUBSUB` sink pointed at emulator | Readiness, publish acknowledgement, retry, `published_at`, and shutdown behavior pass |
| PostgreSQL | Official PostgreSQL 17 container | Migrations, `btree_gist`, constraints, concurrency, native tests, backup, and restore pass |
| Pub/Sub emulator | Official Google emulator, local container/process | Idempotent topic creation, publish acknowledgement, and failure/retry pass within emulator limits; subscriptions/consumers are not added in ZERO-COST-2 |

All local environment values are operator-supplied through an ignored local environment file or process environment. Secret values, database URLs containing credentials, private keys, and backup artifacts must not be committed or printed in evidence.

## 4. PostgreSQL 17 strategy

### 4.1 Canonical local database

Use the existing `postgres:17.9-bookworm` Compose service or a later compatible PostgreSQL 17 patch explicitly verified by the native suite. SQLite, PGlite, or another substitute may support narrow unit tests but cannot produce local pre-UAT database acceptance evidence.

Required sequence for a clean local pre-UAT database:

1. start PostgreSQL and wait for `pg_isready`;
2. point `DATABASE_URL` at the local PostgreSQL 17 target without recording it in logs/evidence;
3. execute `pnpm db:release` and require exit `0`;
4. execute `pnpm db:verify` and require exit `0`;
5. run `pnpm bootstrap:tenant` with explicit local operator inputs;
6. run `pnpm bootstrap:operations` against that company and existing `SYSTEM_ADMIN`;
7. confirm the company, branch, warehouse, and `WAREHOUSE` stock location hierarchy without creating stock balances or ledger entries; and
8. start the database-dependent runtimes only after release/verification succeeds.

Bootstrap must remain idempotent, audited, and free from unauthorized demo business data. Counter creation remains outside the approved operations bootstrap.

### 4.2 PostgreSQL-native tests

Use an isolated local PostgreSQL 17 test database through the existing `DATABASE_URL` contract, then run `pnpm test:postgres`. The suite must not target the operator's pre-UAT data database. Test cleanup may affect only the explicitly named disposable test database.

## 5. Official Pub/Sub emulator strategy

The emulator runs locally and uses a syntactically valid fake project string that does not represent a real GCP project. ZERO-COST-2 added an emulator container and a deterministic one-shot initializer using the official client/API—not cloud provisioning commands.

Current local dispatcher values:

```text
APP_ENV=development
OUTBOX_SINK_MODE=PUBSUB
PUBSUB_EMULATOR_HOST=pubsub-emulator:8085
PUBSUB_PROJECT_ID=tbpsr-local
OUTBOX_PUBSUB_TOPIC=projects/tbpsr-local/topics/tbpsr-local-domain-events
```

Rules:

- no ADC login, service-account key, actual project, billing account, or enabled cloud API is used;
- the existing `PUBSUB` adapter and canonical envelope remain unchanged;
- the Google client is allowed to select the emulator only through its supported `PUBSUB_EMULATOR_HOST` behavior;
- a local initializer creates only the topic after emulator readiness and is idempotent; no subscription or consumer is added in ZERO-COST-2;
- test evidence proves the canonical message data/attributes and stable `outbox_event_id`;
- success marks an event published only after the emulator acknowledges the publish;
- stopping/unrouting the emulator simulates publish failure, leaving `published_at` null and exercising retry/backoff; and
- restarting the emulator plus dispatcher proves recovery and at-least-once tolerance.

The emulator does not validate IAM and does not fully implement configurable message retention or subscription expiration. Therefore local results do not close the approved GCP Pub/Sub IAM, seven-day retention, expiry, dead-letter operational, or monitoring evidence.

## 6. Cloud Run authentication boundary

Local operations-web must use `OPERATIONS_API_AUTH_MODE=DIRECT`. It must not generate or forward `X-Serverless-Authorization`, and it must continue to discard any browser-supplied value for that header.

The production/future-staging `CLOUD_RUN` mode remains unchanged. Focused unit/proxy tests continue to prove that it preserves the application `Authorization` header, injects only a server-generated Google ID token, uses the configured audience, retains the original routed hostname, and fails closed when token acquisition fails. A fake local Cloud Run IAM service or acceptance claim is prohibited.

## 7. Zero-cost local recovery drill

This drill exercises release containment and logical PostgreSQL recovery. It does not prove Cloud SQL automated backups, PITR, provider restore commands, managed encryption, or the locked 15-minute cloud RPO.

### 7.1 Preconditions

- use an isolated local drill database, never the operator's only working database;
- record the source commit, PostgreSQL version, migration manifest, operator, and UTC start time;
- ensure the local destination database name is explicit and different from the source;
- keep backup files in an ignored local evidence directory; and
- never place credentials in command arguments captured by evidence.

### 7.2 Drill sequence

1. Run `pnpm db:verify` against the drill source and require PASS.
2. Create a pre-release custom-format logical backup with PostgreSQL 17 `pg_dump --format=custom`; record its checksum and local path without credentials.
3. Run `pnpm db:release`, followed by `pnpm db:verify`, against the drill source.
4. Declare a simulated release failure after migration. Do not alter committed migration files, checksums, or history to manufacture the failure.
5. Create a new isolated empty local recovery database.
6. Restore the pre-release archive into that target using PostgreSQL 17 `pg_restore`; never overwrite the source database.
7. Point `DATABASE_URL` temporarily at the restored target and run `pnpm db:verify`.
8. Verify `btree_gist`, migration history/checksums, tenant/company isolation, approved bootstrap hierarchy, and selected reconciliation counts.
9. Record elapsed recovery time, backup checksum, commands' exit status, verification output, and cleanup approval.
10. Remove the disposable recovery database and archive only after evidence review.

The local drill target is `LOCAL-PASS` only. Provider-specific restore procedure, Cloud SQL backup/PITR evidence, and the staging RPO/RTO acceptance remain `PENDING-FUTURE-CLOUD`.

## 8. Local end-to-end acceptance targets

The local pre-UAT environment is acceptable only when evidence shows:

- all five runtime processes start and stop cleanly;
- API, worker, dispatcher, operations-web, and public-web health/readiness behavior passes as applicable;
- login, session, CSRF, company context, scope, RBAC, and DENY-wins behavior works through operations-web;
- Product/SKU/UOM master behavior works;
- current stock and inventory ledger behavior works with exact decimal quantities;
- adjustment draft/approval/post behavior works without premature stock effect;
- opname snapshot/count/approval/drift/post behavior works;
- transfer request/reservation/partial dispatch/receipt/discrepancy/completion works with in-transit conservation;
- approval inbox/detail/action/expiry behavior works without raw proposal leakage;
- an outbox event reaches the official local Pub/Sub emulator with canonical attributes and payload;
- emulator failure/recovery exercises retry without marking an event published before acknowledgement;
- duplicate delivery remains safe through canonical event-ID semantics; and
- SIGTERM/SIGINT shutdown waits for in-flight worker/dispatcher work and closes database/emulator clients exactly once.

Existing accepted F0-A, F0-B, F1-A, and F2-A evidence remains authoritative; local pre-UAT evidence supplements rather than rewrites it.

## 9. Local pre-UAT implementation sequence and remaining gates

1. COMPLETE: pinned official Pub/Sub emulator service and health check in local Compose.
2. COMPLETE: idempotent local emulator topic initializer with no cloud credentials or real project dependency.
3. COMPLETE: ignored local `.env` input with explicit `DIRECT`, PostgreSQL 17, and emulator configuration; no secret values are committed.
4. COMPLETE: dispatcher `PUBSUB` mode wired to the emulator only through supported environment variables; the cloud path is unchanged.
5. PARTIAL: focused unit/contract evidence covers emulator configuration and adapter semantics; real-emulator execution awaits Docker availability.
6. COMPLETE: ZERO-COST-3 operator commands/documentation for ordered database release, verification, and both bootstrap jobs, plus status and non-destructive stop. Docker-native startup/restart evidence awaits Docker availability.
7. Add the isolated logical backup/restore drill and evidence template without automating destructive cleanup.
8. Run the focused runtime/health/outbox tests, PostgreSQL-native suite, browser E2E, accessibility checks, and accepted module scenarios.
9. Produce a local pre-UAT evidence manifest with `LOCAL-PASS`, `CI-PASS`, `PENDING-FUTURE-CLOUD`, and `NOT-APPLICABLE-LOCAL` classifications.
10. Obtain Technical Owner sign-off for client pre-UAT use. This does not authorize cloud staging or production.

No step above may create or query a billable GCP runtime resource. A future implementation request must be explicitly scoped to local tooling only.

## 10. GitHub Actions boundary

Do not add duplicate or unnecessarily expensive CI jobs. Existing CI may continue within the repository/account's available GitHub Actions quota. If included quota is unavailable or exhausted, the process must wait or use local verification; it must not purchase minutes or enable paid runners under this policy. CI status is evidence, not an unlimited free-service guarantee.

## 11. References

- [Zero-Cost Local Pre-UAT Policy v1.0](../00-governance/ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md)
- [Staging Database Migration Failure Recovery](STAGING_DATABASE_MIGRATION_FAILURE_RECOVERY.md)
- [Local Compose topology](../infra/docker/compose.yaml)
- [Google Pub/Sub emulator](https://cloud.google.com/pubsub/docs/emulator)
- [PostgreSQL 17 `pg_dump`](https://www.postgresql.org/docs/17/app-pgdump.html)
- [PostgreSQL 17 client applications](https://www.postgresql.org/docs/17/reference-client.html)
