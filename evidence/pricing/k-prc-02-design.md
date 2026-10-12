# Pricing 1B.4 ? K-PRC-02 internal contract and coverage map

Base: a65f74356aa2b2abc66d54c45f5b94789ba8907e; feat/pricing-foundation.
Owner approved local source/disposable PostgreSQL only. Source 31/31 matched 1B.3 manifest
before edits; new private physical backup and SHA-256 manifest preserved all files.

| Requirement | Implementation | Targeted evidence |
|---|---|---|
| BR-03.04 / K-PRC-02 identity, permission, company/branch/DENY | Canonical Pricing.authorize + IAM; manual configured permission/role and selected branch rechecked | Native revoked user/session, permission/DENY, role, scope, wrong company/branch |
| Explicit authority, default 0, no admin exemption | Authority provider null; unknown/ambiguous/inactive/expired/future output rejected; ordinary caps before below-floor classification | Missing/zero caps, SYSTEM_ADMIN, config identity/period negatives |
| BR-02.05 effective configuration | Current DB clock, [from,to), role/current permission, config/discount versions frozen | Native effective dates and policy drift |
| BR-04.09 reason | Existing reason_codes active/company/module/version/note; attachments unavailable => closed | Existing + new native reason negatives |
| BR-03.03/05 below-floor after all discounts | Trusted server discount port binds company/line/version/qty/proposed price/policy; exact scale-6 total comparison | Unit fractional/large decimal/boundary; native line+invoice discounts, separate discount authority |
| BR-03.01/02 source + OCC | Existing four-tier resolver, expected item AND parent list version; SKU/UOM and unit precision | Native contract/lifecycle/resolver regression + manual SKU/source/precision cases |
| BR-03.06 / K-PRC-02 invalidation | Canonical ordered SHA-256 over complete proposal; revalidation within caller transaction; deep freeze; separate idempotency fingerprint | Unit hash/freeze + native material change/replay/zero writes |
| F0B-ADAPTER-001 / AC-APR / AC-CMD-14 | prepareWithinTransaction/revalidateWithinTransaction are future adapter ports only, no registry action | Existing F0-B regression; actual below-floor Sales lifecycle NOT RUN, no valid subject |
| AC-GEN-006/007/010/014/015/019/028 | Exact decimals, current versions, no writes at evaluation boundary | PostgreSQL zero master/audit/outbox/request/action/key delta and enclosing rollback |
| CMD-01/02 immutable transaction snapshot | Original source tier/list/item/version/customer lineage, floor, qty, proposals, discount calculation/policy, actor/reason/version/note/context/epoch and proposal hash | Native deeply immutable internal projection; persisted Sales timestamp/lineage/approval deferred |

## Revalidation and future transaction boundary

Future CMD-01/02/F0-B must lock real Sales/approval rows and the canonical configuration,
price/UOM/customer dependencies in documented order, call the evaluator on that same
transaction, and compare the fingerprint with the frozen approved payload. A changed proposal
uses a NEW F0-B lifecycle with supersession linkage; the old request/action remains immutable.
The current internal port does not claim to validate existence/OCC of a real Sales line.

Future final approval must enforce specific below-floor permission and current checker role,
scope, DENY, independence, expiry and thresholds through existing F0-B. In the same transaction
it must persist immutable Sales snapshot + DB timestamp + audit/outbox + idempotency result.
RETURN/REJECT/CANCEL/EXPIRED must produce no activation. No such request is fabricated here.

Input is strict: client original/allowances/discount totals/free-text reasons/approval IDs cannot
supply authority. Note is used only in private in-memory evaluation; no proposal or hash is
logged or written to audit/outbox by this batch. Future adapter review/audit projection must
redact free text and contract/customer personal data; never emit this entire internal snapshot.
The proposal hash excludes idempotency key but includes semantic inputs and server-owned
calculation/configuration/source evidence. Changed-payload persisted idempotency conflicts,
checker concurrency and approval atomicity remain F0-B/Sales integration obligations.

No schema/public API/UI change is required. Migrations 000026?000028 remain byte-identical;
000029 is unused but not created. No UAT connection/migration/bootstrap/restart is performed.
Test fixtures are synthetic, disposable and never production defaults.

## Remaining CONFIG/PENDING

See the additive owner decision record: manual permission, limit shape/precedence/workflow,
reason applicability, special below-floor approval identifiers, real Sales aggregate/discount
and attachment providers. Pricing is PARTIAL, sale execution remains closed. Persisted manual
Sales approval, financial tax calculation, allocation algorithm, ledger/posting and UI manual
controls are NOT IMPLEMENTED and NOT RUN in this batch.
