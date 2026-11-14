# PAY-02/PAY-03/PAY-01 UI — cash draft slice

Source-only implementation under the approved CMD-04 decisions of 6 November 2026.
No new business policy, active endpoint, database mutation or grant is authorized.

- One customer invoice / one explicit CASH method per draft in this slice. Resolve
  the entered invoice document number within the current server branch. Resolve
  method code within the current branch/counter's explicit configuration. No UUID
  guessing by an operator, new customer/credit, noncash, deposit, or fallback method.
- permission payment.receipt.create creates, payment.receipt.read reads,
  payment.receipt.post posts. Existing session/scope/DENY constraints apply; no
  permission is granted. Missing numbering/configuration/schema/source holds.
- Manual payment/tender and exact derived change are captured in an immutable
  proposed snapshot. Draft creation does not move money or allocate a posted ledger.
  Customer/branch/session derive from canonical invoice and current server context.
- A configured PAYMENT_RECEIPT number is allocated atomically with header, line,
  immutable draft binding, audit/outbox and idempotency receipt. No fallback number.
- Draft binding includes receipt/line/invoice, receipt/invoice/method/context versions,
  net amount/tender/change. Posting must match all planned money and target fields.
  Changing invoice/version/configuration requires a new explicitly reviewed intent;
  no automatic redirection, resizing or repricing of an uncertain command.
- Detail read is scoped before child reads, no-store and current authorized. It
  returns proposed posting intent separately from actual allocations/posting.
  DRAFT empty actual allocations are known absence of writes, not proof of zero AR.
  This read is not full payment history, finance exposure, bank/scanner proof or a
  global balance reconciliation. Canonical unsupported receipts fail closed.
- UI pages always pass enabled=false. No environment/URL/local-storage activation.
  ID/EN messages, labels/status/alerts, no raw error-body rendering. Data from a
  stale actor/company/context/permission frame is hidden. Language change preserves
  current input and original command. No sensitive financial values persist locally.
- Explicit retries after uncertain network/server/conflict outcomes retain the exact
  original body/key/version. No fresh intent or editing while outcome is unknown.
  Source post checks scope/permission and idempotency before new financial writes.
  Read refresh is separate and never silently substitutes a new post payload.

Full collection search, mixed tenders, verifier, reversal, edits/cancellation and
unallocated/deposit handling remain outside this slice. Posted history remains
immutable. The organization and full cash-close guards stay closed. Native SQL,
concurrency and browser acceptance are not established by synthetic tests.
