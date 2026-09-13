# ADR-0001 — Technology Stack & Runtime Architecture

## TB Putra SR Unified Retail & Distribution System

**Status:** ACCEPTED  
**Date:** 2026-09-13  
**Decision owner:** TB Putra SR Product Owner  
**Technical owner:** Musa Abdullah Muhammad  
**Development/staging/pilot primary on-call:** Musa Abdullah Muhammad  
**Scope:** Gate 0 technology and runtime architecture  
**Approval record:** Accepted by explicit Product Owner direction on 2026-09-13.  
**Implementation authority:** F0-A Secure Tenant Context Spine only, explicitly authorized by the Product Owner on 2026-09-13. Later slices and production deployment remain unauthorized.
**Evaluation record:** [ADR-0001 proposal](ADR-0001_TECHNOLOGY_STACK_RUNTIME_ARCHITECTURE_PROPOSAL.md)

## 1. Context

TB Putra SR requires one product architecture for:

- the anonymous public website and product catalog;
- internal administration and master data;
- POS and daily cash operations;
- inventory, transfer, purchasing, delivery, return, receivable, payable, and reporting workflows;
- responsive driver workflows;
- legacy import, validation, reconciliation, and production cutover.

The product contract already mandates PostgreSQL-compatible canonical data, REST/JSON under `/api/v1`, OpenAPI 3.1, exact decimals, server-side authorization, explicit ALLOW/DENY scope, optimistic concurrency, idempotency, immutable audit and ledgers, transactional outbox, atomic posting, and staged migration/cutover.

The codebase and technology stack do not yet exist. Gate 0 therefore must select a maintainable implementation architecture without changing locked business behavior to suit a framework.

Authoritative constraints remain:

- [AI_CONTEXT.md](../AI_CONTEXT.md)
- [PRD_FINAL.md](../08-prd/PRD_FINAL.md)
- [Business Rules v0.1](../03-business-rules/04-Business_Rules_v0.1_TB_Putra_SR.md)
- [Lock Database v0.1](../04-database/05-Lock%20Database%20v0.1%20TB%20Putra%20SR.md)
- [Lock API v0.1](../05-api/06-Lock%20API%20v0.1%20TB%20Putra%20SR.md)
- [Wireframe v0.1](../06-wireframe/07-Wireframe%20v0.1%20TB%20Putra%20SR.md)
- [Acceptance Criteria v0.1](../07-acceptance-criteria/08-Acceptance%20Criteria%20v0.1%20TB%20Putra%20SR.md)
- [PUBLIC_WEB_ADDENDUM_v1.0](PUBLIC_WEB_ADDENDUM_v1.0.md)
- [MIGRATION_CUTOVER_ADDENDUM_v1.0](MIGRATION_CUTOVER_ADDENDUM_v1.0.md)
- [TECHNICAL_CONTRACT_ADDENDUM_v1.0](TECHNICAL_CONTRACT_ADDENDUM_v1.0.md)
- relevant locked workflows and Feature Matrix.

## 2. Decision

Adopt a **TypeScript modular monolith** with distinct deployables but one product contract and one canonical PostgreSQL database.

The product will have:

1. `public-web` for anonymous public content/catalog;
2. `operations-web` for internal admin, POS, warehouse, finance, purchasing, delivery, and driver routes;
3. `api` for the locked `/api/v1` REST contract;
4. `worker` for imports, exports, PDFs, public projections, scans, and queued work;
5. `outbox-dispatcher` for reliable delivery from `outbox_events`.

These are deployment units, not independently owned microservices. Business modules remain inside one backend application and share explicit PostgreSQL transaction boundaries.

## 3. Selected stack

