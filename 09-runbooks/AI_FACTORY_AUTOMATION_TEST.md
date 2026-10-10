# AI Factory — bounded native coding trial

Repository: `musa-cmyk/tb-putra-sr` (private), ID `1369042909`.
Related backlog: Issue #5, PILOT-01.
This document records a documentation-only trial. It does not change a business requirement or enable unattended coding.

## Contract and scope

- Follow `AGENTS.md`, `AI_CONTEXT.md`, `INDEX.md`, all active amendments, `08-prd/PRD_FINAL.md`, and `09-runbooks/AI_FACTORY_GOVERNANCE.md`.
- The permitted change is this file only.
- Business roles, permissions, transaction states, API/database contracts, ledgers, idempotency, and store concurrency are unchanged.
- No application, dependency, lockfile, workflow, credential, or production database changes.
- Issue approval, agent execution, merge, and deployment remain distinct decisions.

## Read-only evidence before this trial

The official GitHub Codex bot reported the following in a single terminal execution on 2026-10-10 at 12:40:02 UTC:

- HEAD/tree matched `1472034ff50f5c27c4f8578b26adc43af41a6c37` / `dd009e7b248d0d45a89eaaf8bb61a6c50450819e`.
- Public environment marker matched.
- Managed setup status was PASS.
- Actual absolute-path Node version: `v24.20.0`.
- Actual absolute-path pnpm version: `11.19.0`.
- Worktree was CLEAN; command exit code was 0.
- The expected tool directory was absent from the shell PATH. Default command resolution was not accepted as proof of the pinned versions.

Source: [official result](https://github.com/musa-cmyk/tb-putra-sr/pull/15#issuecomment-6097586583), [platform task](https://chatgpt.com/s/cd_6aca31be72448191a456ebb8a1fe4651).
The parent coordinator read the official report; it did not independently inspect the private task trace.
Earlier tasks reported inconsistent marker results. Their cause remains unverified; each later task must verify its own gates.

## Trial acceptance

1. One authorized native cloud task adds only this document on the dedicated PR branch.
2. The final diff and credential scan pass before one commit/publication.
3. PR #15 remains Draft. Record the actual new head SHA in the completion report.
4. Existing CI runs for that exact new SHA with ephemeral PostgreSQL test data, and its actual result is reported.
5. Automatic coding remains disabled. No automatic merge, deployment, retry, or repair loop.

## Pending evidence at document creation

- Native agent file write: NOT RUN.
- Native agent commit/publication: NOT RUN.
- CI for the new trial commit: NOT RUN.
- Real Telegram delivery for the new trial: NOT RUN.
- Application dependencies/tests inside the agent: NOT RUN.
- Agent-phase network checks: NOT RUN; internet remains Off.
- Atomic approval/job claim and Telegram-to-agent relay: NOT CONNECTED.

Completion evidence belongs in the external task/PR report after execution. Do not replace pending entries with predicted results.
Previous CI success applies only to its previous SHA.

## Owner review

Inspect the changed-file list and exact head SHA, read the task report, and compare CI head SHA.
A Draft PR or CI PASS does not authorize merge or production deployment.
