# TECHNICAL CONTRACT ADDENDUM v1.0

## TB Putra SR Unified Retail & Distribution System

**Status:** ACTIVE — LOCKED ADDENDUM v1.0  
**Date:** 2026-09-13  
**Effective date:** 2026-09-13  
**Change class:** Additive technical contract; limited explicit override  
**Approval record:** Activated by explicit Product Owner direction on 2026-09-13; DEC-001..DEC-011 approved as Option A; DEC-F0A-OWNER-01 and DEC-F0A-OWNER-02 approved for F0-A closeout
**Technical ownership:** Musa Abdullah Muhammad — primary accountable Technical Owner and development/staging/pilot primary on-call  
**Implementation authority:** F0-A Secure Tenant Context Spine only, explicitly authorized by the Product Owner on 2026-09-13. Later slices and production deployment remain unauthorized.
**Related ADR:** [ADR-0001](ADR-0001_TECHNOLOGY_STACK_RUNTIME_ARCHITECTURE.md)

## 1. Purpose and authority

This active addendum closes technical contract gaps that prevent safe implementation of:

1. AUTH-01..06 with rotating refresh-token families and reuse detection;
2. trusted anonymous hostname-to-company resolution;
3. protected publication administration feeding PUB-API-001..005;
4. explicit disposition of known state/enum contradictions.

One addendum is sufficient because these concerns share the same Gate 0 boundary: identity/trust context, protected technical administration, and contract consistency before scaffold. It avoids rewriting historical locked documents. It overrides older documents **only** for the exact deltas identified by ID below. All unrelated PRD, Business Rules, Lock Database, Lock API, Wireframe, Acceptance Criteria, Public Web Addendum, and Migration/Cutover Addendum content remains authoritative.

This file is active and LOCKED. Its additions and limited overrides are authoritative only for their explicitly identified scope. It does not rewrite or weaken any unrelated locked invariant.

### 1.1 Delta labels

- `ADDITIVE CONTRACT DELTA` — new compatible table, field, endpoint, permission, rule, error, event, or acceptance criterion.
- `LIMITED OVERRIDE` — explicit replacement of one conflicting technical statement, with its scope named.
- `CONFIG` — structure and rule are defined, but an effective value must be approved and stored/configured.
- `OWNER DECISION` — locked sources conflict or do not support a silent answer; DEC-001..DEC-011 below are now resolved and LOCKED.

## 2. AUTH / SESSION DATABASE CONTRACT DELTA

Everything in this section is marked **ADDITIVE CONTRACT DELTA**. No unrelated locked table is modified. The existing `users.password_hash`, `users.account_status`, `users.last_login_at`, and `users.mfa_enabled` fields remain.

### 2.1 Global rules for the new auth tables

**ADDITIVE CONTRACT DELTA AUTH-DB-001**

- Table and column names use plural `snake_case` and UUID identifiers.
- Every new table has `company_id`; every FK must resolve inside the same company.
- All timestamps are `timestamptz` UTC.
- All mutable rows have `version_no` and explicit optimistic updates.
- FKs use `ON DELETE RESTRICT`; auth/security history is never cascade-deleted.
- Raw passwords, TOTP codes, recovery codes, access tokens, refresh tokens, CSRF tokens, and challenge tokens are never persisted in plaintext.
- Token/challenge lookup uses HMAC-SHA-256 with a versioned key held outside PostgreSQL; recovery codes use a slow password-style hash or keyed hash with equivalent approved resistance.
- Encrypted secret/ciphertext fields use envelope encryption with a versioned KMS key ID.
- Sensitive values are prohibited from `audit_logs.before_json`, `after_json`, `idempotency_keys.response_json`, operational logs, traces, metrics, exports, and errors.
- Expiry is evaluated from database/server time. Client clocks are not authoritative.

### 2.2 `user_sessions`

**ADDITIVE CONTRACT DELTA AUTH-DB-002** — server-side authenticated session and selected operational context.

| Field | Type | Nullable | Key/default | Rule or FK |
|---|---|---:|---|---|
| `id` | uuid | NO | PK | Generated once; never reused |
| `company_id` | uuid | NO | FK `companies.id` | Tenant boundary |
| `user_id` | uuid | NO | FK `users.id` | Same company; account must be usable at issue time |
| `status` | varchar(16) | NO | DEFAULT `ACTIVE` | `ACTIVE`, `REVOKED`, `COMPROMISED` |
| `client_type` | varchar(24) | NO |  | `OPERATIONS_WEB`, `POS_WEB`, `DRIVER_WEB` |
| `client_name` | varchar(96) | YES |  | User-visible device/session label; sanitized |
| `auth_time` | timestamptz | NO |  | Successful primary authentication time |
| `last_seen_at` | timestamptz | NO |  | Throttled activity update; not on every request |
| `idle_expires_at` | timestamptz | NO |  | Cannot exceed absolute expiry |
| `absolute_expires_at` | timestamptz | NO |  | Hard session limit |
| `mfa_level` | varchar(16) | NO | DEFAULT `NONE` | `NONE`, `TOTP`, `RECOVERY` |
| `mfa_verified_at` | timestamptz | YES |  | Required when MFA level is not `NONE` |
| `security_epoch` | integer | NO | DEFAULT 1 | Per-session epoch; incremented on context or session-security change |
| `selected_branch_id` | uuid | YES | FK `branches.id` | Must be an effective allowed context |
| `selected_warehouse_id` | uuid | YES | FK `warehouses.id` | Must belong to selected branch/company |
| `selected_counter_id` | uuid | YES | FK `counters.id` | Must belong to selected branch/company |
| `csrf_token_hash` | char(64) | NO |  | Hash/HMAC of browser CSRF token |
| `user_agent_hash` | varchar(128) | YES |  | Redacted fingerprint; not authorization input |
| `ip_hash` | varchar(128) | YES |  | Keyed/redacted; never raw IP in this table |
| `revoked_at` | timestamptz | YES |  | Set once on revocation/compromise |
| `revoked_by` | uuid | YES | FK `users.id` | Null for system expiry/security action |
| `revocation_reason` | varchar(64) | YES |  | Stable non-secret reason code |
| `version_no` | integer | NO | DEFAULT 1 | Optimistic locking |
| `created_at` | timestamptz | NO | DEFAULT now() | UTC |
| `created_by` | uuid | YES | FK `users.id` | User for successful login; nullable during bootstrap |
| `updated_at` | timestamptz | NO | DEFAULT now() | Latest mutation |
| `updated_by` | uuid | YES | FK `users.id` | User/system actor |

**Constraints**

- `idle_expires_at <= absolute_expires_at`.
- `status = 'ACTIVE'` requires `revoked_at IS NULL`, `revoked_by IS NULL`, and `revocation_reason IS NULL`.
- `status IN ('REVOKED','COMPROMISED')` requires `revoked_at` and `revocation_reason`.
- `mfa_level <> 'NONE'` requires `mfa_verified_at`.
- Selected context FKs must share `company_id`; warehouse/counter must belong to selected branch when present.
- Changing selected context never expands authorization and must pass AUTH-05 effective-context checks.

**Required indexes**

- `(company_id, user_id, status, absolute_expires_at)`.
- `(idle_expires_at) WHERE status = 'ACTIVE'`.
- `(absolute_expires_at) WHERE status = 'ACTIVE'`.
- `(selected_branch_id, status) WHERE selected_branch_id IS NOT NULL`.

### 2.3 `refresh_token_families`

**ADDITIVE CONTRACT DELTA AUTH-DB-003** — one rotation family per authenticated session.

| Field | Type | Nullable | Key/default | Rule or FK |
|---|---|---:|---|---|
| `id` | uuid | NO | PK | Stable family identifier |
| `company_id` | uuid | NO | FK `companies.id` | Tenant boundary |
| `user_session_id` | uuid | NO | FK `user_sessions.id` | Same company |
| `status` | varchar(16) | NO | DEFAULT `ACTIVE` | `ACTIVE`, `REVOKED`, `COMPROMISED` |
| `latest_sequence_no` | bigint | NO | DEFAULT 0 | Incremented atomically on rotation |
| `absolute_expires_at` | timestamptz | NO |  | Cannot exceed session absolute expiry |
| `revoked_at` | timestamptz | YES |  | Set once |
| `revoked_by` | uuid | YES | FK `users.id` | Null for system/reuse action |
| `revocation_reason` | varchar(64) | YES |  | Stable non-secret code |
| `compromised_at` | timestamptz | YES |  | Required for reuse detection |
| `version_no` | integer | NO | DEFAULT 1 | Optimistic/row-lock version |
| `created_at` | timestamptz | NO | DEFAULT now() | UTC |
| `created_by` | uuid | YES | FK `users.id` | Session user/system |
| `updated_at` | timestamptz | NO | DEFAULT now() | Latest mutation |
| `updated_by` | uuid | YES | FK `users.id` | User/system actor |

**Constraints and uniqueness**