| Layer | Selected technology | Decision rule |
|---|---|---|
| Frontend | Next.js App Router, React, TypeScript | Separate public and operations applications; shared accessible design system |
| Node runtime | Supported Node.js LTS; baseline Node.js 24 LTS | Exact patch pinned when F0-A is authorized |
| Backend | NestJS with Fastify adapter | Domain-aligned modular monolith; no premature microservices |
| API | REST/JSON `/api/v1` | Locked resource/command behavior remains authoritative |
| API contract | Contract-first OpenAPI 3.1 | Framework output is checked against, never substituted for, the contract |
| Database | PostgreSQL; baseline major 17 | Managed PostgreSQL-compatible service; current supported minor |
| Query layer | Kysely with `node-postgres` | Typed SQL, explicit transaction ownership, reviewed raw SQL where necessary |
| Migrations | SQL-first, immutable, forward-only | Empty-DB and upgrade-path verification required |
| Decimal handling | PostgreSQL `numeric`, driver strings, decimal library | JavaScript binary floating point prohibited for business numeric values |
| Forms | React Hook Form + Zod | Client validation assists; API remains authoritative |
| Client data | Generated OpenAPI client + TanStack Query | Public SSR/cache; authenticated operational query/mutation state |
| Authentication | Application-owned access/session/token service | Uses the active additive auth contract in the Technical Contract Addendum |
| Async work | PostgreSQL transactional outbox + managed task queue | At-least-once; consumer deduplication by event ID |
| Object storage | Provider-neutral object-storage adapter | Provider is CONFIG; quarantine, validation, scanning, signed access, and lifecycle control are mandatory |
| PDF | Server-approved HTML templates + Playwright/Chromium | Asynchronous for large outputs; canonical values only |
| Tests | Vitest, Testcontainers/PostgreSQL, React Testing Library, Playwright, axe, k6 | Unit through recovery/load coverage |
| Observability | Structured JSON + OpenTelemetry + managed logs/metrics/traces/errors | Audit remains a separate immutable contract |
| Infrastructure | OCI containers + infrastructure as code | Cloud provider is CONFIG; isolated staging and production environments are mandatory |
| Repository | pnpm workspace + Turborepo monorepo | SQL, OpenAPI, API, client, UI, tests, and docs change atomically |

Supported major versions may advance before scaffold only when compatibility is verified and the same architecture decision remains intact. Version movement may not change the locked product contract.

## 4. Rejected alternatives

### 4.1 Next.js plus ASP.NET Core/.NET 10

**Why not selected:** technically excellent for decimal, transactions, and built-in OpenAPI 3.1, but it introduces two primary application languages and two build ecosystems. For a small internal team, cross-stack changes increase ownership and review cost.

**Reversal condition:** reconsider before scaffold if the confirmed team is substantially stronger in C#/.NET than TypeScript.

### 4.2 Next.js plus Kotlin/Spring Boot/jOOQ

**Why not selected:** strong SQL, transaction, batch, and `BigDecimal` support, but has the highest framework/toolchain and runtime-operational weight. It is disproportionate for the expected initial team unless existing JVM expertise is confirmed.

**Reversal condition:** reconsider only if a dedicated Kotlin/Spring team and JVM operating capability become available before implementation.

### 4.3 Microservices as the initial architecture

**Why rejected:** the locked commands frequently require ledger, balance/cache, audit, idempotency, approval, and outbox changes in one atomic database transaction. Splitting these boundaries would add distributed consistency and operations risk without a proven scaling need.

Microservices remain a future extraction option only around demonstrated, non-atomic boundaries such as isolated rendering or scanning workloads.

## 5. Architecture model

```text
Public browser -> public-web -----------\
                                          -> /api/v1 -> modular application -> PostgreSQL
Staff/POS/driver -> operations-web -----/                    |               canonical truth
                                                              +-> audit_logs
                                                              +-> outbox_events
                                                                      |
                                                                      v
                                                      dispatcher -> queue -> workers
                                                                       |       |
                                                                  objects   derived cache/read model
```

### 5.1 Frontend boundaries

- Public web and operations web are separate Next.js applications and separate trust boundaries.
- Public routes are SEO-friendly server-rendered/cached pages backed only by anonymous `PUB-API` reads.
- Internal routes are authenticated, permission-aware, and optimized by task: dense admin, keyboard/scanner POS, and mobile-first driver UI.
- Shared code is limited to presentation primitives, API types/client, decimal formatting, authentication transport, configuration, observability, and test utilities.
- UI state, local carts, and browser calculations are never canonical. Server totals, scope, availability, state, and posting results win.
- Offline posting remains out of scope. Any local draft support must be explicitly contracted and cannot reserve/post stock or money.

### 5.2 Backend module boundaries

Backend modules align with canonical domains:

- Identity & Access;
- Organization & Context;
- Master Data;
- Sales/POS;
- Payments & Receivables;
- Inventory;
- Transfers;
- Purchasing & Payables;
- Delivery;
- Returns;
- Daily Cash;
- Approvals & Policy;
- Reporting;
- Public Catalog;
- Migration & Cutover;
- Audit, Idempotency, and Outbox.

