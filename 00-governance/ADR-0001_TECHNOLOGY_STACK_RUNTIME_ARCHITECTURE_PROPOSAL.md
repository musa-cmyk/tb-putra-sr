# ADR-0001 — Technology Stack & Runtime Architecture

## TB Putra SR Unified Retail & Distribution System

**Status:** Superseded Draft — retained as the evaluation record for [ADR-0001 Proposed Final](ADR-0001_TECHNOLOGY_STACK_RUNTIME_ARCHITECTURE.md)  
**Date:** 2026-09-13  
**Decision owners:** TB Putra SR product owner and technical owner  
**Scope:** Gate 0 only; no application implementation or repository scaffold is authorized by this ADR proposal  
**Supersedes:** None  

## 1. Context and authoritative constraints

This proposal selects a runtime architecture capable of implementing the existing product contract. It does not reinterpret or weaken locked business behavior.

The following repository documents are authoritative for this decision:

- [AI_CONTEXT.md](../AI_CONTEXT.md)
- [PRD_FINAL.md](../08-prd/PRD_FINAL.md)
- [Business Rules v0.1](../03-business-rules/04-Business_Rules_v0.1_TB_Putra_SR.md)
- [Lock Database v0.1](../04-database/05-Lock%20Database%20v0.1%20TB%20Putra%20SR.md)
- [Lock API v0.1](../05-api/06-Lock%20API%20v0.1%20TB%20Putra%20SR.md)
- [Wireframe v0.1](../06-wireframe/07-Wireframe%20v0.1%20TB%20Putra%20SR.md)
- [Acceptance Criteria v0.1](../07-acceptance-criteria/08-Acceptance%20Criteria%20v0.1%20TB%20Putra%20SR.md)
- [Feature Matrix and System Blueprint v0.1](../01-feature-matrix/02-Feature%20Matrix%20and%20System%20Blueprint%20v0.1%20TB%20Putra%20SR.md)
- [PUBLIC_WEB_ADDENDUM_v1.0](PUBLIC_WEB_ADDENDUM_v1.0.md)
- [MIGRATION_CUTOVER_ADDENDUM_v1.0](MIGRATION_CUTOVER_ADDENDUM_v1.0.md)
- The approved per-module workflows under `02-workflows/`

Amendments override earlier documents only inside their explicit scope. Conflicts outside that scope remain unresolved and are not silently decided here.

### 1.1 Non-negotiable architecture invariants

Every evaluated option must preserve all of the following:

1. PostgreSQL-compatible canonical database using locked UUID, `timestamptz`, and exact `numeric` scales.
2. REST/JSON API under `/api/v1`, described and validated as OpenAPI 3.1.
3. Money, quantity, conversion, and cost values represented as locked decimal strings at the API boundary; no binary floating-point business calculations.
4. Server-side authentication, explicit ALLOW/DENY RBAC, and company/branch/warehouse/counter scope enforcement.
5. `version_no` optimistic concurrency exposed through `ETag`/`If-Match` or `expected_version`.
6. Idempotency on all contractually required creates, commands, payments, posting operations, and callbacks.
7. One database transaction for each command's atomic posting boundary, including immutable documents/ledgers, audit, and transactional outbox.
8. At-least-once background delivery with consumer deduplication by event ID.
9. One canonical operational data model. Public catalog projections, caches, search indexes, migration staging, reporting projections, and exports are derived or temporary—not competing sources of truth.
10. Public website, internal administration, POS, and driver UI remain parts of one product architecture while retaining different trust boundaries and deployment needs.
11. Migration staging, validation, preview, approval, canonical commit, reconciliation, cutover, rollback decision support, and evidence retention.
12. Posted transactions, ledgers, approval actions, and audit records remain immutable. Corrections use locked reversal, void, or compensating behavior.

## 2. Common target shape

All three viable options use a **modular monolith first**, not premature microservices. Module boundaries follow canonical business domains and transaction boundaries. Public web, internal web, API, and workers are separate deployables from one product repository.

```text
Public users -> public-web -----------\
                                         -> /api/v1 -> modular domain services -> PostgreSQL
Staff/POS/driver -> operations-web ---/                     |                    (canonical truth)
                                                            +-> outbox_events
                                                            +-> audit_logs
                                                                    |
                                                                    v
                                                          dispatcher / workers
                                                            |       |       |
                                                        queue   object store  projections/cache
```

The public website and internal system use the same canonical Product/SKU/UOM/branch data and public publication fields. Public reads may use a derived cache or read model, but public clients never write canonical product or inventory data. Migration files and staging rows are isolated from canonical tables until an approved commit transaction.

Separate hosts are proposed so both locked root-route concepts can coexist without changing their behavior:

- public website: the company public hostname, with `/`, `/produk`, `/produk/{slug}`, `/kategori/{slug}`, `/tentang-kami`, `/kontak`, and `/lokasi`;
- internal operations: a restricted operations hostname, with its own `/` dashboard plus admin, POS, warehouse, purchasing, finance, delivery, and driver routes;
- API: a dedicated API hostname or same-origin reverse-proxied `/api/v1` route.

The exact hostnames remain CONFIG. Trusted hostname-to-company resolution still requires an explicit persistence/configuration contract; see Section 9.

## 3. Option 1 — TypeScript modular monolith

### 3.1 Architecture summary

- **Frontend:** Next.js 16 App Router, React, TypeScript.
- **Backend:** Node.js 24 LTS, NestJS 12 with the Fastify adapter, modular monolith.
- **Database:** PostgreSQL 17 initially; Kysely plus `node-postgres`; SQL-first migrations.
- **Contract:** contract-first OpenAPI 3.1 is authoritative and generates the web client.
- **Runtime topology:** `public-web`, `operations-web`, `api`, `worker`, and `outbox-dispatcher` containers.
- **Deployment:** Google Cloud Run in Jakarta, Cloud SQL for PostgreSQL, Cloud Storage, Cloud Tasks, Cloud Scheduler, Secret Manager, and Cloud observability services.

### 3.2 Frontend

- **Framework/runtime:** Next.js 16 on Node.js 24 LTS. Public pages use server rendering, controlled caching, metadata, structured data, and optimized images. Operational screens use Client Components only where interaction requires them.
- **Routing:** App Router in two frontend applications. Route groups separate public/catalog layouts from authenticated operational layouts. Host separation resolves the public `/` versus internal `/` dashboard collision without changing either route contract.
- **Component strategy:** a shared typed design-system package containing tokens, accessibility primitives, tables, form fields, dialogs, feedback, and print styles. Domain-specific components stay within their app/module; a large generic “all-purpose” component layer is avoided.
- **Forms/validation:** React Hook Form plus Zod for fast client feedback. Server/API validation remains authoritative. Decimal inputs stay strings and use shared parsing/display helpers that never coerce to JavaScript `number`.
- **State/data fetching:** generated OpenAPI client plus TanStack Query for authenticated operational data, mutations, retries, and invalidation. Next.js server data fetching is used for public SEO pages. Zustand or local reducers may hold ephemeral POS cart/UI state only; prices, totals, approval state, stock, and posting results always come from the API.
- **Responsive UI strategy:** public web is mobile-first and crawlable; internal admin is desktop-first but responsive; POS uses a touch-capable, keyboard/scanner-friendly focused shell; driver UI is mobile-first with large targets and resilient upload retry. Offline financial or stock posting is not introduced. Weak-connectivity handling may preserve an unposted local draft only when an explicit later contract permits it.