- `UNIQUE(user_session_id)`; one family per session in v0.1.
- `latest_sequence_no >= 0`.
- `status = 'ACTIVE'` requires all revocation/compromise fields null.
- `status = 'REVOKED'` requires `revoked_at` and `revocation_reason`.
- `status = 'COMPROMISED'` requires `revoked_at`, `compromised_at`, and `revocation_reason = 'REFRESH_TOKEN_REUSE'`.
- `absolute_expires_at` cannot exceed the linked session `absolute_expires_at`.

**Required indexes**

- `(company_id, status, absolute_expires_at)`.
- `(absolute_expires_at) WHERE status = 'ACTIVE'`.

### 2.4 `refresh_tokens`

**ADDITIVE CONTRACT DELTA AUTH-DB-004** — appendable lineage with controlled consumption/revocation fields.

| Field | Type | Nullable | Key/default | Rule or FK |
|---|---|---:|---|---|
| `id` | uuid | NO | PK | Non-secret token identifier |
| `company_id` | uuid | NO | FK `companies.id` | Tenant boundary |
| `refresh_token_family_id` | uuid | NO | FK `refresh_token_families.id` | Same company |
| `sequence_no` | bigint | NO |  | Starts at 1; monotonic within family |
| `parent_refresh_token_id` | uuid | YES | FK `refresh_tokens.id` | Null only for family root |
| `replaced_by_refresh_token_id` | uuid | YES | FK `refresh_tokens.id` | Set on successful rotation |
| `token_hash` | char(64) | NO |  | HMAC-SHA-256 lookup; never raw token |
| `token_hash_key_id` | varchar(96) | NO |  | Versioned secret key reference |
| `issued_at` | timestamptz | NO |  | UTC |
| `expires_at` | timestamptz | NO |  | At or before family/session expiry |
| `consumed_at` | timestamptz | YES |  | Set once on successful rotation |
| `revoked_at` | timestamptz | YES |  | Set once for explicit/family revocation |
| `revocation_reason` | varchar(64) | YES |  | Stable non-secret code |
| `rotation_idempotency_key` | varchar(128) | YES |  | Key that consumed this token |
| `rotation_request_hash` | char(64) | YES |  | Secret-redacted/HMAC request fingerprint |
| `retry_token_ciphertext` | bytea | YES |  | Short-lived encrypted raw token represented by this row, solely for exact safe issuance retry |
| `retry_encryption_key_id` | varchar(96) | YES |  | KMS key reference |
| `retry_recoverable_until` | timestamptz | YES |  | Hard short retry window; ciphertext erased after |
| `version_no` | integer | NO | DEFAULT 1 | Controlled mutation version |
| `created_at` | timestamptz | NO | DEFAULT now() | UTC |
| `updated_at` | timestamptz | NO | DEFAULT now() | Latest controlled mutation |

**Constraints and uniqueness**

- `UNIQUE(refresh_token_family_id, sequence_no)`.
- `UNIQUE(token_hash_key_id, token_hash)`.
- `UNIQUE(parent_refresh_token_id) WHERE parent_refresh_token_id IS NOT NULL`; lineage cannot fork.
- `UNIQUE(replaced_by_refresh_token_id) WHERE replaced_by_refresh_token_id IS NOT NULL`.
- Root token has `sequence_no = 1` and null parent; every later token has parent in the same family and `sequence_no = parent.sequence_no + 1`.
- Successful rotation atomically sets `consumed_at`, `replaced_by_refresh_token_id`, `rotation_idempotency_key`, and `rotation_request_hash` on the parent and inserts exactly one successor.
- `retry_token_ciphertext`, key ID, and recoverable-until are either all null or all non-null.
- Retry ciphertext may exist only until `retry_recoverable_until`, contains only the raw refresh secret represented by that same row, and must then be erased. It permits an idempotent login retry to reissue the root cookie and an idempotent refresh retry to reissue the already-created successor cookie without creating another token.
- Expired tokens are invalid by time even before housekeeping marks/cleans them.
- No token row is hard-deleted before the security-retention period.

**Required indexes**

- `(refresh_token_family_id, sequence_no DESC)`.
- `(refresh_token_family_id, consumed_at, revoked_at)`.
- `(expires_at)`.
- `(retry_recoverable_until) WHERE retry_token_ciphertext IS NOT NULL`.

### 2.5 `user_mfa_factors`

**ADDITIVE CONTRACT DELTA AUTH-DB-005** — enrolled MFA factor state.

| Field | Type | Nullable | Key/default | Rule or FK |
|---|---|---:|---|---|
| `id` | uuid | NO | PK | Stable factor identifier |
| `company_id` | uuid | NO | FK `companies.id` | Tenant boundary |
| `user_id` | uuid | NO | FK `users.id` | Same company |
| `factor_type` | varchar(16) | NO |  | v0.1: `TOTP` |
| `status` | varchar(16) | NO | DEFAULT `PENDING` | `PENDING`, `ACTIVE`, `REVOKED` |
| `label` | varchar(96) | YES |  | Sanitized user label |
| `secret_ciphertext` | bytea | NO |  | Envelope-encrypted TOTP secret |
| `secret_key_id` | varchar(96) | NO |  | KMS key reference |
| `enrolled_at` | timestamptz | NO |  | UTC |
| `verified_at` | timestamptz | YES |  | Required for ACTIVE |
| `last_used_at` | timestamptz | YES |  | Updated on successful factor use |
| `revoked_at` | timestamptz | YES |  | Set once |
| `revoked_by` | uuid | YES | FK `users.id` | User/admin/system |
| `revocation_reason` | varchar(64) | YES |  | Stable code |
| `version_no` | integer | NO | DEFAULT 1 | Optimistic locking |
| `created_at` | timestamptz | NO | DEFAULT now() | UTC |
| `created_by` | uuid | NO | FK `users.id` | Enrolling actor |
| `updated_at` | timestamptz | NO | DEFAULT now() | Latest mutation |
| `updated_by` | uuid | YES | FK `users.id` | Latest actor |

**Constraints and indexes**

- One `PENDING` or `ACTIVE` TOTP factor per user in v0.1: partial unique `(company_id, user_id, factor_type) WHERE status IN ('PENDING','ACTIVE')`.
- `ACTIVE` requires `verified_at`; `REVOKED` requires `revoked_at` and reason.
- `(company_id, user_id, status)` index.
- Secret ciphertext is never returned after initial enrollment response and never copied to audit/log/export.

### 2.6 `auth_challenges`

**ADDITIVE CONTRACT DELTA AUTH-DB-006** — short-lived MFA login or step-up challenge.

| Field | Type | Nullable | Key/default | Rule or FK |
|---|---|---:|---|---|
| `id` | uuid | NO | PK | Public challenge identifier |
| `company_id` | uuid | NO | FK `companies.id` | Tenant boundary |
| `user_id` | uuid | NO | FK `users.id` | Same company |
| `user_session_id` | uuid | YES | FK `user_sessions.id` | Required for step-up; null for pre-session login |
| `user_mfa_factor_id` | uuid | YES | FK `user_mfa_factors.id` | Selected factor where known |
| `purpose` | varchar(24) | NO |  | `LOGIN_MFA`, `STEP_UP`, `MFA_ENROLLMENT` |
| `status` | varchar(16) | NO | DEFAULT `PENDING` | `PENDING`, `VERIFIED`, `CONSUMED`, `EXPIRED`, `CANCELLED` |
| `challenge_token_hash` | char(64) | NO |  | Hash/HMAC of separate opaque challenge token |
| `challenge_hash_key_id` | varchar(96) | NO |  | Versioned lookup key |
| `attempt_count` | integer | NO | DEFAULT 0 | Incremented atomically for failed verification |
| `max_attempts` | integer | NO | DEFAULT 5 | CONFIG cannot exceed approved security maximum |
| `expires_at` | timestamptz | NO |  | Proposed default five minutes |
| `verified_at` | timestamptz | YES |  | Set once |
| `consumed_at` | timestamptz | YES |  | Set once when tokens/action issued |
| `request_id` | varchar(96) | YES |  | Correlation only |
| `ip_hash` | varchar(128) | YES |  | Keyed/redacted |
| `version_no` | integer | NO | DEFAULT 1 | Optimistic/atomic attempt update |
| `created_at` | timestamptz | NO | DEFAULT now() | UTC |
| `updated_at` | timestamptz | NO | DEFAULT now() | Latest attempt/status mutation |

**Constraints and indexes**

- `UNIQUE(challenge_hash_key_id, challenge_token_hash)`.
- `attempt_count BETWEEN 0 AND max_attempts`; reaching max attempts atomically cancels the challenge.
- `expires_at > created_at`; expired challenge cannot be verified even if status cleanup has not run.
- VERIFIED requires `verified_at`; CONSUMED requires both verified and consumed timestamps.
- `(company_id, user_id, status, expires_at)` and `(expires_at, status)` indexes.
- TOTP/recovery values are verified in memory and never stored on the challenge row.

### 2.7 `user_mfa_recovery_codes`

**ADDITIVE CONTRACT DELTA AUTH-DB-007** — single-use recovery-code evidence.

