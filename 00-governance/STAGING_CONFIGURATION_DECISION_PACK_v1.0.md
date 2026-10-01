# STG-7D — Staging Configuration Decision Pack v1.0

> **FUTURE CLOUD STAGING — NOT PROVISIONED.** These approved values are dormant cloud-staging defaults. They do not apply resources, activate billing, or override the active zero-cost local pre-UAT policy.

**Status:** APPROVED / LOCKED — STAGING DEFAULTS ONLY  
**Authority:** active staging configuration baseline subordinate to accepted ADR-0002 and GCP Staging Technical Design v1.0  
**Date:** 2026-09-29  
**Owner-supplied inputs:** CONFIG/TBD  
**Provisioning authority:** NONE

This document closes hidden configuration assumptions before any STG-6C provisioning authorization. It creates no project, billing relationship, identity, network, database, queue, secret, image, runtime, domain, or deployment. Values marked `APPROVED / LOCKED` are the owner-approved staging baseline. `OWNER MUST SUPPLY` values remain CONFIG/TBD and must be supplied without credentials or secret material in this document. `CAN DEFER` values are not required for staging provisioning.

Production remains unauthorized until client review/UAT and explicit client approval. No staging value in this document is a production sizing, availability, recovery, retention, or go-live decision.

## 1. Classification

| Classification | Meaning |
|---|---|
| `APPROVED / LOCKED` | Owner-approved staging design default; changing it requires an explicit governance decision |
| `OWNER MUST SUPPLY` | An exact external identifier or accountable principal that cannot be inferred |
| `CAN DEFER` | Not required for the approved staging boundary; must not be silently reused for production |

### Existing CONFIG/TBD closure map

| Existing item | Approved closure in this pack |
|---|---|
| `STG-CFG-005` Cloud SQL sizing/availability | `STG-7D-SQL-02..09` |
| `STG-CFG-006` backup retention | `STG-7D-REC-01` and `STG-7D-REC-05` |
| `STG-CFG-007` PITR window | `STG-7D-REC-02` |
| `STG-CFG-008` staging RPO | `STG-7D-REC-03` |
| `STG-CFG-009` staging RTO | `STG-7D-REC-04` |
| `STG-CFG-012` monitoring thresholds | `STG-7D-MON-01..10` |
| Cloud Run pools/scaling | `STG-7D-RUN-01..05` and `STG-7D-SQL-08..09` |
| Pub/Sub retention/retry/dead letter | `STG-7D-PS-01..09` |
| Exact project/billing/principals | `STG-7D-OWN-01..08` |
| Generated staging URL binding | `STG-7D-URL-01..06` |

## 2. Cloud SQL staging default

| ID | Item | STAGING DEFAULT | Class | Reason |
|---|---|---|---|---|
| `STG-7D-SQL-01` | PostgreSQL | Cloud SQL PostgreSQL major `17`; select the current provider-supported `17.x` maintenance release at provisioning and re-run the committed PostgreSQL-native suite | `APPROVED / LOCKED` | Preserves the locked PostgreSQL 17 contract without pinning an obsolete provider patch |
| `STG-7D-SQL-02` | Edition | Cloud SQL Enterprise | `APPROVED / LOCKED` | Provides the required core database, backup, and seven-day PITR capabilities without selecting Enterprise Plus features not required by staging |
| `STG-7D-SQL-03` | Machine | General-purpose dedicated core, `2 vCPU / 8 GiB` (`db-custom-2-8192` equivalent) | `APPROVED / LOCKED` | Small dedicated baseline with enough memory for PostgreSQL, connection pools, migrations, native verification, and restore drills; shared-core types are excluded from the Cloud SQL SLA |
| `STG-7D-SQL-04` | Storage | `20 GiB` SSD | `APPROVED / LOCKED` | Starts above the platform minimum with working space for schema, WAL, indexes, migrations, and staging evidence without production over-sizing |
| `STG-7D-SQL-05` | Storage growth | Automatic growth enabled; staging growth limit `100 GiB` | `APPROVED / LOCKED` | Prevents ordinary low-space outages while bounding accidental staging growth; storage at or above `80%` triggers intervention before the cap |
| `STG-7D-SQL-06` | Availability | Zonal/single-zone | `APPROVED / LOCKED` | Smallest staging topology; service continuity is recovered through backup/PITR and the approved RTO, not represented as production HA |
| `STG-7D-SQL-07` | Maintenance | Sunday `02:00–03:00 Asia/Jakarta` (`Saturday 19:00 UTC`), update track `Week 1/preview` | `APPROVED / LOCKED` | Uses a one-hour low-activity window and exposes maintenance changes in staging early; production timing remains independent |
| `STG-7D-SQL-08` | Database connection ceiling | Do not override provider-managed `max_connections`; validate the discovered value during provisioning and keep aggregate configured application pools at or below `50%` | `APPROVED / LOCKED` | Preserves headroom for rollout overlap, release/restore work, health probes, and operator access |
| `STG-7D-SQL-09` | Runtime pools | API `DB_POOL_MAX=5`; worker `2`; dispatcher `2`; each bootstrap job `2`; current `db-release` pool remains `10` and runs as one task | `APPROVED / LOCKED` | Steady maximum is `14` connections at API max scale; controlled revision overlap is at most `24`; release/bootstrap jobs are serialized and never run concurrently with each other |