### 3.3 Backend

- **Runtime/framework:** Node.js 24 LTS, TypeScript strict mode, NestJS 12, Fastify HTTP adapter.
- **Module architecture:** modular monolith modules aligned to Identity & Access, Organization & Scope, Master Data, Sales/POS, Receivables & Payments, Inventory, Purchasing, Delivery, Returns, Daily Cash, Reporting, Public Catalog, Migration/Cutover, Audit, Idempotency, and Outbox. Cross-module calls use explicit application-service ports, not table access across arbitrary modules.
- **REST API:** Nest controllers expose only locked `/api/v1` resources and command endpoints. Guards enforce identity/context/permission/scope; interceptors handle request ID, idempotency, concurrency headers, response envelopes, and redaction. Command handlers call one transactional application service.
- **OpenAPI 3.1:** a contract-first `openapi.yaml`/split-schema tree is generated from the Lock API and amendments, linted against OpenAPI 3.1, and used to generate TypeScript clients and route/schema types. Runtime request/response schemas are validated with JSON Schema/Ajv. Framework-generated Swagger output is a diagnostic comparison, not the source of truth, because framework tooling must not downgrade or reinterpret the locked 3.1 contract.
- **Transactional boundaries:** a single `TransactionContext` is passed through each command handler. The handler locks/rechecks relevant rows, writes the document and immutable ledger effects, updates caches/balances, records audit, claims idempotency, and appends outbox events before commit. No queue call or object-storage call is inside the database transaction.

### 3.4 Database

- **Database:** managed PostgreSQL 17, current minor release, configured in UTC. PostgreSQL 18 may replace 17 only after driver, extension, backup, restore, and migration compatibility tests.
- **Query layer:** Kysely provides typed SQL composition; `node-postgres` owns connections and transactions. Complex posting, reconciliation, and reporting SQL may use reviewed parameterized SQL rather than force ORM entity behavior.
- **Migrations:** ordered, immutable, SQL-first migrations using dbmate (or an equivalent SQL-only runner selected at scaffold approval). CI applies them to an empty database and to a previous-release snapshot, then verifies locked constraints and indexes. Production migrations are forward-only with separately tested rollback/runbook steps where feasible.
- **Transactions:** explicit `BEGIN`/`COMMIT`/`ROLLBACK`; row locks and suitable isolation per use case; deterministic lock order for hot stock, cash, sequence, and receivable rows. Serialization/deadlock retries are bounded and reuse the same idempotency key.
- **Numeric/decimal:** PostgreSQL `numeric` values remain strings from the driver, are wrapped by a decimal library for calculations, and are serialized as locked decimal strings. Rounding policy is centralized per field scale. JavaScript `number`, `parseFloat`, and implicit coercion are prohibited for money, quantity, conversion, cost, tax, and balance calculations.
- **Optimistic concurrency:** updates include `WHERE id = ? AND version_no = ?`, increment `version_no` exactly once, and return the new ETag. Zero updated rows produce the locked `VERSION_CONFLICT` response. Posting commands also revalidate state under database locks.

### 3.5 Authentication and identity

- **Ownership decision:** option 1 uses **(b) an additive application database contract** for refresh-token/session persistence. It does not pretend the existing `users` table is sufficient.
- **Login/session:** `POST /api/v1/auth/login` validates the existing application user, account status, and password; sensitive flows apply step-up MFA. Authentication issues a short-lived application access token and one opaque refresh token associated with a server-side session and token family.
- **Access token:** signed, short-lived, audience-restricted JWT containing stable identity and minimal context claims. Effective role, permission, ALLOW/DENY, and resource scope are still checked server-side; token claims are not the canonical authorization database.
- **Rotating refresh family:** only a strong hash of each opaque refresh token is persisted. A successful refresh consumes the presented token and creates its successor in the same transaction.
- **Reuse detection:** presenting a consumed/replaced/revoked token marks the complete family compromised, revokes active descendants, records security audit, and requires reauthentication. Concurrent legitimate refreshes use a narrowly configured grace rule only if explicitly approved as CONFIG.
- **MFA:** TOTP is the v0.1 baseline; recovery codes are single-use and hashed. MFA secrets are envelope-encrypted with KMS-managed keys. WebAuthn can be added later; SMS is not the default factor.
- **Password hashing:** Argon2id with per-password salt, a KMS/Secret-Manager pepper, versioned parameters, and rehash-on-login. Parameters are benchmarked against production resources before approval.
- **Session revocation:** logout revokes the current family; administrators can revoke all sessions for a user; password reset, account disablement, suspected reuse, and security-epoch change revoke all relevant families. Short access-token TTL bounds residual access; sensitive commands may also check the current security epoch/session state.
- **Browser storage:** refresh tokens are delivered only in `Secure`, `HttpOnly`, appropriately `SameSite` cookies. Access tokens are kept in memory and sent as bearer tokens. Raw refresh tokens are never logged or stored in local storage.
- **Required additive contract:** `auth_sessions`, `refresh_token_families`, `refresh_tokens`, `mfa_factors`, and `mfa_recovery_codes` (or an approved normalized equivalent) must be added to Lock Database before F0-A. Their constraints, retention, audit events, revocation behavior, and API representation must be locked first.

### 3.6 Authorization

- Application DB tables remain canonical for users, roles, permissions, assignments, and scopes.
- Authorization computes the intersection of authenticated identity, effective-dated assignments, role permissions, explicit scope entries, selected context, and resource ownership. Explicit DENY always wins.
- A single policy-enforcement service is used by controllers, application services, export jobs, migration jobs, and workers. UI visibility is convenience only.
- Company comes from verified identity/effective contexts; request bodies cannot override it. Branch/warehouse/counter headers are validated for both assignment and entity relationship.
- Collection queries are scope-filtered in SQL, and detail/command operations perform the same scope predicate. Out-of-scope and not-found responses remain non-enumerating.

### 3.7 Background processing

- Every business event is inserted into locked `outbox_events` in the same transaction as its canonical change.
- An outbox dispatcher leases unpublished rows using `FOR UPDATE SKIP LOCKED`, sends a task carrying `event_id`, and records dispatch attempts. Cloud Tasks is the execution queue; workers remain idempotent.
- Retry uses exponential backoff with jitter, maximum attempts, retryable/non-retryable classification, and a dead-letter/operations review path.
- Deduplication uses `event_id` for event consumers and the locked operation/idempotency scope for commands. A queue acknowledgement never determines business truth.
- Cloud Scheduler invokes authenticated scheduled-job entry points for report generation, publication refresh, housekeeping, reconciliation reminders, and retention tasks. Schedules are CONFIG.

