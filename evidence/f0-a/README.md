# F0-A Secure Tenant Context Spine — Evidence Index

- **Implementation baseline:** `8f5587b2f75fec76d6e875facdbd003f32d8105b`
- **Accepted build:** `2ccecfcbd14c8997bbc8797d073633cb1e2d1f57`
- **Review environment:** local Windows host; package runner reports Node.js `24.19.0`, pnpm `11.19.0`, PGlite `0.5.8`, Chromium `153.0.8010.12`
- **Verified CI runtime:** Node.js `24.20.0`, pnpm `11.19.0`, PostgreSQL `17.9`
- **Final acceptance timestamp:** `2026-09-14T08:28:27+07:00`
- **Status:** **ACCEPTED / LOCKED**

The machine-readable evidence manifest is [`manifest.json`](manifest.json). The full review findings are in [`review-hardening.md`](review-hardening.md), the approved owner-decision closeout is in [`owner-closeout.md`](owner-closeout.md), and the final CI acceptance record is in [`final-acceptance.md`](final-acceptance.md).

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
| PostgreSQL 17.9 migration/integration verification | **PASS-CI — 9/9 PostgreSQL-native cases under Node.js 24.20.0** |

## Acceptance position

The final GitHub Actions workflow completed fully green on the accepted build. All F0-A blockers are closed and F0-A is **ACCEPTED / LOCKED**.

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

`pnpm test:postgres` deliberately skips locally unless `RUN_POSTGRES_INTEGRATION=true` and a migrated PostgreSQL `17.9` database is supplied. The accepted CI run supplied both conditions and passed all nine generated native cases.