| Field | Type | Nullable | Key/default | Rule or FK |
|---|---|---:|---|---|
| `id` | uuid | NO | PK | Stable record identifier |
| `company_id` | uuid | NO | FK `companies.id` | Tenant boundary |
| `user_id` | uuid | NO | FK `users.id` | Same company |
| `user_mfa_factor_id` | uuid | NO | FK `user_mfa_factors.id` | Owning factor set |
| `code_hash` | char(64) | NO |  | Keyed hash; never plaintext |
| `code_hash_key_id` | varchar(96) | NO |  | Versioned secret key reference |
| `consumed_at` | timestamptz | YES |  | Set atomically on first valid use |
| `revoked_at` | timestamptz | YES |  | Set when codes rotate/factor revokes |
| `version_no` | integer | NO | DEFAULT 1 | Atomic consume/revoke version |
| `created_at` | timestamptz | NO | DEFAULT now() | UTC |
| `updated_at` | timestamptz | NO | DEFAULT now() | Latest consume/revoke mutation |
| `updated_by` | uuid | YES | FK `users.id` | User/system actor |

**Constraints and indexes**

- `UNIQUE(user_mfa_factor_id, code_hash_key_id, code_hash)`.
- A code with `consumed_at`, `revoked_at`, or expired/revoked factor is invalid.
- `(company_id, user_id, consumed_at, revoked_at)` index.
- Generate ten codes by proposed default; show plaintext once only; rotating codes revokes every unused previous code in one transaction.

### 2.8 Atomic rotation, revocation, and reuse behavior

**ADDITIVE CONTRACT DELTA AUTH-DB-008**

Successful refresh is one database transaction:

1. derive token HMAC and find token without logging it;
2. lock token, family, and session rows;
3. reject expired/revoked/compromised/session-invalid/account-invalid state;
4. if token is active, insert exactly one successor, consume parent, increment family sequence/version, and write security audit;
5. temporarily envelope-encrypt the newly issued successor on its own token row only for the approved idempotent-retry window;
6. commit before returning access token and refresh cookie.

Reuse detection is one database transaction:

1. a consumed token presented with the same idempotency key/request hash while its successor's retry ciphertext remains recoverable returns that same successor and is not reuse;
2. every other presentation of a consumed/replaced token is reuse;
3. reuse locks and marks family `COMPROMISED`, session `COMPROMISED`, revokes all unexpired tokens, writes `auth.refresh.reuse_detected`, and appends an outbox security event;
4. no new access token is issued and reauthentication is required;
5. the response remains non-enumerating and contains no token/family details.

Explicit session/family revocation is atomic and idempotent. It marks the session/family terminal, revokes active tokens, removes retry ciphertext, writes audit/outbox, and prevents every future refresh. Short-lived access tokens expire naturally; sensitive commands additionally check account/session security epoch according to policy.

### 2.9 Retention and destruction

**ADDITIVE CONTRACT DELTA AUTH-DB-009**

- Retry token ciphertext: erase immediately after successful duplicate retry or no later than 30 seconds after issue by proposed default; never retain beyond the approved retry window.
- Pending auth challenges: expire after five minutes by proposed default; retain metadata (not presented codes/tokens) for 90 days after terminal state.
- Sessions, token families, and token lineage metadata: retain at least 365 days after expiry/revocation/compromise for security investigation, then purge through an audited job when no legal hold applies.
- Recovery-code hashes: retain 365 days after use/revocation, then purge with factor/session evidence rules.
- `audit_logs` and outbox retention continue to follow the existing retention contract and may outlive auth operational rows.
- Purging must be company-scoped, idempotent, observable, and must never delete users or immutable audit records.

## 3. AUTH API / TRANSPORT DELTA

### 3.1 Limited transport override

**LIMITED OVERRIDE AUTH-API-DELTA-001**

Lock API AUTH-01 says “return access and refresh tokens.” For browser clients, this addendum defines the exact secure transport:

- access token and expiry metadata are returned in the JSON success envelope;
- the raw refresh token is returned only through `Set-Cookie`, never inside JSON;
- this remains semantically a returned rotating refresh token and does not change AUTH-01/02 behavior;
- non-browser clients are out of v0.1 scope unless a separately approved sender-constrained transport is added.

### 3.2 Token and cookie contract

**ADDITIVE CONTRACT DELTA AUTH-API-DELTA-002**

Access token:

- signed JWT; asymmetric signing; required `iss`, `sub`, `aud`, `iat`, `nbf`, `exp`, `jti`, `session_id`, `company_id`, and `security_epoch` claims;
- no password, refresh token, MFA secret, customer data, role list, warehouse stock, or other sensitive payload;
- effective role/permission/DENY/scope is checked server-side, not trusted solely from claims;
- sent only as `Authorization: Bearer <access_token>`;
- browser keeps it in memory, not local/session storage.

Refresh cookie:

- name: `__Host-tbpsr_refresh`;
- attributes: `Secure; HttpOnly; SameSite=Strict; Path=/`; `Domain` is omitted;
- `Max-Age` cannot exceed the individual token, family, or session remaining lifetime;
- value is an opaque, cryptographically random token of at least 256 bits;
- business endpoints ignore the cookie for authentication.

CSRF cookie:

- name: `__Host-tbpsr_csrf`;
- attributes: `Secure; SameSite=Strict; Path=/`; `Domain` omitted; intentionally not HttpOnly;
- value must match `X-CSRF-Token` after server-side hash/session binding;
- rotated at login and after privilege/session security changes.

### 3.3 AUTH-01 login

**ADDITIVE CONTRACT DELTA AUTH-API-DELTA-003** clarifies existing `POST /api/v1/auth/login`.

Request JSON:

```json
{
  "username": "string",
  "password": "string",
  "client_type": "OPERATIONS_WEB|POS_WEB|DRIVER_WEB",
  "client_name": "optional string"
}
```

Rules:

- Company is resolved from the trusted operations hostname/proxy context; `company_id` in body/query/client header is rejected and never selects a tenant.
- JSON only; exact trusted `Origin` and fetch-metadata checks are required for browsers.
- `Idempotency-Key` is required as already locked. It creates at most one session/family. Credential values are never written to the idempotency record.
- Username/account failure is externally non-enumerating.
- Password success with required MFA returns HTTP 202 with `challenge_id`, one opaque `challenge_token`, allowed method labels, and `expires_at`; no access/refresh token is issued.
- Password success without required MFA returns HTTP 200, creates session/family/root token atomically, sets refresh and CSRF cookies, and returns access metadata.
- Login success updates `users.last_login_at` after the session transaction commits; failure does not expose account existence.

Success data:

```json
{
  "data": {
    "token_type": "Bearer",
    "access_token": "jwt",
    "expires_in": 600,
    "expires_at": "timestamptz",
    "refresh_expires_at": "timestamptz",
    "session_id": "uuid",
    "mfa_level": "NONE|TOTP|RECOVERY"
  },
  "meta": {"request_id": "uuid", "server_time": "timestamptz"}
}
```

### 3.4 AUTH-02 refresh

**ADDITIVE CONTRACT DELTA AUTH-API-DELTA-004** clarifies existing `POST /api/v1/auth/refresh`.

- Request body is empty JSON or absent.
- Requires `__Host-tbpsr_refresh`, `X-CSRF-Token`, trusted exact Origin, and `Idempotency-Key`.
- Performs the atomic rotation contract in AUTH-DB-008.
- On success: HTTP 200, new access-token metadata, replacement refresh cookie, same CSRF/session binding, and no raw refresh token in JSON.
- Same idempotency key/request hash inside the retry-recovery window returns the same successor refresh cookie and same session/resource identity without a second rotation.
- Changed request/key or replay of a consumed token triggers family compromise and `AUTH_REFRESH_REUSED`.

### 3.5 AUTH-03 logout and revocation

**ADDITIVE CONTRACT DELTA AUTH-API-DELTA-005** clarifies existing `POST /api/v1/auth/logout`.

- Accepts a valid bearer access token and/or identifiable refresh cookie; cookie use requires CSRF and Origin checks.
- Revokes the current session/family atomically and idempotently.
- Returns HTTP 204 and clears both host cookies with matching attributes.
- Invalid/already-cleared cookies still return 204 to avoid enumeration; an identifiable suspicious token is audited internally.

Additional protected session endpoints:

| ID | Method/path | Permission | Behavior | Idempotency/concurrency |
|---|---|---|---|---|
| AUTH-12 | `GET /api/v1/me/sessions` | authenticated self | List safe current-user session metadata; never token hashes/secrets | safe GET |
| AUTH-13 | `POST /api/v1/me/sessions/{sessionId}/revoke` | authenticated self | Revoke one owned session/family | Idempotency required; current version required |
| IAM-09 | `POST /api/v1/users/{userId}/sessions/revoke` | `admin.user_session.revoke` | Revoke one/all target-user sessions within effective company scope with reason | Idempotency required; audit/outbox atomic |

### 3.6 MFA additions

**ADDITIVE CONTRACT DELTA AUTH-API-DELTA-006**