### 3.8 File and object storage

- Google Cloud Storage private buckets hold product originals, generated product renditions, attachments, migration inputs, evidence, and exports. Only deliberately public/cached product renditions may be exposed through CDN; originals remain private.
- Metadata and canonical ownership remain in PostgreSQL; object keys are opaque UUID-based paths. Downloads use short-lived signed URLs after server authorization.
- Uploads first enter a quarantine bucket. The service enforces allowlisted extension, MIME and magic-byte agreement, size/count limits, normalized filenames, and content-type-specific parsing limits.
- An Eventarc-triggered scanner runs ClamAV in Cloud Run. Clean files are promoted to the private accepted bucket; suspicious/failed scans remain quarantined and cannot be parsed or downloaded by ordinary users.
- XLSX/CSV migration files are parsed as data only. Formula results are not executed, macros/embedded objects are rejected or quarantined, ZIP expansion is bounded, hashes are recorded, and export files have retention/authorization policies.

### 3.9 Migration import

- XLSX uses ExcelJS in streaming mode where appropriate; CSV uses a streaming RFC-compatible parser; JSON and manifest ZIP use schema validation and bounded archive extraction.
- Upload creates `migration_batches`/`migration_files`; parsing populates staging rows without canonical writes.
- Validation workers apply schema, type, required-field, duplicate, reference, scope, decimal, and business-rule checks and persist row-level results.
- Preview is generated from immutable validated staging plus mapping versions; counts and control totals are reproducible.
- Approval records the approver and approved snapshot/hash. Canonical commit runs server-side in bounded transactions by dependency group, uses `external_identifiers`, idempotency, audit, and outbox, and cannot bypass normal canonical constraints.
- Reconciliation compares approved source totals/counts/hashes with committed canonical results and produces signed evidence. Cutover remains a controlled branch-level process with dry run, readiness checks, freeze, final import, reconciliation, go/no-go, and documented rollback decision.

### 3.10 PDF and printing

- A shared document-template package renders semantic HTML from server-approved document snapshots. Headless Chromium/Playwright produces A4 PDFs for invoices, purchase orders, goods receipts, delivery notes, and reports.
- PDF generation is asynchronous for large reports; output is stored privately and exposed through an authorized expiring link. Templates carry document/version identifiers and audit-friendly timestamps.
- POS receipts use a dedicated 58/80 mm print stylesheet and browser printing first. A signed local print bridge for ESC/POS or silent kiosk printing is permitted only after actual printer/device validation and threat review.
- Dot-matrix output uses fixed-width, pagination-aware templates and tested Windows/Linux print-driver paths. Browser-only printing cannot guarantee silent printing, paper cutting, drawer control, or exact dot-matrix behavior.
- Server-side totals and canonical snapshots drive every print; the browser never recalculates official values.

### 3.11 Testing

- **Unit:** domain calculations, state transitions, permission policies, decimal rounding, idempotency decisions, and migration rules with Vitest.
- **Database:** real PostgreSQL via Testcontainers; constraint, trigger, row-lock, isolation, ledger balance, outbox atomicity, and rollback tests.
- **Integration:** API/module integration against PostgreSQL, object-storage/queue adapters, and malware-scan states.
- **API contract:** OpenAPI 3.1 lint/schema validation, route inventory against locked endpoint IDs, request/response conformance, error/headers/decimal-string tests, and generated-client smoke tests.
- **UI/component:** React Testing Library and Storybook interaction tests for the shared design system and critical states.
- **E2E:** Playwright journeys for public catalog, login/context, RBAC/DENY, POS, stock/purchasing/payment/delivery flows, migration dry run/commit/reconcile, and printing preview.
- **Accessibility:** automated axe checks plus keyboard, focus, contrast, zoom, screen-reader labels, and touch-target manual checks.
- **Performance/load:** k6 for public reads, product search, POS hot paths, concurrent posting/idempotency, outbox throughput, large imports, and report jobs. Performance tests use realistic PostgreSQL data distribution and defined SLOs.

### 3.12 Infrastructure and deployment

- Containers deploy to Cloud Run in `asia-southeast2` (Jakarta). The API keeps a small minimum instance count for predictable POS latency; public web may autoscale more aggressively.
- Cloud SQL for PostgreSQL uses private connectivity, high availability in production, automated backups, point-in-time recovery, and tested cross-region export/restore procedures.
- Cloud Storage provides versioning/lifecycle policies. Cloud Tasks, Scheduler, Eventarc, Secret Manager, KMS, Artifact Registry, Cloud Logging, Cloud Monitoring, and Trace provide managed supporting services.
- Infrastructure is declared with Terraform. CI builds immutable images, scans dependencies/images, runs all contract/database/security tests, and deploys first to staging. Production promotion uses the same artifact with manual approval and migration/runbook checks.
- Staging and production use separate cloud projects/accounts, databases, buckets, queues, secrets, service accounts, DNS, and auth keys. No production data or secrets are copied to lower environments.
- Backup/restore and disaster-recovery exercises are mandatory before go-live. RPO/RTO, retention, regional failover method, and restore ownership remain CONFIG.

### 3.13 Observability

- Structured JSON logs include timestamp, service, environment, level, request ID, correlation/trace ID, actor ID where allowed, company/context IDs, endpoint/operation ID, status, duration, and safe error code.
- `X-Request-Id` is accepted or generated at ingress and propagated through API, SQL diagnostics, outbox, tasks, worker logs, exports, and audit references.
- OpenTelemetry instruments HTTP, PostgreSQL, queue dispatch/consume, object storage, and critical command spans. Metrics cover latency/error/saturation, DB pool, lock waits, idempotency conflicts, outbox age, job retries, migration errors, and reconciliation variances.
- Error monitoring captures stack traces with release/environment tags and redaction. Alerts target actionable SLO or invariant failures.
- Security/business audit remains in immutable `audit_logs`, with stricter access and retention than operational logs. Logs do not replace audit and audit does not become high-volume debug logging.

### 3.14 Security

- HTTPS is mandatory externally and for service-to-service traffic. TLS termination proxies sanitize forwarded headers.
- Bearer-authenticated business endpoints do not use ambient cookies. Cookie-bearing auth refresh/logout endpoints enforce `SameSite`, trusted `Origin`/`Referer`, and CSRF tokens. Public anonymous endpoints are read-only.
- CORS is deny-by-default with exact public/operations origins per environment; wildcard origins with credentials are prohibited.
- Security headers include a restrictive CSP, HSTS, `frame-ancestors`, `X-Content-Type-Options`, Referrer Policy, and Permissions Policy. Nonces/hashes are used when scripts require them.
- Rate limits are layered by IP, identity, company, endpoint, and risk. Login, refresh, MFA, public search, upload, export, and expensive reports have distinct policies.
- Secrets and encryption keys live in Secret Manager/KMS and are injected at runtime through service identity. No secrets enter source control, images, frontend bundles, logs, or export files.
- Central redaction removes passwords, access/refresh tokens, cookies, MFA secrets/recovery codes, connection strings, signed URLs, raw uploaded sensitive content, and sensitive customer fields from telemetry.

