# F0-A Secure Tenant Context Spine — Evidence Index

- **Implementation baseline:** `8f5587b2f75fec76d6e875facdbd003f32d8105b`
- **Review build:** `f0-a-hardening-8f5587b-worktree`
- **Review environment:** local Windows host; package runner reports Node.js `24.19.0`, pnpm `11.19.0`, PGlite `0.5.8`, Chromium `153.0.8010.12`
- **Required CI runtime:** Node.js `24.20.0`, PostgreSQL `17.9`
- **Review timestamp:** `2026-09-13T20:56:32+07:00`

The machine-readable evidence manifest is [`manifest.json`](manifest.json). The full review findings are in [`review-hardening.md`](review-hardening.md), and the approved owner-decision closeout is in [`owner-closeout.md`](owner-closeout.md).

## Verification summary

| Check | Result |
|---|---|
| Formatting | PASS |
| Lint and OpenAPI validation | PASS — 14/14 workspace tasks; OpenAPI 3.1 valid |
| Type checking | PASS — 20/20 workspace tasks |
| Local unit/database/integration/contract tests | PASS — PGlite-backed suite; PostgreSQL-native cases excluded locally |
| Coverage | PASS — see current values in `manifest.json` |
| Production dependency audit | PASS — no known vulnerabilities |
| Production builds | PASS — 14/14 tasks |
| Browser E2E | PASS — 10/10 Chromium tests on desktop and 360x640 projects, including authorized and negative context/admin paths |
| Later-module route check | PASS — `/api/v1/products` remains a safe 404 |
| PostgreSQL 17.9 migration/integration verification | **PENDING-CI** — no Docker, Podman, PostgreSQL server, or PostgreSQL client is installed on this host |

## Acceptance position

All non-CI F0-A blockers are closed and the repository is ready for CI. F0-A is not yet recommended for ACCEPTED/LOCKED status until:

1. the configured CI run proves the migration/native integration suite on PostgreSQL `17.9` under Node.js `24.20.0`; and
2. the successful CI evidence is reviewed before the owner explicitly accepts and locks F0-A.

`DEC-F0A-OWNER-01` and `DEC-F0A-OWNER-02` are implemented and tested. AC-CTX-01-01/06 and AC-ADM-01-01/02/06 now have exercised desktop/mobile browser evidence and are PASS.

No demo business data or later-module implementation was added.

## Reproduction commands

```powershell
pnpm format:check
pnpm test:f0a
pnpm audit --prod
pnpm test:e2e
pnpm test:postgres
```

`pnpm test:postgres` deliberately skips locally unless `RUN_POSTGRES_INTEGRATION=true` and a migrated PostgreSQL `17.9` database is supplied. CI supplies both conditions.