| ID | Method/path | Permission | Behavior |
|---|---|---|---|
| AUTH-07 | `POST /api/v1/auth/mfa/verify` | challenge bearer | Verify TOTP or recovery code; consume challenge; issue session/tokens only for LOGIN_MFA |
| AUTH-08 | `POST /api/v1/me/mfa/totp/enroll` | authenticated self + recent auth | Create PENDING factor and return secret/provisioning URI once |
| AUTH-09 | `POST /api/v1/me/mfa/totp/confirm` | authenticated self + enrollment challenge | Verify code, activate factor, return ten recovery codes once |
| AUTH-10 | `POST /api/v1/me/mfa/recovery-codes/rotate` | authenticated self + step-up | Revoke prior unused codes and issue new set once |
| AUTH-11 | `POST /api/v1/me/mfa/{factorId}/deactivate` | authenticated self + step-up | Revoke factor; block removal if company policy requires MFA and no replacement exists |

AUTH-07 request contains `challenge_id`, `challenge_token`, `method` (`TOTP` or `RECOVERY`), and `code`. Codes are redacted before logging. Failed attempts atomically increment challenge count. Recovery use atomically consumes exactly one code and marks session MFA level `RECOVERY`; policy may require TOTP re-enrollment.

### 3.7 AUTH-04..06 reconciliation

**ADDITIVE CONTRACT DELTA AUTH-API-DELTA-007**

- AUTH-04 `GET /api/v1/me` is unchanged; it returns safe identity, employee, roles, permissions, effective scopes, and current session/MFA summary.
- AUTH-05 `GET /api/v1/me/contexts` is unchanged; it derives allowed contexts from active assignments and DENY rules, not session claims alone.
- AUTH-06 `POST /api/v1/me/context` validates the requested company/branch/warehouse/counter against AUTH-05, updates only selected session context, increments session `version_no`, audits selection, and returns the selected context plus a replacement short-lived access token. It never changes authorization or role/scope assignments.
- AUTH-06 requires bearer token, `Idempotency-Key`, and current session `expected_version` or `If-Match`.

### 3.8 Expiry and CONFIG values

The behavior is locked; effective durations are CONFIG within these proposed safe bounds:

| ID | Value | Proposed default | Bound/behavior |
|---|---|---:|---|
| AUTH-CFG-01 | Access-token TTL | 10 minutes | Maximum 15 minutes |
| AUTH-CFG-02 | Session idle timeout | 12 hours | Role/client policy may shorten; refresh extends idle only |
| AUTH-CFG-03 | Session/family absolute lifetime | 7 days | Cannot be extended by rotation |
| AUTH-CFG-04 | Individual refresh-token expiry | remaining idle/absolute lifetime | Never beyond family/session |
| AUTH-CFG-05 | MFA challenge TTL | 5 minutes | Maximum 10 minutes |
| AUTH-CFG-06 | MFA maximum attempts | 5 | Cannot increase without Security approval |
| AUTH-CFG-07 | Recent-auth/step-up window | 15 minutes | Sensitive-command policy may shorten |
| AUTH-CFG-08 | Idempotent retry recovery | 30 seconds | Maximum 60 seconds; ciphertext erased after |
| AUTH-CFG-09 | Maximum active sessions/user | 5 | Oldest revocation policy requires Owner/Security approval |

**LIMITED OVERRIDE AUTH-CFG-MAP-001**

- `AUTH-CFG-01` is the canonical specialization of older `API-CFG-01`. The older 15-minute value remains the absolute maximum, while 10 minutes is the development/test default until a production-effective value is approved.
- `AUTH-CFG-02..04` are the canonical specialization of older `API-CFG-02`. The older 30-day refresh baseline is superseded for v0.1 browser sessions: no token may exceed the approved idle, family, or absolute session boundary, whose development/test default is seven days.
- Endpoint-specific auth limits in Section 3.11 take precedence over generic `API-CFG-03` interactive limits. Generic limits may be stricter but may not weaken login, MFA, refresh reuse-detection, logout, or revocation controls.
- These remain CONFIG values. F0-A must implement the mechanism and use the documented development/test defaults; Security/Owner approval is required before production-effective activation.

Expiry returns 401 and requires refresh or reauthentication according to token/session state. Clock skew is server CONFIG with proposed maximum 60 seconds and never extends refresh/session expiry.

### 3.9 Error contract

**ADDITIVE CONTRACT DELTA AUTH-API-DELTA-008**

| Error code | HTTP | External meaning | Retryable |
|---|---:|---|---:|
| `AUTH_INVALID_CREDENTIALS` | 401 | Login failed; no account-existence detail | false |
| `AUTH_MFA_REQUIRED` | 202 | Additional factor required; challenge returned | true |
| `AUTH_MFA_INVALID` | 401 | Factor/recovery verification failed | true until challenge limit |
| `AUTH_CHALLENGE_EXPIRED` | 401 | Challenge expired/terminal | false |
| `AUTH_ACCESS_TOKEN_EXPIRED` | 401 | Access token expired | true through refresh |
| `AUTH_REFRESH_INVALID` | 401 | Refresh token absent, malformed, unknown, or expired | false |
| `AUTH_REFRESH_REUSED` | 401 | Reuse detected; family/session revoked; reauthenticate | false |
| `AUTH_SESSION_REVOKED` | 401 | Session/family no longer usable | false |
| `AUTH_REAUTH_REQUIRED` | 401 | Recent authentication/MFA required | false until reauth |
| `AUTH_CSRF_FAILED` | 403 | Cookie-auth request failed CSRF/Origin validation | false |
| `AUTH_CONTEXT_INVALID` | 403 | Requested context not effective/allowed | false |
| `AUTH_RATE_LIMITED` | 429 | Risk/rate threshold reached | true after `Retry-After` |

Internal account-disabled/unknown-user distinctions may appear only in protected security telemetry, never in public error text.

### 3.10 Audit and outbox events

**ADDITIVE CONTRACT DELTA AUTH-API-DELTA-009**

Required audit action/event names:

- `auth.login.succeeded`, `auth.login.failed`;
- `auth.mfa.challenge_created`, `auth.mfa.verified`, `auth.mfa.failed`;
- `auth.refresh.rotated`, `auth.refresh.reuse_detected`;
- `auth.session.context_changed`, `auth.session.revoked`, `auth.session.compromised`;
- `auth.mfa.factor_enrolled`, `auth.mfa.factor_revoked`;
- `auth.mfa.recovery_codes_rotated`, `auth.mfa.recovery_code_used`.

Unknown-user login attempts use `entity_type = 'authentication_attempt'` and a generated request UUID as `entity_id`. No username/password/token/code/cookie is written to before/after JSON. High-risk events (`reuse_detected`, administrative revoke, recovery use, repeated failure) also append an outbox security event after the same transaction.

### 3.11 Rate limiting

**ADDITIVE CONTRACT DELTA AUTH-API-DELTA-010**

Proposed initial thresholds, all CONFIG with Security approval:

- AUTH-01: five failures per normalized username + source risk key per 15 minutes, and 30 attempts per source risk key per 15 minutes; progressive delay after threshold.
- AUTH-02: ten attempts per session/family per minute; reuse detection is not suppressed by rate limiting.
- AUTH-07/09: maximum five verification attempts per challenge plus ten attempts per user per 15 minutes.
- AUTH-08/10/11 and session revoke: five sensitive changes per user per hour.
- Responses include `Retry-After` where safe. Rate-limit keys are keyed hashes, not raw usernames/IPs. Distributed limits fail closed for login/MFA where safe and must not block logout/revocation.

### 3.12 F0-A owner closeout: protected administrator and remote security changes

**LIMITED OVERRIDE DEC-F0A-OWNER-01 — Protected Owner Identity**

- The canonical protected owner-equivalent role code for F0-A access continuity is `SYSTEM_ADMIN`. No additive `OWNER` role, alias, permission, or database state is introduced.
- Where AC-ADM-01-01..04 or an older workflow/wireframe uses the display terms “Owner”, “Super Admin”, “System Admin”, or “last owner” for F0-A access continuity, the authoritative machine interpretation is an active system role whose exact code is `SYSTEM_ADMIN`.
- At least one usable `SYSTEM_ADMIN` must remain per company. Usable means: active, non-deleted user with `account_status = 'ACTIVE'`; active, non-deleted `SYSTEM_ADMIN` system role; effective role assignment; effective `COMPANY` `ALLOW` for that same company; and no effective `COMPANY` `DENY` from the user or any effective role.
- User deactivation, `SYSTEM_ADMIN` role revocation, revocation of its required company scope, adding a conflicting company `DENY`, or any other administrative mutation that would leave zero usable `SYSTEM_ADMIN` users must fail atomically with `STATE_CONFLICT`.
- Competing mutations that could remove the last two usable administrators must serialize at the database transaction boundary. Exactly one may succeed; the transaction that would leave zero must roll back completely.
- The `SYSTEM_ADMIN` code/system-role identity cannot be changed or deactivated through generic role administration. Generic IAM-08 permission replacement for `SYSTEM_ADMIN` is prohibited because it could make the final protected administrator unusable. A future authority change requires an explicit governance-approved contract/migration, not a generic runtime edit.
- UI wording may use “System Administrator” or its localized equivalent, but server-side `SYSTEM_ADMIN` enforcement is authoritative.

