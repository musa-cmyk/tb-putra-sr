# GCP Staging Technical Design v1.0

> **FUTURE CLOUD STAGING — NOT PROVISIONED.** The zero-cost local pre-UAT policy is the active execution boundary. This design remains valid for a future separately authorized cloud staging implementation and creates no current infrastructure or spend.

## TB Putra SR Unified Retail & Distribution System

**Status:** STG-6B DESIGN COMPLETE — NO PROVISIONING AUTHORITY  
**Date:** 2026-09-28  
**Region:** `asia-southeast2` (Jakarta)  
**Technical owner:** Musa Abdullah Muhammad  
**Authority:** [ADR-0002 — Staging Infrastructure](ADR-0002_STAGING_INFRASTRUCTURE.md)  
**Scope:** Provider-specific staging resource, connectivity, identity, configuration, and future provisioning design only

This document creates no Google Cloud project, billing relationship, Terraform resource, domain, secret, image, database, queue, runtime, or deployment workflow. STG-6C requires a separate explicit owner authorization after every remaining owner-supplied `CONFIG/TBD` value and implementation prerequisite is closed. The active zero-cost policy prohibits STG-6C even if those inputs are later supplied, until the Technical Owner gives a new explicit authorization.

Production/official hosting remains explicitly deferred until client review/UAT is complete and the client approves production hosting.

## 1. Design principles

- One isolated staging Google Cloud project/environment; no resource is shared with future production.
- Cloud Run and Cloud SQL are regional in `asia-southeast2` unless a service is intrinsically global.
- Public exposure is limited to the two web frontends. API, workers, jobs, database, and messaging use authenticated/private boundaries.
- Runtime identities are separate and least privilege. Human ownership never grants Owner/Editor to an application identity.
- Secrets come from Secret Manager; no service-account keys or secret values are stored in the repository, images, CI variables in plaintext, Terraform outputs, or logs.
- Database release precedes runtime rollout. Migrations and bootstrap never run automatically during service startup.
- Outbox delivery remains at-least-once with canonical event-ID deduplication. Pub/Sub exactly-once delivery is not a substitute for application idempotency.
- Provider-generated URLs are temporary staging endpoints. Custom domains, DNS, and external HTTPS load balancing are deferred.

## 2. Resource topology

```text
Internet
  |-- Cloud Run URL -> operations-web [public endpoint; application login required]
  |                       |
  |                       +-- Cloud Run IAM + internal ingress -> api
  |                              |                                |
  |-- Cloud Run URL -> public-web [fail-closed 404]                |
  |                                                               |
  |                 worker ----------------------+                 |
  |                 outbox-dispatcher -----------+-- private DB --> Cloud SQL PostgreSQL 17.x
  |                        |                                      [private IP]
  |                        +-- publish --> Pub/Sub domain-events
  |                                             |-- future authorized subscriber
  |                                             +-- dead-letter topic/subscription
  |
  +-- CI identity -> Artifact Registry -> immutable image digests

Cloud Run Jobs (one-shot, private):
  db-release -> bootstrap-tenant -> bootstrap-operations

All services/jobs -> Cloud Logging / Cloud Monitoring
All secret consumers -> Secret Manager through per-runtime service identity
```

The operations-to-API hop requires both Cloud Run invoker authentication and the existing application bearer/session contract. The caller must use `X-Serverless-Authorization` for the Google-signed Cloud Run ID token so the ordinary `Authorization` header remains available to the TB Putra SR API.

## 3. Exposure and connectivity matrix

