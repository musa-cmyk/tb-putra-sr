# F0-B APPROVAL EXECUTION ADDENDUM v1.0

## TB Putra SR Unified Retail & Distribution System

**Status:** ACTIVE — LOCKED ADDENDUM v1.0  
**Date:** 2026-09-14  
**Effective date:** 2026-09-14  
**Change class:** Additive technical contract; limited explicit override  
**Approval record:** Activated by explicit Product Owner direction on 2026-09-14; `DEC-F0B-01 = OPTION A` is owner-approved and LOCKED  
**Technical owner:** Musa Abdullah Muhammad  
**Implementation authority:** Contract finalization only. F0-B implementation requires separate explicit Product Owner authorization. F1-A and every later slice remain unauthorized.  
**Foundation:** F0-A Secure Tenant Context Spine — ACCEPTED / LOCKED

## 1. Purpose and authority

This addendum defines the smallest generic approval execution spine required by locked maker-checker rules and by the future F1-A SKU-unit conversion workflow. It completes the executable contract for existing `approval_policies`, `approval_policy_steps`, `approval_requests`, `approval_actions`, and Lock API operations `CTL-01..03` without placing Product/SKU-specific rules inside the generic approval module.

This document is an **ADDITIVE CONTRACT DELTA** except where a paragraph is explicitly marked **LIMITED OVERRIDE**. It overrides older documents only for the following narrow gaps:

1. exact approval request/action persistence needed to execute the already-locked approval model;
2. exact `CTL-01..03` transport contract;
3. generic approval lifecycle and atomic subject-adapter boundary;
4. `DEC-F0B-01`, which separates SLA/overdue behavior from optional automatic expiration;
5. additive `approval.expired` evidence.

All unrelated PRD, Business Rules, Lock Database, Lock API, Wireframe, Acceptance Criteria, active amendments, ADR-0001, and locked F0-A behavior remain unchanged and authoritative. This addendum does not weaken tenant isolation, explicit DENY precedence, maker-checker separation, idempotency, optimistic concurrency, audit, outbox, or transaction atomicity.

### 1.1 Delta labels

- `ADDITIVE CONTRACT DELTA` — compatible fields, constraints, payload detail, event, or behavior that fills an existing contract gap.
- `LIMITED OVERRIDE` — replaces only the explicitly identified conflicting/ambiguous statement.
- `LOCKED` — owner-approved canonical contract; implementation may not choose another behavior.
- `CONFIG` — contract shape is fixed, but a company-specific value is stored as approved configuration.

## 2. F0-B objective and boundary

### 2.1 Objective

**ADDITIVE CONTRACT DELTA F0B-SCOPE-001**

F0-B provides this reusable execution path:

`domain request -> immutable PENDING approval -> authorized checker action -> atomic subject activation or terminal non-activation`

It supplies:

- policy/step resolution and immutable request-time snapshot;
- multi-step and `min_approvals` execution;
- maker/checker separation;
- company and operational-scope enforcement;
- approval inbox/detail/action contracts through `CTL-01..03`;
- idempotency, optimistic concurrency, audit, and transactional outbox behavior;
- a generic, registered subject-adapter boundary;
- deterministic SLA/overdue and optional expiration behavior;
- the locked `/approvals` administrative UI boundary and its evidence obligations.

### 2.2 Explicit non-scope

F0-B does not implement:

- Product, SKU, UOM, SKU-unit, conversion, barcode, pricing, inventory, POS, Sales, Purchasing, Delivery, Return, Daily Cash, Reporting, public catalog, publication, or legacy migration behavior;
- Product/SKU-specific validation or future F1-A tables/events;
- base-unit replacement or rebase;
- attachment/evidence upload beyond references already authorized by another slice;
- approval-policy authoring UI or API beyond already-locked master CRUD contracts;
- approver delegation, proxy approval, escalation reassignment, email/WhatsApp notification, or external workflow engines;
- production deployment/go-live;
- demo approval policies, demo role assignments, or demo business data.

