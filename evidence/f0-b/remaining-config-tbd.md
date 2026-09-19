# F0-B Remaining Non-blocking CONFIG/TBD

The following do not block F0-B acceptance:

- company/domain-specific approval policy rows: approver roles, conditions, ordered steps, `min_approvals`, `allow_self_approval`, SLA minutes, and optional expiration minutes;
- production scheduler cadence, batch size, retry/alert thresholds, and worker topology for expiration processing;
- production ingress/application rate-limit values and shared-store/provider choice;
- pilot-volume performance/load evidence for list/detail/command paths;
- final hosting/observability provider, alert routing, retention, backup/RPO/RTO, and production secrets;
- production backup/on-call rotation (`ADR-TBD-03`) before go-live;
- future domain subject adapters and subject-domain events, which require separately authorized slices.

No unresolved `BLOCKER-F0B` or owner decision remains.
