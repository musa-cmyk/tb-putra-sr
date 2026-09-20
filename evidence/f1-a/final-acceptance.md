# F1-A Final Acceptance Evidence

**Acceptance date:** 2026-09-20  
**Status:** ACCEPTED / LOCKED  
**CI-verified baseline commit:** `9189d5cc6416c9f2949d00b1ead612e8e9beae3c`  
**Workflow:** `.github/workflows/ci.yml`

## CI evidence reviewed

The Product Owner stated that F1-A.1 through F1-A.7 are complete and CI-green. No run ID or URL was supplied, so none is invented. The workflow pins Node.js `24.20.0`, pnpm `11.19.0`, and PostgreSQL `17.9`; applies and verifies forward migrations; executes PostgreSQL-native tests; validates and regenerates OpenAPI; checks generated-client freshness; and runs format, lint, typecheck, coverage, dependency audit, build, and Chromium E2E.

The current native inventory is 20 cases: 14 API/native cases, one approval-expiry worker race, and five product-master database cases. Six cases are F1-A-specific and verify the required PostgreSQL behavior: GiST installation, overlap rejection, concurrent same-target-type barcode claims, concurrent cross-target barcode claims, claim rollback/permanence, and competing conversion activation serialization. The owner-confirmed green workflow records **PASS-CI (20/20)** on PostgreSQL `17.9`.

Local execution intentionally skipped all 20 native cases because this environment has neither a configured PostgreSQL URL nor Docker. Local PGlite results are not represented as PostgreSQL-native evidence.

## Final hardening delta

No Product Master runtime, API, migration, permission, event, or UI behavior changed in this pass.

- The F1-A.4 PGlite integration fixture received a 30-second setup allowance and safe cleanup initialization. This closes a full-workspace parallel-startup timeout; the same six domain tests pass and their expectations are unchanged.
- `F1A_PRODUCT_MASTER_ADDENDUM_v1.0.md`, `INDEX.md`, and `AI_CONTEXT.md` now durably record the already owner-approved DEC-F1A-01..04 and remove the stale “F1-A not authorized” context.
- Final evidence was added under `evidence/f1-a/`.

## Scope conclusion

The implementation is limited to Category, Brand, Unit, Product, SKU, SKU-unit conversion revisions, permanent barcode claims, the corresponding operations UI, and the required F0-A/F0-B integrations. No pricing, public catalog/publication, legacy import, inventory/stock/reservation, POS/Sales, Purchasing, media/attachments, reporting, or production-deployment capability was added.

## Final verdict

**F1-A CANONICAL PRODUCT / SKU / UOM MASTER SPINE — ACCEPTED / LOCKED.**

No later vertical slice is authorized by this record.
