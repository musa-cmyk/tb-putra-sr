# ADR-0002 — Staging Infrastructure

> **FUTURE CLOUD STAGING — NOT PROVISIONED.** Until a new explicit Technical Owner authorization, the active pre-UAT target is the zero-cost local environment defined by `ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md`. This accepted GCP decision remains future design only and grants no STG-6C authority.

## TB Putra SR Unified Retail & Distribution System

**Status:** ACCEPTED  
**Date:** 2026-09-28  
**Decision owner:** TB Putra SR Product Owner  
**Technical owner:** Musa Abdullah Muhammad  
**Scope:** STG-6A staging infrastructure decision record only  
**Approval record:** GCP, Jakarta, Cloud Run, Cloud SQL PostgreSQL, Pub/Sub, and isolated staging were approved by explicit owner direction on 2026-09-28.  
**Implementation authority:** STG-6B technical design only. This record does not authorize provisioning, provider-specific Terraform resources, deployment pipelines, backup/restore execution, a durable outbox adapter, or production deployment.

## 1. Context

ADR-0001 accepts provider-neutral OCI containers, five deployable application roles, PostgreSQL 17, infrastructure as code, isolated staging/production environments, and managed infrastructure without Kubernetes. It identifies Google Cloud in Jakarta as the preferred candidate but deliberately leaves the provider as `CONFIG`.

The repository now supplies:

- Node.js `24.20.0`, pnpm `11.19.0`, and an OCI Docker build for `operations-web`, `public-web`, `api`, `worker`, and `outbox-dispatcher`;
- process/readiness checks for API, worker, dispatcher, and the fail-closed public web boundary;
- PostgreSQL connectivity plus committed-migration verification for database-dependent readiness;
- the advisory-locked one-shot `pnpm db:release` gate;
- separate idempotent `bootstrap:tenant` and `bootstrap:operations` commands;
- a provider-neutral failed-release recovery runbook; and
- an intentionally empty `infra/terraform/` provider boundary.

The existing Docker Compose/Caddy topology remains development-only. No cloud project, resource, hostname, credential, backup, queue, or provider-specific restore procedure currently exists.

## 2. Decision

Select **Google Cloud Platform (GCP)** for staging, with **Jakarta (`asia-southeast2`)** as the primary region.

Use Cloud Run, Cloud SQL for PostgreSQL 17.x, Pub/Sub, and a staging environment isolated from future production. Custom domains and official/production hosting are explicitly deferred. Provider-specific resources remain unauthorized until a later owner instruction and all blocking configuration values are resolved.

### Why GCP remains aligned

- Cloud Run accepts the repository's OCI/Linux containers and supports HTTP services, one-shot jobs, health probes, configurable ports, and background CPU allocation.
- Cloud SQL supports PostgreSQL 17 and the required `btree_gist` extension.
- Serverless network endpoint groups allow an external HTTPS Application Load Balancer to route trusted hostnames to Cloud Run while direct service ingress is restricted.
- Secret Manager, Artifact Registry, Cloud Logging, Cloud Monitoring, managed backups, and PITR cover the current operational boundaries without a Kubernetes control plane.
- Cloud Run Jobs match `db:release` and explicit bootstrap commands because these processes run once and exit.
- The repository remains portable through OCI images, PostgreSQL, provider-neutral application ports, and Terraform; GCP selection does not change DB/API/business contracts.

**Estimated staging operational complexity:** **MEDIUM**. The managed services avoid cluster administration, but five runtimes, private database connectivity, trusted ingress, singleton background processes, migration jobs, secret IAM, durable outbox delivery, and recovery evidence still require deliberate operation.

## 3. Proposed managed-service mapping