This is a narrow override of the ambiguous protected-role label in AC-ADM-01-01..04 and related Master Data/Admin presentation text. It does not make `SYSTEM_ADMIN` a business-domain owner outside the F0-A administrative continuity rule.

**LIMITED OVERRIDE DEC-F0A-OWNER-02 — Revoke affected sessions and require reauthentication**

- A security-sensitive change affecting a user must atomically revoke every affected active `user_sessions` row, its active `refresh_token_families` row, and all token lineage rows; remove any retry ciphertext; increment the session `security_epoch`/`version_no`; and write the existing `auth.session.revoked` audit plus `security.session.revoked` outbox evidence in the initiating transaction.
- Applicable changes include role assignment/revocation, permission-effective role changes, scope assignment/revocation, MFA factor activation/deactivation, recovery-code rotation, account identity/security changes, account deactivation, and explicit administrative session revocation.
- An access token issued before that transaction must return `AUTH_SESSION_REVOKED`. An old refresh token must return `AUTH_SESSION_REVOKED`; old CSRF/session state cannot refresh, restore, or silently recover authority.
- No additive CSRF replacement-token protocol is introduced. The Section 3.2 phrase “rotated ... after privilege/session security changes” is satisfied by revoking the affected session and requiring a new AUTH-01/AUTH-07 authentication flow. That new session receives a new refresh family and fresh `__Host-tbpsr_csrf` value. It is not an in-place rotation of the revoked session.
- The same-session CSRF binding remains unchanged only for an ordinary successful AUTH-02 refresh that has no intervening security change. AUTH-06 context selection remains a versioned context change and never expands authority.
- The initiating administrative response may commit successfully, but a browser whose own session was affected must clear in-memory authority and reauthenticate. Any failure remains fail-closed.

This narrowly overrides any older interpretation of AC-ADM-01-03 or TECH-AC-AUTH-007 under which an epoch increment alone, or an undefined in-place CSRF replacement, would allow the affected browser session to regain authority. It does not weaken TECH-AC-AUTH-006 CSRF/Origin checks or the existing refresh-reuse compromise contract.

**ADDITIVE CONTRACT DELTA F0A-UI-001 — Existing role detail response for locked administration UI**

- No new endpoint is added. Existing `GET /api/v1/roles/{id}` / `getRole` includes the current complete permission assignments as `permissions[]` with `permission_id`, canonical `code`, and `effect = ALLOW|DENY`.
- The response is company-scoped and requires the existing `admin.role.read` permission. It exposes no user assignments, hidden scope names, secrets, or cross-company data.
- `/admin/access` uses this read model to render the AC-ADM-01-06 semantic permission check state before IAM-08 complete-set replacement. Schedule controls remain labeled, security-sensitive changes show reauthentication impact, inaccessible actions are absent, and server permission/scope/version checks remain authoritative.

## 4. PUBLIC HOSTNAME RESOLUTION CONTRACT

### 4.1 `company_hostnames`

**ADDITIVE CONTRACT DELTA HOST-DB-001** — canonical trusted hostname registry.

This is a new `MASTER`-style table; it does not alter `companies` or `branches`.

| Field | Type | Nullable | Key/default | Rule or FK |
|---|---|---:|---|---|
| `id` | uuid | NO | PK | Stable identifier |
| `company_id` | uuid | NO | FK `companies.id` | Tenant boundary |
| `hostname` | varchar(253) | NO |  | Lowercase normalized ASCII/IDNA hostname; no scheme/port/path/trailing dot |
| `site_type` | varchar(16) | NO |  | `PUBLIC`, `OPERATIONS` |
| `hostname_type` | varchar(16) | NO |  | `PRIMARY`, `ALIAS`, `STAGING` |
| `verification_status` | varchar(24) | NO | DEFAULT `PENDING` | `PENDING`, `VERIFIED`, `REVOKED` |
| `is_primary` | boolean | NO | DEFAULT false | One verified active primary per company/site type |
| `redirect_to_primary` | boolean | NO | DEFAULT false | Page request may 308 to primary; API context remains same company |
| `verification_method` | varchar(24) | YES |  | `DNS_TXT`, `MANAGED_DOMAIN`, `STAGING_SYSTEM` |
| `verification_token_hash` | char(64) | YES |  | Never expose after creation |
| `verified_at` | timestamptz | YES |  | Required for VERIFIED |
| `verified_by` | uuid | YES | FK `users.id` | Null only for trusted automated verification |
| `active` | boolean | NO | DEFAULT true | Inactive never resolves |
| `version_no` | integer | NO | DEFAULT 1 | Optimistic locking |
| `created_at` | timestamptz | NO | DEFAULT now() | UTC |
| `created_by` | uuid | NO | FK `users.id` | Maker |
| `updated_at` | timestamptz | NO | DEFAULT now() | Latest mutation |
| `updated_by` | uuid | YES | FK `users.id` | Latest actor |
| `deleted_at` | timestamptz | YES |  | Soft delete only after revoked/unreferenced |

**Constraints and indexes**

- Global case-insensitive `UNIQUE(lower(hostname))`; one hostname can never map to two companies/site types.
- Partial unique `(company_id, site_type) WHERE active AND is_primary AND verification_status = 'VERIFIED' AND hostname_type <> 'STAGING'`.
- Wildcards, IP literals, localhost, user-info, ports, paths, and public-suffix-only values are prohibited in production rows.
- VERIFIED requires `verified_at` and verification method; REVOKED cannot resolve.
- PRIMARY requires `is_primary = true`; ALIAS/STAGING require `is_primary = false` unless a staging-only primary is explicitly approved.
- Required indexes: `(company_id, site_type, active)`, `(verification_status, active)`, and lookup unique index on `lower(hostname)`.

### 4.2 Trusted source and normalization

**ADDITIVE CONTRACT DELTA HOST-API-001**

- The public request hostname is taken from the TLS/load-balancer routed host after the trusted edge strips all inbound `Forwarded`, `X-Forwarded-Host`, and similar client-supplied headers and writes one authenticated internal value.
- The application trusts forwarded host/proto information only from configured proxy/service identities or private network hops.
- Normalize by removing a permitted trailing dot, lowercasing, IDNA-to-ASCII conversion, and rejecting illegal characters/ports before lookup.
- `company_id`, company code, site ID, or branch ID in anonymous body/query/header/cookie never establishes tenant identity and is ignored or rejected.
- The resolved tuple is `{company_id, company_hostname_id, site_type, canonical_hostname}` and is immutable for the request.

### 4.3 Lookup precedence

**ADDITIVE CONTRACT DELTA HOST-API-002**

1. Exact normalized hostname with `active = true`, `verification_status = 'VERIFIED'`, and matching environment/site type.
2. If exact row is an ALIAS with `redirect_to_primary = true`, public page requests receive 308 to the verified PUBLIC primary; `/api/v1/public/*` may serve directly but resolves the same company and canonical URL metadata.
3. STAGING rows resolve only in the isolated staging environment and never in production.
4. No default/fallback company exists. Unknown, pending, revoked, inactive, wrong-environment, or wrong-site-type hostname returns public-safe HTTP 404 `PUBLIC_SITE_NOT_FOUND`.

### 4.4 Cache and invalidation

**ADDITIVE CONTRACT DELTA HOST-API-003**

- Cache key is `environment + normalized_hostname`; cached value includes hostname `version_no`, company ID, site type, and canonical hostname.
- Proposed positive TTL: five minutes. Proposed negative TTL: 60 seconds. Both are CONFIG and may be shortened.
- Create/verify/revoke/disable/primary changes emit `public.hostname.changed`; all affected positive and negative entries are invalidated immediately.
- Cache failure falls back to PostgreSQL lookup. Cache content cannot make a pending/revoked hostname valid.
- Host resolution occurs before any public cache/read-model key is constructed, and the resolved `company_id` is included in every downstream cache/search key and SQL predicate.

### 4.5 Spoofing and company isolation

**ADDITIVE CONTRACT DELTA HOST-SEC-001**

- Edge routing uses an allowlist/managed certificate for verified hostnames; unknown Host values do not reach a default tenant application route.
- Direct container/service URLs are disabled externally or return no tenant.
- The application rejects conflicting trusted-host values and logs a security event.
- SQL for PUB-API-001..005 always includes the resolved company predicate; slug/category/branch matches alone are insufficient.
- Response canonical URLs use the resolved verified primary, never a client-supplied hostname.
- Domain verification and activation are maker-checker actions when configured; verification token values are one-time and redacted.

### 4.6 Staging and custom domains

**ADDITIVE CONTRACT DELTA HOST-OPS-001**

- Staging and production have separate hostname registries/databases and certificates.
- System staging domains may use exact generated hostnames registered as `STAGING`; production wildcard mapping is prohibited.
- Custom domains remain PENDING until DNS/managed-domain verification and TLS readiness succeed.
- A custom domain is activated only after uniqueness, certificate, company, canonical redirect, and rollback checks.
- Revocation first stops resolution and purges caches, then removes edge/DNS/certificate bindings according to runbook.

## 5. PUBLICATION / PUBLIC SETTINGS CONTRACT

### 5.1 Data model boundary