| Component | Exposure | Caller/authentication | Connectivity |
|---|---|---|---|
| `operations-web` | Internet-facing staging `run.app` URL | Unauthenticated platform ingress; application login/session remains authoritative | Direct VPC egress routes its private API call; no database access |
| `public-web` | Internet-facing staging `run.app` URL | Anonymous | No API/database dependency in current fail-closed slice |
| `api` | Private/internal Cloud Run service | `operations-web` identity must have `run.routes.invoke`; TB Putra SR bearer/session authorization remains separate | Private Cloud SQL connection; no public database path |
| `worker` | Background-only, internal ingress | No human/browser invoker; Cloud Run platform probes only | Private Cloud SQL connection |
| `outbox-dispatcher` | Background-only, internal ingress | No human/browser invoker; Cloud Run platform probes only | Private Cloud SQL plus Pub/Sub publish API |
| `db-release` | One-shot Cloud Run Job | Deployment/release operator invokes job under approved release authority | Private Cloud SQL with migration database role |
| `bootstrap-tenant` | One-shot Cloud Run Job | Deployment approver explicitly invokes after successful release | Private Cloud SQL with bootstrap database role |
| `bootstrap-operations` | One-shot Cloud Run Job | Deployment approver invokes after tenant bootstrap | Private Cloud SQL with bootstrap database role |
| Cloud SQL | Private only | PostgreSQL credentials plus Cloud SQL connection authorization | VPC/private services access; no public IP |
| Pub/Sub | Google API boundary | Dispatcher publisher identity; future subscriber identity | No anonymous access |
| Secret Manager | Google API boundary | Per-secret IAM binding to explicit service/job identities | No runtime-wide project accessor role |
| Artifact Registry | Google API boundary | CI writer; runtime/deployer reader | Immutable digest flow |

### 3.1 Private API integration boundary

STG-7B implements the operations-side service authentication boundary. In `CLOUD_RUN` mode, the server-side proxy uses Application Default Credentials from the attached `operations-web` service identity to obtain a Google-signed ID token for the configured API audience. It removes every browser-supplied `X-Serverless-Authorization` value and sets the trusted token on the server-to-API request without changing the TB Putra SR application `Authorization` bearer token, cookies, CSRF header, company context, idempotency key, version header, or sanitized `x-tbpsr-routed-host`.

`DIRECT` mode performs no Google token acquisition and remains the explicit local-development contract. `CLOUD_RUN` mode has no unauthenticated fallback: configuration or token acquisition failure returns a sanitized dependency-unavailable response and does not proxy the request.

Provisioning must still:

1. grant the `operations-web` service identity Cloud Run Invoker on the API and no broader runtime role;
2. bind the exact API service URL or approved custom audience to `OPERATIONS_API_ID_TOKEN_AUDIENCE`;
3. bind trusted routed-host acceptance to the authenticated `operations-web` service path or another documented private edge, never a broad Google proxy CIDR; and
4. retain fail-closed `PUBLIC_SITE_NOT_FOUND` behavior for untrusted/missing routed hosts.

The API uses `internal` ingress plus Cloud Run IAM. To make the generated API URL count as internal, `operations-web` routes all egress through the staging VPC with Private Google Access according to the Cloud Run private-networking contract. Database-consuming runtimes may route only private ranges through Direct VPC egress. The API must not be made public merely to avoid this integration. `TRUSTED_PROXY_CIDRS` must not be widened to undocumented or internet-shared Google frontend ranges.

## 4. Cloud Run service and job mapping

### 4.1 Services

| Runtime | Cloud Run type | Container port | Startup command | Probe contract | Scaling/billing |
|---|---|---:|---|---|---|
| `operations-web` | Service | `3000` | `pnpm --filter @tbpsr/operations-web start` | TCP startup/liveness on `3000`; dependency readiness observed through proxied `/health/ready`, not used as process liveness | Request-based; bounded max instances |
| `public-web` | Service | `3001` | `pnpm --filter @tbpsr/public-web start` | HTTP startup/readiness `/health/ready`; liveness `/health/live` | Request-based; scale-to-zero allowed |
| `api` | Service | `4000` | `pnpm --filter @tbpsr/api start` | Startup/readiness `/health/ready`; liveness `/health/live` | Request-based; bounded max instances and DB pool |
| `worker` | Service | `4001` | `pnpm --filter @tbpsr/worker start` | Startup/readiness `/health/ready`; liveness `/health/live` | Instance-based CPU; min `1`, initial max `1` |
| `outbox-dispatcher` | Service | `4002` | `pnpm --filter @tbpsr/outbox-dispatcher start` | Startup/readiness `/health/ready`; liveness `/health/live` | Instance-based CPU; min `1`, initial max `1` |

