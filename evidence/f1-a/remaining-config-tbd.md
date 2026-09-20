# F1-A Remaining CONFIG / TBD and Risks

## Non-blocking CONFIG / TBD

- Production company approval-policy rows, checker roles, SLA thresholds, and optional expiration values for the three SKU-unit action codes must be configured before operational use. F1-A does not seed demo policies or role assignments.
- Pilot-like volume targets still require measured P95/failure-rate evidence (`AC-GEN-025`, `AC-GEN-026`, `API-AC-15`) and approved rate-limit values (`AC-GEN-028`).
- Production hosting/provider, backup/restore drill, disaster recovery, monitoring destinations, and final on-call rotation remain deployment/go-live configuration under ADR-0001 and are outside this slice.

## Remaining risks

- This workstation uses Node.js `24.19.0`; the locked/CI runtime is Node.js `24.20.0`. CI is authoritative for the pinned runtime.
- This workstation has no real PostgreSQL/Docker runtime. PostgreSQL-native acceptance relies on the owner-confirmed CI-green baseline; local native cases correctly remain skipped.
- The owner supplied no GitHub Actions run URL/ID. The evidence records the confirmed baseline commit and workflow without inventing a link.
- Representative production data volume, query distribution, and actual approval-policy configuration remain to be validated before pilot/go-live.

## Explicitly excluded scope

- legacy CSV/XLSX import, staging, validation, reconciliation, and cutover;
- pricing/price lists/public price exposure;
- public catalog/publication and product media/attachments;
- inventory stock, reservation, ledger, and costing;
- POS/Sales, Purchasing, Delivery, Returns, Daily Cash, and Reporting;
- base-unit replacement/rebase, barcode aliases, barcode replacement/unassignment/reuse;
- production deployment and go-live.
