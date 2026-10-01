# ZERO-COST-1 — Local Pre-UAT Policy v1.0

**Status:** ACTIVE / LOCKED  
**Approved:** 2026-09-29  
**Scope:** development and pre-UAT execution environment  
**Cloud provisioning authority:** NONE

## 1. Owner directive

Until explicitly authorized otherwise, all TB Putra SR development and pre-UAT testing must target **zero out-of-pocket cloud cost**.

> **STG-6C and all billable cloud provisioning remain prohibited until the Technical Owner gives a new explicit authorization.**

Free tiers, trials, promotional credits, or assumed included quotas do not satisfy this policy. No process may create a cloud resource merely because its current displayed price is zero. No credential, project, billing account, or provider resource is inferred from the accepted future design.

## 2. Active and future environment classification

| Environment | Status | Permitted purpose |
|---|---|---|
| Local pre-UAT | **ACTIVE DESIGN TARGET** | Development, integration, PostgreSQL-native testing, browser/E2E testing, outbox/emulator testing, and local recovery drills |
| GitHub Actions | **EXISTING QUOTA-BOUND VERIFICATION** | Existing CI checks only, subject to repository/account quota; not guaranteed unlimited or permanently free |
| GCP staging | **FUTURE CLOUD STAGING — NOT PROVISIONED** | Accepted future design only; no resource creation, billing, deployment, or runtime use |
| Production | **UNAUTHORIZED / DEFERRED** | Requires completed client review/UAT and explicit client plus owner authorization |

The accepted GCP/Jakarta, Cloud Run, Cloud SQL, Pub/Sub, staging sizing, backup, PITR, RPO, and RTO decisions remain locked as future cloud-staging design. This policy changes their activation timing, not their technical content.

## 3. Zero-cost boundary

The following remain prohibited unless the Technical Owner later grants new explicit authority:

- creating or attaching a GCP runtime project or billing account;
- enabling billable APIs for application deployment;
- provisioning Cloud Run services/jobs, Cloud SQL, Pub/Sub, Secret Manager, Artifact Registry, load balancers, Cloud Monitoring resources, domains, DNS, certificates, or any equivalent cloud resource;
- deploying any TB Putra SR application or data to GCP;
- storing application credentials or secrets in an external cloud service; and
- enabling STG-6C directly or indirectly.

Local software, containers, PostgreSQL, the official Pub/Sub emulator, and developer-machine filesystem artifacts may be used. Local secrets remain uncommitted and must follow existing redaction/security rules. No demo business data may be introduced outside the already approved development/bootstrap classification.

## 4. Local architecture contract

The local pre-UAT environment must preserve the deployed-process boundaries:

- `operations-web` and `public-web` run as separate web processes;
- `api`, `worker`, and `outbox-dispatcher` run as separate processes;
- PostgreSQL **17.x** is the only acceptance database; SQLite and incompatible substitutes are prohibited;
- outbox `PUBSUB` mode targets the official local Pub/Sub emulator;
- operations-web uses `OPERATIONS_API_AUTH_MODE=DIRECT` locally;
- Cloud Run mode and its `X-Serverless-Authorization` protections remain unchanged and covered by focused tests;
- migrations, bootstrap commands, health/readiness, graceful shutdown, audit, outbox, idempotency, concurrency, and tenant/scope controls remain authoritative; and
- local emulation must never be described as proof of Cloud Run IAM, Cloud SQL backup/PITR, Pub/Sub IAM/retention/expiry, or provider networking.

The operational design and execution sequence are defined in [Local Pre-UAT Staging Simulation](../09-runbooks/LOCAL_PRE_UAT_STAGING_SIMULATION.md).

## 5. Verification and evidence boundary

Local acceptance evidence may prove application behavior, real PostgreSQL semantics, process lifecycle, and emulator publication/retry behavior. It cannot close provider-specific controls that the emulator or local PostgreSQL does not implement.

Evidence must distinguish:

- `LOCAL-PASS`: exercised locally against PostgreSQL 17 and/or the official emulator;
- `CI-PASS`: exercised by the existing GitHub Actions configuration within available quota;
- `PENDING-FUTURE-CLOUD`: requires an explicitly authorized GCP environment; and
- `NOT-APPLICABLE-LOCAL`: provider capability intentionally absent from local simulation.

GitHub Actions usage remains subject to the repository/account's available quota and is not equivalent to a guaranteed unlimited free service. This policy does not authorize paid minutes, paid runners, quota purchases, or expansion of CI workload solely to reproduce local checks.

## 6. Change control

Any proposal to activate GCP staging, attach billing, consume promotional credit, depend on a cloud free tier, or provision another provider requires a new explicit Technical Owner authorization. Approval of code, documentation, future architecture, or staging defaults is not provisioning authorization.

## 7. References

- [ADR-0002 — Staging Infrastructure](ADR-0002_STAGING_INFRASTRUCTURE.md)
- [GCP Staging Technical Design v1.0](GCP_STAGING_TECHNICAL_DESIGN_v1.0.md)
- [STG-7D Staging Configuration Decision Pack v1.0](STAGING_CONFIGURATION_DECISION_PACK_v1.0.md)
- [Local Pre-UAT Staging Simulation](../09-runbooks/LOCAL_PRE_UAT_STAGING_SIMULATION.md)
- [Google Pub/Sub emulator](https://cloud.google.com/pubsub/docs/emulator)
- [PostgreSQL 17 backup utility](https://www.postgresql.org/docs/17/app-pgdump.html)
