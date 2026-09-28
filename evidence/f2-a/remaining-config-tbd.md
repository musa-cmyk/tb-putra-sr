# F2-A Remaining Non-blocking CONFIG/TBD

## CONFIG

- `CFG-01` negative-stock policy/override remains company/warehouse configuration. The accepted baseline defaults to fail-closed `BLOCK`; no override is assumed.
- Approval policies, steps, thresholds, and effective versions for adjustment, opname, transfer, and discrepancy resolution remain company configuration governed by F0-B.
- Pilot-effective values require a named owner, effective date, approval, and retained evidence snapshot before pilot use.

## Deferred hardening

- Optional additive DB upper-bound constraints for `stock_transfer_items.received_qty_base` and `accounted_qty_base` require compatibility review before a forward migration.
- Additional transfer-specific negative/fault-injection combinations may be added without changing the accepted contract.

## Explicit exclusions, not unresolved decisions

- Physical transfer return/reversal is outside F2-A.
- Purchasing, POS/Sales, pricing, public publication, and production go-live are later separately authorized work.

No unresolved state/enum or owner decision blocks F2-A.