Only approved system permission-catalog/bootstrap rows may be seeded. Approval policies, policy steps, and role/scope assignments are company business configuration and are never demo/bootstrap defaults.

## 3. Policy contract

### 3.1 Existing policy tables remain canonical

`approval_policies` and `approval_policy_steps` retain their locked fields and `MASTER` profile. The following rules are additive:

- a policy and all ordered steps are selected using database time, company, `module`, `action_code`, subject scope, conditions, and effective range;
- overlapping effective policies for the same resolution domain are rejected by database-safe effective-range constraints;
- each open request captures the selected policy version and complete executable snapshot;
- later policy edits/deactivation do not alter an existing request;
- `min_approvals` must be at least `1`;
- an open step must resolve one non-null `approver_role_id`; a null role has no F0-B execution semantics and fails closed at request creation;
- F1-A critical conversion policies must snapshot `allow_self_approval = false`.

### 3.2 `DEC-F0B-01` — SLA and expiration

**LOCKED LIMITED OVERRIDE DEC-F0B-01 — OPTION A**

`approval_policy_steps.sla_minutes` is an operational SLA/overdue threshold only:

- it does not change `approval_requests.status`;
- after the SLA deadline, a request remains `PENDING` or `IN_REVIEW` and is displayed as overdue;
- a late checker may act while the request is still open and has not expired;
- SLA breach does not activate, reject, return, cancel, or otherwise mutate the subject;
- SLA breach alone creates no approval action.

Automatic expiration uses this separate additive policy field:

| Table/field | Type | Nullable | Default | Rule |
|---|---|---:|---|---|
| `approval_policies.expires_after_minutes` | integer | YES | `NULL` | Positive when present; versioned with the policy |

`approval_policies.expires_after_minutes` is `CONFIG` per versioned company policy:

- `null` means no automatic expiration;
- a positive value is captured in `policy_snapshot_json` and produces `expires_at = requested_at + expires_after_minutes * interval '1 minute'` using database time;
- request-level `expires_at` never resets when a step advances;
- the canonical effective state is terminal `EXPIRED` at `now() >= expires_at`;
- a scheduled expiration worker materializes the transition in the earliest available transaction at or after the deadline;
- every command path locks the request and rechecks database time after the lock. If the deadline has passed, it atomically persists `EXPIRED` before rejecting the proposed checker action;
- list/detail reads must expose a due request as non-actionable `EXPIRED`, even if a worker has not yet materialized it; they must not advertise an approval action after the deadline;
- materialization updates only the approval request, audit, and outbox in one transaction. It does not call the subject adapter and does not insert an `approval_actions` row;
- materialization writes the `approval.request.expired` audit action and one `approval.expired` outbox event;
- concurrent checker/expiration attempts serialize on the same request row. At or after `expires_at`, expiration wins and no subject mutation is permitted;
- `EXPIRED` is terminal and cannot be reopened or acted upon.

This is the only override of any older text that could be read as SLA breach automatically changing approval status. All other approval statuses remain as locked.

## 4. Database contract delta

### 4.1 Common requirements

**ADDITIVE CONTRACT DELTA F0B-DB-001**

- All UUIDs are immutable and all timestamps are `timestamptz` UTC.
- `approval_requests` retains common profile `TXN_COMPANY`; `approval_actions` retains common profile `EVENT`.
- Every FK resolves within the same `company_id`; cross-company references are rejected at the database boundary.
- FKs use `ON DELETE RESTRICT`.
- Mutable approval requests use `version_no`; approval actions are append-only.
- `policy_snapshot_json` and `proposed_payload_json` may contain only adapter-approved, non-secret, redacted data.
- Database constraints, not service pre-checks alone, enforce uniqueness and append-only invariants.

### 4.2 `approval_requests`

The locked baseline fields remain. The resulting F0-B contract is:

