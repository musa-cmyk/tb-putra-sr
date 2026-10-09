# TB Putra SR - Coding Agent Instructions

This file is the repository entry point for Codex and other coding agents.

## Before Modifying Code

Read in this order:

1. `AI_CONTEXT.md`
2. `INDEX.md`
3. Every active file under `00-governance/`, especially:
   - `PUBLIC_WEB_ADDENDUM_v1.0.md`
   - `MIGRATION_CUTOVER_ADDENDUM_v1.0.md`
4. `08-prd/PRD_FINAL.md`
5. The authoritative Business Rules, Database, API, Wireframe, Workflow, and Acceptance Criteria relevant to the task

Do not write or modify code until the required reading and repository inspection are complete.

## State the Contract First

Before editing, summarize:

- requirement and acceptance IDs;
- included scope and explicit non-scope;
- authoritative documents;
- role, permission, company/branch/warehouse/counter scope;
- state transition and validation;
- atomic database/ledger effect;
- idempotency and concurrency behavior;
- test and reconciliation evidence.

## Non-Negotiable Rules

- Server-side authorization and tenant/scope enforcement are mandatory.
- Canonical master and ledgers remain the source of truth.
- Posted transactions and audit history are immutable; use reversal or compensating actions.
- Status changes use explicit commands, never generic CRUD.
- Database/API/UI names must follow locked documents and active amendments.
- Public website/catalog is included in v0.1; full e-commerce is not.
- WhatsApp inquiry does not automatically create a sale or reserve stock.
- Legacy import uses staging, validation, preview, approval, commit, and reconciliation.
- Production must start clean and must never run demo seeds.
- Preserve unrelated user changes and never invent missing business decisions.

## Implementation Discipline

- Work in a small, testable vertical slice.
- Update migration, service, OpenAPI, UI, tests, and documentation together when the contract changes.
- Test allowed role, denied role, wrong scope, invalid state, stale version, duplicate retry, atomic rollback, audit/outbox, and reconciliation as applicable.
- Use stable requirement and acceptance IDs in tests and reports.
- If locked documents conflict outside an explicit amendment, stop only the affected path and report the exact conflict and decision needed.

## Completion Report

Report files changed, IDs fulfilled, migrations, compatibility impact, tests and results, remaining CONFIG/TBD items, and the safest next slice.

Do not claim completion based only on a rendered UI or happy-path test.

## AI Factory: Cloud Agents and GitHub Change Control

These rules extend, but never replace, the authority and reading order above.

- An Issue, label, notification, or automation trigger is a **work request, not execution approval**. Obtain explicit owner authorization for the intended scope and each state-changing category: implementation, commit/push/PR publication, merge, deployment, spending, or active-database mutation. A read-only audit may proceed when requested.
- For cloud tasks, identify the repository and actual base commit from GitHub `main`. A sandbox branch named `work` is not evidence of a wrong base if its commit matches the authorized baseline. Work on a dedicated branch; never rewrite `main` or unrelated user/local WIP.
- Keep every change constrained to its Issue, acceptance IDs, and non-scope. Never assume cloud has the local developer's uncommitted files. Do not rewrite LOCKED business, database, API, security or governance contracts without an approved decision.
- Commit/push and creating a Draft PR require scoped owner permission. A CI success is evidence for that SHA, **not** approval to merge or deploy. Do not enable auto-merge, autonomous issue runners, schedules, or unattended paid workloads.
- Before a PR, inspect the diff for secrets, untracked/generated output, contract drift, and privilege changes. Never expose credentials in logs, artifacts, prompts, Issues, PRs, or Telegram messages. Cloud tasks do not need production credentials.
- GitHub Actions may use the repository's **existing quota-bound CI** with ephemeral test data only after authorization. Never point tests at the active database or provision paid cloud resources. Keep `verify`, full checks, and notification/CI permission separation.
- Include the base and head SHA, tests PASS/FAIL/NOT RUN, known risks, and whether the output is a Draft PR. The owner reviews merge and deployment as separate decisions.