### 3.15 Developer experience

- **Repository:** pnpm workspace plus Turborepo monorepo. One pull request can atomically change SQL migration, OpenAPI contract, API implementation, generated client, UI, and tests.
- **Local development:** pinned Node.js toolchain and Docker Compose for PostgreSQL, object-storage-compatible local service, ClamAV, and queue adapter/test doubles. Cloud-specific adapters have contract tests.
- **Quality:** TypeScript strict, ESLint and Prettier (or one approved Biome configuration), dependency boundaries, unused-export checks, conventional commits, and pre-commit checks that remain reproducible in CI.
- **Database reset/seed:** scripted reset applies all SQL migrations and deterministic reference/demo seeds. Production never runs demo seeds. Test factories use valid locked state transitions.
- **Generated clients:** OpenAPI 3.1 generates TypeScript types/client; generated output is reproducible and checked for drift. Business logic is never generated.
- **AI-assisted development:** root and module `AGENTS.md` files describe locks and allowed boundaries; small context-friendly modules, generated types, schema/contract tests, and deterministic commands make Codex changes reviewable.

### 3.16 Option 1 assessment

| Dimension | Assessment |
|---|---|
| Advantages | One language across web/API/worker; strong Next.js public SEO and operational UI; clear Nest module/guard/interceptor model; SQL-first access protects locked schema; fast feedback and broad tooling. |
| Disadvantages | JavaScript numeric coercion is dangerous without strict decimal rules; Nest/OpenAPI tooling cannot be trusted as the sole 3.1 source; Node dependency surface requires disciplined patching. |
| Implementation complexity | **Medium-high.** Product rules are intrinsically complex, but one-language delivery reduces coordination cost. |
| Operational complexity | **Medium.** Five logical deployables, but managed Cloud Run/Cloud SQL/Tasks/Storage avoid cluster operations. |
| Long-term maintenance | **High suitability** if package upgrades, module boundaries, SQL review, and generated-contract drift checks are enforced. |
| Small internal team | **Best of the three.** Shared TypeScript skills and one monorepo reduce handoffs. |
| AI-assisted with Codex | **Best of the three.** Strong static types, compact feedback loops, contract generation, and one language across most changes. |
| Locked DB/API compatibility | **High**, conditional on contract-first OpenAPI 3.1 and the strict decimal/SQL transaction rules above. |
| Deployment cost/complexity | **Low-to-medium** relative to scope; serverless containers plus managed stateful services, with non-zero baseline cost for HA database and minimum API instances. |
| Major risks | Accidental floating-point use; framework decorators drifting from locked OpenAPI; oversized modules; connection exhaustion under autoscaling; local-auth security defects; browser/printer variance. |

## 4. Option 2 — Next.js plus ASP.NET Core modular monolith

### 4.1 Architecture summary

- **Frontend:** Next.js 16/React/TypeScript, using the same split public/operations strategy as Option 1.
- **Backend:** .NET 10 LTS, ASP.NET Core controllers/minimal APIs, C# modular monolith.
- **Database:** PostgreSQL 17, Npgsql, EF Core for ordinary aggregates, and Dapper/reviewed SQL for posting, ledger, and reporting hot paths.
- **Contract:** OpenAPI 3.1 generated at build time and checked against the locked contract.
- **Deployment:** the same GCP managed runtime topology, using Linux containers.

### 4.2 Frontend

- Next.js App Router, two frontend applications, shared TypeScript design system, and separate public/operations hosts.
- React Hook Form plus Zod; generated C#-independent TypeScript API client; TanStack Query for operational data; Next server rendering/caching for public catalog.
- Admin, POS, and driver responsive behavior is identical in intent to Option 1. There is no Blazor dependency, avoiding a second browser component system.

### 4.3 Backend

- .NET 10 LTS with ASP.NET Core. Each business module has API, Application, Domain, and Infrastructure boundaries within one deployable.
- Controllers/minimal APIs implement `/api/v1`; middleware/endpoint filters handle request IDs, token validation, idempotency, context, ETag, error envelopes, and redaction.
- .NET 10 can generate OpenAPI 3.1 at build time. CI compares operation IDs, paths, schemas, headers, decimal strings, and errors with the locked contract; contract-first source files remain the adjudicator if code generation differs.
- Application command handlers own one explicit Npgsql/EF transaction; no ambient distributed transaction is used. Posting SQL and outbox/audit writes share the same connection and transaction.

### 4.4 Database

- Managed PostgreSQL 17 and SQL-first migrations. EF Core migrations may generate a draft, but committed migration SQL is reviewed and locked; automatic schema mutation in production is prohibited.
- EF Core/Npgsql handle common aggregates; Dapper or parameterized Npgsql SQL handles ledger posting, bulk staging, reconciliation, and performance-sensitive reports.
- C# `decimal` is used for values within its supported range, with explicit scale/rounding and JSON string converters. Database `numeric(19,s)` remains authoritative.
- `version_no` is configured as an optimistic concurrency token and still enforced by explicit update predicates for commands. Database locks and isolation rules match Option 1.

### 4.5 Authentication and identity

- Uses **(b) additive application database persistence**, preserving AUTH-01/02/03 semantics.
- Existing `users` is adapted rather than importing the full default ASP.NET Identity schema. The same explicit session/family/token/MFA tables proposed in Option 1 are required.
- Short-lived signed bearer JWT, opaque rotating refresh tokens, family reuse detection, Argon2id, TOTP, encrypted secrets, recovery codes, administrative revocation, security epoch, and secure HttpOnly refresh cookie follow the same rules.
- ASP.NET authentication middleware provides primitives, but business RBAC/scope remains the TB Putra SR database contract, not framework roles/claims.

### 4.6 Authorization

- Custom policy handlers call one application authorization service that implements effective-dated roles, permission, explicit DENY, and company/branch/warehouse/counter scope.
- Query filters and command predicates enforce scope in the database. Controller attributes alone are insufficient.
- Worker, export, and migration execution reconstruct and validate actor/system authority rather than bypassing authorization.

### 4.7 Background processing

- Locked PostgreSQL outbox plus a hosted dispatcher; Cloud Tasks and separate .NET worker containers perform work.
- Event ID/operation-key deduplication, bounded exponential retry, dead-letter review, and Cloud Scheduler match Option 1.
- Hangfire/Quartz are not required initially; adding either would introduce another persistence/operational contract and requires a later decision.

### 4.8 File and object storage

- Private Cloud Storage, signed URLs, quarantine/accepted/export buckets, metadata in PostgreSQL, Eventarc plus ClamAV scanning, type/magic/size limits, encryption, and retention match Option 1.
- ASP.NET streaming upload/download APIs reduce API memory pressure. Images use a controlled server-side processing library with decompression and pixel limits.