Cloud Run must be configured to send traffic to each existing application port. The injected `PORT` value must equal that configured port; it does not replace `API_PORT`, `WORKER_HEALTH_PORT`, or `OUTBOX_HEALTH_PORT` until an explicitly authorized application change supports that behavior.

`worker` and `outbox-dispatcher` keep their hardened SIGTERM/SIGINT lifecycle. Health polling must not execute maintenance, dispatch, migration, or bootstrap work.

### 4.2 Jobs

| Job | Image build target | Command | Success contract | Retry contract |
|---|---|---|---|---|
| `db-release` | `@tbpsr/database` | `pnpm db:release` | Exit `0` only after precheck, forward migration, and canonical verification | No blind automatic retry; operator may rerun after evidence review because advisory locking and release semantics are idempotent |
| `bootstrap-tenant` | `@tbpsr/bootstrap-tenant` | `pnpm bootstrap:tenant` | Exit `0` after atomic company, `SYSTEM_ADMIN`, and operations-host bootstrap plus audit/outbox evidence | Manual invocation; exact replay is idempotent and conflict fails closed |
| `bootstrap-operations` | `@tbpsr/bootstrap-operations` | `pnpm bootstrap:operations` | Exit `0` after atomic Branch, Warehouse, and `WAREHOUSE` stock-location bootstrap plus audit/outbox evidence | Manual invocation after tenant bootstrap; exact replay is idempotent |

All jobs have task count `1`. They expose no HTTP port, receive no public ingress, and are never attached to ordinary service startup.

## 5. Environment and secret contract

### 5.1 API environment contract

**Required API non-secret/config environment names**

```text
NODE_ENV
APP_ENV
API_PORT
API_ALLOWED_ORIGINS
TRUSTED_PROXY_CIDRS
TRUSTED_HOST_HEADER
JWT_ISSUER
JWT_AUDIENCE
JWT_PUBLIC_KEY_PEM
TOKEN_HMAC_KEY_ID
ENCRYPTION_KEY_ID
PASSWORD_PEPPER_ID
PUBLIC_HOST_POSITIVE_TTL_SECONDS
PUBLIC_HOST_NEGATIVE_TTL_SECONDS
AUTH_ACCESS_TTL_SECONDS
AUTH_SESSION_IDLE_SECONDS
AUTH_SESSION_ABSOLUTE_SECONDS
AUTH_CHALLENGE_TTL_SECONDS
AUTH_RETRY_RECOVERY_SECONDS
AUTH_MAX_ACTIVE_SESSIONS
AUTH_CLOCK_SKEW_SECONDS
AUTH_MFA_MAX_ATTEMPTS
AUTH_RECENT_AUTH_SECONDS
AUTH_LOGIN_USER_FAILURE_LIMIT
AUTH_LOGIN_SOURCE_ATTEMPT_LIMIT
AUTH_LOGIN_WINDOW_SECONDS
AUTH_REFRESH_RATE_LIMIT
AUTH_REFRESH_RATE_WINDOW_SECONDS
AUTH_MFA_RATE_LIMIT
AUTH_MFA_RATE_WINDOW_SECONDS
AUTH_SENSITIVE_RATE_LIMIT
AUTH_SENSITIVE_RATE_WINDOW_SECONDS
DB_POOL_MAX
```

**Required secret environment names and logical Secret Manager names**

| Environment name | Logical secret | Consumers |
|---|---|---|
| `DATABASE_URL` | `staging-database-runtime-url`, `staging-database-release-url`, or `staging-database-bootstrap-url` | API/worker/dispatcher, release job, or bootstrap jobs respectively |
| `JWT_PRIVATE_KEY_PEM` | `staging-jwt-private-key-pem` | API only |
| `TOKEN_HMAC_KEY_BASE64` | `staging-token-hmac-key-base64` | API only |
| `ENCRYPTION_KEY_BASE64` | `staging-encryption-key-base64` | API only |
| `PASSWORD_PEPPER` | `staging-password-pepper` | API and tenant bootstrap only |
| `BOOTSTRAP_ADMIN_PASSWORD` | `staging-bootstrap-admin-password` | Tenant bootstrap only; remove/disable access after ceremony according to retention policy |

