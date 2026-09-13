# F0-A local container topology

This topology is development-only. Copy `.env.example` to `.env`, replace every secret placeholder, set `POSTGRES_PASSWORD`, run migrations and the explicit `BOOTSTRAP_SEED` ceremony, then start Compose. The Caddy development CA must be trusted locally before browser testing because refresh and CSRF cookies are always `Secure`.

No production provider, task queue, object store, external event sink, or deployment is selected here.