Provisioning must fail its validation gate if the selected instance reports too little connection capacity to preserve the `50%` reserve. Raising an instance or pool limit later requires measured evidence; it is not inferred from CPU alone. `btree_gist`, private IP, encrypted connectivity, separate runtime/release/bootstrap roles, `pnpm db:release`, and canonical `db:verify` remain mandatory and unchanged.

### Future production decision

Production edition, machine series, CPU/memory, storage, HA/failover, maintenance track/window, replicas, connection budget, and capacity testing are all `CAN DEFER`. The zonal staging choice must not be copied to production by default.

## 3. Backup, PITR, RPO, RTO, and restore drill

| ID | Item | STAGING DEFAULT | Class | Reason |
|---|---|---|---|---|
| `STG-7D-REC-01` | Automated backup | Daily standard automated backup; retain the latest `14` successful backups | `APPROVED / LOCKED` | Two weeks covers common delayed staging discovery while remaining bounded |
| `STG-7D-REC-02` | PITR | Enabled at instance creation; transaction logs retained `7 days` | `APPROVED / LOCKED` | Seven days is the Enterprise-edition maximum and protects between daily backups |
| `STG-7D-REC-03` | Staging RPO | `15 minutes` operational target | `APPROVED / LOCKED` | A practical staging data-loss target backed by PITR; it is not a provider SLA or production promise |
| `STG-7D-REC-04` | Staging RTO | `4 hours` operational target | `APPROVED / LOCKED` | Allows owner-led restore, verification, secret rebinding, and service validation for a non-HA staging environment |
| `STG-7D-REC-05` | Pre-release backup | Completed on-demand backup with immutable reference before every `pnpm db:release`; retain at least `30 days` after a successful release | `APPROVED / LOCKED` | Gives each database release an explicit restore point and time for delayed verification |
| `STG-7D-REC-06` | Restore drill cadence | Before first client UAT, after material database/restore configuration change, and at least every `90 days` while staging is active | `APPROVED / LOCKED` | Proves the runbook and RPO/RTO instead of treating backup existence as recovery evidence |

A restore drill passes only when all of the following are evidenced:

1. the approved backup and a valid PITR timestamp can each create an isolated temporary recovery target without overwriting staging;
2. the restored target is reached within the `4-hour` RTO and represents data no older than the approved `15-minute` RPO for the chosen PITR case;
3. PostgreSQL `17.x`, migration history/checksums, `btree_gist`, `pnpm db:verify`, tenant/company isolation, and agreed reconciliation counts pass;
4. application readiness can be tested using isolated recovery configuration without exposing credentials or production resources;
5. timestamps, operator, source backup/PITR point, target, results, elapsed time, and cleanup evidence are recorded; and
6. the temporary recovery target is removed only after evidence and owner sign-off.

The provider-specific restore command/runbook is still required before the first drill. Backup references, project identifiers, database URLs, and credentials must not be committed to this governance document.

### Future production decision

Production backup technology/options, retention, cross-region copies, PITR window, RPO/RTO, restore cadence, HA/DR, and incident staffing are `CAN DEFER` and require explicit client/go-live approval.