Secret versions injected as environment values must be pinned to an explicit version for a revision/job execution. Rotation creates a new secret version and a new Cloud Run revision; `latest` is not used silently.

### 5.2 Runtime-specific least-privilege inputs

| Runtime | Additional environment names | Secret access |
|---|---|---|
| `operations-web` | `INTERNAL_API_BASE`; `OPERATIONS_API_AUTH_MODE=DIRECT\|CLOUD_RUN`; `OPERATIONS_API_ID_TOKEN_AUDIENCE` required only for `CLOUD_RUN` | None; service-to-service ID tokens use ADC and the attached runtime identity, not a key |
| `public-web` | None beyond platform `NODE_ENV` | None |
| `api` | Section 5.1 inputs; `APP_ENV=staging`; exact `API_ALLOWED_ORIGINS` equals operations `run.app` origin | Runtime database URL and API auth/security secrets |
| `worker` | `NODE_ENV`, `APP_ENV`, `DATABASE_URL`, `WORKER_HEALTH_PORT`, `MAINTENANCE_INTERVAL_MS`, `DB_POOL_MAX` | Runtime database URL only |
| `outbox-dispatcher` | `NODE_ENV`, `APP_ENV`, `DATABASE_URL`, `OUTBOX_HEALTH_PORT`, `OUTBOX_POLL_INTERVAL_MS`, `DB_POOL_MAX`; `OUTBOX_SINK_MODE=LOG\|PUBSUB`; fully qualified `OUTBOX_PUBSUB_TOPIC` required for `PUBSUB` | Runtime database URL only; Pub/Sub uses workload identity, not a key |
| `db-release` | `DATABASE_URL` only | Release database URL |
| `bootstrap-tenant` | `NODE_ENV`, `APP_ENV`, `DATABASE_URL`, `PASSWORD_PEPPER_ID`, `PASSWORD_PEPPER`, `BOOTSTRAP_COMPANY_CODE`, `BOOTSTRAP_COMPANY_NAME`, `BOOTSTRAP_ADMIN_USERNAME`, optional `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`, `BOOTSTRAP_OPERATIONS_HOSTNAME`, `DB_POOL_MAX` | Bootstrap database URL, password pepper, bootstrap password |
| `bootstrap-operations` | `NODE_ENV`, `APP_ENV`, `DATABASE_URL`, `OPERATIONS_BOOTSTRAP_COMPANY_CODE`, `OPERATIONS_BOOTSTRAP_BRANCH_CODE`, `OPERATIONS_BOOTSTRAP_BRANCH_NAME`, `OPERATIONS_BOOTSTRAP_BRANCH_ADDRESS_JSON`, `OPERATIONS_BOOTSTRAP_WAREHOUSE_CODE`, `OPERATIONS_BOOTSTRAP_WAREHOUSE_NAME`, `OPERATIONS_BOOTSTRAP_WAREHOUSE_ADDRESS_JSON`, `OPERATIONS_BOOTSTRAP_STOCK_LOCATION_CODE`, `OPERATIONS_BOOTSTRAP_STOCK_LOCATION_NAME`, `OPERATIONS_BOOTSTRAP_ACTOR_USERNAME`, `DB_POOL_MAX` | Bootstrap database URL only |

STG-7C implements the typed sink boundary. `LOG` remains development/test-only and is rejected when `APP_ENV=production`; staging configures `PUBSUB`. `PUBSUB` has no logging fallback and fails configuration validation unless `OUTBOX_PUBSUB_TOPIC` is a fully qualified `projects/{project-id}/topics/{topic-id}` resource. The exact staging resource remains CONFIG until provisioning.

### 5.3 Per-process configuration contracts

STG-7A closes the configuration-loader prerequisite with explicit validated contracts:

- `loadApiConfig()` owns the complete API database/pool, HTTP, trusted-host/proxy, JWT, HMAC, encryption, password-pepper, hostname-cache, and authentication configuration;
- `loadWorkerConfig()` owns only the database/pool, worker health port, and maintenance interval;
- `loadOutboxDispatcherConfig()` owns only the database/pool, dispatcher health port, and polling interval;
- `loadTenantBootstrapConfig()` owns only the database/pool, environment boundary, and password-pepper inputs required by tenant bootstrap; and
- `loadOperationsBootstrapConfig()` owns only the database/pool and environment boundary required by operations bootstrap.

