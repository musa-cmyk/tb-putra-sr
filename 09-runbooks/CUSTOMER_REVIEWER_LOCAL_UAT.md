# Local Customer reviewer authority

Owner-approved, explicit local-UAT ceremony for Batch 1A.1 review only:

```text
pnpm bootstrap:uat-customer-reviewer
```

Requires explicit `APP_ENV=development`, non-production `NODE_ENV`, local PostgreSQL
database `tbpsr`, and existing `BOOTSTRAP_COMPANY_CODE` / `BOOTSTRAP_ADMIN_USERNAME`.
Resolve the active company and administrator canonically. The administrator must
have an effective protected `SYSTEM_ADMIN` identity and existing COMPANY ALLOW,
without COMPANY DENY. No password is required by this ceremony.
Before authority writes, verify the canonical applied migration manifest through
`000024`, including names/checksums, and all six Customer/Customer Type catalog
permissions. Catalog presence grants no authority: the role still gets only the
two read permissions. Missing or mismatched metadata/catalog fails closed.

Create/adopt the active non-system role `LOCAL_UAT_CUSTOMER_REVIEWER` with exactly
`master.customer.read` and `master.customer_type.read`, both ALLOW. Assign only to
that administrator. Never extend SYSTEM_ADMIN or other existing business roles,
create users/scopes/customer fixtures, or grant Customer create/update authority.
Reject conflicting identities, extra/DENY permissions, another recipient, role
scopes, scheduled/ending assignments, and effective permission DENY.
An existing role must already have the exact canonical permission set. Reject
empty/partial membership as drift; never silently reconcile existing authority.

Use the existing transactional UAT authority bootstrap and IAM continuity lock.
Persist one idempotency result, canonical audit and transactional outbox evidence.
An authority change revokes only affected administrator sessions and their token
families/lineage using DEC-F0A-OWNER-02. Re-login is required. Identical replay
validates persisted authority and returns the original result without new writes,
duplicate evidence, or revoking fresh sessions. Returned revocation IDs on replay
describe the original execution, not new revocation.

Test first against an independently created disposable PostgreSQL 17 server;
never use the active UAT server for automated mutation/negative tests. Explicitly
set `CUSTOMER_REVIEWER_TEST_DISPOSABLE=true` and `UAT_POSTGRES_URL` for the native
suite `apps/api/test/security/customer-reviewer-authority.postgres.integration.test.ts`.
The disposable server uses the database name `tbpsr` to exercise the exact guard.
Its URL requires localhost and an explicit isolated port. Apply migrations only
to that disposable server with the canonical release runner.

After active provisioning, verify exact role/assignment/permissions, unchanged
existing scopes/roles/business data, one ceremony audit/outbox/idempotency result,
affected-session revocation, and read-only Customer UI/API after genuine re-login.
Keep credentials, token material, `.env`, and private database backups out of
source/evidence reports. This command is never a production/startup default.
