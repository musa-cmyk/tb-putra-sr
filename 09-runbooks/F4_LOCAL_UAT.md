# F4 Purchasing Core: local UAT preparation

Implementation instructions only. The completion task has **not** applied migrations,
run ceremonies, or changed the active TBPSR database. Final automated verification and
active UAT require separate owner approval.

## Authority and configuration

Read F4 Purchasing Core Addendum, particularly F4-DEC-009A/010/011A/012/013/014/015.
F2-A remains locked. Never use direct ledger/balance edits or ad-hoc SQL as a workaround.

After approval of verification, first use an explicitly isolated PostgreSQL target for
the canonical migration release and tests. `pnpm test:postgres` includes both Purchasing
native suites. Coverage and Playwright are separate campaign stages. Do not point the
native harness at business UAT data: it creates dedicated company fixtures.

Only after explicit active-UAT authorization and preflight:

1. Apply the reviewed forward-only migrations through the canonical migration runner.
2. Use the existing independent checker ceremony with credentials read from local
   ignored environment configuration. Never print credentials or change the password.
3. Run `pnpm bootstrap:uat-purchasing` for the dedicated non-system operator authority.
4. Run `pnpm uat:purchasing:approval:setup` for the four effective Purchasing policies.
5. Run `pnpm bootstrap:uat-purchasing-config` for explicit **local-only** document
   numbering and the canonical local Purchasing correction reason.
6. Run the separately owner-approved `pnpm bootstrap:uat-receipt-policy` ceremony
   when no existing administrator can delegate receipt-policy authority. It creates or
   adopts only `LOCAL_UAT_F4_RECEIPT_POLICY`, a non-system role with exactly
   `master.sku_receipt_policy.read/create`, assigned to the explicit local administrator.
   It requires local development PostgreSQL, existing SYSTEM_ADMIN identity and user
   COMPANY ALLOW without DENY. It fails on conflicting role identity, permissions,
   assignments or scopes. Changed authority revokes affected maker sessions canonically;
   authenticate again. Identical replay returns the original result without new evidence
   or revocation. No receipt policies are created by this ceremony.
7. Configure each dedicated fixture SKU's receipt policy through the authorized
   application workflow. `/purchasing/receipt-policies` calls the canonical
   `/api/v1/master/skus/{skuId}/receipt-policies` API. Explicitly choose both boolean
   flags and effective dates. Neither the migration nor a ceremony supplies production
   batch/expiry defaults.

Policy administration requires company scope and the explicit
`master.sku_receipt_policy.read/create/update/deactivate` permissions for the respective
actions. Existing IAM delegates only permissions already held by its actor; it cannot
bootstrap a permission that no administrator holds. The explicit local ceremony above
provisions only read/create after owner authorization. Subsequent delegation uses the
existing IAM authorization workflow. These permissions are **not** automatically granted to SYSTEM_ADMIN, the inventory
roles, MASTER_DATA_ADMIN, PURCHASING_OPERATOR, or the independent checker. Product/SKU
read permissions are needed for the UI selector. Do not change an existing role's locked
permission contract just to make UAT pass.

Identical ceremony replay must create no new evidence, assignments, policies or session
revocation. Authority changes follow the canonical affected-session revocation path and
require those users to authenticate again. Receipt-policy changes do not alter authority
and do not revoke unrelated sessions. Resolve any drift explicitly; never delete history.

## Business boundaries

- PO draft, submit, approval, RETURN/resubmit and sent evidence have zero stock effect.
- The historical PO approve route delegates to F0-B. Supply both PO `expected_version`
  (or If-Match) and `approval_expected_version`; the checker also needs the locked
  `purchase.order.approve` permission in addition to generic approval authority.
- Canonical GR posting requires exactly one effective company/SKU policy, required
  batch/expiry metadata, current ownership/scope, exact quantities and canonical F2-A
  posting. Missing configuration blocks posting.
- The posted event is `purchase.goods_receipt.posted` (Lock API CMD-08). No legacy
  duplicate is emitted and historical outbox records are not rewritten.
- Reversal is linked partial line/base quantity, cumulative and independently approved.
  Batch/expiry physical reversal remains unavailable until canonical Inventory allocation
  can identify the original physical batch. Never substitute stock from another batch.
- Attachment-requiring reasons fail closed while canonical attachment verification is
  unavailable. A free-text URL/reference is not a verified attachment.
- Supplier invoice drafts reserve linked quantities for duplicate/cumulative matching.
  Exact commercial matching includes frozen PO discounts and explicit supported tax
  amounts. Undefined fractional allocation/rounding is MISMATCH, never guessed MATCHED.
  F4 provides no invoice correction/settlement workflow and no successful Finance POST.
- F4-DEC-014 is an internal transaction-bound physical Purchase Return integration port;
  a public return/settlement workflow is deferred. No financial settlement is invented.
- Approval bands, tolerance, tax calculation, costing, non-PO allowance, production
  numbering format, payment and settlement choices remain CONFIG/PENDING.

## Verification evidence to collect after authorization

Record isolated migration results, native/HTTP/unit/contract/UI/Playwright totals and
failures before active UAT. Preserve failures. Verify proposal/approval separation,
maker self-approval denial, scope/DENY, immutable source records, concurrent partial
receiving/reversal, exact-once ledger/balance effects, PO net progress, audit/outbox,
idempotency and rollback. Use dedicated fixtures and reconcile stock to canonical ledger.
Do not infer runtime PASS from source typechecks, lint or generated clients.