`db-release` retains its existing narrow `DATABASE_URL`-only contract. STG-7B adds `loadOperationsWebConfig()` for the operations API target, explicit direct/Cloud Run mode, and Cloud Run audience; the current fail-closed `public-web` requires no application secret or database/API configuration. Bootstrap command-specific inputs remain validated by their own entry points and are not added to unrelated runtime contracts.

Environment-variable names and security defaults are unchanged. API-only JWT signing/verification, HMAC, encryption, and password-pepper secrets are no longer prerequisites for worker, dispatcher, or operations bootstrap startup. Tenant bootstrap receives the password pepper because it hashes the initial administrator password; it receives no JWT, HMAC, or envelope-encryption key.

## 6. Cloud SQL PostgreSQL design

- Engine: Cloud SQL for PostgreSQL major `17`; use the current provider-supported `17.x` minor and verify it against the committed native suite before rollout.
- Region: `asia-southeast2`.
- Addressing: private IP only; no authorized public network and no public database endpoint.
- Network: staging VPC, private services access, and Direct VPC egress for database-consuming Cloud Run services/jobs.
- Connection: attach the Cloud SQL connection to each database consumer and use the managed Cloud SQL connection path over private IP. Runtime identities receive `roles/cloudsql.client`; PostgreSQL credentials remain in the relevant `DATABASE_URL` secret.
- Transport: require encrypted Cloud SQL connections. The final connector/socket/TLS parameters must be verified in the deployment validation without relaxing private IP or certificate validation.
- Extension: committed migration installs `btree_gist`; `db:release` and `db:verify` must prove it before applications become ready.
- Database roles: separate runtime, migration-release, and bootstrap credentials. Runtime has no schema-migration privilege; release has only the DDL/extension capability required by committed migrations; bootstrap has only the approved bootstrap DML surface.
- Pools: `DB_POOL_MAX` is configured per API/worker/dispatcher so their combined maximum remains below the selected Cloud SQL connection budget. Values depend on `STG-CFG-005`.
- Release: invoke the one-task `db-release` job from the approved image digest. Application revision rollout remains blocked unless the job exits `0` and canonical verification succeeds.
- Backup: automated backup and PITR are mandatory at instance creation. A pre-release on-demand backup reference is mandatory before each database release.
- Recovery: no down migration or automatic destructive rollback. Only the active forward-fix or future provider-approved restore procedure is allowed.

The following block Cloud SQL provisioning: edition/machine/storage/availability class, backup retention, PITR log window, staging RPO, and staging RTO.

## 7. Pub/Sub outbox design

### 7.1 Logical resources

- one staging domain-event topic: `<staging-prefix>-domain-events`;
- one pull subscription boundary for a future authorized event consumer: `<staging-prefix>-domain-events-consumer`;
- one dead-letter topic: `<staging-prefix>-domain-events-dead-letter`; and
- one dead-letter inspection subscription: `<staging-prefix>-domain-events-dead-letter-inspection`.

These are logical names, not provisioned resource IDs.

### 7.2 Publisher and message contract

- `outbox-dispatcher` is the only application publisher.
- STG-7C publishes one message per sink invocation using the Google-supported Pub/Sub client and Application Default Credentials from the attached dispatcher identity; the application exposes no service-account key-file configuration and requires no downloaded key.
- Message data is UTF-8 JSON with exactly `outbox_event_id`, `company_id`, `event_type`, and the unchanged canonical `payload_json`. The same three routing identifiers are Pub/Sub string attributes; attempt counters and transport timestamps are not part of the canonical message.
- The immutable outbox UUID is the durable deduplication/idempotency identity and remains identical across dispatcher retries.
- Pub/Sub acknowledgement of publish is required before `published_at` may be written.
- A publish failure leaves `published_at` null and follows the existing dispatcher retry/backoff contract.
- Publishing and marking the PostgreSQL row cannot be globally atomic. A crash or ambiguous response can occur after Pub/Sub accepts the message but before `published_at` commits, so duplicate publication/delivery remains possible. This is an at-least-once contract, not exactly-once; every future consumer must deduplicate by canonical outbox event ID.
- Dispatcher health checks remain observation-only and never publish a probe message or inspect topic contents.