## 4. Cloud Run staging sizing

All five services use the second-generation execution environment. Frontends and API use request-based CPU allocation; worker and dispatcher use instance-based CPU allocation so their existing scheduling loops can run without inbound traffic. Values are initial caps and must be re-measured after UAT traffic.

| ID | Service | CPU | Memory | Min / max instances | Concurrency | Request timeout | DB pool | Class and reason |
|---|---|---:|---:|---:|---:|---:|---:|---|
| `STG-7D-RUN-01` | `operations-web` | `1 vCPU` | `512 MiB` | `0 / 2` | `40` | `60 s` | none | `APPROVED / LOCKED` — small Next.js proxy/UI baseline; scale-to-zero is acceptable before UAT sessions |
| `STG-7D-RUN-02` | `public-web` | `1 vCPU` | `512 MiB` | `0 / 2` | `80` | `60 s` | none | `APPROVED / LOCKED` — current fail-closed health/404 workload has no API/DB dependency |
| `STG-7D-RUN-03` | `api` | `1 vCPU` | `1 GiB` | `1 / 2` | `20` | `60 s` | `5` | `APPROVED / LOCKED` — one warm instance avoids authentication/operations cold starts; bounded concurrency and pool cap protect PostgreSQL |
| `STG-7D-RUN-04` | `worker` | `1 vCPU` | `1 GiB` | `1 / 1` | `10` | `30 s` | `2` | `APPROVED / LOCKED` — exactly one always-allocated maintenance scheduler; concurrency is only for bounded health traffic |
| `STG-7D-RUN-05` | `outbox-dispatcher` | `1 vCPU` | `1 GiB` | `1 / 1` | `10` | `30 s` | `2` | `APPROVED / LOCKED` — exactly one always-allocated polling loop with Pub/Sub client headroom; health traffic remains bounded |

The API `max=2` and `DB_POOL_MAX=5` bound its ordinary pool capacity to `10`. A controlled revision overlap can temporarily raise the aggregate application pool budget, but database release/bootstrap jobs must not overlap each other or application rollout. Cloud Run maximums are guardrails, not performance claims. Cold-start tolerance for the two frontends and all concurrency values must be observed during UAT before any change.

### Future production decision

Production minimum/maximum instances, multi-zone service floor, CPU/memory, concurrency, timeouts, CPU allocation, session traffic assumptions, and pool budget are `CAN DEFER`. No staging metric automatically authorizes production sizing.

## 5. Pub/Sub staging parameters

| ID | Item | STAGING DEFAULT | Class | Reason |
|---|---|---|---|---|
| `STG-7D-PS-01` | Naming | Topic `tbpsr-stg-domain-events`; future pull subscription `tbpsr-stg-domain-events-consumer`; dead-letter topic `tbpsr-stg-domain-events-dead-letter`; inspection subscription `tbpsr-stg-domain-events-dead-letter-inspection` | `APPROVED / LOCKED` | Stable environment-prefixed logical names without embedding a project ID |
| `STG-7D-PS-02` | Message retention | `7 days` for consumer and dead-letter inspection subscriptions; acknowledged messages are not retained | `APPROVED / LOCKED` | Uses the standard bounded recovery window and avoids treating Pub/Sub as an archive |
| `STG-7D-PS-03` | Subscription expiry | Never expire while the staging environment is active | `APPROVED / LOCKED` | Prevents an idle future-consumer or inspection boundary from disappearing silently |
| `STG-7D-PS-04` | Acknowledgement deadline | `60 seconds` initial deadline | `APPROVED / LOCKED` | Gives a future transactional consumer time to commit and deduplicate while remaining well inside the platform range |
| `STG-7D-PS-05` | Retry | Exponential backoff: minimum `10 seconds`, maximum `600 seconds` | `APPROVED / LOCKED` | Uses documented bounded defaults/maximum to avoid hot retry loops during dependency failure |
| `STG-7D-PS-06` | Dead letter | Forward after maximum `10` delivery attempts; retain and alert through the inspection subscription | `APPROVED / LOCKED` | Allows transient recovery while surfacing persistent poison messages before the platform maximum |
| `STG-7D-PS-07` | Publisher identity | Only `sa-staging-outbox-dispatcher`, with `roles/pubsub.publisher` on the domain-event topic only | `APPROVED / LOCKED` | Matches STG-7C and keeps publish authority outside API/worker/frontends |
| `STG-7D-PS-08` | Subscriber identity | Reserved `sa-staging-event-consumer`, with subscription-level subscriber access only after a consumer slice is authorized | `APPROVED / LOCKED` | Defines the boundary without silently turning the existing worker into a consumer |
| `STG-7D-PS-09` | Delivery semantics | At-least-once; ordering and Pub/Sub exactly-once disabled; every future consumer deduplicates by canonical `outbox_event_id` | `APPROVED / LOCKED` | Preserves the locked outbox contract and makes duplicate delivery safe at the application boundary |

