# AI Factory governance — task to Draft PR

**Scope:** GitHub repository `musa-cmyk/tb-putra-sr`; no production deployment or autonomous agent activation.

## Authority and ordering

1. Read `AGENTS.md`, `AI_CONTEXT.md`, `INDEX.md`, the active amendments and authoritative task contracts. Do not reinterpret LOCKED decisions in an Issue template or PR description.
2. An Issue records desired work; **an Issue or a label is not permission** to run an agent, change files, create commits, push, merge, or deploy. Confirm owner-approved scope and permitted actions.
3. Audit read-only first. Record the GitHub `main` SHA, checkout SHA, working-tree state, affected files, and local-WIP boundary. Cloud workspace branches may have generated names; compare commit identity, not only branch names.
4. Implement only the agreed change in a dedicated branch. Preserve others' changes. Do not force-push or bypass failed checks. Production credentials, active tenant data, and billable provisioning are prohibited.
5. Test the final commit, cite its SHA, list PASS/FAIL/NOT RUN separately, and retain failure evidence. Existing Actions CI uses ephemeral PostgreSQL test data and is quota-bound; it is not a production smoke test.
6. Publish a **Draft Pull Request** only under scoped owner authorization. The owner reviews that PR and authorizes merge separately; deployment needs a separate decision.
7. Notifications are metadata-only. A Telegram success is not proof an agent ran or that local WIP was preserved.

## Practical review requirements

- CI workflow `verify` retains the existing full build, OpenAPI, security audit, native PostgreSQL, coverage, and Playwright checks.
- `actions/checkout` has `persist-credentials: false`; CI token permission remains `contents: read`; workflow concurrency serializes CI per repository without cancelling active runs.
- When branch protection is unavailable for a private repository, **manual PR review remains mandatory**. Do not describe this as GitHub-enforced protection.
- The GitHub App's cross-repository scope, shell Git connectivity, cloud runtime, Actions and Codex quotas, and cloud publishing permissions must be verified separately under ACCOUNT-01. None is proven by this template.
- Issue #5 PILOT-01 is **not authorized** by implementing these templates. It needs its own approval for agent execution, commit/push, Draft PR, and running CI.