Modules expose application-service ports. A module may not reach through another module to mutate its tables. Cross-domain posting is orchestrated by one application command using one shared database transaction where the locked atomic boundary requires it.

### 5.3 Data and contract model

- PostgreSQL canonical tables and ledgers remain the source of truth.
- Kysely is a query compiler/type layer, not a schema authority.
- SQL migrations implement approved Lock Database deltas exactly.
- OpenAPI 3.1 source files are the machine-readable API authority.
- Generated clients/types are reproducible outputs and contain no business logic.
- Cache, search/read projections, queues, objects, staging, and exports are derived, temporary, or binary stores.
- Money, quantity, conversion, cost, rates, and balances cross the API as locked decimal strings.

### 5.4 Command transaction model

Every locked command must:

1. authenticate actor and resolve trusted company/context;
2. enforce effective role/permission/ALLOW/DENY/resource scope;
3. claim/check idempotency;
4. validate expected version/state and lock affected rows in deterministic order;
5. re-evaluate server business rules and totals;
6. atomically write source document, immutable ledger/posting effects, caches/balances, approvals where applicable, audit, idempotency result, and outbox;
7. commit before any external queue/object/provider call;
8. return the locked envelope, version, and ETag.

Queue redelivery, database deadlock/serialization retry, and lost responses must remain safe and deterministic.

## 6. Deployment model

### 6.1 Reference production platform — CONFIG, not LOCKED

The preferred deployment candidate is Google Cloud in Jakarta. This provider choice is CONFIG and is not a LOCKED consequence of this ADR:

- Cloud Run for public web, operations web, API, dispatcher, and workers;
- Cloud SQL for PostgreSQL with private connectivity and production HA;
- Cloud Storage for private objects and controlled public renditions;
- Cloud Tasks and Cloud Scheduler for asynchronous/scheduled work;
- Eventarc-triggered malware scanning for quarantined uploads;
- Secret Manager and KMS for secrets and keys;
- Artifact Registry and Terraform-managed infrastructure;
- Cloud Logging, Monitoring, Trace, and an error-monitoring integration.

API minimum instances and database connection limits must be sized for predictable POS latency. Public web may autoscale and use CDN/read caching more aggressively.

### 6.2 Environment isolation

- Local uses containerized PostgreSQL, object-storage-compatible development service, scanner, and queue adapters/test doubles.
- Staging and production use separate cloud projects/accounts, VPCs, databases, buckets, queues, service accounts, secrets, signing keys, DNS, and telemetry destinations.
- Production artifacts are promoted from staging; production is not built from a developer machine.
- Production never runs demo seeds and never receives unsanitized lower-environment data.
- Backup, point-in-time recovery, restore, and disaster-recovery exercises are go-live gates.

## 7. Security model

- Application-owned identity uses short-lived signed bearer access tokens and opaque rotating refresh-token families.
- The exact additive persistence and AUTH-01..06 transport reconciliation are LOCKED in [TECHNICAL_CONTRACT_ADDENDUM_v1.0](TECHNICAL_CONTRACT_ADDENDUM_v1.0.md).
- Refresh secrets are never placed in local storage, logs, audit JSON, URLs, or ordinary API response bodies; the proposed browser transport is a Secure HttpOnly host-only cookie.
- RBAC, explicit DENY, effective dates, and company/branch/warehouse/counter scope are always enforced server-side, including workers, exports, and migration actions.
- Business API endpoints accept bearer authentication only; cookie credentials are limited to auth refresh/logout paths with CSRF protection.
- CORS is exact-origin and deny-by-default. HTTPS, HSTS, restrictive CSP, frame protection, content-type protection, rate limits, and forwarded-header sanitization are mandatory.
- Passwords use Argon2id with per-password salt, versioned parameters, and a separately managed pepper. MFA baseline is TOTP plus single-use recovery codes.
- Secrets and cryptographic keys use managed secret/KMS services with service identity and rotation.
- Uploads use allowlists, MIME/magic validation, size/decompression limits, quarantine, malware scanning, and signed authorization.
- Structured telemetry uses centralized redaction. Immutable business/security audit remains separate from operational logs.

## 8. Testing model