Project-qualified topic names are generated only after the owner supplies the staging project ID. A subscription does not authorize or implement a consumer. Replay procedure, consumer scaling, ordering keys, schema registry, and long-term event archive are `CAN DEFER` until a consuming domain is approved.

## 6. Monitoring baseline

The initial recipient is the project owner, but the exact Cloud Monitoring notification channel is `OWNER MUST SUPPLY`. Alerts carry resource identifiers and sanitized failure metadata only; application audit remains separate in PostgreSQL.

| ID | Signal | STAGING DEFAULT | Severity | Class and reason |
|---|---|---|---|---|
| `STG-7D-MON-01` | `operations-web` / `public-web` unavailable | `3` consecutive failed HTTPS uptime checks within `5 minutes` | Critical | `APPROVED / LOCKED` — suppresses a single transient failure while detecting reviewer-visible outage quickly |
| `STG-7D-MON-02` | API readiness | `3` consecutive non-ready results within `5 minutes` through an authenticated private check | Critical | `APPROVED / LOCKED` — identifies DB/schema/runtime unavailability without making API public |
| `STG-7D-MON-03` | Worker readiness | `3` consecutive non-ready results within `5 minutes` | Critical | `APPROVED / LOCKED` — catches stopped maintenance/expiry capability |
| `STG-7D-MON-04` | Dispatcher readiness | `3` consecutive non-ready results within `5 minutes` | Critical | `APPROVED / LOCKED` — catches stopped durable publication capability |
| `STG-7D-MON-05` | Cloud Run server errors | HTTP `5xx >= 5%` with at least `5` requests in `5 minutes`; repeated startup/restart failure `3` times in `10 minutes` | Warning/Critical | `APPROVED / LOCKED` — ratio plus minimum count avoids one low-volume request creating noise |
| `STG-7D-MON-06` | Cloud SQL availability | unavailable for `2 minutes` | Critical | `APPROVED / LOCKED` — database loss blocks all operational runtimes |
| `STG-7D-MON-07` | Cloud SQL pressure | CPU `>80%` for `15 minutes`; memory `>85%` for `15 minutes`; connections `>80%` for `10 minutes`; storage `>80%` for `15 minutes` | Warning | `APPROVED / LOCKED` — sustained thresholds prompt measurement before saturation or the storage-growth cap |
| `STG-7D-MON-08` | Outbox publication | publish failures in `3` consecutive cycles, oldest unpublished event `>5 minutes`, or pending backlog `>100` for `10 minutes` | Critical | `APPROVED / LOCKED` — detects durable-delivery degradation without alerting on one retry |
| `STG-7D-MON-09` | Pub/Sub dead letter | any undelivered/dead-letter message present for `5 minutes` | Critical | `APPROVED / LOCKED` — poison messages require explicit operator handling; zero is the normal staging baseline |
| `STG-7D-MON-10` | Backup | any scheduled backup failure, or no successful automated backup for `26 hours` | Critical | `APPROVED / LOCKED` — provides a two-hour scheduling grace while enforcing a daily recovery point |

Dashboard layout, log retention beyond provider defaults, paging/escalation integrations, third-party error monitoring, and threshold optimization after an initial two-week observation period are `CAN DEFER`. Threshold changes must be evidenced and may not disable the signals above without owner approval.

## 7. Project, IAM, and accountable inputs

### APPROVED / LOCKED

