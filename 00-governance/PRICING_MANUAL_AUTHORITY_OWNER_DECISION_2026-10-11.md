# K-PRC-02 ? Manual price authority owner decision

Date: 2026-10-11. Status: owner-approved rules; additive local implementation boundary.
This record preserves the historical LOCKED documents and the 1B.1?1B.3 decision/evidence.
Authority: the explicit Pricing Batch 1B.4 owner instruction; BR-02.04/05,
BR-03.01?07, BR-04.09, CMD-01/02 and F0B-ADAPTER-001 remain authoritative.

## Approved behavior

- An override applies to one Sales line only. Price Lists/contracts/history are unchanged.
- Active identity/session, effective company/branch, permission, assignment and DENY apply.
- Override/discount limits require explicit effective company/branch/role/user configuration.
  Missing configuration supplies zero allowance; SYSTEM_ADMIN has no exception.
- Active company-owned applicable reason is mandatory, including required note/attachment.
- Floor is evaluated after line discount and canonical allocated invoice discount.
  Below-floor always needs independent special F0-B approval, in addition to ordinary authority.
- Material changes invalidate the old proposal; immutable requests/actions must never be edited.
- Original/proposed/floor/discount/actor/reason/configuration/approval lineage is snapshotted.

## Safe Batch 1B.4 boundary

Only internal read-only evaluation, exact comparison and immutable proposal contracts are
implemented. No public manual endpoint, Sales subject/action identifier, persisted approval,
Sales transaction or master/Inventory mutation is added. Every result remains
usable_for_sale=false with final_authorized_price=null and an UNVERIFIED Sales-line binding.
The production authority and discount ports return unavailable. No business configuration,
role, permission grant, reason, threshold or default is seeded.

The pre-existing test-only absolute allowance seam is retained as a typed server-owned
*normalized evaluation output*, not a persisted policy shape. It must not be exposed as an
admin API/schema or be interpreted as the decision to choose nominal over percentage limits.
The future canonical provider must resolve precedence, normalize allowances, validate and
lock configuration rows in the enclosing transaction. Synthetic disposable providers do
not establish production configuration or an approval subject.

## Technical delta pending owner contract review

The rules above do not specify the following identifiers/formats. Affected live paths remain
closed rather than choosing them:

1. Canonical manual-override permission mapping; sales.order.create alone is insufficient.
2. Limit units/basis (nominal/percentage, line/unit) and company/branch/role/user precedence,
   combination, effective overlap and authorized configuration workflow.
3. Exact reason module/applicability mapping for the manual override operation.
4. Special below-floor approval permission, registered Sales subject/action and payload version.
5. Canonical Sales line, discount allocation/rounding and attachment linkage.

Recommend resolving these together in one reviewed additive Sales/Pricing technical contract,
without selecting numeric limits/roles. Then implement the real provider and registered F0-B
adapter against a real CMD-01/02 aggregate. No fake Sales approval may fill this boundary.
No UAT mutation or Git publication is authorized by this decision record.