**ADDITIVE CONTRACT DELTA PUB-ADM-DB-001**

- Existing Public Web Addendum fields on `products`, `product_skus`, and `branches` remain unchanged.
- Existing versioned `company_settings` remains canonical for listed `public_site.*` keys.
- Add one company setting key: `public_site.publication` with schema `{ "enabled": boolean, "published_at": timestamptz|null }`.
- v0.1 public product imagery uses the existing `products.image_attachment_id` as one approved primary public image. A multi-image gallery is not silently added; it requires OWNER DECISION and a separate additive link-table/API delta.
- Minimum preview is non-persistent: it validates candidate input and returns the corresponding anonymous response shape with `preview = true`. Saved/shareable draft revisions are out of this minimum delta and require a future contract.

### 5.2 New permission catalog

**ADDITIVE CONTRACT DELTA PUB-ADM-IAM-001**

| Permission | Purpose |
|---|---|
| `public.site.read` | Read protected site publication configuration |
| `public.site.preview` | Generate non-persistent protected preview |
| `public.site.publish` | Publish/unpublish site settings/content |
| `public.product.read` | Read protected product publication state |
| `public.product.preview` | Preview candidate public product representation |
| `public.product.publish` | Publish/unpublish product and approved public fields |
| `public.sku.publish` | Publish/unpublish sellable SKU visibility |
| `public.branch.read` | Read protected branch publication state |
| `public.branch.preview` | Preview candidate branch public representation |
| `public.branch.publish` | Publish/unpublish branch public profile/hours/contact |
| `public.price_policy.manage` | Change public price mode/list/branch scope |
| `public.hostname.manage` | Create/verify/revoke hostname mappings |

DENY wins. Every operation is company-scoped; branch/product/SKU relationships are validated server-side. UI visibility is not enforcement.

### 5.3 Protected internal endpoint delta

All endpoints below are **ADDITIVE CONTRACT DELTA** under `/api/v1`. Mutations require `Idempotency-Key`; mutable resource commands require `If-Match`/`expected_version`; publish/unpublish is an explicit command, never generic status PATCH.

| ID | Method/path | Permission | Exact behavior |
|---|---|---|---|
| PUB-ADM-001 | `GET /publication/site` | `public.site.read` | Return active protected `public_site.*` settings, versions, hostname summary, and publication state |
| PUB-ADM-002 | `POST /publication/site/preview` | `public.site.preview` | Validate candidate settings and return PUB-API-001-shaped preview; no canonical write/cache/index |
| PUB-ADM-003 | `POST /publication/site/publish` | `public.site.publish`; plus `public.price_policy.manage` if price changes | Atomically close prior effective setting versions, insert new versions, enable site, audit/outbox/invalidate |
| PUB-ADM-004 | `POST /publication/site/unpublish` | `public.site.publish` | Atomically set `public_site.publication.enabled=false`, audit/outbox, purge public caches/index/sitemap |
| PUB-ADM-005 | `GET /products/{productId}/publication` | `public.product.read` | Return canonical and public fields, image classification, SKU publication summary, version |
| PUB-ADM-006 | `POST /products/{productId}/publication/preview` | `public.product.preview` | Validate candidate and return PUB-API-003-shaped preview; no write |
| PUB-ADM-007 | `POST /products/{productId}/publication/publish` | `public.product.publish` | Validate active product, slug, image, at least one eligible SKU; update public fields/enable atomically |
| PUB-ADM-008 | `POST /products/{productId}/publication/unpublish` | `public.product.publish` | Set product `public_enabled=false`; purge list/detail/category/search/sitemap cache |
| PUB-ADM-009 | `POST /skus/{skuId}/publication/publish` | `public.sku.publish` | Require active, `sales_enabled`, active parent product candidate/current publication; enable SKU |
| PUB-ADM-010 | `POST /skus/{skuId}/publication/unpublish` | `public.sku.publish` | Disable public SKU; if last eligible SKU, product becomes non-readable publicly until resolved |
| PUB-ADM-011 | `GET /branches/{branchId}/publication` | `public.branch.read` | Return protected branch public fields, canonical address/contact, hours, version |
| PUB-ADM-012 | `POST /branches/{branchId}/publication/preview` | `public.branch.preview` | Validate public profile/contact/map/hours and return PUB-API-005-shaped preview |
| PUB-ADM-013 | `POST /branches/{branchId}/publication/publish` | `public.branch.publish` | Require active branch; update public fields/enable, audit/outbox/invalidate atomically |
| PUB-ADM-014 | `POST /branches/{branchId}/publication/unpublish` | `public.branch.publish` | Disable public branch and remove it from site/product applicability/cache |
| PUB-ADM-015 | `GET /publication/hostnames` | `public.hostname.manage` | List safe hostname status; omit verification token/hash |
| PUB-ADM-016 | `POST /publication/hostnames` | `public.hostname.manage` | Create PENDING exact hostname mapping and one-time verification instruction |
| PUB-ADM-017 | `POST /publication/hostnames/{hostnameId}/verify` | `public.hostname.manage` | Verify ownership/TLS prerequisites and activate mapping |
| PUB-ADM-018 | `POST /publication/hostnames/{hostnameId}/revoke` | `public.hostname.manage` | Revoke resolution, invalidate caches, audit and outbox |

Site publish request is a full candidate for these keys:

- `public_site.publication`;
- `public_site.profile` — site name, tagline, logo attachment, about text, SEO defaults;
- `public_site.hero` — title, body, approved image attachment, safe CTA labels/targets;
- `public_site.contact` — public phone, email, default normalized WhatsApp destination;
- `public_site.price_policy` — `SHOW_PRICE`, `CONTACT_FOR_PRICE`, or `HIDDEN`; active price-list ID and applicable published branch scope when required;
- `public_site.availability_policy` — mapping only to `AVAILABLE`, `LIMITED`, `OUT_OF_STOCK`, `CONTACT_STORE`, never exact quantity;
- `public_site.featured_policy` and `public_site.promotion` where present;
- `public_site.analytics` using approved non-secret public identifier/config only.

Branch `business_hours_json` minimum schema:

```json
{
  "timezone": "Asia/Jakarta",
  "weekly": {
    "MONDAY": [{"open": "08:00", "close": "17:00"}]
  },
  "holiday_overrides": [
    {"date": "YYYY-MM-DD", "closed": true, "label": "string"}
  ]
}
```

All seven weekdays must be explicit; intervals cannot overlap or cross date boundaries; holiday overrides are unique by date. A cross-midnight schedule requires a future explicit schema extension.

### 5.4 Publish, unpublish, and preview transaction rules

**ADDITIVE CONTRACT DELTA PUB-ADM-CMD-001**

- Preview performs the same validation/exposure mapping as publish but writes no canonical/public state, cache, search index, sitemap, audit success mutation, or outbox publication event.
- Preview responses require authorization, carry `Cache-Control: no-store`, include `preview=true`, and are never reachable from anonymous URLs.
- Publish/unpublish performs target mutation, version increment, actor/time, audit, idempotency result, and `public.*.published|unpublished` outbox event in one transaction.
- After commit, consumers invalidate/rebuild affected tenant/version cache, search, sitemap, page, category, price, availability, branch, and CTA projections.
- Anonymous reads still apply canonical visibility predicates. A stale cache may not resurrect an unpublished resource.
- Price policy changes requiring maker-checker create/complete the locked approval flow; publication activates only after approval and revalidation.

### 5.5 Mapping to anonymous PUB-API

| Protected mutation/source | Anonymous contract impact |
|---|---|
| Site settings publish/unpublish | PUB-API-001 site identity, hero, contact, CTA, promotion, and policy-safe config; disabled site returns `PUBLIC_SITE_NOT_FOUND` |
| Product public fields and visibility | PUB-API-002 list/search and PUB-API-003 detail; unpublish also removes product from PUB-API-004 category derivation |
| SKU public visibility | PUB-API-002/003 public-safe variants/units; no eligible SKU means product is excluded |
| Price policy/list/branch scope | PUB-API-002/003 `price.mode`, currency, and amount only for `SHOW_PRICE`; cost/minimum/margin never emitted |
| Product primary image | PUB-API-002/003 only when attachment classification is public and accepted/clean |
| Branch public profile/hours/contact | PUB-API-001 open/contact summary and PUB-API-005 branch list; applicable branch summary in PUB-API-002/003 |
| WhatsApp settings | PUB-API-001/003/005 safe destination/context; click creates no sale, customer, stock reservation, or payment |
| Hostname publish/revoke | Resolves company/site before all PUB-API calls; revoked/unknown host returns safe site not found |
| Protected preview | No anonymous PUB-API mutation or cache impact; response only mirrors PUB schema to authorized caller |

## 6. OWNER-APPROVED STATE / ENUM CONTRACT

**Approval record:** On 2026-09-13, the Product Owner approved Option A for DEC-001..DEC-011. Every decision in this section is therefore **LOCKED**. State names are not CONFIG.

This section is a **LIMITED OVERRIDE** of conflicting older state catalogs, transition descriptions, workflow labels, UI labels, acceptance summaries, and migration mappings only for the exact topics identified below. Historical documents remain unchanged and must be interpreted through this section. No unrelated state, permission, validation, ledger, atomicity, idempotency, concurrency, audit, or outbox rule is modified.

