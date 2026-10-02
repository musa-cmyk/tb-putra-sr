# F0-A local container topology

This topology is development-only. The supported Windows PowerShell orchestration is `pnpm local:preuat:start`, `pnpm local:preuat:status`, and `pnpm local:preuat:stop` from the repository root. See [Local Pre-UAT Staging Simulation](../../09-runbooks/LOCAL_PRE_UAT_STAGING_SIMULATION.md) for exact ignored `.env` inputs, ordered release/verification/bootstrap/topic gates, and local CA trust steps. The Caddy development CA must be trusted locally before browser testing because refresh and CSRF cookies are always `Secure`.

No production provider, task queue, object store, external event sink, or deployment is selected here.

## Local Pub/Sub emulator (ZERO-COST-2)

This Compose file uses Google's official pinned CLI emulator image and the synthetic `tbpsr-local` project. The emulator is reachable only on the internal `spine` network; it has no host-published port. No Google login, real project, billing, service-account key, or cloud Pub/Sub resource is involved. `PUBSUB_EMULATOR_HOST` is **local pre-UAT only** and must never be supplied to future cloud staging/production.

With a local ignored `.env` and `POSTGRES_PASSWORD` set, run from the repository root:

```sh
docker compose --env-file .env -f infra/docker/compose.yaml up -d pubsub-topic-init
docker compose --env-file .env -f infra/docker/compose.yaml up -d outbox-dispatcher
```

The emulator's TCP health check gates the one-shot topic initializer. The initializer creates `projects/tbpsr-local/topics/tbpsr-local-domain-events` through the official Node.js client, treats only an already-existing topic as a successful replay, then exits. Compose waits for that successful exit before starting the dispatcher; PostgreSQL's existing health dependency is unchanged. Repeated startup is safe. The dispatcher uses its existing `PUBSUB` sink, with the SDK routed to the emulator by `PUBSUB_EMULATOR_HOST`; no cloud credentials are used.

Database migrations and approved bootstrap remain separate prerequisites. An emulator publish acknowledgement is local transport evidence only, not proof of cloud IAM, retention, dead-letter, or future consumer behavior. With Docker available, the focused real-emulator test can be run inside the dispatcher container with `pnpm --filter @tbpsr/outbox-dispatcher test -- local-pubsub-emulator.integration.test.ts`; without Docker, this case remains unverified rather than claimed as passed.

## Provider-neutral staging database release gate

Supply `DATABASE_URL` through the environment or the staging secret-injection mechanism, then run:

```sh
pnpm db:release
```

The command is a one-shot gate. It serializes execution with the PostgreSQL migration advisory lock, checks connectivity and migration-metadata readability, applies only committed forward migrations, and then requires canonical verification to succeed. Exit code `0` is the only rollout-success signal; any non-zero exit blocks application rollout. Re-running an already successful release is safe and reports zero newly applied migrations.

The command does not start applications, bootstrap data, repair checksums, delete migration history, roll back schema changes, or perform backup/restore. Failure output is deliberately generic so connection strings and credentials are not printed.