| Field | Type | Nullable | Key/default | Rule |
|---|---|---:|---|---|
| Common `TXN_COMPANY` fields | locked profile | — | — | Includes immutable `id`, `company_id`, `document_no`, mutable `status`, `version_no`, actor/timestamps; `posted_at`/`posted_by` remain null |
| `approval_policy_id` | uuid | NO | FK `approval_policies.id` | Same company |
| `approval_policy_version_no` | integer | NO |  | Positive selected policy version |
| `policy_snapshot_json` | jsonb | NO |  | Immutable executable policy and ordered-step snapshot |
| `subject_type` | varchar(48) | NO |  | Registered adapter code |
| `subject_id` | uuid | NO |  | Opaque subject identifier |
| `subject_version_no` | integer | YES |  | Expected subject version when subject already exists |
| `action_code` | varchar(64) | NO |  | Policy/adapter action code |
| `scope_type` | varchar(16) | NO |  | `COMPANY`, `BRANCH`, `WAREHOUSE`, or `COUNTER` |
| `scope_id` | uuid | NO |  | Same-company scope; company ID for `COMPANY` |
| `proposed_payload_json` | jsonb | NO |  | Immutable canonical proposed change |
| `payload_schema_version` | integer | NO |  | Positive adapter payload version |
| `payload_hash` | char(64) | NO |  | Lowercase SHA-256 hex of canonical payload bytes |
| `requested_by` | uuid | NO | FK `users.id` | Same-company maker |
| `requested_at` | timestamptz | NO | database `now()` | Policy/SLA/expiry origin |
| `current_step_no` | integer | NO | DEFAULT `1` | Positive ordered step |
| `current_approver_role_id` | uuid | YES | FK `roles.id` | Required while open; null only after terminal transition |
| `step_started_at` | timestamptz | NO |  | Set at request creation and each step advance |
| `sla_due_at` | timestamptz | YES |  | `step_started_at + current step sla_minutes`; null when no step SLA |
| `expires_at` | timestamptz | YES |  | Request-level deadline from locked `DEC-F0B-01` |
| `decision_at` | timestamptz | YES |  | Set once on terminal transition |
| `reason_code_id` | uuid | YES | FK `reason_codes.id` | Optional stable reason where applicable |
| `note` | text | YES |  | Sanitized non-secret request note |
| `supersedes_approval_request_id` | uuid | YES | FK `approval_requests.id` | Same-company predecessor after return/rejection resubmission |
| `correlation_id` | uuid | NO |  | End-to-end request/audit/outbox correlation |

`policy_snapshot_json` contains, at minimum, policy ID/version, module, action code, scope, matched conditions, `expires_after_minutes`, and ordered steps with role ID, `min_approvals`, `allow_self_approval`, and `sla_minutes`. It is immutable after insertion.

`proposed_payload_json`, `payload_schema_version`, `payload_hash`, `subject_type`, `subject_id`, `subject_version_no`, `action_code`, `scope_type`, `scope_id`, `requested_by`, `requested_at`, `approval_policy_id`, and captured policy fields are immutable after insertion. A changed proposal creates a new request; it never edits the old payload.

**Status:** `PENDING`, `IN_REVIEW`, `APPROVED`, `REJECTED`, `RETURNED`, `CANCELLED`, `EXPIRED`.

**Constraints and required indexes**