### 6.1 Canonical persisted state decisions

| Decision | Canonical contract | Explicit older-contract override | Resolution |
|---|---|---|---|
| DEC-001 / STATE-CONFLICT-001 | `sales_orders.status` includes persisted `PENDING_APPROVAL`. Confirming a `DRAFT` or `RETURNED` order produces `CONFIRMED` when no approval is required or `PENDING_APPROVAL` when approval is required. | Overrides the Lock Database sales-order catalog only where it omits `PENDING_APPROVAL`; confirms SAL-05, CMD-02, the API state matrix, Sales workflow, and Acceptance Criteria behavior. | **LOCKED** |
| DEC-002 / STATE-CONFLICT-002 | `sales_orders.status` includes persisted, editable `RETURNED`. An approval return atomically moves the approval request and subject order to their respective `RETURNED` states. SAL-04 may edit it; SAL-05 reconfirms it. | Overrides the Lock Database sales-order catalog only where it omits `RETURNED`; rejects the alternative that silently converts a returned order to `DRAFT`. | **LOCKED** |
| DEC-003 / STATE-CONFLICT-003 | `stock_transfers.status` includes persisted, editable `RETURNED`. An approval return moves the transfer to `RETURNED`; after revision the explicit request command may move it back to `REQUESTED`. | Overrides the Lock Database transfer catalog and API state matrix only where they omit `RETURNED`/`RETURNED -> request`; confirms TRF-04 editability. | **LOCKED** |
| DEC-004 / STATE-CONFLICT-004 | `purchase_orders.status` includes persisted, editable `RETURNED`. Approval return does not silently convert the PO to `DRAFT`. | Overrides the Lock Database PO catalog only where it omits `RETURNED`; confirms PUR-06 editability. This decision does not invent an unlisted PO submit or send command. | **LOCKED** |
| DEC-005 / STATE-CONFLICT-005 | `stock_opnames.status` includes persisted `PENDING_APPROVAL` for reviewed variance requiring approval. Approval moves it to `APPROVED` before posting. | Overrides the Lock Database opname catalog only where it omits `PENDING_APPROVAL`; confirms INV-08, the API state matrix, Inventory workflow, and Acceptance Criteria. | **LOCKED** |
| DEC-006 / STATE-CONFLICT-006 | `POSTED` is the terminal persisted stock-opname state. Posting sets `completed_at`; `CLOSED` is presentation/lifecycle wording only and must not be stored in `stock_opnames.status`. | Overrides the Inventory workflow only where it presents `CLOSED` as a distinct persisted state. No opname close endpoint or `POSTED -> CLOSED` transition is added. | **LOCKED** |
| DEC-007 / STATE-CONFLICT-007 | `sales_returns.status` includes persisted `PARTIAL_RECEIVED`. CMD-11 returns `PARTIAL_RECEIVED` until cumulative accepted/rejected receipt satisfies the approved return quantity, then `RECEIVED`. | Overrides the Lock Database return catalog only where it omits `PARTIAL_RECEIVED`; confirms CMD-11, the API state matrix, Return workflow, and Acceptance Criteria. | **LOCKED** |
| DEC-008 / STATE-CONFLICT-008 | The persisted sales-return set is `DRAFT, REQUESTED, APPROVED, RECEIVING, PARTIAL_RECEIVED, RECEIVED, POSTED, SETTLED, CLOSED, REJECTED, CANCELLED`. RET-07 moves an eligible reconciled return to `CLOSED`. Other workflow terms are mapped under Section 6.2 and are not additional stored states. | Overrides the Lock Database catalog by adding `PARTIAL_RECEIVED` and `CLOSED`; overrides conflicting workflow/acceptance vocabulary only through the explicit mapping below. `REVERSED` remains a derived correction condition based on a linked compensating return; the original record remains immutable. | **LOCKED** |
| DEC-009 / STATE-CONFLICT-009 | The persisted PO set is `DRAFT, REQUESTED, RETURNED, APPROVED, PARTIAL_RECEIVED, RECEIVED, CLOSED, CANCELLED`. `SENT` is auditable supplier-communication metadata/event, not `purchase_orders.status`. | Overrides the Lock Database catalog only by adding `RETURNED`; overrides workflow synonyms using Section 6.2. The exact mark-sent metadata and command must be added by the F4 contract slice before implementation and may not change this enum. | **LOCKED** |
| DEC-010 / STATE-CONFLICT-010 | `sales_orders.status` is order-only: `DRAFT, RETURNED, PENDING_APPROVAL, CONFIRMED, APPROVED, POSTED, LOCKED, CANCELLED, VOID`. Fulfillment, delivery, return, and combined completion labels are derived read-model values from their canonical resources. | Overrides the Sales/POS workflow only where its aggregate labels could be interpreted as stored `sales_orders.status` values. It does not change the separate invoice, delivery, payment, reservation, or return state machines. | **LOCKED** |
| DEC-011 / STATE-CONFLICT-011 | `stock_reservations.status` remains `ACTIVE, PARTIAL, CONSUMED, RELEASED, EXPIRED, CANCELLED`. No `PENDING` reservation row is persisted; a reservation is created atomically as `ACTIVE` only when it becomes effective. | Overrides the Inventory workflow where it lists persisted `PENDING`; `PARTIALLY_CONSUMED` is a display alias for canonical `PARTIAL`. Confirms BR-06.05 and atomic SAL-05/transfer reservation behavior. | **LOCKED** |

### 6.2 Required workflow-to-canonical mappings

These mappings apply to APIs, OpenAPI enums, database CHECK/reference catalogs, UI filters/status chips, reports, imports, reconciliation, and tests.

| Resource | Older workflow label | Canonical interpretation |
|---|---|---|
| Sales return | `SUBMITTED` | Persist `REQUESTED` |
| Sales return | `APPROVAL_REQUIRED` | Persist `REQUESTED` plus an active canonical `approval_requests` record |
| Sales return | `WAITING_GOODS` | Persist `APPROVED`; derive waiting from zero received quantity |
| Sales return | `INSPECTION` | Persist `RECEIVING`; derive inspection progress from incomplete line condition/inspection facts |
| Sales return | `DISPOSITION_PENDING` | Persist `RECEIVED`; derive pending disposition from line disposition facts |
| Sales return | `SETTLEMENT_PENDING` | Persist `POSTED`; derive pending settlement from remaining settlement obligations |
| Sales return | `COMPLETED` | Persist `CLOSED` after RET-07 validates physical, inventory, and financial reconciliation or intentional N/A obligations |
| Sales return | `REVERSED` | Do not mutate the original to this state; derive it from an approved linked compensating return/correction |
| Purchase order | `PENDING_APPROVAL` | Persist `REQUESTED`; approval state remains separately available from `approval_requests` |
| Purchase order | `SENT` | Keep persisted status `APPROVED`; expose an audited sent marker/event when its F4 additive contract is approved |
| Purchase order | `PARTIALLY_RECEIVED` | Persist `PARTIAL_RECEIVED` |
| Purchase order | `FULLY_RECEIVED` | Persist `RECEIVED` |
| Sales order | `READY_TO_POST` | Derived validation result; never persist as order status |
| Sales order | `FULFILLMENT_PENDING` | Derived from posted order/invoice plus outstanding fulfillment |
| Sales order | `PARTIALLY_DELIVERED` | Derived from canonical delivery-order/line progress |
| Sales order | `COMPLETED` | Derived aggregate indicating all applicable sale, payment, and fulfillment obligations are complete |
| Sales order | `VOIDED` | Persist canonical `VOID` only through the locked void command |
| Sales order | `RETURNED_PARTIAL` / `RETURNED_FULL` | Derived from accepted canonical sales-return quantities |
| Sales order | `CANCELLED_DRAFT` | Persist canonical `CANCELLED` only through the locked cancel command |
| Stock reservation | `PENDING` | No reservation row exists until it becomes effective as `ACTIVE` |
| Stock reservation | `PARTIALLY_CONSUMED` | Persist canonical `PARTIAL` |

### 6.3 State-contract implementation boundaries

- State mutation remains command-only. Generic PATCH may edit only fields permitted in the current editable state and may never accept a status change.
- Approval action and subject-state transition must commit atomically with audit, idempotency result, and outbox where the locked command requires them.
- Posted/locked/closed history remains immutable; correction uses the locked void, reversal, return, adjustment, or compensating path.
- Database migrations and OpenAPI schemas created in later authorized slices must include only the canonical persisted values above, while UI/read models may expose the named derived labels.
- Legacy import must map source states to these canonical values in staging, show unmapped/ambiguous values as migration exceptions, and never silently coerce them during canonical commit.
- DEC-001..DEC-011 are resolved and are not deferrable CONFIG items. Any later change requires an explicit superseding amendment and contract-impact review.

## 7. CONTRACT IMPACT MATRIX

Historical locked files are not rewritten. This active addendum is added to authority/index/context references and provides only the limited overrides identified by delta or decision ID.

