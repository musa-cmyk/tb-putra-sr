# Pricing Foundation — owner decision record

Date: 2026-10-11. Status: owner-delegated decision; additive implementation boundary.

The owner authorized the smallest local Pricing Foundation and, after being asked
whether selling/minimum prices should be one approved version or separate changes,
directed Codex to choose its recommended option. The selected recommendation is
**one selling-price/minimum-price version through existing F0-B maker-checker**.
This resolves that implementation choice without changing any locked document.

Authority: PRD-ADM-002/003/004, BR-02.03/04/05, BR-03.01/02/03,
API Lock master.price_list CRUD/nested items, Database Lock price_lists/items,
F0B-ADAPTER-001 and AC-GEN-001..011/014..019/028.

- Subject `master.price_list_item`, module `master`, action
  `master.price_list.activate_item`, payload schema version 1.
- POST `/api/v1/price-lists/{id}/items` creates an inactive draft. PATCH only edits
  inactive drafts with no open approval. Neither changes effective prices.
- POST `/api/v1/price-lists/{id}/items/{itemId}/requests` freezes both exact prices,
  SKU/unit/period, parent list version and mandatory reason into F0-B.
- Maker requires `master.price_list.update`; checker requires canonical approval
  permissions, configured step role and current company/branch scope. Independent
  checker is mandatory; policies permitting self approval are rejected.
- Only final APPROVE activates. RETURN/REJECT/CANCEL/EXPIRED have no price effect.
  No role, threshold, approval policy, business price or priority is seeded.
- List priority is stored explicitly; it is not used to invent a tie-breaker.
  BR-03.01 precedence remains authoritative; ambiguous resolution must block.
- Effective intervals use repository `[from,to)` semantics, null end is open-ended.
  Active overlapping list code/scope and item list/SKU/unit periods are rejected.
- Active item versions and populated list scope/history are immutable in this
  initial slice. Future supersession/end-dating must retain history through F0-B;
  it is not implemented or emulated by generic PATCH.
- Pricing Master read permission protects minimum price. No public/Sales/POS
  projection is added, and generic audit UI remains restricted by audit authority.
- Deactivation remains unavailable until canonical reason applicability and active
  downstream reference inspection are complete. No arbitrary reason module is invented.

Unresolved configuration: actual prices, discount limits, approval steps/roles,
public price-list selection, taxes/rounding, and priority tie semantics if required
beyond locked specificity rules. POS transactions and public publication are outside
this slice. Active UAT mutation and source publication remain unauthorized.

## Batch 1B.2 continuation (2026-10-11)

The owner separately authorized local price-version lifecycle and the internal
configured-list resolver. The initial-slice deferrals above remain historical.

Supersession uses the same named activation action and F0-B adapter: an inactive
successor freezes predecessor ID/current version, list/SKU/unit lineage and its
new selling/minimum pair. Final independent approval shortens only the predecessor
end-date to the successor start and activates the successor atomically. The start
must be future, strictly after the predecessor start, and before its existing end
(if any). No retroactive change, automatic activation, separate approval engine
or standalone end-date command is introduced. Original prices and request payloads
remain immutable; current validity revisions and original request snapshots retain
the history. A deferred DB guard prevents partial end-dating from committing.

Only supported configured sources are evaluated: customer type, branch and global
price lists, in locked tier/specificity order. Integer priority is retained as
configuration metadata; no undefined numeric tie-break rule is invented. Equal
specificity conflicts fail closed. Manual/contract applicability is unavailable:
the internal projection explicitly reports resolution_complete=false and
usable_for_sale=false. There is no new public resolver API and no Sales/POS caller.

Discount authority remains zero while unconfigured. Below-floor values require
a separately authorized Sales approval contract; this batch cannot grant one.
Tax, line/invoice discounts, settlement and POS execution remain outside scope.
No active UAT migration, authority/policy bootstrap or Git publication is authorized.
