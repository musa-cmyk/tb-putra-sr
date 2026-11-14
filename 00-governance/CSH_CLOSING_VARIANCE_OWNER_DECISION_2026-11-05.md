# Cash closing variance — Owner decision, 5 November 2026

Status: OWNER APPROVED, source implementation only. No database/migration apply,
runtime, grant, real cash transaction, UAT, publication or release of organization guards.

Owner replied **“setuju”** to: automatic tolerance Rp0; every nonzero difference between
physical cash and the canonical expected amount requires a reason and approval by
another authorized person. Missing approval execution holds closing.

- CSH-CLOSE-01: variance = actual − canonical expected, exact IDR decimal arithmetic.
- CSH-CLOSE-02: automatic tolerance is zero; both shortage and overage require reason
  and independent approval. No balancing entry or adjustment of source transactions.
- CSH-CLOSE-03: approval unavailable or source reconciliation unknown means BLOCKED,
  including a cash-ledger-only projection that appears balanced.
- CSH-CLOSE-04: count and cutoff snapshots are append-only; preserve earlier counts.

BR-11.01–11, PRD-CSH-004/005, CMD-13 and AC-CSH-01 remain applicable. This decision
does not define a reopen/backdate window, manual adjustment authority, grant or approver
configuration. Existing opening rules remain unchanged. Ledger/count foundation alone
does not establish source completeness or activate a closing endpoint.