| Logical component | Smallest proposed GCP service/configuration | Required boundary | Complexity |
|---|---|---|---|
| HTTPS ingress/gateway | Initial Cloud Run-managed HTTPS `run.app` endpoints for the two web frontends; regional external Application Load Balancer/serverless NEGs deferred until a custom domain exists | API remains private; public web remains fail-closed; generated operations hostname is registered exactly in isolated staging | LOW initially; MEDIUM with custom domain |
| DNS | Deferred; Cloud DNS may be selected only after a domain and DNS owner are approved | No placeholder zone, record, or certificate may be provisioned | LOW |
| `operations-web` | Cloud Run service, request-based web runtime | Port `3000`; private `INTERNAL_API_BASE`; same-origin API proxy remains the trusted routed-host boundary | LOW |
| `public-web` | Cloud Run service, request-based web runtime | Port `3001`; health routes remain available; all ordinary public routes remain fail-closed until public catalog implementation is authorized | LOW |
| `api` | Cloud Run service with bounded autoscaling and database pool | Port `4000`; `/health/live` and migration-aware `/health/ready`; private Cloud SQL access; no direct untrusted routed-host injection | MEDIUM |
| `worker` | Cloud Run service with instance-based billing, minimum `1`, initial maximum `1` | Health port `4001`; always-allocated CPU; private ingress; existing SIGTERM lifecycle retained | MEDIUM |
| `outbox-dispatcher` | Cloud Run service with instance-based billing, minimum `1`, initial maximum `1` | Health port `4002`; always-allocated CPU; private ingress; readiness proves process/DB/schema only, not durable delivery | MEDIUM |
| Managed PostgreSQL | Cloud SQL for PostgreSQL **17.x**, Enterprise edition, private IP | `btree_gist` installed by committed migration; the approved future staging size, availability, storage, and maintenance defaults are recorded in STG-7D | MEDIUM |
| Private connectivity | VPC plus private services access/Direct VPC egress as required by Cloud Run and Cloud Run Jobs | Database is not exposed publicly; egress and service identities are least privilege | MEDIUM |
| Secret manager | Secret Manager with one service identity per deployable/job | No secrets in images, Terraform state outputs, logs, command arguments, or repository files | MEDIUM |
| Durable outbox destination | **Pub/Sub topic/subscription recommended**, behind the existing outbox sink adapter | At-least-once delivery keyed by outbox event ID; durable adapter implementation and consumer contract require a separately authorized slice | MEDIUM |
| Container/image registry | Regional Artifact Registry Docker repository | Immutable image digest promotion from approved CI; production remains separate and unauthorized | LOW |
| Database release | Cloud Run Job executing `pnpm db:release`, one task at a time | Must complete successfully before application rollout; no application startup or bootstrap side effects | LOW |
| Tenant bootstrap | Separately invoked Cloud Run Job executing `pnpm bootstrap:tenant` | Manual/approved input and secrets; never embedded into migration or ordinary service startup | LOW |
| Operations bootstrap | Separately invoked Cloud Run Job executing `pnpm bootstrap:operations` | Runs only after tenant bootstrap; no Counter/demo/stock data | LOW |
| Centralized logging | Cloud Logging from structured container stdout/stderr | Existing sensitive-data redaction and audit/log separation remain authoritative | LOW |
| Metrics/alerts | Cloud Monitoring dashboards, uptime/readiness checks, Cloud SQL metrics, and minimum alert policies | STG-7D thresholds are approved; the exact notification channel remains CONFIG; audit logs are not replaced by monitoring | MEDIUM |
| Backup/PITR | Cloud SQL automated backup plus PITR; approved pre-release on-demand backup evidence | STG-7D retention/window/RPO/RTO defaults are approved; the provider-specific restore procedure remains CONFIG and must be tested before cloud staging release | MEDIUM |

### 3.1 Runtime constraints

- Cloud Run service containers must listen on `0.0.0.0` at their configured container port. STG-6B must map the repository's existing ports rather than silently repurposing another application's port.
- `worker` and `outbox-dispatcher` are long-running background loops. They require instance-based billing and at least one active instance; scale-to-zero/request-only CPU is incompatible with their current runtime model.
- Initial maximum instance count `1` is the smallest staging topology. It is an operational setting, not a correctness dependency: database locking, `SKIP LOCKED`, idempotency, and outbox semantics remain authoritative.
- Health probes observe only the documented endpoints. They may not run migrations, bootstrap data, dispatch events, or expose secrets.
- Cloud Run Jobs are used only for the existing one-shot commands. They are not application servers and do not replace worker/dispatcher behavior.

## 4. Decision register

### 4.1 LOCKED

These staging architecture decisions were approved on 2026-09-28:

