# AUD01 inventory on-hand: inactive source slice

Owner approved source/synthetic scope on 2026-11-01, via parent delegation:
one warehouse, on-hand ledger versus cache per SKU/location/base unit, async frozen
results and private CSV. Credit and Purchasing policy changes are deferred.

This module is **not imported by AppModule**. It has no timer, environment enable
switch or startup worker. Runtime and private-file providers reject by default.
No database, source grant, account, token, scanner or filesystem adapter is created.

## Implemented

- Strict request, server-owned scope/session witness and exact decimal result.
- Queued request metadata, audit/outbox and existing idempotency in one transaction.
- Explicit worker method: row lock, current authority, complete ledger/cache/control
  reads in repeatable read, union of source keys, max 100 pairs (no truncation).
- Missing cache remains null. Known-empty ledger group is zero only after controls
  reconcile; failed/incomplete source has no publishable rows or zero-success metric.
- CSV prepared from the immutable result, max 1 MiB, fixed allowlisted header and
  quoted fields. Default private port unavailable; fake tests use memory only.
- Fresh file/scanner/byte binding and current authority checked before audited byte
  delivery; metadata stored in the run never substitutes for fresh scan verification.
- Completed results and source/cursor binding verified on read/replay. Failures leave
  private staged evidence retained and withhold results. Uncertain commit is observed
  before a failure marker; an already-completed run is never overwritten.

## Source boundaries and outstanding integration

`definition()` and the module's scoped `ReportRegistry` provide the opt-in
report definition. `InventoryReconciliationReports` writes canonical `report_jobs`
and `attachments` with existing idempotency/audit/outbox services, and binds the
full run/capture/job/actor/company/branch/warehouse identities. Request snapshot
and completion are separate async transactions; the completion transaction holds
its claim through file verification and attachment/job/audit/outbox commit.

`ReportDispatcherService` accepts this handler optionally for the existing report
and attachment routes. It is absent in the active composition: neither AppModule
nor MigrationDemoModule imports/provides AUD01. Existing demo behavior is retained.
The generic foundation output guard stays closed. `csv()` remains a server-only
run source port, not a second download route. The scoped registry is not installed
into the active generic registry/catalog. UI and active OpenAPI/client are unchanged.

Every completed metadata/instruction/content access verifies current source scope,
requester ownership, canonical parent links, regenerated historical CSV/hash/size,
and fresh trusted scanner evidence. Saved attachment identity metadata is never a
scanner ALLOW. Download capabilities are checked twice, max five minutes, bound to
current session/epoch and complete file identity. No bytes/capability/metadata leave
before the final audit commit; a new transaction after file IO rechecks authority.
The CSV `requested_by` is the original run requester; report requester/session are
bound separately in canonical job/attachment provenance (never CSV session values).

`PrivateReconciliationReportFiles` is a default-unavailable server port: no real
store/scanner/capability signer, key generation, file read/write, or enable flag.
Objects staged before transaction failure are retained privately and never linked
as completed. Uncertain commit is observed without overwriting a completed job.
Duplicate worker deliveries serialize on the canonical job row; source tests with
an in-memory mutex demonstrate dedup behavior, not PostgreSQL concurrency proof.

`reconciliation-report.draft.sql` is a separate NONAPPLIED forward-change proposal.
Current frozen `report_jobs_output_closed` and completion/attachment guards reject
this report code. The draft narrowly adds its private classification/parent branch
and unique output-per-job invariant, retaining old demo/stock/Sales branches. It is
outside migrations and creates no grants. SQL metadata checks cannot establish
actual bytes/signature/current scanner verdict. A real forward migration must be
reviewed and integration-tested against the selected schema before activation.

`reconciliation.draft.sql` is a reviewed-source proposal for immutable run identity,
terminal results and state transitions. It is not in the migration directory, has not
been applied, and must become a separately reviewed forward migration against the
actual target before DB-level guarantees can be claimed. No frozen migration changes.

The existing idempotency service's retention convention is reused; this slice creates
no new retention or permanent-grant policy. Runtime query/worker deadlines, resource
and file-retention configuration remain preconditions for any later authorized run.
Session/authority checks use the existing access service and session locks; this is
not proof of atomic global revocation across every response or PostgreSQL concurrency.

## Validation boundary

Targeted pure and fake-driver tests exercise compiled SQL, transaction rollback,
authority changes, replay, immutable pagination, private CSV and scan failure cases.
They do not execute PostgreSQL, a scanner, storage IO, networking, Auth JWT issuance,
or an application/browser. Real SQL semantics, races, scanner signatures/definitions,
file persistence, HTTP/UI and process cleanup require separate integration evidence.

No reserve/available calculation, costing, Finance, auto-repair, stock or ledger write.
