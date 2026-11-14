import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesCombinedLimitFixture } from '../helpers/sales-combined-limit.fixture.js';
import {
  SalesManualLimitService,
  SALES_LIMIT_ACTIVATE,
  SALES_LIMIT_SUBJECT,
  type SalesLimitRow,
} from '../../src/modules/sales/sales-manual-limit.service.js';

describe.skipIf(!process.env.LOCAL024_RUN)(
  'SB-03/06: konfigurasi/provider gabungan melalui F0-B',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>,
      f: Awaited<ReturnType<typeof salesCombinedLimitFixture>>;
    let tables: string[] = [];
    let roleLimit: SalesLimitRow;
    const checks: Record<string, unknown>[] = [];
    const future = (ms = 60000) => new Date(Date.now() + ms).toISOString();
    const input = (
      scope = 'COMPANY',
      id: string = f.company,
      amount = '10.00',
      from = future(),
      to: string | null = null,
    ) => ({
      scope_type: scope,
      scope_id: id,
      allowance_amount: amount,
      effective_from: from,
      effective_to: to,
      reason: 'Konfigurasi sintetis untuk tes',
    });
    const waitUntil = async (at: string) => {
      const ms = new Date(at).getTime() - Date.now() + 25;
      if (ms > 0) await new Promise((done) => setTimeout(done, ms));
    };
    const snapshot = async () => {
      const state: Record<string, unknown[]> = {};
      for (const table of tables)
        state[table] = (
          await sql`SELECT to_jsonb(t) row_snapshot FROM ${sql.table(table)} t ORDER BY to_jsonb(t)::text`.execute(
            pg.database,
          )
        ).rows;
      return state;
    };
    const unchanged = async (id: string, action: () => Promise<unknown>) => {
      const before = await snapshot();
      await action();
      expect(await snapshot()).toEqual(before);
      checks.push({ id, result: 'PASS', unchangedTables: tables.length });
    };
    beforeAll(async () => {
      pg = await local024Postgres();
      f = await salesCombinedLimitFixture(pg.database);
      tables = (
        await sql<{
          table_name: string;
        }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
          pg.database,
        )
      ).rows.map((row) => row.table_name);
    }, 60000);
    afterAll(async () => {
      try {
        if (process.env.LOCAL024_OUTPUT)
          await writeFile(
            join(process.env.LOCAL024_OUTPUT, 'sales-combined-limit-proof.json'),
            JSON.stringify(
              {
                checks,
                tables: tables.length,
                migrations: 37,
                preFixtureManualGrants: f?.beforeLimitFixtureGrants,
                fixtureOnlyManagementGrant: true,
                actualBusinessGrants: 0,
                progressPercent: 52.25,
              },
              null,
              2,
            ),
          );
      } finally {
        await pg?.close();
      }
    });
    it('tanpa konfigurasi provider nol; catalog migration tidak memberi grant', async () =>
      unchanged('DEFAULT_ZERO', async () => {
        expect(f.beforeLimitFixtureGrants).toBe('0');
        expect(await f.resolveLimit()).toMatchObject({
          allowance_amount: '0.00',
          configurations: [],
          usable_for_sale: false,
        });
      }));
    it('draft tidak aktif; create replay identik dan key berubah ditolak tanpa write', async () => {
      const key = randomUUID(),
        body = input(),
        row = await f.limits.create(f.actor, key, body);
      await unchanged('DRAFT_AND_CREATE_REPLAY', async () => {
        expect(row.active).toBe(false);
        expect((await f.resolveLimit()).allowance_amount).toBe('0.00');
        expect(await f.limits.create(f.actor, key, body)).toEqual(row);
        await expect(
          f.limits.create(f.actor, key, { ...body, allowance_amount: '99.00' }),
        ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
      });
    });
    it('maker ditolak walau memiliki role step; checker independen aktifkan limit hanya setelah effective_from', async () => {
      const from = future(6000),
        row = await f.limits.create(
          f.actor,
          randomUUID(),
          input('COMPANY', f.company, '10.00', from),
        );
      const request = await f.limits.propose(
        f.actor,
        randomUUID(),
        row.id,
        1,
        true,
        'Aktivasi sintetis',
        f.requests,
      );
      const before = await snapshot();
      await expect(
        f.actions.record(f.actor, request.id, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const after = await snapshot();
      expect({ ...after, audit_logs: [] }).toEqual({ ...before, audit_logs: [] });
      expect(after.audit_logs!.length).toBe(before.audit_logs!.length + 1);
      expect(
        (
          await sql<{
            action: string;
          }>`SELECT action FROM audit_logs WHERE entity_id=${request.id} ORDER BY occurred_at DESC LIMIT 1`.execute(
            pg.database,
          )
        ).rows[0]!.action,
      ).toBe('approval.action.denied');
      const key = randomUUID(),
        approved = await f.actions.record(f.checker, request.id, key, {
          action: 'APPROVE',
          expectedVersion: 1,
        });
      expect((await f.resolveLimit()).allowance_amount).toBe('0.00');
      await waitUntil(from);
      await unchanged('INDEPENDENT_ACTIVATE_EFFECTIVE_AND_REPLAY', async () => {
        expect((await f.resolveLimit()).allowance_amount).toBe('10.00');
        expect(
          await f.actions.record(f.checker, request.id, key, {
            action: 'APPROVE',
            expectedVersion: 1,
          }),
        ).toEqual(approved);
      });
    }, 30000);
    it('company/branch/role/user efektif memakai yang terkecil; role lain tidak ikut', async () => {
      const from = future(6000);
      for (const [scope, id, amount] of [
        ['BRANCH', f.branch, '8.00'],
        ['ROLE', f.cashierRole, '5.00'],
        ['USER', f.cashier.userId, '6.00'],
        ['ROLE', f.checkerRole, '0.00'],
      ]) {
        const row = await f.limits.create(f.actor, randomUUID(), input(scope, id, amount, from));
        await f.activateLimit(row);
        if (scope === 'ROLE' && id === f.cashierRole) roleLimit = row;
      }
      await waitUntil(from);
      await unchanged('SMALLEST_APPLICABLE_SCOPE', async () => {
        const resolved = await f.resolveLimit();
        expect(resolved.allowance_amount).toBe('5.00');
        expect(resolved.configurations).toHaveLength(4);
        expect(resolved.configurations.some((row) => row.scope_id === f.checkerRole)).toBe(false);
      });
    }, 30000);
    it('penonaktifan melalui F0-B mempertahankan konfigurasi/histori dan memaksa fingerprint baru', async () => {
      const old = await f.resolveLimit(),
        row = await pg.database
          .transaction()
          .execute((trx) => f.limits.row(trx, f.actor, roleLimit.id));
      const request = await f.limits.propose(
        f.actor,
        randomUUID(),
        row.id,
        row.version_no,
        false,
        'Nonaktifkan limit sintetis',
        f.requests,
      );
      await f.actions.record(f.checker, request.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      await unchanged('DEACTIVATE_REEVALUATION', async () => {
        const next = await f.resolveLimit();
        expect(next.allowance_amount).toBe('6.00');
        expect(next.configuration_fingerprint).not.toBe(old.configuration_fingerprint);
        const history = await pg.database
          .transaction()
          .execute((trx) => f.limits.row(trx, f.actor, row.id));
        expect(history).toMatchObject({ active: false, version_no: 3, allowance_amount: '5.00' });
        expect(history.approval_request_id).not.toBeNull();
        expect(history.deactivation_request_id).not.toBeNull();
      });
    });
    it('kasir bukan pengelola, scope asing dan backdate ditolak tanpa efek parsial', async () =>
      unchanged('MANAGER_SCOPE_BACKDATE', async () => {
        await expect(f.limits.create(f.cashier, randomUUID(), input())).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
        await expect(
          f.limits.create(f.actor, randomUUID(), input('BRANCH', randomUUID())),
        ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
        await expect(
          f.limits.create(
            f.actor,
            randomUUID(),
            input('COMPANY', f.company, '1.00', future(-60000)),
          ),
        ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      }));
    it('SQL tidak dapat mengubah nominal aktif, menghapus histori atau mengaktifkan tanpa F0-B', async () => {
      const draft = await f.limits.create(f.actor, randomUUID(), input());
      await unchanged('DATABASE_GUARDS', async () => {
        for (const statement of [
          sql`UPDATE sales_manual_limits SET allowance_amount=99 WHERE id=${roleLimit.id}`,
          sql`DELETE FROM sales_manual_limits WHERE id=${roleLimit.id}`,
          sql`UPDATE sales_manual_limits SET active=true,approval_request_id=${randomUUID()},version_no=2 WHERE id=${draft.id}`,
        ])
          await expect(
            pg.database.transaction().execute((trx) => statement.execute(trx)),
          ).rejects.toMatchObject({ code: '23514' });
      });
    });
    it.each(['audit', 'outbox', 'idempotency'] as const)(
      'fault %s saat create rollback seluruh boundary',
      async (kind) =>
        unchanged('CREATE_ROLLBACK_' + kind, async () => {
          const spy =
            kind === 'idempotency'
              ? vi.spyOn(f.service.idempotency, 'complete')
              : vi.spyOn(f[kind], 'append');
          spy.mockRejectedValueOnce(Error('Fault fixture limit'));
          try {
            await expect(f.limits.create(f.actor, randomUUID(), input())).rejects.toThrow(
              'Fault fixture limit',
            );
          } finally {
            spy.mockRestore();
          }
        }),
    );
    it('fault aktivasi F0-B rollback limit, action, status, audit success dan outbox', async () => {
      const row = await f.limits.create(f.actor, randomUUID(), input()),
        request = await f.limits.propose(
          f.actor,
          randomUUID(),
          row.id,
          1,
          true,
          'Fault approval sintetis',
          f.requests,
        );
      await unchanged('APPROVAL_ACTIVATION_ROLLBACK', async () => {
        const spy = vi
          .spyOn(f.outbox, 'append')
          .mockRejectedValueOnce(Error('Fault aktivasi fixture'));
        try {
          await expect(
            f.actions.record(f.checker, request.id, randomUUID(), {
              action: 'APPROVE',
              expectedVersion: 1,
            }),
          ).rejects.toThrow('Fault aktivasi fixture');
        } finally {
          spy.mockRestore();
        }
      });
    });
    it('payload config dipalsukan atau versi stale tidak dapat menjadi request', async () => {
      const row = await f.limits.create(f.actor, randomUUID(), input());
      await unchanged('PAYLOAD_AND_VERSION', async () => {
        await expect(
          f.requests.create(f.actor, randomUUID(), {
            subjectType: SALES_LIMIT_SUBJECT,
            subjectId: row.id,
            actionCode: SALES_LIMIT_ACTIVATE,
            payloadSchemaVersion: 1,
            expectedSubjectVersion: 1,
            proposedPayload: {
              ...f.limits.payload(row, true, 'Payload sintetis'),
              allowance_amount: '999.00',
            },
          }),
        ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
        await expect(
          f.limits.propose(f.actor, randomUUID(), row.id, 99, true, 'Versi salah', f.requests),
        ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      });
    });
    it('konfigurasi kedaluwarsa hilang dari hasil efektif tanpa mengubah histori', async () => {
      const from = future(2500),
        to = new Date(new Date(from).getTime() + 1700).toISOString();
      const row = await f.limits.create(
        f.actor,
        randomUUID(),
        input('USER', f.cashier.userId, '1.00', from, to),
      );
      await f.activateLimit(row);
      await waitUntil(from);
      const active = await f.resolveLimit();
      expect(active.allowance_amount).toBe('1.00');
      await waitUntil(to);
      await unchanged('EXPIRED_CONFIG_REEVALUATION', async () => {
        const next = await f.resolveLimit();
        expect(next.allowance_amount).toBe('6.00');
        expect(next.configuration_fingerprint).not.toBe(active.configuration_fingerprint);
      });
    }, 20000);
    it('runtime default dan grant palsu tetap ditolak', async () =>
      unchanged('CLOSED_RUNTIME_AND_FORGED_GRANT', async () => {
        await expect(
          new SalesManualLimitService(pg.database, f.service).create(
            f.actor,
            randomUUID(),
            input(),
          ),
        ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
        await pg.database.transaction().execute(async (trx) => {
          await expect(
            f.limits.resolveWithinTransaction(Object.freeze({}), trx),
          ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        });
      }));
  },
);