- `UNIQUE (company_id, document_no)`.
- Partial unique open-request index on `(company_id, subject_type, subject_id, action_code)` where status is `PENDING` or `IN_REVIEW`.
- Inbox index `(company_id, status, current_approver_role_id, requested_at, id)`.
- Requester index `(company_id, requested_by, requested_at, id)`.
- Subject index `(company_id, subject_type, subject_id, action_code)`.
- Policy index `(company_id, approval_policy_id, approval_policy_version_no)`.
- Partial due-expiry index `(expires_at, id)` where status is `PENDING` or `IN_REVIEW` and `expires_at IS NOT NULL`.
- `approval_policy_version_no > 0`, `payload_schema_version > 0`, and `current_step_no > 0`.
- `scope_type` is limited to the four canonical values.
- Open status requires `decision_at IS NULL` and non-null `current_approver_role_id`; terminal status requires non-null `decision_at` and null `current_approver_role_id`.
- `expires_at IS NULL OR expires_at > requested_at`.
- `sla_due_at IS NULL OR sla_due_at >= step_started_at`.
- `supersedes_approval_request_id <> id`.
- Same-company composite FK/trigger enforcement applies where the baseline table does not supply a directly expressible composite FK.
- Database trigger/rule prevents changes to the immutable fields listed above and rejects deletion.

### 4.3 `approval_actions`

The locked baseline fields remain. The resulting F0-B contract is:

| Field | Type | Nullable | Key/default | Rule |
|---|---|---:|---|---|
| Common `EVENT` fields | locked profile | — | — | Includes `id`, `company_id`, `occurred_at`, `created_at` |
| `approval_request_id` | uuid | NO | FK `approval_requests.id` | Same company |
| `step_no` | integer | NO |  | Positive acted step |
| `actor_id` | uuid | NO | FK `users.id` | Same-company checker |
| `actor_role_id` | uuid | NO | FK `roles.id` | Effective role used for decision |
| `action` | varchar(16) | NO |  | `APPROVE`, `REJECT`, `RETURN`, `CANCEL` |
| `comment` | text | YES |  | Required for `REJECT` and `RETURN` |
| `scope_type` | varchar(16) | NO |  | Authorized scope type snapshot |
| `scope_id` | uuid | NO |  | Authorized same-company scope snapshot |
| `request_version_before` | integer | NO |  | Version checked by command |
| `request_version_after` | integer | NO |  | Committed version; greater than before |
| `correlation_id` | uuid | NO |  | Matches command/audit/outbox correlation |

**Constraints and required indexes**

- `UNIQUE (company_id, approval_request_id, step_no, actor_id)` prevents one actor from contributing twice to a step.
- Index `(company_id, approval_request_id, occurred_at, id)`.
- Index `(company_id, actor_id, occurred_at, id)`.
- `step_no > 0`; `request_version_after > request_version_before`.
- `REJECT` and `RETURN` require a nonblank trimmed comment.
- Rows are insert-only and may not be updated or deleted.
- Expiration is a system request transition, not an approval action, so `EXPIRE` is not added to this enum.

## 5. Approval lifecycle

### 5.1 Request creation

`REQUEST` is a domain command outcome, not a persisted approval status and not a new public approval-request endpoint.

The initiating domain command, in one transaction:

1. authorizes the maker and subject scope through locked F0-A enforcement;
2. selects and locks the effective policy/steps using database time;
3. validates the subject through its registered adapter;
4. canonicalizes, schema-validates, redacts, hashes, and freezes the proposed payload;
5. creates one `PENDING` request with policy snapshot, first-step role, `step_started_at`, `sla_due_at`, and optional `expires_at`;
6. writes audit, `approval.requested` outbox, and initiating-command idempotency result;
7. leaves the proposed subject change ineffective;
8. commits or rolls back all records together.

Where the locked domain API uses `APPROVAL_REQUIRED`, its response includes the opaque approval request ID and safe current state. No separate client-created approval request is introduced.

### 5.2 State machine

| From | Trigger | To | Subject effect |
|---|---|---|---|
| — | authorized domain request | `PENDING` | None |
| `PENDING` / `IN_REVIEW` | `APPROVE`, step threshold not met | `IN_REVIEW` | None |
| `PENDING` / `IN_REVIEW` | `APPROVE`, step met and later step exists | `IN_REVIEW` at next step | None |
| `PENDING` / `IN_REVIEW` | final required `APPROVE` | `APPROVED` | Registered adapter activates atomically |
| `PENDING` / `IN_REVIEW` | `REJECT` | `REJECTED` | None |
| `PENDING` / `IN_REVIEW` | `RETURN` | `RETURNED` | None; changed proposal requires new request |
| `PENDING` / `IN_REVIEW` | authorized `CANCEL` | `CANCELLED` | None |
| `PENDING` / `IN_REVIEW` | database time reaches `expires_at` | `EXPIRED` | None |

