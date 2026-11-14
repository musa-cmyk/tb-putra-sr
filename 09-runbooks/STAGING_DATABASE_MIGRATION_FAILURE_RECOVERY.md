# STG-5B1 — Staging Database Migration Failure Recovery Runbook

| Attribute | Value |
|---|---|
| Scope | Staging database release failures only |
| Status | ACTIVE PROCEDURE; execution requires the approved target and release/recovery authority |
| Applies to | `pnpm db:release` and `pnpm db:verify` |
| Database contract | PostgreSQL 17 baseline; immutable SQL-first forward-only migrations |
| Provider dependency | Future GCP/Cloud SQL staging design is approved; NOT PROVISIONED. Provider restore procedure and runtime evidence remain required |

**Configuration reconciliation (2026-11-01):** [STG-7D](../00-governance/STAGING_CONFIGURATION_DECISION_PACK_v1.0.md#3-backup-pitr-rpo-rto-and-restore-drill) closes the former staging backup/PITR/RPO/RTO CONFIG entries. Its values are approved future staging defaults, not evidence of provisioned resources or a successful recovery. [ADR-0002](../00-governance/ADR-0002_STAGING_INFRASTRUCTURE.md) and the [zero-cost local policy](../00-governance/ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md) remain authoritative. Production decisions are separate. No execution, credential, account, grant or provisioning approval is created by this documentation update; historical logs/manifests keep their original status.

## 1. Purpose and safety boundary

This runbook defines how an operator contains, evaluates, and recovers from a failed staging database release. It does not authorize production release, cloud provisioning, backup creation, point-in-time recovery, destructive rollback, down migrations, direct migration-history edits, or application business changes.

The governing safety rule is:

> Application rollout remains blocked until the approved database target has completed `pnpm db:release` successfully and the final `pnpm db:verify` result is PASS from the same approved repository revision.

No operator may guess a repair, edit an applied migration, delete migration metadata, manually mark a migration as applied, or choose between forward-fix and restore when an escalation condition in this runbook exists.

## 2. Actual command behavior

### 2.1 `pnpm db:release`

The one-shot release job:

1. obtains the canonical PostgreSQL migration advisory lock;
2. runs a connectivity precheck;
3. confirms that migration metadata is absent for a clean database or readable when present;
4. applies committed migration files in filename order;
5. runs canonical migration verification;
6. exits `0` only after all stages succeed;
7. releases the advisory lock and closes its database connection.

Each migration file executes in its own database transaction. Its schema effects and `schema_migrations` row commit together. If that migration fails, its transaction rolls back. Migrations committed earlier in the same release attempt remain applied.

Release output contains only stage/status and applied-count evidence. It does not print `DATABASE_URL`, credentials, SQL, stack traces, or raw database errors. The command does not start applications, bootstrap data, create backups, repair checksums, or perform rollback.

### 2.2 `pnpm db:verify`

The verifier reads the repository's committed migration files and requires every expected migration version to exist in `schema_migrations` with the matching SHA-256 checksum. A missing or changed committed migration fails verification.

Verification is observation-only. It does not run migrations, repair metadata, validate a backup artifact, prove business-data correctness, or choose a recovery path. Run it from the exact approved repository revision whose migration manifest is being evaluated.

## 3. Required roles and ownership record

Record the following before a staging release. Blank ownership blocks release.

| Role | Required record | Governance boundary |
|---|---|---|
| Release operator | `<name or approved deployment identity>` | Executes only the approved commands and captures evidence |
| Database recovery owner | `<name>` | Leads state assessment and the approved recovery procedure |
| Approver | `Musa Abdullah Muhammad`; approval reference `<reference>` | Named Technical Owner; approves technical contract changes and staging deployment |
| Incident owner | `Musa Abdullah Muhammad`; incident reference `<if opened>` | Locked development/staging/pilot escalation owner |

No additional maintainer, backup operator, delegate, or on-call participant may be assumed without an explicit governance record.

## 4. Pre-release conditions

All boxes must be complete before invoking `pnpm db:release`:

- [ ] Approved release commit/SHA and branch/tag are recorded.
- [ ] The migration inventory between the previously deployed revision and approved release revision is recorded by filename/version/checksum.
- [ ] CI for the approved revision is successful.
- [ ] Target is explicitly confirmed as **staging** using a non-secret environment/database identifier.
- [ ] The operator confirms the execution shell receives the intended `DATABASE_URL` through the approved secret-injection mechanism without printing it.
- [ ] Release operator, database recovery owner, approver, and incident owner are recorded.
- [ ] Pre-release backup/snapshot evidence exists and its timestamp, target, status, and external reference are recorded.
- [ ] The recovery owner confirms the backup/snapshot reference is intended to be restorable under the future provider-approved procedure.
- [ ] Application rollout is paused and cannot begin before database release success.
- [ ] No concurrent manual migration or schema-changing maintenance is authorized.

The repository cannot validate whether a provider backup exists, is complete, or is restorable. The future staging technology and design targets have been selected by STG-7D; provisioning, exact target binding, the provider-specific procedure and its execution evidence remain separate gates. A completed backup reference is mandatory external evidence owned by the release/recovery approvers. Missing or uncertain evidence blocks the release.

## 5. Normal release procedure

1. Check out the approved commit/SHA without changing committed migration files.
2. Confirm the non-secret staging target identifier and required ownership/evidence fields.
3. Confirm application rollout remains paused.
4. Run:

   ```sh
   pnpm db:release
   ```

5. Capture stdout/stderr, timestamp, exit code, and approved commit/SHA. Do not capture environment output or a command line containing credentials.
6. If exit code is non-zero, stop and follow section 6. Do not start or bootstrap the new application release.
7. If exit code is zero, run the independent observation check:

   ```sh
   pnpm db:verify
   ```

8. Capture `{"verified":true}` and exit code `0`. Only then may the database gate be marked successful and application rollout proceed under its separate approval.

## 6. Failure containment and initial response

For every failure:

1. stop application rollout and all bootstrap commands;
2. preserve command output and record the failure timestamp;
3. do not edit migration files or `schema_migrations`;
4. do not rerun repeatedly before identifying the failed stage;
5. do not expose `DATABASE_URL`, credentials, or secret-bearing terminal history in evidence;
6. notify the recorded recovery and incident owners when escalation criteria apply.

### 6.1 Scenario A — precheck failure

Expected database effect: no migration file has executed.

Procedure:

1. Confirm the failed stage is `precheck` and `migrate` never started.
2. Validate, without printing secrets, the selected staging target, secret injection, DNS/network route, PostgreSQL availability, TLS requirements, and migration-metadata read permission.
3. If the target identity is uncertain, stop and escalate; never probe alternative databases by trial and error.
4. Correct only the confirmed configuration/connectivity/permission cause.
5. Retry `pnpm db:release` once the cause is resolved and approved.
6. Require final `pnpm db:verify` PASS before rollout.

### 6.2 Scenario B — migration execution failure

Expected database effect:

- the currently failing migration transaction rolls back;
- its `schema_migrations` row must not commit;
- earlier migration files from the same attempt may already be committed;
- application rollout remains blocked.

Procedure:

1. Preserve the failed release evidence and identify the approved migration inventory.
2. Run `pnpm db:verify` once from the same approved commit to record the canonical observed result. A FAIL is expected if committed migrations remain missing or checksums differ; it is evidence, not permission to repair metadata.
3. Through an approved database read session, capture migration metadata without credentials:

   ```sql
   SELECT version, name, checksum, applied_at
   FROM schema_migrations
   ORDER BY version;
   ```

4. Compare applied metadata with the approved migration inventory and determine the exact last committed migration.
5. Assess whether earlier committed migrations transformed data, whether application compatibility is preserved, and whether any writes occurred after the failure.
6. Use the decision matrix in section 8. If any uncertainty exists, escalate before running another release attempt.

### 6.3 Scenario C — post-migration verification failure

Expected database effect: all migration steps reported success, but the committed migration manifest and database metadata do not verify.

Procedure:

1. Keep rollout and bootstrap blocked.
2. Preserve release logs, verification output, approved commit/SHA, migration inventory, metadata snapshot, and backup reference.
3. Confirm the verifier ran from the approved release revision.
4. Do not edit a migration, alter a checksum, insert/delete a metadata row, or rerun with another code revision to hide the mismatch.
5. Escalate checksum/history inconsistency to the Technical Owner and database recovery owner.
6. Choose only an approved forward-fix or provider-approved restore path.

## 7. Accepted recovery paths

### 7.1 FORWARD-FIX

Use only when the responsible owners determine that the current database state is understood, retained committed changes are safe, and recovery does not require restoring lost/corrupted data.

1. Preserve the failed migration file unchanged if it was already applied anywhere or is part of shared release evidence.
2. Diagnose the failure against a safe staging copy or disposable database.
3. Create a **new**, higher-numbered forward-only migration containing the corrective change.
4. Do not rename, rewrite, delete, or change the checksum of an already-applied migration.
5. Review the compatibility impact, data transformation, transaction behavior, and migration ordering.
6. Test the full migration set on both a clean database and a representative pre-release schema/snapshot.
7. Obtain Technical Owner approval for the new release commit and recovery decision.
8. Update the migration inventory and release evidence.
9. Run `pnpm db:release` from the newly approved commit.
10. Run `pnpm db:verify`; rollout remains blocked until it exits `0` and returns `{"verified":true}`.

### 7.2 RESTORE

Use only after the approved future staging design has an authorized actual target, the provider-specific restore procedure is approved, and the chosen pre-release restore point is verified. The approved defaults in section 10 do not establish any of these runtime facts.

1. Stop release activity and prevent application writes to the affected target.
2. Record the approved backup/snapshot reference and restore decision.
3. Follow the future provider-approved restore procedure exactly. This runbook intentionally supplies no placeholder restore command.
4. Restore to an isolated target first when the approved provider procedure supports it.
5. Verify target identity, backup timestamp, migration metadata, and required data/reconciliation evidence.
6. Run `pnpm db:verify` from the repository revision that matches the restored migration state. A verifier result from a mismatched revision is not valid restore evidence.
7. Before any new application rollout, approve the intended release revision, run `pnpm db:release`, and require a final `pnpm db:verify` PASS against the actual rollout target.

For future Cloud SQL staging, the [STG-7D-REC-06 drill acceptance](../00-governance/STAGING_CONFIGURATION_DECISION_PACK_v1.0.md#3-backup-pitr-rpo-rto-and-restore-drill) additionally requires both backup restore and PITR to isolated temporary targets, measured recovery age/elapsed time, PostgreSQL/migration/tenant and reconciliation checks, isolated application readiness, and retained evidence. Temporary-target removal requires the recorded owner sign-off and its authorized cleanup; it is not an instruction to delete local lab evidence. Until exercised, the staging RPO/RTO are targets, not measured achievements.

If backup evidence, restore-point identity, or restore procedure is missing or uncertain, RESTORE is unavailable. Escalate and keep rollout blocked.

## 8. Recovery decision and escalation matrix

| Observed condition | Operator action | Recovery path authority |
|---|---|---|
| Precheck fails; target and cause are known; no migration started | Correct confirmed configuration/connectivity and retry | Operator with release-owner approval |
| Target database identity is uncertain | Stop; do not retry or probe | Mandatory escalation |
| One migration fails and no earlier migration from the release committed | Preserve evidence and assess compatibility | Recovery owner recommends; Technical Owner approves forward-fix or restore |
| Earlier migrations in the release committed before a later failure | Keep rollout blocked; capture metadata and data-impact assessment | Mandatory escalation; operator must not choose |
| Migration contains irreversible/destructive data transformation | Stop all retries | Mandatory escalation; restore viability and data-loss risk require owner decision |
| Possible data loss, corruption, or writes against a partially upgraded schema | Isolate target and preserve evidence | Mandatory incident escalation |
| Applied checksum/history differs from the approved repository | Do not edit SQL or metadata | Mandatory escalation; forward-fix/restore only after root-cause review |
| Post-migration verification fails | Keep rollout blocked | Mandatory escalation |
| Backup/snapshot reference or restore point is missing, stale, or uncertain | Do not restore and do not continue rollout | Mandatory escalation; release remains blocked |
| Provider restore procedure has not been approved/tested | RESTORE is unavailable | Escalate; do not invent commands |
| State is fully understood, no data loss exists, and additive correction is safe | Prepare a new reviewed migration | FORWARD-FIX after Technical Owner approval |
| Verified pre-release restore is required to recover correctness | Use approved external restore procedure | RESTORE after Technical Owner/recovery-owner approval |

When more than one row applies, follow the more restrictive action.

## 9. Required evidence record

Store the following in the approved release/incident evidence location:

- environment label and non-secret database target identifier;
- approved release commit/SHA and branch/tag;
- previous deployed commit/reference;
- migration files attempted, including version, filename, and repository checksum;
- `db:release` stage output, exit code, start/end timestamps, and applied count;
- applied migration metadata captured after failure where applicable;
- failure stage and timestamp;
- release operator identity;
- database recovery owner, approver, and incident owner;
- pre-release backup/snapshot external reference and evidence timestamp;
- recovery decision: FORWARD-FIX or RESTORE, rationale, approver, and decision time;
- corrective release commit or approved restore evidence;
- recovery execution timestamps and sanitized logs;
- final `pnpm db:verify` output and exit code;
- final rollout authorization or continued-block decision.

For backup/restore/PITR acceptance, also record the recovery method, approved source backup or PITR timestamp, encryption/key-access verification without secret material, isolation of the recovered database and dependent private files/objects where applicable, source cutoff and recovered data timestamps, measured data-loss age and recovery elapsed time, approved target RPO/RTO comparison, and process/access/resource cleanup outcome. A missing measurement is UNKNOWN, not PASS. The record must distinguish source review, synthetic/local tests, actual local recovery and future provider-specific acceptance.

Never store `DATABASE_URL`, passwords, certificates, tokens, secret-manager payloads, raw environment dumps, or unredacted infrastructure stack traces in this evidence.

## 10. Approved future staging defaults and remaining gates

Values below are read from [STG-7D section 3](../00-governance/STAGING_CONFIGURATION_DECISION_PACK_v1.0.md#3-backup-pitr-rpo-rto-and-restore-drill), subordinate to ADR-0002. They are **APPROVED / LOCKED - FUTURE CLOUD STAGING - NOT PROVISIONED**. They do not authorize a cloud resource, paid operation, local backup/restore attempt or access to a sealed lab. Do not ask the owner to decide these already-approved staging values again.

| Item | Status |
|---|---|
| Staging provider/technology | Accepted future GCP Cloud SQL PostgreSQL 17.x design; NOT PROVISIONED (ADR-0002) |
| Automated staging backup | Daily standard backup; retain latest 14 successful backups (STG-7D-REC-01) |
| Staging PITR | Enable at instance creation; transaction-log retention 7 days (STG-7D-REC-02) |
| Staging RPO | 15 minutes operational target; not a provider SLA or production promise (STG-7D-REC-03) |
| Staging RTO | 4 hours operational target; not measured acceptance (STG-7D-REC-04) |
| Pre-release backup | Completed on-demand backup before every database release; immutable reference, retained at least 30 days after successful release (STG-7D-REC-05) |
| Staging restore drill | Before first client UAT, after material database/restore configuration changes, and at least every 90 days while staging is active (STG-7D-REC-06) |
| Provider-specific restore command/procedure | Still required and must be approved/exercised before readiness; no placeholder command supplied |
| Actual project/target, backup/PITR reference, artifact identifier binding and runtime evidence | NOT ESTABLISHED by this runbook; supply and verify under separate authorized execution |
| Recovery operator/owner assignments beyond existing governance | Record named accountable identities before release; no extra delegation assumed |
| Production backup technology, retention/deletion, PITR, RPO/RTO, DR and staffing | CAN DEFER / separate client and go-live decisions; staging values do not apply automatically |

### 10.1 Evidence is scoped to the operation actually performed

- Source review, unit/mock checks and `db:verify` can support their own contracts; they do not create or validate an encrypted backup, private-file recovery, PITR or RPO/RTO.
- A retained-volume or LOCAL041 draft restart demonstrates only the recorded restart/draft behavior. It does not close full recovery, encrypted backup, point-in-time recovery, reconciled DB-plus-file restoration or measured RPO/RTO. Do not promote that evidence to full LOCAL041 or NFR-06 acceptance.
- An authorized local recovery drill may establish only the local PostgreSQL/data/file results actually exercised. Under the [local pre-UAT policy](../00-governance/ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md#5-verification-and-evidence-boundary), local simulation cannot establish Cloud SQL managed backup/PITR or provider IAM/networking guarantees.
- Keep historical evidence unchanged. Append the target/revision, operation, actual result and remaining gap; mark unexecuted, unknown or blocked controls explicitly. The current documentation reconciliation performs no recovery and establishes no runtime acceptance.

Command references were reviewed against [package.json](../package.json), [database CLI](../packages/database/src/cli.ts), [release sequence](../packages/database/src/release.ts), [safe release output](../packages/database/src/release-cli.ts) and [migration/verification implementation](../packages/database/src/migrate.ts). This was static review only; neither `pnpm db:release`, `pnpm db:verify` nor the diagnostic SQL in section 6 was run. Actual restore syntax remains absent until the provider procedure is approved; no bypass or security-setting change is implied.

## 11. Closeout checklist

- [ ] Failure scenario classified without changing database history.
- [ ] Rollout and bootstrap remained blocked during recovery.
- [ ] Evidence record is complete and contains no secrets.
- [ ] Recovery decision was approved rather than guessed.
- [ ] Only a new forward migration or approved restore procedure was used.
- [ ] `pnpm db:release` completed successfully for the final rollout target/revision.
- [ ] Final `pnpm db:verify` exited `0` and returned `{"verified":true}`.
- [ ] Technical Owner authorized continuation of staging rollout.