| ID | Proposed decision | Recommendation | Effect if not approved |
|---|---|---|---|
| `STG-DEC-001` | Staging cloud provider | GCP | Provider-specific staging design may proceed; provisioning still needs separate authority |
| `STG-DEC-002` | Staging runtime/database topology | Cloud Run services/jobs + private Cloud SQL PostgreSQL 17.x; no Kubernetes | Binding staging topology |
| `STG-DEC-003` | Durable outbox destination | Pub/Sub, not the current logging sink | Adapter implementation remains a separately authorized prerequisite |
| `STG-DEC-004` | Environment isolation | Dedicated staging project/environment, identities, database, secrets, registry, queue, logs, and state | Staging may not share production or developer resources |

`STG-DEC-003` does not authorize implementation of the Pub/Sub sink. Pub/Sub is preferred over Cloud Tasks because outbox records are domain events delivered to decoupled consumers; Cloud Tasks remains the alternative if the owner instead chooses explicit invocation of a single HTTP handler.

### 4.2 Approved, deferred, and CONFIG values

The approved direction and remaining owner-supplied values are recorded below. The detailed approved staging defaults are authoritative in `STAGING_CONFIGURATION_DECISION_PACK_v1.0.md`. Remaining values are not inferred by Terraform or provider defaults.

| ID | Required configuration | Recommended direction | Required before |
|---|---|---|---|
| `STG-CFG-001` | Primary region | **LOCKED:** Jakarta `asia-southeast2` | Any regional resource |
| `STG-CFG-002` | Staging operations hostname | **DEFERRED:** use the provider-generated staging service URL initially | Custom-domain TLS, ingress and hostname mapping |
| `STG-CFG-003` | Staging public hostname | **DEFERRED:** use the provider-generated staging service URL initially | Custom-domain TLS, ingress and hostname mapping |
| `STG-CFG-004` | DNS ownership/operator | **DEFERRED:** no domain currently exists | Any DNS/custom-domain provisioning |
| `STG-CFG-005` | Cloud SQL edition/machine/storage/availability class | **LOCKED FUTURE DEFAULT:** Enterprise, `2 vCPU / 8 GiB`, `20 GiB` SSD with auto-growth capped at `100 GiB`, zonal | Cloud SQL provisioning |
| `STG-CFG-006` | Automated/on-demand backup retention | **LOCKED FUTURE DEFAULT:** 14 daily backups; pre-release backup retained at least 30 days | Backup policy/Cloud SQL provisioning |
| `STG-CFG-007` | PITR transaction-log window | **LOCKED FUTURE DEFAULT:** PITR enabled with 7-day retention | Cloud SQL provisioning |
| `STG-CFG-008` | Staging RPO | **LOCKED FUTURE DEFAULT:** 15 minutes | Backup/PITR acceptance |
| `STG-CFG-009` | Staging RTO | **LOCKED FUTURE DEFAULT:** 4 hours | Restore/runbook acceptance |
| `STG-CFG-010` | Secret ownership and rotation approver | **LOCKED:** project owner; exact cloud principal remains provisioning input | Secret/IAM provisioning |
| `STG-CFG-011` | Deployment approver | **LOCKED:** project owner; Technical Owner retains the locked technical approval responsibilities | CI/CD and rollout authorization |
| `STG-CFG-012` | Monitoring recipient and thresholds | **LOCKED FUTURE DEFAULT:** project owner plus the STG-7D minimum alert baseline; exact notification channel remains CONFIG/TBD | Alert policies |

The Technical Owner, Secret Owner, Deployment Approver, and initial Monitoring Recipient are assigned to the project owner. Musa Abdullah Muhammad remains the named Technical Owner and development/staging/pilot primary on-call under ADR-0001. Exact GCP principals and notification endpoints remain non-secret provisioning inputs; no owner/editor role is implied for runtime identities.

### 4.3 CAN DEFER

The following are unnecessary for the smallest staging foundation and remain separate decisions:

- production region, HA topology, capacity, hostnames, DNS, RPO/RTO, retention, and go-live;
- cross-region disaster recovery and production failover automation;
- CDN/public cache optimization while the public application remains intentionally fail-closed;
- advanced Cloud Armor/WAF policy beyond baseline HTTPS/ingress controls;
- CMEK/custom KMS hierarchy beyond managed encryption defaults, unless governance requires it before staging;
- long-term log archive/analytics and third-party error-monitoring providers;
- object-storage, malware-scanning, media/publication, and migration-file infrastructure until their authorized slices require them;
- autoscaling and database sizing optimization beyond safe staging caps backed by measurements; and
- Kubernetes/GKE, which has no documented requirement and is not recommended.

