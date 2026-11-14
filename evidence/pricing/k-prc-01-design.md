# K-PRC-01 technical contract delta

Owner authorization: Pricing Batch 1B.3, 2026-10-11. Local implementation only.
This additive design records the approved customer-contract/manual-price source;
it does not rewrite locked documents or choose company business configuration.

## Authority and acceptance

BR-02.03/04/05, BR-03.01..07, BR-04.09, PRD-SAL-004, API Lock CMD-01/02,
canonical price_lists/items and F0B-ADAPTER-001. Applicable AC-GEN authorization,
scope, OCC, idempotency, immutability, atomicity, exact decimals and MST-04 UI.
Sales/POS transaction acceptance is deferred, not closed by an internal projection.

## Included delta

Reuse price_lists with optional paired customer_id/contract_reference. A contract
has no customer_type_id; company, optional branch, dates, SKU/unit and exact money
remain canonical. No second aggregate/engine/manual list. Existing item draft,
request, independent final activation, negative outcomes and successor apply.
Header activation means available container, not approved price: only approved
active items can resolve. Populated headers and commercial lineage stay immutable.

Forward migration 000028 adds company-safe customer FK and paired contract fields,
database-derived item applicability plus a cross-list effective exclusion for
identical company/customer/branch/SKU/unit. No historical policy backfill/seeds.
Contract activation snapshots customer/reference/branch in payload schema 2;
schema 1 remains supported for historical non-contract requests. Current customer,
SKU/unit, branch and captured parent version revalidate at request and activation.

Master actions retain master.price_list read/create/update and current company /
branch scope, DENY-wins. Contract authoring/read additionally requires canonical
customer read; captured checker roles retain approval-only safe review. Resolver
only selects the exact identified customer; never name, phone or another customer.
Generic audit/outbox carries opaque lineage, not customer PII or contract reference.

Resolver: CONTRACT before SEGMENT, BRANCH, GLOBAL; branch-specific wins within
contract tier, equal specificity remains STATE_CONFLICT. No applicable approved
contract permits fallback. Invalid applicable active evidence blocks fallback.
Draft/pending/future/expired prices are ineffective. Numeric priority has no new
direction. Configured-source resolution may complete; usable_for_sale remains
false until canonical Sales transaction prerequisites are implemented.

Manual evaluation is read-only, explicit per opaque future line, never a list.
It resolves original price server-side and checks source OCC, exact money, reason,
current sales.order.create authority and scope. A trusted application authority
provider seam has a deny-by-default implementation, never accepts client limits.
Missing override limit/reason applicability/approved Sales adapter blocks use.
Below minimum requires separate special approval; pending never produces a final
price. Snapshot-ready proposals retain original source, actor/context, reason ID,
note requirement and idempotency fingerprint. No fake Sales row or approval receipt
is accepted. Persisted replay/OCC/audit/outbox must belong to future CMD-01/02's
canonical transaction; this evaluator cannot pretend to execute those commands.

## Non-scope and unresolved configuration

No UAT changes, roles/policies/grants, defaults, POS/Sales/Finance, public resolver
endpoint, numeric-priority tie policy, discount/tax/settlement or standalone
contract deactivation. Exact manual authority limits, reason module applicability,
special-approval subject/action and canonical Sales line allocation remain pending.

## Transaction and evidence

F0-B request/subject locks -> list lock -> item/prior locks; cross-list exclusion
serializes competing contract activations. Approval, pair activation/end-dating,
audit/outbox/idempotency commit together, rollback together. No inventory effects.
Disposable PostgreSQL 17.9 tests prove FK/overlap/immutable lineage, customer and
branch isolation, concurrency, approval/rollback/history/replay and resolver/manual
negatives. HTTP uses real guards; responsive UI/E2E retains axe and overflow checks.

## Preservation

26 WIP verified and byte-backed up outside repository at
`../checkpoint-backups/pricing-1b3-wip-1791702122423/manifest.json`.
HEAD/main a65f74356aa2b2abc66d54c45f5b94789ba8907e; branch feat/pricing-foundation.
Migration 000001..000027, Customer WIP, stash and tags must remain byte-identical.