Legend: `—` no semantic change; `A` additive contract; `R` reference/trace update; `O` limited explicit override.

| Proposed change | PRD | Business Rules | Lock Database | Lock API/OpenAPI | Wireframe | Acceptance Criteria | AI_CONTEXT | Active amendments |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| ADR-0001 selected stack/runtime | R | — | — | — | — | R | R | — |
| AUTH persistence tables/rules | R | A security rules | A: six tables | A/clarify AUTH-01..06; AUTH-07..13/IAM-09 | A: MFA/session states | A: AUTH criteria below | R | — |
| Refresh cookie/CSRF transport | R | A security rules | A: session/token fields | Limited transport override + headers/errors | A: login/MFA/expired/reused states | A | R | — |
| Trusted hostname registry/resolution | R | A tenant rules | A: `company_hostnames` | A: pre-routing and error contract | A: unknown/staging domain states | A | R | Clarifies Public Web Addendum only |
| Publication settings/admin APIs | R | A publication validation | A: one setting key; existing public fields unchanged | A: PUB-ADM-001..018 | A: protected preview/publish UI actions | A | R | Extends Public Web Addendum admin gap |
| DEC-001..DEC-011 state/enum decisions | R | —: invariants preserved | O: exact status additions/omissions only | O/A: exact enum, transition, and derived-label mappings only | O: status-label interpretation only | O/A: canonical state and later evidence mapping | R: canonical summary and authority pointer | — |
| DEC-F0A-OWNER-01/02 closeout | R: owner-equivalent/session semantics | A: continuity and reauthentication invariant | —: uses existing F0-A tables/fields | O: protected `SYSTEM_ADMIN`; affected-session revocation | O: display label plus reauthentication/impact states | O: AC-ADM-01-01..04 and named TECH evidence interpretation only | R | — |
| Migration/cutover behavior | — | — | — | — | — | — | R only | Migration/Cutover Addendum unchanged |

### 7.1 Active additive acceptance criteria

All are active **ADDITIVE CONTRACT DELTA** criteria. They become implementation evidence obligations only when their affected authorized slice is executed.

| ID | P | Criterion/evidence |
|---|---:|---|
| TECH-AC-AUTH-001 | P0 | Login creates at most one session/family/root token for identical idempotent request; no secret appears in DB logs/audit/idempotency JSON |
| TECH-AC-AUTH-002 | P0 | Refresh atomically consumes parent and creates one successor; old token cannot issue a second lineage |
| TECH-AC-AUTH-003 | P0 | Same key/hash retry inside recovery window returns same successor; changed/late replay compromises family/session and emits audit/outbox |
| TECH-AC-AUTH-004 | P0 | Logout/self/admin revocation prevents refresh and clears cookies; duplicate revoke is safe |
| TECH-AC-AUTH-005 | P0 | MFA challenge expires/locks after limit; successful TOTP/recovery is single-use where applicable and secret/code is redacted |
| TECH-AC-AUTH-006 | P0 | CSRF/Origin failure blocks refresh/logout with zero session/token mutation |
| TECH-AC-AUTH-007 | P0 | AUTH-04..06 return/enforce effective ALLOW/DENY and context; context selection cannot expand authorization |
| TECH-AC-AUTH-008 | P0 | Wrong company/branch/warehouse/counter and stale session version are rejected without partial effect |
| TECH-AC-HOST-001 | P0 | Verified exact hostname resolves exactly one company; supplied anonymous `company_id` cannot change it |
| TECH-AC-HOST-002 | P0 | Unknown/pending/revoked/spoofed host returns safe 404 and no fallback-tenant data |
| TECH-AC-HOST-003 | P0 | Host change invalidates positive/negative cache; cache failure falls back safely to canonical lookup |
| TECH-AC-HOST-004 | P0 | Staging hostname cannot resolve in production and direct service URL reveals no tenant |
| TECH-AC-PUB-001 | P0 | Allowed scoped publisher can preview/publish; denied/wrong-company/stale version cannot mutate or preview protected data |
| TECH-AC-PUB-002 | P0 | Publish/unpublish atomically writes target version, audit, idempotency, and outbox; rollback leaves no partial public effect |
| TECH-AC-PUB-003 | P0 | Unpublished site/product/SKU/branch is absent from every mapped PUB-API, cache, search, category, and sitemap result |
| TECH-AC-PUB-004 | P0 | Price mode emits amount only for valid `SHOW_PRICE`; minimum price/cost/margin/exact stock never appears |
| TECH-AC-PUB-005 | P0 | Preview is authorized, `no-store`, non-persistent, non-indexed, and shaped like the target PUB-API response |
| TECH-AC-PUB-006 | P0 | Branch hours/contact/WhatsApp/map validation rejects unsafe/invalid values with zero partial effect |
| TECH-AC-PUB-007 | P0 | WhatsApp context creates no order, customer, reservation, payment, invoice, or delivery record |

## 8. Governance disposition

### 8.1 Why one addendum is sufficient

One addendum is sufficient at Gate 0 because:

- all additions are technical prerequisites for trusted identity/tenant/publication boundaries;
- the file has narrow delta IDs and explicit override scope;
- migration/cutover business behavior is untouched;
- owner-approved state decisions are recorded as narrow, traceable limited overrides;
- historical source files remain intact and are interpreted through explicit decision IDs rather than silent edits.

A separate state addendum would be warranted only if owners choose broad state-machine redesign beyond the narrow conflict resolutions listed here. That redesign is not proposed now.

### 8.2 Activation record

- [x] Addendum status changed to `ACTIVE — LOCKED ADDENDUM v1.0` with effective date and approval record.
- [x] ADR-0001 separately changed to `ACCEPTED`.
- [x] `INDEX.md` authority/mandatory reading order updated.
- [x] `AI_CONTEXT.md` technology, active-amendment, and canonical state references updated.
- [x] DEC-001..DEC-011 recorded as owner-approved Option A and LOCKED.
- [x] DEC-F0A-OWNER-01 locks `SYSTEM_ADMIN` as the protected owner-equivalent and resolves AC-ADM-01-04.
- [x] DEC-F0A-OWNER-02 locks affected-session revocation plus reauthentication and resolves the AC-ADM-01-03 / TECH-AC-AUTH-007 ambiguity without a CSRF replacement protocol.
- [x] F0-A implementation explicitly authorized on 2026-09-13; executable OpenAPI/schema/migration/test evidence is generated and tracked by that slice.

## 9. GATE 0 EXIT CHECKLIST

- [x] ADR approved
- [x] auth/session persistence resolved
- [x] auth transport resolved
- [x] public hostname resolution resolved
- [x] publication API resolved
- [x] state/enum conflicts resolved or explicitly deferred
- [x] no unresolved P0 technical contract blocker remains for F0-A
- [x] named technical owner and development/staging/pilot primary on-call assigned (`ADR-TBD-01`)
- [x] F0-A is contractually ready for explicit implementation authorization

**Current result:** Gate 0 is **APPROVED AND CLOSED**. No BLOCKER-F0A remains. The Product Owner explicitly authorized the approved F0-A Secure Tenant Context Spine implementation contract on 2026-09-13. Production backup/on-call rotation is a future go-live item and no additional maintainer is assumed until explicitly recorded.

## 10. F0-A final acceptance record

**Status:** **ACCEPTED / LOCKED**

**Acceptance date:** 2026-09-14

**Verified commit:** `2ccecfcbd14c8997bbc8797d073633cb1e2d1f57`

The Product Owner confirmed that the final GitHub Actions workflow completed fully green under the approved Node.js `24.20.0`, pnpm `11.19.0`, and PostgreSQL `17.9` environment. Forward migrations, schema verification, all nine generated PostgreSQL-native cases, formatting, strict lint, type checking, OpenAPI 3.1 validation/generation, security/contract tests, builds, dependency audit, and desktop/mobile browser evidence passed.

- [x] `DEC-F0A-OWNER-01` is enforced: `SYSTEM_ADMIN` remains the sole protected owner-equivalent, all company continuity mutations share the canonical transaction-scoped serialization domain, and concurrent role removal, deactivation, or required company-scope removal leaves at least one usable `SYSTEM_ADMIN`.
- [x] `DEC-F0A-OWNER-02` is enforced: applicable security-sensitive remote changes revoke affected sessions and token lineage atomically; old access, refresh, session, and CSRF state cannot recover authority; reauthentication establishes fresh state.
- [x] AC-CTX-01-01, AC-CTX-01-06, AC-ADM-01-01, AC-ADM-01-02, and AC-ADM-01-06 have authorized and negative desktop/mobile browser evidence.
- [x] All 65 F0-A manifest criteria have a passing F0-A disposition; zero are failed or pending.
- [x] No Product/SKU/UOM, pricing, public-catalog, legacy-import, Sales/POS, inventory-ledger, Transfer, Purchasing, Delivery, Return, Daily Cash, Reporting, or production-deployment implementation is included.
- [x] No F0-A blocker remains.

The immutable evidence record is under `evidence/f0-a/`, including `manifest.json` and `final-acceptance.md`. This acceptance locks the implemented F0-A contract boundary; it does not authorize any later vertical slice or production go-live.
