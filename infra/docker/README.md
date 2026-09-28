# F0-A local container topology

This topology is development-only. Copy `.env.example` to `.env`, replace every secret placeholder, set `POSTGRES_PASSWORD`, run migrations and the explicit `BOOTSTRAP_SEED` ceremony, then start Compose. The Caddy development CA must be trusted locally before browser testing because refresh and CSRF cookies are always `Secure`.

No production provider, task queue, object store, external event sink, or deployment is selected here.

## Provider-neutral staging database release gate

Supply `DATABASE_URL` through the environment or the staging secret-injection mechanism, then run:

```sh
pnpm db:release
```

The command is a one-shot gate. It serializes execution with the PostgreSQL migration advisory lock, checks connectivity and migration-metadata readability, applies only committed forward migrations, and then requires canonical verification to succeed. Exit code `0` is the only rollout-success signal; any non-zero exit blocks application rollout. Re-running an already successful release is safe and reports zero newly applied migrations.

The command does not start applications, bootstrap data, repair checksums, delete migration history, roll back schema changes, or perform backup/restore. Failure output is deliberately generic so connection strings and credentials are not printed.