### 4.9 Migration import

- ClosedXML/Open XML SDK for XLSX, CsvHelper for CSV, `System.Text.Json`/JSON Schema-compatible validators for JSON, and bounded ZIP processing.
- The same staged batch/file/mapping/row flow, preview hash, approval, dependency-ordered canonical commit, external identifier mapping, reconciliation, and cutover evidence applies.
- Bulk operations use PostgreSQL COPY through Npgsql where safe, but COPY never bypasses staging validation or canonical constraints.

### 4.10 PDF and printing

- Razor/HTML templates plus Playwright for .NET produce A4 PDFs; asynchronous reports use workers and private object storage.
- Browser receipt and dot-matrix approaches, device validation, and possible signed local print bridge are identical to Option 1.

### 4.11 Testing

- xUnit for unit/integration, Testcontainers for real PostgreSQL, WebApplicationFactory for API integration, and architecture tests for module boundaries.
- OpenAPI 3.1 build validation and generated TypeScript client smoke tests provide contract coverage.
- React Testing Library, Storybook, Playwright, axe, and k6 cover frontend, E2E, accessibility, and load. Database concurrency/idempotency/outbox tests remain mandatory.

### 4.12 Infrastructure and deployment

- Same Cloud Run, Cloud SQL, Storage, Tasks, Scheduler, Secret Manager/KMS, Artifact Registry, Terraform, staging isolation, backup/PITR, and DR model as Option 1.
- .NET containers may have different memory/cold-start profiles; API minimum instances remain appropriate for POS.

### 4.13 Observability

- Serilog structured JSON, ASP.NET request logging, OpenTelemetry .NET, metrics/traces, correlation propagation, error monitoring, and Cloud Operations export.
- Audit separation and sensitive-field redaction remain identical to Option 1.

### 4.14 Security

- ASP.NET Data Protection is used only for suitable framework artifacts; JWT signing, refresh hashing, MFA encryption, and peppers use separately managed keys.
- Exact CORS allowlists, CSRF on cookie auth endpoints, bearer-only business APIs, TLS, security headers, tiered rate limits, Secret Manager/KMS, and centralized redaction match Option 1.

### 4.15 Developer experience

- pnpm/Turborepo manages web packages; a `.sln` manages API/worker modules. Root task orchestration runs both ecosystems.
- `dotnet format`, analyzers, nullable reference types, ESLint/Prettier, TypeScript strict, SQL lint/review, and reproducible generated clients run in CI.
- Docker Compose provides local dependencies; database reset/seed is a .NET CLI/tool plus SQL migrations.
- Codex works well with C# and TypeScript, but cross-language changes require more context and two toolchains than Option 1.

### 4.16 Option 2 assessment

| Dimension | Assessment |
|---|---|
| Advantages | Mature transaction/concurrency primitives; native decimal type; .NET 10 built-in OpenAPI 3.1 generation; strong tooling, performance, and long LTS support. |
| Disadvantages | Two application languages/ecosystems; EF plus SQL boundary needs discipline; default Identity/roles cannot be adopted blindly; more verbose cross-stack work. |
| Implementation complexity | **High.** Robust backend primitives offset the cost of two stacks. |
| Operational complexity | **Medium.** Similar managed infrastructure; Linux containers are straightforward. |
| Long-term maintenance | **High suitability** for a team with strong .NET capability and explicit LTS upgrades. |
| Small internal team | **Good** if C# expertise already exists; otherwise the split raises staffing risk. |
| AI-assisted with Codex | **Very good**, but generated API/client and domain changes span C# plus TypeScript. |
| Locked DB/API compatibility | **Very high**, especially for decimal and OpenAPI 3.1; EF conventions must not alter locked schema. |
| Deployment cost/complexity | **Low-to-medium**, broadly equal to Option 1; slightly larger images/memory may affect cost. |
| Major risks | Accidental default Identity schema/claim authorization; EF-generated schema drift; dual query-layer inconsistency; two-language ownership bottleneck. |

## 5. Option 3 — Next.js plus Kotlin/Spring Boot modular monolith

### 5.1 Architecture summary

- **Frontend:** Next.js 16/React/TypeScript with the same public/operations split.
- **Backend:** Kotlin on Java 25 LTS, current supported Spring Boot 4 line, modular monolith.
- **Database:** PostgreSQL 17, jOOQ for typed SQL, Flyway SQL migrations.
- **Contract:** contract-first OpenAPI 3.1 with generated server interfaces/types and independent conformance validation.
- **Deployment:** the same GCP container and managed-service topology.

### 5.2 Frontend

- Next.js App Router, shared design system, generated TypeScript REST client, React Hook Form/Zod, TanStack Query, and the same public/admin/POS/driver responsive strategy as Options 1 and 2.
- Public pages use server rendering/caching; interactive operational screens remain API-driven and never become authoritative for totals or state.

### 5.3 Backend

- Kotlin/Spring Boot modular monolith, with packages and dependency rules per domain. Spring Modulith may verify boundaries, but does not introduce separate services.
- Spring MVC REST controllers implement `/api/v1`; filters/interceptors handle request ID, auth context, idempotency, ETag, envelopes, and redaction.
- OpenAPI 3.1 stays contract-first. Generated interfaces/types accelerate alignment, while CI validates actual routes/responses independently; runtime validation must support the 3.1 schemas used by the lock.
- `@Transactional` application services define boundaries, but critical posting paths use explicit transaction templates/jOOQ so audit, ledger, outbox, and idempotency are demonstrably on one connection/transaction.

### 5.4 Database

- PostgreSQL 17; jOOQ code generation from the migrated schema; Flyway manages immutable SQL migrations.
- Kotlin `BigDecimal` preserves exact values and explicit scale. Jackson serializers enforce locked decimal strings.
- jOOQ expresses explicit `version_no` predicates, row locks, isolation, bulk staging, and reconciliation SQL without ORM entity surprises.
- Migrations and transaction/concurrency verification match Option 1.

### 5.5 Authentication and identity

- Uses **(b) additive application database persistence** to preserve locked local/configured login and refresh behavior.
- Spring Security handles authentication plumbing; TB Putra SR's session/family/token/MFA tables remain canonical for refresh sessions.
- Short-lived JWT access tokens, hashed opaque rotating refresh tokens, family reuse detection, Argon2id, TOTP, encrypted factors, recovery codes, security epoch, revocation, and HttpOnly cookie handling match Option 1.
- Spring roles/authorities are adapters only; they cannot replace effective-dated application RBAC/scope.

### 5.6 Authorization

- Method/security filters call a central policy service implementing explicit DENY and all scope dimensions.
- jOOQ queries apply scope predicates; workers/exports/migration jobs apply the same authorization service and audit actor/system context.

### 5.7 Background processing

- Transactional outbox is dispatched to Cloud Tasks; separate Spring workers execute idempotently with event-ID deduplication and bounded retry.
- Spring Batch may orchestrate large migration/report jobs after a focused design review; it cannot become a second business-state source. Cloud Scheduler triggers schedules.

