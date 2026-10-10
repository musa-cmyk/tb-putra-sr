# K-CUS-06 — Customer Lifecycle Hardening

Date: 2026-10-10. Local implementation and targeted verification only.

Baseline: `feat/customer-master-1a2` at `1a3e222e83a015fc69520582b8345914daa38a43`.
The existing 25-file Batch 1A.2 WIP and physical backup were verified before edits.
This record supplements previous evidence; historical test reports remain unchanged.

## Authority and contract

The owner explicitly authorized Customer Lifecycle source changes and targeted unit,
HTTP, security, and disposable PostgreSQL tests. Relevant requirements are
PRD-ADM-001–003, BR-02.03, BR-13.03, AC-MST-02-02/04/05, the locked Database/API
contracts, and K-CUS-01–06. No locked document, migration, API shape, UI, or IAM
role definition was changed by K-CUS-06.

The owner-approved reason applicability is:

| Resource | `reason_codes.module` | Successful deactivation |
| --- | --- | --- |
| Customer | CUSTOMER | Deferred: Sales/Finance dependency verification unavailable |
| Customer Type | CUSTOMER_TYPE | Deferred: active Customers protected; pricing verification unavailable |
| Customer Contact | CUSTOMER_CONTACT | Available only within the currently proven dependency boundary |
| Customer Address | CUSTOMER_ADDRESS | Deferred: Delivery dependency verification unavailable |

Reasons must match company and module, be active and not deleted. Required notes
are enforced. Attachment-required reasons fail closed until canonical attachment
verification exists. No business reasons were seeded or provisioned on UAT.
Authorized reason-code management remains a separate dependency.

## Implementation and dependency boundary

All commands retain current-session validation, granular deactivate permission,
COMPANY ALLOW/DENY and selected-context enforcement, If-Match/OCC, idempotency,
row locks, audit, outbox, and atomic rollback.

Active Customer Contacts/Addresses are profile children, not automatically active
transactions. Customer deactivation still fails closed and never cascades to them.
Active Customers prevent Type deactivation; historical inactive Customers retain
their original FK. Address history and BILLING/DELIVERY defaults are preserved.

The current canonical schema and locked transaction model have no incoming business
reference to Contact. Contact deactivation locks its active parent and row, checks
incoming FKs while holding a table lock that conflicts with FK DDL, then changes
only active/version/update metadata. A newly introduced incoming FK fails closed
until its live-versus-history semantics are implemented. This guard does not claim
to verify hypothetical noncanonical references; future consumers must add their
canonical dependency checks before this path can remain available.

An inactive primary Contact retains historical `is_primary`; no alternate is
promoted. Zero active primary Contacts is valid. Hard deletion remains prohibited.

Audit writes canonical `reason_code_id`. The existing changed event contains only
opaque identity, version, active, changed fields, and reason ID. Names, addresses,
and raw notes are excluded from generic audit/outbox payloads. No new event engine
or approval workflow was introduced.

## Verification evidence

Private ignored evidence directory: `.local/customer-k-cus-06-20261010/`.

| Verification | PASS | FAIL | SKIPPED |
| --- | ---: | ---: | ---: |
| Customer Master unit regression | 15 | 0 | 0 |
| Contacts/Addresses schema unit regression | 23 | 0 | 0 |
| Customer Master embedded security regression | 12 | 0 | 0 |
| New embedded lifecycle cases, final run | 34 | 0 | 0 |
| Customer Master native PostgreSQL regression | 6 | 0 | 0 |
| Contacts/Addresses native PostgreSQL regression | 18 | 0 | 0 |
| New native lifecycle cases | 35 | 0 | 0 |
| Real Nest HTTP/guards, backed by native PostgreSQL | 21 | 0 | 0 |
| Total verified test executions across the selected suites | 164 | 0 | 0 |

Shared lifecycle assertions run against both embedded and native databases; the
total is test executions, not 164 distinct scenarios. The previous 24 native cases
were rerun because Customer service and lifecycle fixtures changed. No broad UI or
E2E campaign was repeated; prior 213 Vitest and 14 Chromium results remain historical.

Coverage includes invalid/foreign/wrong-module/inactive/deleted reasons, missing
notes, attachment fail-closed, permission/DENY/tenant boundaries, stale OCC, replay,
active Type dependencies, unknown Contact consumers, no cascade/promotion, immutable
history, audit reason, private outbox, and audit/outbox fault rollback. Four previous
primary/default/OCC/replay concurrency checks and new concurrent Contact deactivate
all passed. The new native suite is wired into canonical `test:postgres`.

The initial embedded run preserved a failing test assertion for a synchronous Zod
error; fixing the assertion produced 34/34 PASS. Initial ESLint failures in test
typing were preserved and corrected. No production defect was hidden by retries,
disabled assertions, or bypassed guards. Native source fingerprints are retained
in `source-tested.json`; subsequent test assertion/type cleanup is separately
covered by `lifecycle-final.json` and changed-file lint.

Native target was PostgreSQL 17.9 in container `tbpsr-customer-kcus06-d0178c6cdfdd`,
database `customer_1a2_kcus06_d0178c6cdfdd`, loopback port 55694, with a dedicated
volume and network. Container/database/version/storage/network identity and an
empty schema were verified before the canonical release path applied migrations.
All 25 migration names/checksums matched before and after tests. Migration 000025
checksum: `6cd4f97e01fbcfd544f2bb9577178b7e49667694c3cefcf01b2c8951818abf07`.
FKs, partial primary/default uniqueness, lineage/no-delete triggers, and coordinate
precision were verified. Only the identified disposable resources were removed.

The protected Compose UAT container identities, mounts, statuses, and timestamps
were unchanged. No connection to the active `tbpsr` database was made by the runner.
No UAT migration, bootstrap, reviewer grant, session revocation, restart, or data
mutation was performed.

## Remaining scope and checkpoint

Overall lifecycle status is PARTIAL by design. Customer Sales/Finance, Type pricing,
Address Delivery, canonical attachment verification, and authorized reason-code
management remain deferred dependencies. No additional business decision was
invented. Contacts/Addresses core can be reviewed for a source checkpoint with these
limitations explicit; this evidence grants no publication or UAT-update permission.

The branch, HEAD, staging, stash, tags, original backup, and unrelated WIP must remain
unchanged. There was no commit, push, PR, merge, deployment, or Batch 1A.3 work.