All terminal states are immutable. `RETURNED` does not reopen the same request. Resubmission creates a new request linked by `supersedes_approval_request_id`.

### 5.3 Step approval and minimum approvals

- An `APPROVE` action is appended once per actor per step.
- The step completes only when distinct valid actor approvals reach the snapshotted `min_approvals`.
- Every action re-evaluates current identity, session, permission, role assignment, effective scope, explicit DENY, maker separation, and request expiry after locking the request.
- When advancing, `current_step_no`, `current_approver_role_id`, `step_started_at`, and `sla_due_at` are updated from the immutable next-step snapshot.
- Revoked roles/scopes are never grandfathered by the policy snapshot; the snapshot defines required policy, while locked F0-A defines current authority.

### 5.4 Final approval transaction

The final approval path executes in this order on one database transaction/connection:

1. claim/check the `Idempotency-Key` within company and operation scope;
2. lock `approval_requests` by `(company_id, id)`;
3. recheck open/effective status, database expiry time, and `expected_version`;
4. re-evaluate current permission, step role, company/scope assignment, explicit DENY, and self-approval prohibition;
5. acquire the registered adapter's canonical company/subject lock in its documented order;
6. re-read and validate current subject state/version;
7. append `approval_actions`;
8. invoke the adapter activation and set the request to `APPROVED`;
9. write approval and subject audit records, `approval.action.recorded`, the subject domain outbox event, and the idempotency result;
10. commit; any failure rolls back every write and leaves the request open unless the same transaction validly materialized expiry.

`REJECT`, `RETURN`, and `CANCEL` follow the same authorization, idempotency, locking, expiry, concurrency, audit, and outbox boundary but never invoke subject activation.

## 6. Generic subject-adapter boundary

**ADDITIVE CONTRACT DELTA F0B-ADAPTER-001**

F0-B resolves a server-registered adapter by `subject_type` and `action_code`. The registry is code-controlled and fail-closed; request payloads cannot select a class, module, SQL statement, table name, or callback URL.

Each adapter must:

- define a versioned payload schema and canonicalization/redaction rules;
- return a safe list/detail review projection;
- validate subject company/scope and expected version;
- declare deterministic lock order;
- apply only its named action on final approval;
- return the resulting safe subject state and domain outbox event;
- be idempotent within the enclosing approval transaction;
- reject unknown/unsupported versions with a locked stable error and zero partial effect.

Product/SKU/UOM semantics do not belong in F0-B. Future F1-A may register, but this addendum does not implement or authorize, adapters such as:

- `master.sku_unit.create_alternate`;
- `master.sku_unit.supersede`;
- `master.sku_unit.deactivate`.

Pending requests create no effective `sku_units` revision, end-date no current revision, and claim no barcode. Initial SKU creation with its deterministic base conversion remains outside maker-checker per the approved F1-A decision and does not use F0-B. A final approved F1-A adapter will perform all revalidation and activation atomically; rejection, return, cancellation, or expiration leaves the current conversion unchanged.

## 7. API and transport contract delta

All endpoints retain `/api/v1`, locked envelopes, request/correlation ID, error shape, auth/session checks, company isolation, and secure transport from F0-A.

### 7.1 `CTL-01`

- **Operation ID:** `CTL-01`
- **Method/path:** `GET /api/v1/approval-requests`
- **Permission:** `approval.request.read`
- **Query:**
  - `visibility=ASSIGNED|REQUESTED_BY_ME|ALL_VISIBLE`, default `ASSIGNED`;
  - repeatable `status` from the canonical approval status set;
  - optional `subject_type`, `action_code`, `requested_by`, `requested_from`, `requested_to`;
  - locked cursor pagination (`limit` default 25, maximum 100).