### 7.3 Consumer, acknowledgement, retry, and dead letter

- No current application is silently designated as the Pub/Sub consumer. The existing maintenance worker does not become an event consumer without a separate implementation contract.
- A future pull consumer uses its own service identity and subscription-level `roles/pubsub.subscriber`.
- The consumer acknowledges only after its local transaction/effect and event-ID deduplication record commit.
- Processing failure or an expired acknowledgement deadline causes at-least-once redelivery with bounded exponential retry.
- Repeatedly undeliverable messages move to the dead-letter topic for explicit inspection/replay; dead-letter forwarding identities receive only the documented topic/subscription permissions.
- Pub/Sub exactly-once mode is optional and is not required for correctness. Canonical application deduplication remains mandatory.

Subscription retention, acknowledgement deadline, retry minimum/maximum backoff, and dead-letter maximum delivery attempts remain CONFIG/TBD until the consumer processing contract is approved. The current logging sink is development-only and cannot satisfy this design.

## 8. IAM and service identities

| Logical identity | Minimum resource-level access |
|---|---|
| `sa-staging-operations-web` | Cloud Run Invoker on private API; log writer; no database/secret/Pub/Sub access |
| `sa-staging-public-web` | Log writer only; no API/database/secret/Pub/Sub access |
| `sa-staging-api` | Cloud SQL Client; accessor only to runtime DB and auth/security secrets; log writer/metric writer |
| `sa-staging-worker` | Cloud SQL Client; accessor only to runtime DB secret; log writer/metric writer |
| `sa-staging-outbox-dispatcher` | Cloud SQL Client; Pub/Sub Publisher on domain-event topic; accessor only to runtime DB secret; log writer/metric writer |
| `sa-staging-db-release` | Cloud SQL Client; accessor only to release DB secret; job execution identity |
| `sa-staging-bootstrap-tenant` | Cloud SQL Client; accessor only to bootstrap DB, password-pepper, and bootstrap-password secrets; job execution identity |
| `sa-staging-bootstrap-operations` | Cloud SQL Client; accessor only to bootstrap DB secret; job execution identity |
| `sa-staging-event-consumer` | Pub/Sub Subscriber only on future consumer subscription; no role until consumer is authorized |
| `sa-staging-ci-build` | Artifact Registry Writer on staging repository through workload identity federation; no runtime secret/database access |
| `sa-staging-deployer` | Narrow service/job deployment permissions, Artifact Registry Reader, and Service Account User only for approved runtime identities |
| `sa-staging-monitoring` | Only permissions required for configured private/synthetic checks; no business-data access |

Runtime identities receive neither `roles/owner` nor `roles/editor`. CI uses OIDC/workload identity federation; persistent service-account keys are prohibited. Secret access is granted per secret, Pub/Sub access per topic/subscription, and Cloud Run invocation per service.

The project owner is the governance-level Technical Owner, Secret Owner, Deployment Approver, and initial Monitoring Recipient. The exact human/cloud principal must be supplied before provisioning and remains distinct from every runtime identity.

## 9. Artifact Registry and image promotion

- Create one regional staging Docker/OCI repository in `asia-southeast2` during a future authorized provisioning slice.
- CI runs the complete approved quality gates before image publication.
- Build eight logical images from one approved commit: five service images plus `db-release`, `bootstrap-tenant`, and `bootstrap-operations` job images.
- Tag with the immutable source commit and record the resulting digest. Deployment references the digest, not a mutable tag.
- `sa-staging-ci-build` writes images using workload identity federation. Runtime/deployer identities receive read-only access as needed.
- Database release uses the job-image digest from the same release commit as the application images.
- Promotion to future production is not automatic and cannot reuse staging registry permissions or runtime identities.

No deployment workflow is created by this design.

## 10. Logging and monitoring

