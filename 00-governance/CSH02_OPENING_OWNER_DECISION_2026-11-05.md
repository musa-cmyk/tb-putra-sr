# CSH-02 opening float — Owner decision, 5 November 2026

Status: OWNER APPROVED, limited to the rules below. Source implementation and synthetic
verification only; no authorization to apply SQL, open a real cash session, grant access,
activate a runtime, run UAT, publish, or release organization deactivation.

Approval evidence: Owner replied **“setuju”** to the recommendation that the cashier
must manually enter opening cash, including Rp0 when empty; a session requiring store
approval becomes active only after approval, and remains blocked while that mechanism
is unavailable. Opening cash is counted once in expected cash.

- CSH02-OPEN-01: `opening_amount` is explicit, nonnegative, exact IDR decimal input;
  no default amount. The API uses the locked decimal-string representation (`0.00`).
- CSH02-OPEN-02: server identity and current selected branch/counter determine ownership.
  No body-supplied company, cashier, role, permission or approval attestation.
- CSH02-OPEN-03: effective opening-approval requirements must not be bypassed. This
  first source slice blocks applicable configured approval policies until a canonical
  activation adapter exists; it never fabricates an APPROVED request or active session.
- CSH02-OPEN-04: `opening_amount` initializes expected cash once. Record opening in
  audit and `cash.session.opened` outbox; do not add an extra cash-in for the same float.

BR-11.01/02/05, PRD-CSH-001/004, CSH-02, current authority/DENY, canonical cash states,
idempotency, source immutability and atomic audit/outbox remain applicable. Fixed float,
variance thresholds, reopen/backdate limits, multi-drawer/multi-counter exceptions,
cash movements, payment, refund and financial settlement are not enabled by this decision.
No frozen migration or original locked specification is rewritten.