- **Authorization:** results are intersected server-side with current company, permission, effective ALLOW scope, explicit DENY, current step role for assigned view, and adapter-safe subject visibility.
- **Response item:** approval ID/document number, status/effective status, subject type/ID and safe summary, action code, scope, maker safe identity, current step/role, requested time, SLA due time/overdue flag, expiry time, version, and permitted action hints.
- **Security:** no total count or cursor behavior may reveal hidden cross-scope records; adapter fields are redacted.

### 7.2 `CTL-02`

- **Operation ID:** `CTL-02`
- **Method/path:** `GET /api/v1/approval-requests/{approvalId}`
- **Permission:** `approval.request.read`
- **Authorization:** same company/scope/subject visibility rules as `CTL-01`; unauthorized cross-tenant IDs use scoped not-found where required by the locked error policy.
- **Response:** list fields plus safe policy snapshot, ordered step progress, redacted proposed payload/review projection, append-only history, SLA/overdue/expiry data, available actions, and current subject safe state.
- **Concurrency:** returns `ETag` from current approval `version_no`.

### 7.3 `CTL-03`

- **Operation ID:** `CTL-03`
- **Method/path:** `POST /api/v1/approval-requests/{approvalId}/actions`
- **Permission:** `approval.action.create`
- **Headers:** authenticated F0-A session/access token, request/correlation ID, and required `Idempotency-Key`.
- **Body:**

```json
{
  "action": "APPROVE",
  "comment": null,
  "expected_version": 3
}
```

- `action` is exactly `APPROVE`, `REJECT`, `RETURN`, or `CANCEL`.
- `comment` is required and nonblank for `REJECT` and `RETURN` and otherwise optional.
- `expected_version` is a positive integer and is checked after the request row lock.
- The actor must currently match permission, current step role, company/scope, subject visibility, and maker-checker rules; explicit DENY wins.
- **Success:** HTTP `201`, containing the appended action, updated approval state/version, safe subject result, and correlation metadata.
- Identical replay with the same key/hash returns the stored response without duplicate action/audit/outbox/subject mutation; changed payload returns `IDEMPOTENCY_CONFLICT`.

### 7.4 Error behavior

No new general error envelope is introduced. Existing stable Lock API/Technical Addendum codes apply:

- unauthenticated/expired/revoked session or token -> existing authentication error;
- missing permission, wrong step/role, or self-approval prohibition -> `FORBIDDEN`;
- ineffective scope or explicit DENY -> `SCOPE_FORBIDDEN` or scoped not-found as locked;
- stale request or subject version -> `VERSION_CONFLICT`;
- terminal/due-expired request, invalid transition, missing policy/adapter, or no longer valid subject -> `STATE_CONFLICT` unless the existing locked validation code is more specific;
- missing/invalid comment or payload field -> `VALIDATION_FAILED` with safe field details;
- idempotency-key reuse with changed request -> `IDEMPOTENCY_CONFLICT`.

Every rejected command has zero subject/action/success-audit/outbox effect. A due request may atomically transition to `EXPIRED` with its required expiry audit/outbox before `CTL-03` returns `STATE_CONFLICT`; that expiry evidence is not a partial checker action.

## 8. Authorization and separation of duties

**ADDITIVE CONTRACT DELTA F0B-AUTHZ-001**

Authorization is evaluated only server-side:

`active identity/session x approval permission x active role assignment x current policy-step role x effective scope x subject visibility x state/action rule`

- Any matching explicit DENY overrides ALLOW, including `SYSTEM_ADMIN`.
- `SYSTEM_ADMIN` has no automatic right to approve without the required permission, active step role, and effective scope.
- Where `allow_self_approval = false`, `requested_by = actor_id` is rejected.
- For F1-A critical conversion actions, `allow_self_approval` must be false and may not be weakened by request data.
- If an actor's role/scope/session is revoked while a request is pending, a later action fails closed.
- Maker/checker and authorization failures append no `approval_actions` row and do not mutate the subject.
- Safe denied-attempt audit follows F0-A redaction and atomicity rules without exposing the hidden subject.