- All container stdout/stderr goes to Cloud Logging as structured JSON; existing redaction remains mandatory.
- Immutable application audit remains in PostgreSQL and is not replaced by Cloud Logging.
- Minimum future monitoring covers public frontend availability, private API/worker/dispatcher readiness, Cloud Run 5xx/restart/startup failures, Cloud SQL connections/CPU/storage/backup failure, Pub/Sub undelivered age/dead-letter count, and outbox backlog age.
- Public uptime checks may target the two generated frontend URLs. Private/synthetic checks use a dedicated monitoring identity and never make the API public.
- The initial notification recipient is the project owner. Exact thresholds and notification endpoint are CONFIG/TBD and must contain no secrets.

## 11. Staging URL strategy without a domain

- Use the stable provider-generated HTTPS `run.app` URL for `operations-web` and `public-web`.
- Only those two URLs are advertised to staging reviewers.
- Register the exact generated operations hostname in the isolated staging hostname registry during `bootstrap:tenant`; no wildcard/default tenant is permitted.
- Set `API_ALLOWED_ORIGINS` to the exact operations origin and `BOOTSTRAP_OPERATIONS_HOSTNAME` to the hostname only, without scheme/path/port.
- The API generated URL is private, used as `INTERNAL_API_BASE` and normally as `OPERATIONS_API_ID_TOKEN_AUDIENCE`, and is never presented as a browser entry point. A separately configured Cloud Run custom audience may replace the URL audience after explicit platform configuration; custom domains are not used as token audiences.
- Worker and dispatcher generated URLs are not advertised and have no public invoker binding.
- The public web generated URL continues to return the approved health responses and fail-closed 404 for ordinary routes; no tenant/product/publication data is exposed.
- Custom domains, Cloud DNS, managed custom certificates, external load balancing, and official/production hostnames remain deferred.

## 12. Future production separation

Future production requires a separate approval and separate project/environment, database, VPC, Artifact Registry boundary or repository permissions, secrets and cryptographic keys, Pub/Sub topics/subscriptions, runtime/job identities, state, logs, monitoring channels, backups, and hostname registry.

Staging data, bootstrap credentials, JWT keys, peppers, HMAC/encryption keys, database users, Pub/Sub events, and service identities may not be promoted or reused in production. Production/official hosting starts only after client review/UAT and explicit client approval. This document does not design production sizing, HA, DR, hostnames, or go-live.

## 13. Future provisioning sequence

No step below is authorized for execution by STG-6B.

1. Close blocking CONFIG: Cloud SQL sizing/edition/storage/availability, backup retention, PITR window, staging RPO/RTO, pool limits, monitoring thresholds, and exact accountable cloud principals.
2. Approve the provider-specific restore procedure and backup/restore drill acceptance.
3. Authorize STG-6C and identify the target staging project/billing boundary without creating production resources.
4. Enable only required APIs and establish the isolated staging VPC, private services access, Direct VPC egress subnets/ranges, and resource labels.
5. Create service identities and resource-level IAM bindings without Owner/Editor runtime grants.
6. Create Artifact Registry and workload-identity federation for CI; build, test, push, and record immutable image digests.
7. Create Secret Manager metadata/IAM, then add approved secret versions through the authorized secret ceremony.
8. Create Cloud SQL PostgreSQL 17.x with private IP, required encrypted connection mode, automated backups, and PITR; create separated database roles/secrets.
9. Configure Pub/Sub topic, future consumer subscription, dead-letter topic/subscription, retry/retention values, and narrow IAM. Do not claim delivery until the publisher adapter passes evidence.
10. Re-verify the completed STG-7B operations-to-API token/header contract against Cloud Run IAM and the exact configured audience; complete the remaining trusted-host deployment binding; re-verify the completed STG-7C Pub/Sub adapter against the provisioned topic and publisher IAM.
11. Re-verify the completed STG-7A per-process configuration evidence against the exact service/job environment bindings; do not inject secrets outside each loader contract.
12. Define the three Cloud Run Jobs from approved image digests; do not execute bootstrap jobs yet.
13. Run the approved pre-release backup procedure, execute `db-release`, and require canonical verification PASS.
14. Deploy private API, worker, and dispatcher services; verify private invocation, DB/schema readiness, lifecycle, and no public access.
15. Deploy `operations-web` and `public-web` using generated URLs; bind exact origin/issuer/audience values and verify the fail-closed public boundary.
16. Invoke tenant bootstrap with the generated operations hostname, then operations bootstrap; preserve sanitized evidence.
17. Verify Pub/Sub publish/retry/dedup/dead-letter evidence, all service/job identities, secrets, health, logs, alerts, and no cross-environment resource access.
18. Execute and record backup restore/PITR evidence against the approved staging RPO/RTO before declaring staging release-ready.
19. Obtain Deployment Approver sign-off. Client review/UAT may then begin; production remains unauthorized.