## 5. Provisioning and release gates

Even after owner approval, STG-6B may only implement the approved provider-specific infrastructure boundary. A staging rollout remains blocked until all of the following are true:

1. every `CONFIG BEFORE PROVISIONING` value needed by the target resource is approved;
2. private PostgreSQL 17.x connectivity and `btree_gist` support are verified;
3. a pre-release backup/snapshot reference exists under an approved backup policy;
4. the provider-specific restore procedure has been written and exercised to the approved RPO/RTO;
5. `pnpm db:release` completes with canonical `db:verify` success;
6. tenant and operations bootstrap jobs are explicitly invoked with approved non-secret inputs;
7. readiness succeeds for the deployed runtime roles;
8. the durable outbox sink is implemented and verified before durable delivery is claimed; and
9. the named deployment approver authorizes rollout.

No application service may auto-run migrations or bootstrap on startup. No failed release may trigger an automatic destructive rollback; the active recovery runbook permits only approved forward-fix or provider-approved restore.

## 6. Reversal and portability

- Before provisioning, rejecting this proposal has no runtime or data effect.
- After GCP provisioning, portability remains through OCI images, PostgreSQL, OpenAPI, provider-neutral outbox/object adapters, and Terraform state/configuration boundaries.
- Moving providers requires a controlled database export/restore, event drain/replay assessment, secret/key rotation, DNS cutover, and reconciliation evidence; it may not change locked API or business behavior.
- Provider-specific code must remain under the infrastructure/adapters boundary and must not enter domain services.

## 7. Owner approval record

The owner approved:

```text
STG-DEC-001 = GCP
STG-DEC-002 = CLOUD RUN + CLOUD SQL POSTGRESQL
STG-DEC-003 = PUBSUB
STG-DEC-004 = DEDICATED STAGING ISOLATION
STG-CFG-001 = asia-southeast2
STG-CFG-002..004 = CUSTOM DOMAIN/DNS DEFERRED
STG-CFG-010 = PROJECT OWNER
STG-CFG-011 = PROJECT OWNER
STG-CFG-012 recipient = PROJECT OWNER
```

`STG-CFG-005..009` and the STG-7D monitoring thresholds are approved and locked as future cloud-staging defaults. Exact project/billing identifiers, human and cloud principals, notification channel, CI workload identity principal, and the provider-specific restore command/procedure remain CONFIG/TBD. The active zero-cost policy independently prohibits STG-6C and all billable cloud provisioning until the Technical Owner gives a new explicit authorization. Approval of this ADR does not authorize application feature work, production resources, production/official hosting, production go-live, Purchasing, public catalog implementation, data migration/import, or STG-6C provisioning.

## 8. References

- [ADR-0001 — Technology Stack & Runtime Architecture](ADR-0001_TECHNOLOGY_STACK_RUNTIME_ARCHITECTURE.md)
- [Zero-Cost Local Pre-UAT Policy](ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md)
- [STG-7D — Staging Configuration Decision Pack](STAGING_CONFIGURATION_DECISION_PACK_v1.0.md)
- [Staging Database Migration Failure Recovery](../09-runbooks/STAGING_DATABASE_MIGRATION_FAILURE_RECOVERY.md)
- [Cloud Run container runtime contract](https://cloud.google.com/run/docs/container-contract)
- [Cloud Run jobs](https://cloud.google.com/run/docs/create-jobs)
- [Cloud Run billing/background processing](https://cloud.google.com/run/docs/configuring/billing-settings)
- [External Application Load Balancer with Cloud Run](https://cloud.google.com/load-balancing/docs/https/setting-up-reg-ext-https-serverless)
- [Cloud SQL PostgreSQL versions](https://cloud.google.com/sql/docs/postgres/db-versions)
- [Cloud SQL PostgreSQL extensions](https://cloud.google.com/sql/docs/postgres/extensions)
- [Cloud SQL PITR](https://cloud.google.com/sql/docs/postgres/backup-recovery/configure-pitr)
- [Choosing Pub/Sub or Cloud Tasks](https://cloud.google.com/tasks/docs/comp-pub-sub)