## 9. Audit and outbox

### 9.1 Audit actions

The approval module writes redacted audit evidence for:

- `approval.requested`;
- `approval.action.approved`;
- `approval.action.rejected`;
- `approval.action.returned`;
- `approval.action.cancelled`;
- `approval.request.expired`;
- `approval.action.denied` where required by the locked security audit policy.

Audit contains company, actor/system actor, request/subject opaque IDs, action, version before/after, policy version, scope, timestamp, correlation ID, and reason code where applicable. It excludes secrets and non-redacted proposal data.

### 9.2 Outbox events

- Existing `approval.requested` is written with request creation.
- Existing `approval.action.recorded` is written for each committed checker action.
- **ADDITIVE CONTRACT DELTA F0B-EVT-001:** `approval.expired` is written once when a request is materialized as `EXPIRED`.
- Final approval also writes the registered adapter's domain event in the same transaction.
- Rejection, return, cancellation, and expiration never write a subject-activation event.
- Events use the locked outbox envelope, company/correlation IDs, aggregate ID/version, at-least-once delivery, retry, and consumer deduplication contract.

## 10. Expiration worker contract

**ADDITIVE CONTRACT DELTA F0B-EXP-001**

The generic scheduled worker:

1. uses database time to select open rows with non-null `expires_at <= now()`;
2. claims bounded batches using `FOR UPDATE SKIP LOCKED` in deterministic `(expires_at, id)` order;
3. rechecks status and deadline after lock acquisition;
4. updates status to `EXPIRED`, clears current approver role, sets `decision_at`, increments `version_no`, and records system actor/timestamps;
5. writes the expiry audit and one `approval.expired` outbox event in the same transaction;
6. never invokes a subject adapter;
7. commits or rolls back the request, audit, and outbox together.

Retry is safe: only the open-to-`EXPIRED` compare-and-update transaction may emit evidence. A second worker observes terminal state and creates nothing. Worker outage does not allow a late approval because `CTL-03` independently enforces `now() >= expires_at` after locking.

## 11. Admin UI contract

F0-B implements only locked Wireframe screen `APR-01` at `/approvals` when implementation is separately authorized.

- Inbox supports assigned/requested/visible views and locked filters.
- Detail shows safe subject/policy snapshot, maker, ordered steps, append-only history, SLA, overdue, and expiration.
- Overdue is a derived operational indicator and never a replacement status.
- `EXPIRED` is terminal and non-actionable.
- Action controls render only from server-authorized hints but server enforcement remains authoritative.
- Reject/return require accessible comments; errors preserve safe input.
- Status/SLA meaning cannot rely on color alone.
- Keyboard focus, semantic history, action consequence labels, responsive behavior, loading/empty/error/conflict/success states, and Indonesian default copy follow locked Wireframe/AC rules.

## 12. Verification contract

### 12.1 Required test coverage

- forward migration and PostgreSQL-native constraints/indexes/triggers;
- same-company FKs and cross-tenant rejection;
- immutable policy/proposal snapshots and append-only actions;
- policy effective-range selection and policy drift after request creation;
- `min_approvals`, multi-step advance, distinct actors, and role revalidation;
- permission, scope, current-step role, explicit DENY, self-approval, revoked-session, and hidden-subject negative paths;
- list/detail tenant/scope filtering and redaction;
- final activation, audit, outbox, and idempotency in one transaction;
- adapter failure rollback and unknown adapter/payload-version fail-closed behavior;
- reject/return/cancel with zero subject effect;
- stale request version and stale subject version;
- identical idempotent replay and changed-body conflict;
- concurrent actions on one version: exactly one applicable transition and deterministic conflict for the loser;
- SLA breach remains open/actionable and is displayed overdue;
- null expiration never expires automatically;
- configured expiration is terminal, creates one audit/outbox record, and never activates the subject;
- checker/worker expiry race is deadlock-free and cannot approve after deadline;
- expiration worker retry/deduplication;
- bootstrap contains no demo policies/business data;
- `/approvals` desktop/mobile, keyboard, accessibility, authorized, forbidden, validation, conflict, overdue, and expired scenarios.