| Layer | Required evidence |
|---|---|
| Unit | Decimal/rounding, state policies, authorization, validation, idempotency, migration rules |
| Database | Real PostgreSQL constraints, transactions, row locks, isolation, rollback, ledger balance, audit/outbox atomicity |
| Integration | API modules with PostgreSQL and storage/queue/scanner adapters |
| API contract | OpenAPI 3.1 schema/lint, endpoint inventory, generated-client smoke, headers/errors/decimal strings |
| UI/component | Shared components, forms, tables, dialogs, loading/empty/error/denied/conflict states |
| E2E | Public, login/context, allowed/denied/wrong-scope, POS and operational commands, migration, printing preview |
| Accessibility | axe plus keyboard, focus, labels, screen reader, contrast, zoom, and touch target checks |
| Performance | Public reads, search, POS, concurrent commands, outbox age/throughput, imports, exports/reports |
| Security | Auth rotation/reuse, CSRF/CORS, rate limits, object authorization, tenant isolation, redaction |
| Recovery | Empty build, upgrade path, backup restore, point-in-time recovery, queue replay, projection rebuild |

No slice is complete from UI happy-path evidence alone.

## 9. Operational consequences

### 9.1 Positive

- One primary implementation language lowers cross-layer coordination cost.
- Separate public/operations deployables protect trust and performance boundaries without creating separate products.
- Modular monolith preserves atomic posting while allowing later extraction at proven boundaries.
- SQL-first PostgreSQL and contract-first OpenAPI keep locks visible and reviewable.
- Managed infrastructure avoids initial Kubernetes/cluster administration.
- A monorepo allows contract, SQL, API, generated client, UI, tests, and docs to change in one review.

### 9.2 Costs

- Five deployable roles require consistent release, correlation, and alerting.
- Application-owned authentication creates security-critical persistence and test obligations.
- Node.js numeric safety requires enforced decimal abstractions and prohibited coercions.
- Cloud Run autoscaling requires deliberate database pool and minimum-instance limits.
- Browser/thermal/dot-matrix printing requires real hardware certification.
- Managed cloud services introduce provider dependence and recurring baseline cost.

## 10. Risks and controls

| Risk | Control |
|---|---|
| Floating-point corruption | Decimal strings, decimal library, lint rules, DB/API contract tests |
| OpenAPI drift | Contract-first 3.1 source, route/schema diff, generated-client smoke |
| Framework hides transaction boundary | Explicit transaction context and atomic database tests |
| Module erosion | Dependency rules, public module surfaces, architecture tests |
| Cross-tenant exposure | Trusted tenant context, scoped SQL predicates, DENY tests, non-enumerating errors |
| Duplicate/replayed command | Idempotency table, request hash, deterministic replay, outbox consumer dedupe |
| Refresh-token theft/reuse | Hashed opaque tokens, lineage, family revocation, secure cookie, audit/alerts |
| Database connection exhaustion | Bounded pools, concurrency limits, autoscaling caps, metrics/load tests |
| Stale public content after unpublish | Tenant/version cache keys, invalidation event, cache-bypass safety check |
| Malicious/oversized file | Quarantine, validation, decompression limits, scanner, private objects |
| Migration contaminates canonical data | Staging-only parse, approval, transactional commit, external IDs, reconciliation |
| Vendor outage/lock-in | Adapters, OCI containers, Terraform, canonical PostgreSQL, tested export/restore |
| Printer incompatibility | Device matrix, print fixtures, browser fallback, optional reviewed local bridge |

## 11. Reversal and migration considerations

- Before scaffold, reversal is documentation-only: reject or replace this ADR.
- After scaffold but before business implementation, changing backend runtime is expensive but feasible because OpenAPI and SQL contracts are technology-neutral.
- After vertical slices exist, runtime reversal requires parallel implementation, generated-client compatibility, database contract tests, and cutover; therefore final Gate 0 approval is required first.
- PostgreSQL schema remains portable across managed PostgreSQL providers when provider-specific extensions are avoided or isolated.
- Object storage and queue access use ports/adapters; object keys and event payloads remain provider-neutral.
- A cloud-provider migration requires exporting/restoring PostgreSQL, copying verified objects, draining/replaying outbox/tasks, rotating secrets/keys, DNS cutover, and reconciliation evidence.
- Breaking API behavior still requires `/api/v2`; a technology migration cannot justify changing `/api/v1` semantics.
- Database changes remain forward-only. Operational rollback uses application rollback only when schema-compatible, otherwise restore/forward-fix procedures and reconciliation.

