# Payment method display name correction — owner-approved scope, inactive source

The owner approved correction of the display name only, without changing the meaning,
method code/type, settlement destination, status, flags or payment behavior. This is not
permission to activate features, apply SQL, grant access or execute real transactions.

Authority: PRD-ADM-001..004/007/008; BR-02.01..05, BR-05.01, BR-13.03..06;
Lock API master CRUD and API-AC-01/03..10/13/14; Master/Admin workflow section 21;
PAYMENT_CONFIGURATION_RECEIPT_SEARCH_CONTRACT_2026-11-06.md remains unchanged.

Slice: strict PATCH /payment-methods/{methodId}, name + correction comment and explicit
meaning_unchanged operator attestation, optional expected_version matching required
If-Match, and stable Idempotency-Key. Attestation records the user's assertion; the
software does not infer or certify semantic equivalence. A changed-meaning request
is outside this command's contract and must not be submitted here.

Only master.payment_method.update with current company and selected context authority
may execute. Current session/permission/scope checked before receipt replay or mutation.
Global subject follows F0-B COMPANY policy candidate resolution. Any effective candidate
blocks direct correction because a rename policy-condition/approval adapter is not
available. No policy condition, approver, effective date or fallback approval is invented.
CASH-context COUNTER approval is not reused for the global name correction.

Serializable transaction and locked canonical row enforce OCC. Atomic effects are only
name/version/updated metadata, audit, outbox and idempotency receipt; existing transaction
snapshots and flags are untouched. Serialization/lock conflicts return explicit failure
without internal retry. This is source design, not proof of PostgreSQL concurrency or
instant atomic revocation. Retry of a committed intent returns its original receipt after
current authority checks; it is not a second correction or a fresh configuration read.

UI is ID/EN, read-detail based, permission/scope gated and disabled at the route by default.
Unknown results retain the original body/key/version, lock edits and require explicit
same-intent retry. Authority/context/target changes block the retained intent. The intent
is held in component memory, not durable storage; closing/navigating away can lose it and
requires verification of the original result before starting another correction.

PaymentConfigurationModule remains unregistered in AppModule/PaymentsModule. All 62
existing migrations remain unchanged. No runtime, real DB, UAT or operational acceptance.

Existing OCC consequence: cash drafts snapshot method_version and pending CASH context
proposals capture expected_method_version. A name correction increments the canonical
version; those old-version drafts/proposals may then be held by their existing guards.
This slice does not auto-rebind them, rewrite their snapshots, reuse their approvals or
weaken posting/final-approval checks. Posted transaction history remains unchanged.