### 12.2 Acceptance Criteria mapping

F0-B evidence must cover:

- `AC-APR-01-01..06`;
- `AC-CMD-14-01..04`;
- applicable `AC-GEN-001..011`, `AC-GEN-014..016`, `AC-GEN-018..019`, `AC-GEN-025..026`, `AC-GEN-028`, and `AC-GEN-031..036`;
- applicable `API-AC-01..04`, `API-AC-06..10`, and `API-AC-13..15`.

Compound criteria receive `PASS_F0B_SCOPE` only when the F0-B clause was actually exercised. No excluded later-domain clause may be marked fully passed by F0-B evidence.

## 13. Contract impact and compatibility

| Authority | F0-B impact |
|---|---|
| PRD | Adds executable detail for existing approval/maker-checker requirements; no scope change |
| Business Rules | Implements BR-02.04 and BR-13.05 separation; does not weaken domain approval rules |
| Lock Database | Adds exact fields/constraints/indexes to four existing approval tables/contracts; no unrelated table changed |
| Lock API | Completes `CTL-01..03`; adds no approval endpoint or permission |
| Wireframe | Completes locked `APR-01 /approvals`; adds no route |
| Acceptance Criteria | Supplies evidence mapping; preserves compound-criterion limits |
| AI_CONTEXT | Adds this active amendment to reading order and implementation boundary |
| Public Web Addendum | No change |
| Migration/Cutover Addendum | No change; production/demo-data rules remain locked |
| Technical Contract Addendum / F0-A | Reuses locked auth, RBAC/scope, DENY-wins, session invalidation, audit, idempotency, concurrency, and outbox; no F0-A behavior changes |
| ADR-0001 | Uses the accepted modular-monolith/PostgreSQL architecture; no technology change |
| F1-A contract decisions | Provides the generic prerequisite only; Product/SKU/UOM implementation remains unauthorized |

## 14. F0-B readiness checklist

- [x] `DEC-F0B-01 = OPTION A` is owner-approved and LOCKED.
- [x] SLA/overdue semantics are distinct from expiration.
- [x] Optional `expires_after_minutes`, request `expires_at`, terminal `EXPIRED`, and race behavior are exact.
- [x] `approval_requests` and `approval_actions` fields, immutability, constraints, and indexes are exact.
- [x] Company/scope ownership and cross-tenant behavior are exact.
- [x] Policy snapshot, proposed payload, and adapter boundaries are exact.
- [x] Maker/checker separation, current authorization, and explicit DENY precedence are exact.
- [x] `CTL-01..03` paths, operation IDs, permissions, payloads, concurrency, idempotency, and errors are exact.
- [x] Multi-step/`min_approvals` lifecycle and terminal behavior are exact.
- [x] Final subject activation, audit, idempotency, and outbox share one transaction.
- [x] Expiration never mutates the subject and writes audit plus `approval.expired` exactly once.
- [x] F1-A can consume the generic adapter boundary without Product/SKU rules entering F0-B.
- [x] Tests and Acceptance Criteria evidence obligations are mapped.
- [x] No conflict with locked F0-A or unrelated active contracts remains.
- [x] No unresolved `BLOCKER-F0B` remains.
- [x] No application code or executable migration is authorized by this document.

**Readiness result:** F0-B is **READY FOR IMPLEMENTATION**, subject to separate explicit Product Owner implementation authorization. F1-A and every later slice remain unauthorized.