## 12. LOCKED decisions versus CONFIG/TBD

### 12.1 ACCEPTED — LOCKED decisions

The following decisions are binding from 2026-09-13:

- TypeScript modular monolith.
- Next.js public and operations applications.
- Node.js LTS, NestJS, and Fastify API runtime.
- PostgreSQL, Kysely, `node-postgres`, SQL-first forward-only migrations.
- Contract-first OpenAPI 3.1 and generated TypeScript client.
- Separate public/operations hosts and deployables with one canonical database/API.
- Application-owned auth/session/token persistence under the active Technical Contract Addendum.
- Transactional outbox plus managed task workers.
- Private object storage with quarantine and malware scanning.
- pnpm/Turborepo monorepo, infrastructure as code, and OpenTelemetry observability.
- Provider-neutral OCI deployables and adapters; exact cloud products remain CONFIG.

LOCKED architecture decisions cannot be changed through environment configuration. A replacement requires a superseding ADR and compatibility/migration plan.

### 12.2 CONFIG

| ID | Item | Constraint |
|---|---|---|
| ADR-CFG-01 | Exact package patch versions | Pin supported security releases at scaffold time |
| ADR-CFG-02 | Exact supported PostgreSQL major/minor | Baseline major is 17; a newer supported major may be selected before scaffold only after driver/provider/backup/restore verification |
| ADR-CFG-03 | Exact hostnames and DNS ownership | Must comply with approved hostname contract |
| ADR-CFG-04 | Cloud project/account names and CI provider | Staging/production must remain isolated |
| ADR-CFG-05 | Auth TTLs, rate limits, MFA policy, session limits | Follow addendum bounds and security approval |
| ADR-CFG-06 | Cache TTLs, worker retry/backoff, schedule times | Cannot weaken unpublish, idempotency, or reconciliation guarantees |
| ADR-CFG-07 | File/image sizes, formats, renditions, retention | Must preserve quarantine and public/private classification |
| ADR-CFG-08 | RPO/RTO, backup retention, DR topology | Must be approved before production readiness |
| ADR-CFG-09 | Printer/browser/OS/device matrix | Must be validated before POS/printing acceptance |
| ADR-CFG-10 | Need for a signed local print bridge | Requires operations and security approval |

CONFIG values may use documented test fixtures during development, but production-effective values must be approved at their stated gate. CONFIG cannot change a canonical state, permission meaning, transaction boundary, tenant rule, or locked API behavior.

### 12.3 Future TBD and resolved decisions

| ID | Status | Item | Gate |
|---|---|---|---|
| ADR-TBD-01 | **RESOLVED — LOCKED** | Primary accountable Technical Owner and development/staging/pilot primary on-call: Musa Abdullah Muhammad | Resolved for F0-A on 2026-09-13 |
| ADR-TBD-02 | **RESOLVED — LOCKED** | State/enum conflicts DEC-001..DEC-011 | Owner approved Option A for every item; canonical contract is in the active Technical Contract Addendum |
| ADR-TBD-03 | **FUTURE TBD — NOT BLOCKER-F0A** | Production backup/on-call rotation | May be defined before production go-live; no additional maintainer may be assumed until explicitly recorded |

### 12.4 Technical ownership and escalation

**Primary accountable Technical Owner:** Musa Abdullah Muhammad  
**Development/staging/pilot primary on-call:** Musa Abdullah Muhammad

The Technical Owner is responsible for:

- approving technical ADR changes;
- approving contract changes affecting database, API, security, or runtime;
- approving production migrations and rollback plans;
- reviewing unresolved technical blockers;
- approving deployment to staging, pilot, and production;
- owning incident escalation during development and pilot.

Production backup/on-call rotation may be defined before production go-live. Until an explicit governance record names additional maintainers and their scope, no additional maintainer, backup, delegate, or on-call participant may be assumed.

## 13. Approval and execution conditions

ADR-0001 is ACCEPTED. Any reversal requires a superseding ADR under Section 11.

Acceptance of ADR-0001 did not itself authorize implementation. The Technical Contract Addendum is active, Gate 0 is closed, and the Product Owner explicitly authorized the F0-A Secure Tenant Context Spine implementation slice on 2026-09-13. That authorization is limited to F0-A. ADR-TBD-01 is resolved; ADR-TBD-03 is a production go-live concern and does not block F0-A.