- `STG-7D-IAM-01`: one isolated staging GCP project; no shared production database, VPC, secrets, queues, runtime identities, or state.
- `STG-7D-IAM-02`: service-account convention `sa-staging-<runtime-or-job>` using the logical identities already defined in GCP Staging Technical Design v1.0.
- `STG-7D-IAM-03`: resource-level least privilege only. Runtime identities receive neither `roles/owner` nor `roles/editor`.
- `STG-7D-IAM-04`: CI authenticates through workload identity federation; downloaded service-account keys remain prohibited.
- `STG-7D-IAM-05`: Musa Abdullah Muhammad remains the governance-level Technical Owner and development/staging/pilot primary on-call under ADR-0001. This does not infer a Google principal or additional maintainer.

### OWNER MUST SUPPLY before provisioning

| ID | Required value | Constraint |
|---|---|---|
| `STG-7D-OWN-01` | Exact staging GCP project ID and display name | Must be dedicated to staging and must not be a future production project |
| `STG-7D-OWN-02` | Billing account attachment authorized for that project | Identifier is supplied through the provisioning ceremony, not committed here |
| `STG-7D-OWN-03` | Organization/folder placement, if applicable | Must preserve isolated staging IAM/policy boundary |
| `STG-7D-OWN-04` | Exact Google principal for Technical Owner | Human/group principal only; no runtime service account substitution |
| `STG-7D-OWN-05` | Exact Google principal for Secret Owner | May be the same project-owner principal only when explicitly supplied |
| `STG-7D-OWN-06` | Exact Google principal for Deployment Approver/operator | Approval and execution identity must be recorded; blanket runtime Owner/Editor remains prohibited |
| `STG-7D-OWN-07` | Exact Monitoring Recipient notification channel | Email/group/other Cloud Monitoring channel supplied out of band; no secret value in governance |
| `STG-7D-OWN-08` | CI source repository/principal for workload identity federation | Must be restricted to the approved repository/ref and staging deploy boundary |

The project owner is accountable for the four governance roles above. Until exact principals are supplied, no automatic additional maintainer, backup/on-call rotation, or shared mailbox is assumed.

### CAN DEFER

Additional human operators, production organization/project/billing boundaries, production identities, cross-project deployment promotion, CMEK hierarchy, and formal 24×7 rotation may be decided before production go-live.

## 8. URL and hostname binding without a domain

| ID | Item | Decision | Class |
|---|---|---|---|
| `STG-7D-URL-01` | Reviewer URLs | Use only generated HTTPS `run.app` URLs for `operations-web` and `public-web` | `APPROVED / LOCKED` |
| `STG-7D-URL-02` | Operations hostname record | After deployment, the operator records the exact generated operations origin and hostname in the release evidence; `BOOTSTRAP_OPERATIONS_HOSTNAME` receives the hostname only | `APPROVED / LOCKED` |
| `STG-7D-URL-03` | CORS and trusted routing | `API_ALLOWED_ORIGINS` equals the exact operations origin; `x-tbpsr-routed-host` continues to carry the exact original operations hostname; no wildcard origin/hostname | `APPROVED / LOCKED` |
| `STG-7D-URL-04` | Private API target | Exact private API `run.app` URL becomes `INTERNAL_API_BASE` and normally `OPERATIONS_API_ID_TOKEN_AUDIENCE`; it is not advertised to browsers | `APPROVED / LOCKED` |
| `STG-7D-URL-05` | Public hostname binding | Record the generated public-web URL as deployment evidence only; ordinary public routes remain fail-closed | `APPROVED / LOCKED` |
| `STG-7D-URL-06` | Custom domains/DNS | Domain purchase, DNS ownership, certificates, load balancer, official public hostname, and production hostname | `CAN DEFER` |

Generated URLs are provisioning outputs, not values the owner can invent in advance. STG-6C must stop before bootstrap if the exact origin/hostname/audience binding cannot be recorded and verified.

## 9. Future production decision — all CAN DEFER

The following are explicitly outside this staging approval pack:

