# F0-A Secure Tenant Context Spine — Evidence Index

- **Build:** `f0-a-dfbca7f-worktree`
- **Baseline commit:** `dfbca7ffcb2a0ee11e98c5dc860d488d50ad5852`
- **Environment:** local Windows host, Node.js `24.20.0`, PGlite PostgreSQL-compatible test database, Chromium `153.0.8010.12`
- **Evidence timestamp:** `2026-09-13T11:40:25+07:00`

The machine-readable manifest is [`manifest.json`](manifest.json). Each criterion entry follows the locked naming convention:

`<criterion-id>__<build>__<environment>__<timestamp>__<result>`

## Verification summary

| Check | Result |
|---|---|
| OpenAPI client generation | PASS — `openapi-typescript 7.13.0` generated the client from the locked OpenAPI 3.1 document |
| Formatting | PASS — all checked files use the configured Prettier style |
| Lint and OpenAPI validation | PASS — 14/14 workspace lint tasks; Redocly reports a valid contract |
| Type checking | PASS — 20/20 tasks |
| Automated unit/database/integration/contract tests | PASS — 13 files, 53 tests |
| Coverage | PASS — 65.00% statements, 54.39% branches, 66.33% functions, 66.93% lines |
| Production dependency audit | PASS — no known vulnerabilities reported |
| Production builds | PASS — 14/14 package/application builds |
| Browser E2E | PASS — 4/4 Chromium tests across desktop and 360x640 mobile projects |
| Scope-negative route check | PASS — `/api/v1/products` returns the stable non-enumerating 404 envelope |

## Scoped evidence notes

- `AC-GEN-006` is passed for the approved F0-A foundation scope: approval policies and ordered steps persist `allow_self_approval=false` and preserve version/audit/outbox controls. Approval-request execution is explicitly outside F0-A, so the later maker-attempt/action-state portion must be rerun with the first approval-consuming module.
- `AC-GEN-025`, `AC-GEN-026`, and `API-AC-15` are local baselines. The endpoint budgets pass against indexed isolated data, but pilot-volume approval remains a later environment gate.
- For `AC-ADM-01-03`, role revocation closes the effective interval. The locked `user_scopes` schema has no temporal columns, so direct-scope revocation removes the active link while immutable audit retains the assignment/revocation history. No unapproved schema field was added.
- No demo business data is created. Database tests use isolated test fixtures, and the bootstrap command is restricted to classified non-production `BOOTSTRAP_SEED` data.

## Reproduction commands

All commands were executed with Node.js `24.20.0` and the pinned pnpm `11.19.0` entrypoint.

```powershell
node <pinned-pnpm.mjs> openapi:generate
node <pinned-pnpm.mjs> format:check
node <pinned-pnpm.mjs> lint
node <pinned-pnpm.mjs> typecheck
node <pinned-pnpm.mjs> test:coverage
node <pinned-pnpm.mjs> audit --prod
node <pinned-pnpm.mjs> build
$env:PLAYWRIGHT_EXTERNAL_SERVER='1'; node node_modules/@playwright/test/cli.js test
```

The final browser command uses the built operations application on `127.0.0.1:3000` and the fail-closed public boundary on `127.0.0.1:3001`.