### 5.8 File and object storage

- Private GCS, quarantine/promotion pipeline, signed URLs, Eventarc/Cloud Run ClamAV scanner, validation limits, metadata in PostgreSQL, and lifecycle policies match Option 1.
- Apache POI streaming APIs support XLSX; Commons CSV supports CSV; Jackson validates JSON; archive extraction is bounded.

### 5.9 Migration import

- Apache POI SAX/streaming parsing avoids loading large workbooks fully into memory. Rows populate locked migration staging tables.
- Validation, mapping/versioning, immutable preview, approval snapshot, dependency-ordered canonical commit, external identifiers, reconciliation, and cutover evidence follow the same transaction/idempotency rules.

### 5.10 PDF and printing

- Server-approved HTML templates plus Playwright/Chromium or a reviewed Java PDF renderer produce formal PDFs; reports are asynchronous.
- Receipt, thermal, dot-matrix, browser print, and optional signed local bridge constraints match Option 1.

### 5.11 Testing

- JUnit 5, Kotest where useful, Testcontainers PostgreSQL, Spring Boot integration tests, jOOQ/database concurrency tests, and module-boundary tests.
- Contract-first OpenAPI validation plus generated TypeScript client smoke tests.
- React Testing Library, Storybook, Playwright, axe, and k6 for UI/E2E/accessibility/load.

### 5.12 Infrastructure and deployment

- Same GCP topology and environment isolation as Option 1. JVM memory and cold start require tuned container limits and API minimum instances.
- Jib or multi-stage container builds create reproducible images; Terraform and artifact promotion remain mandatory.

### 5.13 Observability

- SLF4J structured JSON, Micrometer metrics, OpenTelemetry Java tracing, correlation propagation, error monitoring, and audit separation.
- Redaction, SLOs, outbox/job/migration metrics, and actionable alerts match Option 1.

### 5.14 Security

- Spring Security exact-origin CORS, CSRF for cookie endpoints, bearer-only business API, HTTPS, security headers, endpoint-specific rate limiting, Secret Manager/KMS, and log redaction.
- Default framework security behavior is explicitly tested; annotations alone never replace SQL/resource scope checks.

### 5.15 Developer experience

- pnpm/Turborepo for frontend packages and Gradle Kotlin DSL for backend modules, orchestrated by root tasks.
- Detekt, ktlint, compiler strictness, dependency/module checks, ESLint/Prettier, TypeScript strict, Flyway validation, and generated clients.
- Docker Compose supports local services; deterministic migration/seed tools support reset.
- AI assistance is strong for conventional Spring patterns, but the largest context/toolchain footprint of the three increases review time.

### 5.16 Option 3 assessment

| Dimension | Assessment |
|---|---|
| Advantages | Excellent SQL/transaction fit through jOOQ/Flyway; exact `BigDecimal`; mature Spring ecosystem; strong module and batch-processing patterns. |
| Disadvantages | Highest framework/toolchain weight; two languages; JVM tuning and Spring configuration complexity; slower feedback for a small team. |
| Implementation complexity | **Very high.** Capable but heavier than v0.1 needs. |
| Operational complexity | **Medium-high.** Same managed services, with larger memory/cold-start profile and more runtime tuning. |
| Long-term maintenance | **High** for an experienced JVM team; otherwise specialized knowledge becomes a bottleneck. |
| Small internal team | **Moderate.** Best only if strong existing Kotlin/Spring experience is confirmed. |
| AI-assisted with Codex | **Good**, but verbose framework configuration and cross-language changes enlarge review scope. |
| Locked DB/API compatibility | **Very high** with jOOQ/BigDecimal/Flyway and contract-first OpenAPI. |
| Deployment cost/complexity | **Medium**, with potentially higher baseline memory and build/runtime cost. |
| Major risks | Over-engineering; dependency/configuration sprawl; JVM expertise gap; cold starts; framework magic obscuring transaction or authorization boundaries. |

## 6. Comparative decision matrix

Scores are relative for this product: 5 is the best fit or lowest burden.

| Criterion | Option 1: TypeScript | Option 2: .NET | Option 3: Kotlin/Spring |
|---|---:|---:|---:|
| Locked DB/API compatibility | 4.5 | 5.0 | 5.0 |
| Atomic transaction/ledger suitability | 4.5 | 5.0 | 5.0 |
| Public + internal UI fit | 5.0 | 5.0 | 5.0 |
| Small-team delivery | 5.0 | 4.0 | 3.0 |
| AI-assisted development | 5.0 | 4.5 | 3.5 |
| Runtime simplicity | 4.5 | 4.5 | 3.5 |
| Decimal safety without extra discipline | 3.5 | 5.0 | 5.0 |
| OpenAPI 3.1 tooling fit | 4.0 | 5.0 | 4.0 |
| Migration/cutover tooling | 4.5 | 4.5 | 5.0 |
| Expected staffing flexibility | 5.0 | 4.0 | 3.0 |
| Overall TB Putra SR fit | **4.6** | **4.55** | **4.2** |

All options are technically viable. The close result between Options 1 and 2 is deliberate: Option 2 has stronger built-in decimal/OpenAPI ergonomics, while Option 1 is preferred for team throughput and a single-language product codebase. If the confirmed implementation team is materially stronger in .NET than TypeScript, Option 2 should be reconsidered before ADR acceptance.

## 7. Recommended stack

### A. Decision recommendation

Adopt **Option 1: TypeScript modular monolith**:

- Next.js 16 + React + TypeScript for separate public and operations applications;
- Node.js 24 LTS + NestJS 12/Fastify for `/api/v1`;
- PostgreSQL 17 + Kysely/`node-postgres` + SQL-first migrations;
- contract-first OpenAPI 3.1 with generated TypeScript client and conformance tests;
- application-owned authentication sessions through an explicitly additive locked database contract;
- PostgreSQL transactional outbox + Cloud Tasks workers;
- Google Cloud Run/Cloud SQL/Cloud Storage in Jakarta, declared by Terraform;
- OpenTelemetry-based observability and separate immutable business audit.

### B. Why this is preferred specifically for TB Putra SR

1. The product has four distinct responsive UI modes but one business/API contract. Next.js and shared TypeScript components support public SEO, dense admin screens, keyboard/scanner POS, and mobile driver flows without introducing multiple frontend platforms.
2. Most work will cross UI, API schema, validation, and tests. One primary language reduces handoffs for a small internal team and makes end-to-end Codex-assisted changes easier to review.
3. A modular monolith fits the locked atomic posting boundaries. Ledger, audit, idempotency, balance/cache updates, and outbox can commit in one PostgreSQL transaction.
4. Kysely plus SQL-first migrations keeps the locked database visible and reviewable. It avoids allowing ORM conventions to rename, rescale, cascade, or restructure canonical contracts.
5. Contract-first OpenAPI prevents framework-generated documentation from becoming a second, drifting API definition.
6. Separate deployables preserve public performance/security and internal operational reliability while retaining one product repository and canonical database.
7. Managed regional infrastructure supports a small team without Kubernetes administration and still provides HA database, private objects, asynchronous work, backups, and observability.
8. The principal TypeScript weakness—decimal safety—is controllable through locked string representations, driver behavior, a decimal type, lint/static rules, and tests. It is treated as an architectural invariant, not a coding convention.