## 14. Remaining owner inputs and implementation prerequisites

### Owner-supplied CONFIG/TBD before provisioning

- exact staging project ID/display name, billing attachment, and organization/folder placement when applicable;
- concrete human and cloud IAM principals, including the CI workload identity principal;
- exact Cloud Monitoring notification channel; and
- provider-specific restore commands/procedure and the authorized recovery operator/approver.

Cloud SQL sizing, backup/PITR retention, staging RPO/RTO, per-runtime Cloud Run sizing and pool budgets, Pub/Sub retention/retry/dead-letter parameters, and the minimum monitoring thresholds are already approved and locked as **future cloud-staging defaults** by `STAGING_CONFIGURATION_DECISION_PACK_v1.0.md`. They are dormant while the zero-cost local pre-UAT policy is active and are not production decisions.

### Required implementation/evidence before rollout

- deployment evidence for the completed STG-7B operations-to-API authentication contract, exact Cloud Run audience/IAM binding, and remaining trusted-host binding;
- deployment evidence that the completed STG-7A per-process loader contracts are matched by Cloud Run environment/Secret Manager bindings;
- deployment evidence for the completed STG-7C Pub/Sub adapter, exact topic configuration, publisher IAM, acknowledged publish, retry, and duplicate-ID handling;
- current Cloud SQL 17.x compatibility plus `btree_gist` verification;
- encrypted private database connection validation;
- complete CI image provenance/digest evidence; and
- backup, restore, PITR, health, alert, and tenant-isolation evidence.

## 15. References

- [ADR-0001 — Technology Stack & Runtime Architecture](ADR-0001_TECHNOLOGY_STACK_RUNTIME_ARCHITECTURE.md)
- [ADR-0002 — Staging Infrastructure](ADR-0002_STAGING_INFRASTRUCTURE.md)
- [Zero-Cost Local Pre-UAT Policy](ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md)
- [STG-7D — Staging Configuration Decision Pack](STAGING_CONFIGURATION_DECISION_PACK_v1.0.md)
- [Staging Database Migration Failure Recovery](../09-runbooks/STAGING_DATABASE_MIGRATION_FAILURE_RECOVERY.md)
- [Cloud Run service-to-service authentication](https://cloud.google.com/run/docs/authenticating/service-to-service)
- [Cloud Run ingress](https://cloud.google.com/run/docs/securing/ingress)
- [Cloud Run health checks](https://cloud.google.com/run/docs/configuring/healthchecks)
- [Cloud Run to Cloud SQL for PostgreSQL](https://cloud.google.com/sql/docs/postgres/connect-run)
- [Cloud SQL PostgreSQL extensions](https://cloud.google.com/sql/docs/postgres/extensions)
- [Cloud SQL SSL/TLS](https://cloud.google.com/sql/docs/postgres/configure-ssl-instance)
- [Cloud SQL PITR](https://cloud.google.com/sql/docs/postgres/backup-recovery/configure-pitr)
- [Cloud Run Secret Manager integration](https://cloud.google.com/run/docs/configuring/services/secrets)
- [Pub/Sub subscriber guidance](https://cloud.google.com/pubsub/docs/subscribe-best-practices)
- [Pub/Sub publishing guidance](https://cloud.google.com/pubsub/docs/publisher)
- [Pub/Sub dead-letter topics](https://cloud.google.com/pubsub/docs/dead-letter-topics)
- [Artifact Registry Docker authorization](https://cloud.google.com/artifact-registry/docs/docker/pushing-and-pulling)
