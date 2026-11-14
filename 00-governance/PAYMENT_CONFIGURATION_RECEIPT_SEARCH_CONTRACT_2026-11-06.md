# Payment configuration proposals and receipt search — inactive source

Authority: owner-approved CMD-04 decisions, BR-02.01..05, BR-05.01, BR-13.01..06,
Lock API master.payment_method.update/admin.document_sequence.create and PAY-01,
and existing F0-B immutable proposal/approval lifecycle. No active configuration,
policy, role, account, migration or runtime is created in this source batch.

Configuration: implement only the explicit F0-B approval-gated proposal path, not a
global new rule that every payment-master edit requires approval. Numbering retains
mandatory independent maker-checker (BR-02.04); payment context uses actual captured
policy self-approval/step rules without inventing an approver or bands. Missing or
unsupported policy stays blocked. No direct/fallback activation path is added.

One existing CASH method per counter and one branch-scoped PAYMENT_RECEIPT sequence
can be proposed. Require explicit effective range, method OCC and numbering template/
period from operator; no guessed prefix, approver, grant or initial business number.
Only a final canonical approval may invoke source activation; callbacks stay in an
unregistered module. Proposal anchors are nonoperational, immutable and do not reserve
numbers or change balances. Final activation revalidates company/scope/parents/current
method, duplicate/overlap and shared numbering locks. Config/approval/audit/outbox are
one F0-B transaction. SQL deferred checks bind active rows to the approved proposal;
this DDL is not applied or native-tested. Existing source migrations stay frozen.
Create-only configuration slice; edits/deactivation/supersession beyond F0-B terminal
handling remain unsupported, never reuse old approvals to alter fields. Allocation
counters may evolve through existing numbering service without rewriting configuration.

Receipt read: cash draft slice only, scope-filtered before LIMIT, 25 default/100 max.
Filter exact receipt/invoice number, method code, customer UUID, canonical status, and
inclusive received_from / exclusive received_to timestamps with explicit timezone.
UI uses explicitly labeled UTC time filters, not a guessed branch/device timezone.
Cursor binds actor/session/epoch/context/scope and normalized filters; position cursor
is not authorization, and every page rechecks current rights. DESC(received_at,id)
keyset is live per-page read, not a historical snapshot across pages. No total counts
or full-payments completeness claims. Old unbound/mixed receipts are outside coverage;
missing schema fails, never becomes an invented empty global report.

UI list defaults false, clears cursor on applied-filter/auth changes, retains filters
on next/previous and error/retry, hides late data, preserves locale state, and uses
current permissions for detail/create links. No browser/DB execution or real activation.

New approval-binding SQL guards cover the prospective anchors/bound configurations in this slice. Existing unbound configurations are not backfilled or newly certified. Routine number allocation retains its existing allocator and historical uniqueness checks; no legacy policy seed is inferred. Runtime readiness still requires explicit configuration and the appropriate live approvals.