## 8. C. CONFIG/TBD decisions remaining

ADR approval should not fabricate unresolved business or operational values. The following remain CONFIG/TBD and need named owners and deadlines:

| Decision | Required before | Proposed owner |
|---|---|---|
| Exact public, operations, and API hostnames; DNS/TLS ownership | first deployed environment | Owner + IT |
| Trusted hostname-to-company mapping storage and administration | public-web foundation | Product + Security |
| PostgreSQL 17 versus 18 after provider/driver restore tests | repository scaffold | Tech owner |
| Access-token TTL, refresh idle/absolute TTL, reuse grace, max sessions | auth implementation | Security + Owner |
| MFA enrollment/step-up policy by role/command; recovery process | auth acceptance | Security + Owner |
| Password policy and benchmarked Argon2id parameters | auth implementation | Security |
| Exact migration file size/row/sheet/archive limits and retention | migration slice | Operations + IT |
| Product image formats, dimensions, renditions, and public cache TTL | public product slice | Product + Marketing |
| Attachment/export classifications and retention | relevant module slice | Owner + Legal/Finance |
| Queue retry/backoff/dead-letter thresholds and scheduled-job times | worker foundation | Tech owner + Operations |
| Idempotency retention above the locked seven-day minimum | foundation | Tech owner + Finance |
| Log, audit, export, migration evidence, and backup retention | staging readiness | Owner + Legal/Finance |
| Staging/prod SLOs, capacity targets, and alert routing | staging readiness | Tech owner + Operations |
| RPO, RTO, regional DR mode, backup retention, restore drill cadence | production readiness | Owner + IT |
| Actual POS/thermal/dot-matrix printer, scanner, drawer, paper widths, and supported browsers/OS | POS/printing slice | Operations + Tech owner |
| Whether a signed local print bridge is required | hardware validation | Operations + Security |
| Cutover windows, freeze duration, rollback criteria, and signatories per branch | cutover planning | Owner + Operations + Finance |
| CI provider and source repository host | scaffold approval | Tech owner |

Package patch versions are not CONFIG business decisions. They will be pinned in the lockfile/container at F0-A and kept on supported security releases through controlled dependency updates.

## 9. D. Specification changes or clarifications required

These are explicit proposed contract amendments. None is silently adopted by this ADR proposal.

### 9.1 Required for the recommended authentication architecture

The Lock API requires bearer access tokens, rotating refresh tokens, refresh-family reuse detection, MFA, and family revocation. The Lock Database currently has `users.password_hash` and `users.mfa_enabled` but no persistence capable of proving rotation, detecting reuse, or revoking a family.

Before F0-A implementation, approve an additive Lock Database/API amendment that defines:

1. `auth_sessions` — user/client/device metadata, creation, activity, expiry, revocation, security epoch, and reason;
2. `refresh_token_families` — family identity, user/session, issued/expiry/revoked/compromised timestamps and reason;
3. `refresh_tokens` — hashed token identifier/value, family, parent/replacement relationship, issue/expiry/consume/revoke state, and uniqueness;
4. `mfa_factors` and `mfa_recovery_codes` — factor type/state, encrypted TOTP secret metadata, hashed one-time recovery codes, enrollment/use/revocation audit fields;
5. required indexes, retention, immutability/history behavior, audit events, and cascade restrictions;
6. atomic AUTH-01/02/03 behavior, retry/idempotency semantics, concurrent refresh behavior, and stable errors;
7. secure browser transport: access token response plus refresh token in Secure HttpOnly cookie, or an explicitly approved alternative.

This is an additive infrastructure/security contract, not a change to roles, permissions, scope, or business posting behavior.

### 9.2 Required for public host resolution and administration

The Public Web Addendum requires trusted hostname resolution and `public_site.*` settings but does not lock the hostname-to-company persistence model or complete protected mutation endpoints. Before public-web implementation, approve either:

- an additive `company_hostnames` table with verification/status/uniqueness/audit rules; or
- an explicit infrastructure configuration contract with the same uniqueness, review, deployment, and audit guarantees.

Also lock protected `/api/v1` mutation endpoints/permissions for publication fields and `public_site.*` company settings. Public anonymous endpoints remain read-only.

### 9.3 Clarifications that do not change business behavior

- Confirm separate hostnames as the approved resolution to the public `/` and internal dashboard `/` route collision.
- State that OpenAPI 3.1 contract files are authoritative and framework output is validated against them.
- State that queue/cache/search/object storage contain only derived, operational, or binary artifacts and never supersede PostgreSQL canonical truth.
- Lock decimal-string formats for every new public, migration, and auth schema consistently with Lock API conventions.

### 9.4 Existing non-ADR specification conflicts remain open

Previously identified state/enum contradictions—including sales-order `RETURNED`/`PENDING_APPROVAL`, stock-opname `PENDING_APPROVAL`, and sales-return partial receipt semantics—are not technology-stack decisions. They must be resolved by the responsible product/contract owners before implementing their affected vertical slices.

## 10. E. Proposed repository structure

This is a proposed future structure only; it is not created by this Gate 0 document.

```text
/
├─ AGENTS.md
├─ apps/
│  ├─ public-web/                 # Next.js public website/catalog
│  ├─ operations-web/             # Next.js admin, POS, warehouse, finance, driver UI
│  ├─ api/                        # NestJS modular monolith, /api/v1
│  ├─ worker/                     # task consumers, imports, exports, PDFs, projections
│  └─ outbox-dispatcher/          # outbox lease and queue dispatch
├─ packages/
│  ├─ api-contract/               # authoritative OpenAPI 3.1 sources
│  ├─ api-client/                 # generated TypeScript client; no handwritten behavior
│  ├─ db/                         # SQL migrations, schema checks, seed tooling
│  ├─ decimal/                    # locked decimal parsing, scale, serialization
│  ├─ ui/                         # shared accessible design system
│  ├─ auth-client/                # browser auth/session transport helpers
│  ├─ observability/              # logging, tracing, redaction contracts
│  ├─ config/                     # typed environment configuration
│  └─ test-support/               # factories, fixtures, containers, contract helpers
├─ infra/
│  ├─ terraform/
│  │  ├─ modules/
│  │  └─ environments/{dev,staging,production}/
│  └─ runbooks/                   # deploy, migrate, restore, rollback, cutover, incident
├─ tests/
│  ├─ contract/
│  ├─ e2e/
│  ├─ performance/
│  └─ accessibility/
├─ docs/                          # authoritative documentation package or synchronized location
├─ tooling/                       # repo-safe orchestration; no business logic
├─ pnpm-workspace.yaml
├─ turbo.json
└─ package.json
```