- production project, billing boundary, region, domains/DNS, ingress, identities, secrets, queues, database, registry, state, and monitoring channels;
- production Cloud SQL edition, HA/failover/replicas, compute, storage, connection budget, maintenance, backup/PITR, RPO/RTO, DR, and restore procedure;
- production Cloud Run service floors, capacity, concurrency, timeout, database pools, autoscaling, traffic migration, and load-test targets;
- production Pub/Sub names, retention, subscription topology, retry/dead-letter settings, consumer capacity, replay, and archive policy;
- production alert thresholds, paging/on-call rotation, log retention, and incident escalation; and
- official hosting/go-live, which remains unauthorized until client review/UAT and explicit client approval.

No staging value is inherited by production without a separate owner decision and production design review.

## 10. Owner approval and remaining-input checklist

The owner approved the staging baseline on 2026-09-29. This approval does not authorize STG-6C.

- [x] `STG-7D-SQL-01..09` — PostgreSQL 17, Enterprise `2 vCPU / 8 GiB`, `20 GiB` SSD, `100 GiB` growth cap, zonal availability, maintenance, and connection/pool limits approved and locked.
- [x] `STG-7D-REC-01..06` — 14 daily backups, 7-day PITR, 15-minute RPO, 4-hour RTO, 30-day pre-release backup retention, and restore-drill criteria approved and locked.
- [x] `STG-7D-RUN-01..05` — Cloud Run table in Section 4 approved and locked for staging only.
- [x] `STG-7D-PS-01..09` — Pub/Sub names, 7-day retention, 60-second ack, 10–600-second retry, 10 delivery attempts, identities, and at-least-once semantics approved and locked.
- [x] `STG-7D-MON-01..10` — minimum monitoring signals and thresholds approved and locked.
- [x] `STG-7D-IAM-01..05` — isolated project, accountable owner, and least-privilege identity/naming rules approved and locked.
- [x] `STG-7D-URL-01..06` — generated-URL/exact-origin binding and custom-domain deferral approved and locked.
- [ ] `STG-7D-OWN-01..08` — every owner-supplied project, billing, principal, notification, and CI identity value provided through the approved configuration ceremony.
- [ ] Provider-specific restore procedure exists and has an authorized operator/approver; execution remains a later controlled activity.
- [ ] Owner explicitly authorizes STG-6C provisioning in a separate instruction.

`STG-CFG-005..009` and the STG-7D monitoring thresholds are resolved and locked for staging. Exact project/billing identifiers, human/cloud principals, notification channel, CI workload identity principal, and the provider-specific restore command/procedure remain CONFIG/TBD. STG-6C is **NOT AUTHORIZED** by this document or by the owner approval recorded above.

## 11. References

- [ADR-0001 — Technology Stack & Runtime Architecture](ADR-0001_TECHNOLOGY_STACK_RUNTIME_ARCHITECTURE.md)
- [ADR-0002 — Staging Infrastructure](ADR-0002_STAGING_INFRASTRUCTURE.md)
- [GCP Staging Technical Design v1.0](GCP_STAGING_TECHNICAL_DESIGN_v1.0.md)
- [Staging Database Migration Failure Recovery](../09-runbooks/STAGING_DATABASE_MIGRATION_FAILURE_RECOVERY.md)
- [Cloud SQL editions](https://cloud.google.com/sql/docs/postgres/choose-edition)
- [Cloud SQL machine series](https://cloud.google.com/sql/docs/postgres/machine-series-overview)
- [Cloud SQL instance settings and storage growth](https://cloud.google.com/sql/docs/postgres/instance-settings)
- [Cloud SQL backups](https://cloud.google.com/sql/docs/postgres/backup-recovery/backups)
- [Cloud SQL PITR](https://cloud.google.com/sql/docs/postgres/backup-recovery/configure-pitr)
- [Cloud SQL maintenance](https://cloud.google.com/sql/docs/postgres/maintenance)
- [Cloud Run configuration](https://cloud.google.com/run/docs/configuring)
- [Cloud Run concurrency](https://cloud.google.com/run/docs/about-concurrency)
- [Cloud Run memory limits](https://cloud.google.com/run/docs/configuring/services/memory-limits)
- [Pub/Sub subscription properties](https://cloud.google.com/pubsub/docs/subscription-properties)
- [Pub/Sub subscription overview](https://cloud.google.com/pubsub/docs/subscription-overview)