Backend module internals should follow the same pattern without creating independently deployable services:

```text
apps/api/src/modules/<domain>/
├─ api/              # controller, request/response adapter
├─ application/      # commands, queries, transaction orchestration
├─ domain/           # invariants and pure policies
├─ infrastructure/   # repositories and external adapters
└─ index.ts           # explicit public module surface
```

## 11. F. Proposed environments

### F.1 Local development

- Windows/macOS/Linux developers run Node.js 24 LTS and pnpm through a pinned tool version.
- Docker Compose runs PostgreSQL 17, an S3/GCS-compatible local object store, ClamAV, and local queue/test adapters.
- One command verifies tool versions, applies migrations, seeds deterministic reference/demo data, and starts selected apps.
- Local secrets use ignored developer files or a development secret service; shared or production credentials are prohibited.
- Test authentication uses deterministic test-only token issuers and test users; it must exercise the same authorization/session contracts without weakening production configuration.

### F.2 Staging

- A separate GCP project with its own VPC, Cloud SQL, buckets, queues, keys, secrets, DNS, and service accounts.
- Production-like topology and migrations, smaller capacity, synthetic or explicitly sanitized data only.
- Every release runs database upgrade, OpenAPI conformance, E2E, accessibility, load smoke, malware pipeline, backup/restore, and migration dry-run tests as appropriate.
- Cutover rehearsals and reconciliation evidence are retained in staging without being treated as production records.

### F.3 Production

- Separate GCP project in Jakarta with least-privilege service identities, HA Cloud SQL, private connectivity, protected buckets, minimum API capacity, and controlled public CDN/load balancing.
- Immutable artifact promotion from staging; manual approval for database migration and production release; no build from a developer workstation.
- Automated backups/PITR, lifecycle/versioning, monitoring/alerts, incident and restore runbooks, and recurring recovery drills.
- Production migrations run once through an audited deployment identity. Demo seeds, destructive resets, and direct schema synchronization are disabled.

## 12. Proposed final decision text

### G. ADR-0001 decision

> TB Putra SR Unified Retail & Distribution System will be implemented as a TypeScript modular monolith with separate deployables for the public website, internal operations web application, REST API, background workers, and transactional-outbox dispatcher. The public and internal experiences remain one product and use the same `/api/v1` contract and PostgreSQL canonical data; caches, projections, queues, migration staging, object storage, and exports are non-canonical.
>
> The frontend will use Next.js 16, React, and TypeScript, split into `public-web` and `operations-web` applications sharing an accessible design system and generated API client. The backend will use Node.js 24 LTS, NestJS 12 with Fastify, and domain-aligned modules inside one deployable API. The API remains REST/JSON under `/api/v1` and contract-first OpenAPI 3.1 is authoritative.
>
> PostgreSQL 17 will be accessed through Kysely and `node-postgres`, with immutable SQL-first migrations and explicit application transactions. Locked numeric values remain PostgreSQL `numeric` and API decimal strings; JavaScript floating-point business calculations are prohibited. Every posting command must atomically persist canonical document/ledger effects, balance/cache changes, audit, idempotency, and outbox events. Optimistic concurrency uses `version_no` and ETag/If-Match or `expected_version` exactly as locked.
>
> Authentication will use short-lived bearer access tokens and application-owned rotating opaque refresh-token families. Because the existing Lock Database lacks session, refresh-family, token-lineage, and MFA persistence, implementation is blocked until an additive locked authentication database/API amendment is approved. Effective-dated RBAC, explicit DENY, and company/branch/warehouse/counter scope remain application-database policies enforced on every server-side query and command.
>
> Background work will originate from the PostgreSQL transactional outbox and execute at least once through deduplicating workers. Product/attachment/migration/export files will use private object storage with quarantine, content validation, malware scanning, signed access, and retention policies. Migration will follow the locked staging, validation, preview, approval, canonical commit, reconciliation, and cutover workflow.
>
> The initial deployment target will be Google Cloud managed services in Jakarta: Cloud Run, Cloud SQL for PostgreSQL, Cloud Storage, Cloud Tasks, Cloud Scheduler, Secret Manager/KMS, Artifact Registry, and Cloud Operations, managed through Terraform with isolated local, staging, and production environments. Backup/restore and disaster-recovery behavior must be tested before production go-live.
>
> This decision does not alter locked business rules, endpoint behavior, database invariants, acceptance criteria, or amendment scope. Unresolved contract conflicts and CONFIG/TBD values require separate explicit decisions before their affected implementation slices.

## 13. Consequences

### Positive

- One primary language and monorepo support a small team and end-to-end AI-assisted changes.
- Public performance/SEO and internal operational UX can evolve independently without creating separate products or data sources.
- SQL-first PostgreSQL and contract-first OpenAPI keep both locks reviewable.
- Managed infrastructure limits operational burden while retaining regional deployment, HA, backups, private files, queues, and observability.

### Negative and accepted cost

- The team must enforce decimal-string/decimal-library rules rigorously in TypeScript.
- Application-owned authentication requires an explicit security data model and careful implementation/testing.
- Separate deployables and asynchronous workers add deployment/observability complexity even though the business code remains a monolith.
- Thermal and dot-matrix printing cannot be guaranteed until real hardware and browser/OS combinations are validated.
- Cloud-managed services create provider dependence; ports/adapters and Terraform reduce but do not eliminate it.

## 14. Approval gate

Approval of this ADR authorizes only the architecture decision. It does **not** authorize project scaffolding, application code, database migrations, or F0-A implementation.

Before any implementation starts, the next required governance action is to approve the additive authentication Lock Database/API amendment described in Section 9.1, followed by explicit approval of the first Foundation vertical slice.

## 15. External technical references

- [Next.js App Router documentation](https://nextjs.org/docs/app)
- [Next.js 16 release](https://nextjs.org/blog/next-16)
- [Node.js release/LTS schedule](https://nodejs.org/en/about/previous-releases)
- [OpenAPI Specification versions](https://spec.openapis.org/oas/)
- [PostgreSQL versioning policy](https://www.postgresql.org/support/versioning/)
- [PostgreSQL numeric types](https://www.postgresql.org/docs/16/datatype-numeric.html)
- [RFC 9700 — OAuth 2.0 Security Best Current Practice](https://datatracker.ietf.org/doc/html/rfc9700)
- [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- [Cloud Run locations](https://docs.cloud.google.com/run/docs/locations)
- [Cloud SQL for PostgreSQL high availability](https://docs.cloud.google.com/sql/docs/postgres/configure-ha)
- [Google Cloud automated malware-scanning reference architecture](https://docs.cloud.google.com/architecture/automate-malware-scanning-for-documents-uploaded-to-cloud-storage)
- [.NET support policy](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core)
- [ASP.NET Core .NET 10 OpenAPI 3.1 support](https://learn.microsoft.com/en-us/aspnet/core/release-notes/aspnetcore-10.0?view=aspnetcore-10.0)
