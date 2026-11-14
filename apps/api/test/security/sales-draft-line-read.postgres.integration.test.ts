import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOnlyFixture } from '../helpers/sales-only.fixture.js';
import {
  SalesDraftLineReadService,
  salesDraftLineReadInput,
  type SalesDraftLineReadToken,
} from '../../src/modules/sales/sales-draft-line-read.service.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL023/025: fakta baris DRAFT internal', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>;
  let f: Awaited<ReturnType<typeof salesOnlyFixture>>;
  let service: SalesDraftLineReadService;
  let input: { order_id: string; line_id: string; expected_order_version: number };
  let foreignLine: string;
  let legacyLine: string;
  let changedInput: typeof input;
  let originalFingerprint: string;
  let tables: string[] = [];
  const checks: string[] = [];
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
  const bind = (trx: Transaction<DatabaseSchema>, raw: unknown = input) =>
    service.bindWithinTransaction(f.cashier, raw, f.context, trx);
  const readonlyCheck = async (id: string, action: () => Promise<unknown>) => {
    const before = await snapshot();
    await action();
    expect(await snapshot()).toEqual(before);
    checks.push(id);
  };
  const rollback = async (action: (trx: Transaction<DatabaseSchema>) => Promise<unknown>) => {
    const marker = new Error('ROLLBACK_SYNTHETIC_FAULT');
    await expect(
      pg.database.transaction().execute(async (trx) => {
        await action(trx);
        throw marker;
      }),
    ).rejects.toBe(marker);
  };
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesOnlyFixture(pg.database);
    service = new SalesDraftLineReadService(f.writer.access, f.runtime);
    const order = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
    const other = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
    input = { order_id: order.id, line_id: order.items[0]!.id, expected_order_version: 1 };
    foreignLine = other.items[0]!.id;
    legacyLine = (
      await sql<{
        id: string;
      }>`SELECT id FROM sales_order_items WHERE sales_order_id=${f.second}`.execute(pg.database)
    ).rows[0]!.id;
    const changed = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
    changedInput = {
      order_id: changed.id,
      line_id: changed.items[0]!.id,
      expected_order_version: 1,
    };
    originalFingerprint = await pg.database
      .transaction()
      .execute(
        async (trx) =>
          (await service.bindWithinTransaction(f.cashier, changedInput, f.context, trx)).snapshot
            .read_fingerprint,
      );
    await f.writer.update(
      f.cashier,
      randomUUID(),
      changed.id,
      1,
      {
        items: [
          {
            id: changedInput.line_id,
            sku_id: f.draftSku.id,
            unit_id: f.draftUnit.id,
            qty: '2.0000',
          },
        ],
      },
      f.context,
    );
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
          join(process.env.LOCAL024_OUTPUT, 'sales-line-read-proof.json'),
          JSON.stringify(
            {
              scope: 'LOCAL023_025_READ_ONLY_PREREQUISITE',
              tables: tables.length,
              checks,
              manualAuthorityAvailable: false,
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
  it('fakta canonical, hash stabil, beku dan tanpa data harga minimum/biaya', async () =>
    readonlyCheck('CANONICAL_READ_ONLY', () =>
      pg.database.transaction().execute(async (trx) => {
        const a = await bind(trx),
          b = await bind(trx);
        expect(a.snapshot).toEqual(b.snapshot);
        expect(a.snapshot.facts).toMatchObject({
          order_id: input.order_id,
          line_id: input.line_id,
          observed_order_version: 1,
          qty: '1.0000',
          selling_price: '10.01',
          usable_for_sale: false,
          final_authorized_price: null,
          can_apply_override: false,
          manual_authority_available: false,
          discounts_verified: false,
          line_version_mapping: 'UNRESOLVED',
        });
        expect(Object.isFrozen(a.token)).toBe(true);
        expect(Object.isFrozen(a.snapshot.facts)).toBe(true);
        expect(a.snapshot.read_fingerprint).toMatch(/^[a-f0-9]{64}$/);
        for (const field of [
          'minimum_price',
          'cost_snapshot',
          'expected_line_version',
          'expected_order_version',
        ])
          expect(JSON.stringify(a.snapshot)).not.toContain(field);
      }),
    ));
  it.each(['FOREIGN_PARENT', 'MISSING_LINE', 'MISSING_ORDER'])('%s ditolak', async (kind) =>
    readonlyCheck(kind, () =>
      pg.database.transaction().execute(async (trx) => {
        const raw = {
          ...input,
          ...(kind === 'MISSING_ORDER'
            ? { order_id: randomUUID() }
            : { line_id: kind === 'FOREIGN_PARENT' ? foreignLine : randomUUID() }),
        };
        await expect(bind(trx, raw)).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      }),
    ),
  );
  it('versi order stale ditolak, versi aktual terbaca tanpa mengarang versi line', async () =>
    readonlyCheck('ORDER_VERSION', () =>
      rollback(async (trx) => {
        await sql`UPDATE sales_orders SET version_no=version_no+1 WHERE id=${input.order_id}`.execute(
          trx,
        );
        await expect(bind(trx)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
        const result = await bind(trx, { ...input, expected_order_version: 2 });
        expect(result.snapshot.facts.observed_order_version).toBe(2);
        expect(result.snapshot.facts.line_version_mapping).toBe('UNRESOLVED');
      }),
    ));
  it('token asli hanya dapat dibaca pada transaksi dan sesi yang sama', async () =>
    readonlyCheck('OPAQUE_TOKEN', async () => {
      let retained: SalesDraftLineReadToken = {};
      await pg.database.transaction().execute(async (trx) => {
        const a = await bind(trx);
        retained = a.token;
        expect(await service.readWithinTransaction(f.cashier, a.token, trx)).toEqual(a.snapshot);
        await expect(
          service.readWithinTransaction(
            f.cashier,
            JSON.parse(JSON.stringify(a.token)) as object,
            trx,
          ),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(
          service.readWithinTransaction({ ...f.cashier, userId: f.actor.userId }, a.token, trx),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(
          service.readWithinTransaction(
            { ...f.cashier, securityEpoch: f.cashier.securityEpoch + 1 },
            a.token,
            trx,
          ),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      });
      await pg.database.transaction().execute(async (trx) => {
        await expect(service.readWithinTransaction(f.cashier, retained, trx)).rejects.toMatchObject(
          { code: 'FORBIDDEN' },
        );
      });
    }));
  it('perubahan fakta material meski versi header tetap membatalkan token', async () =>
    readonlyCheck('MATERIAL_RECHECK', () =>
      rollback(async (trx) => {
        const a = await bind(trx);
        await sql`UPDATE sales_order_items SET selling_price=selling_price+1 WHERE id=${input.line_id}`.execute(
          trx,
        );
        await expect(service.readWithinTransaction(f.cashier, a.token, trx)).rejects.toMatchObject({
          code: 'VERSION_CONFLICT',
        });
      }),
    ));
  it.each(['sales.order.read', 'sales.order.update'])(
    'izin %s wajib dan diperiksa ulang setelah mint',
    async (permission) =>
      readonlyCheck('PERMISSION_' + permission, () =>
        rollback(async (trx) => {
          const a = await bind(trx);
          await sql`UPDATE role_permissions SET effect='DENY' WHERE role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code=${permission})`.execute(
            trx,
          );
          await expect(bind(trx)).rejects.toMatchObject({ code: 'FORBIDDEN' });
          await expect(
            service.readWithinTransaction(f.cashier, a.token, trx),
          ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        }),
      ),
  );
  it('sesi dicabut setelah mint ditolak', async () =>
    readonlyCheck('SESSION_RECHECK', () =>
      rollback(async (trx) => {
        const a = await bind(trx);
        await sql`UPDATE user_sessions SET status='REVOKED',revoked_at=now(),revocation_reason='Uji sintetis binding' WHERE id=${f.cashier.sessionId}`.execute(
          trx,
        );
        await expect(service.readWithinTransaction(f.cashier, a.token, trx)).rejects.toMatchObject({
          code: 'AUTHENTICATION_REQUIRED',
        });
      }),
    ));
  it('scope DENY berlaku setelah mint', async () =>
    readonlyCheck('SCOPE_RECHECK', () =>
      rollback(async (trx) => {
        const a = await bind(trx);
        await sql`UPDATE user_scopes SET effect='DENY' WHERE user_id=${f.cashier.userId}`.execute(
          trx,
        );
        await expect(service.readWithinTransaction(f.cashier, a.token, trx)).rejects.toMatchObject({
          code: 'SCOPE_FORBIDDEN',
        });
      }),
    ));
  it('company/context palsu ditolak', async () =>
    readonlyCheck('TENANT_CONTEXT', () =>
      pg.database.transaction().execute(async (trx) => {
        await expect(
          service.bindWithinTransaction(
            { ...f.cashier, companyId: randomUUID() },
            input,
            f.context,
            trx,
          ),
        ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
        await expect(
          service.bindWithinTransaction(
            f.cashier,
            input,
            { ...f.context, warehouse_id: randomUUID() },
            trx,
          ),
        ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
      }),
    ));
  it('DRAFT tanpa marker LOCAL024 ditolak', async () =>
    readonlyCheck('DRAFT_PROFILE', () =>
      pg.database.transaction().execute(async (trx) => {
        await expect(
          bind(trx, { order_id: f.second, line_id: legacyLine, expected_order_version: 1 }),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      }),
    ));
  it('perubahan melalui writer canonical membatalkan versi lama dan mengubah fingerprint', async () =>
    readonlyCheck('WRITER_CAS', () =>
      pg.database.transaction().execute(async (trx) => {
        await expect(bind(trx, changedInput)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
        const current = await bind(trx, { ...changedInput, expected_order_version: 2 });
        expect(current.snapshot.facts).toMatchObject({ observed_order_version: 2, qty: '2.0000' });
        expect(current.snapshot.read_fingerprint).not.toBe(originalFingerprint);
      }),
    ));
  it('runtime default tertutup', async () =>
    readonlyCheck('DEFAULT_UNAVAILABLE', () =>
      pg.database.transaction().execute(async (trx) => {
        await expect(
          new SalesDraftLineReadService(f.writer.access).bindWithinTransaction(
            f.cashier,
            input,
            f.context,
            trx,
          ),
        ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      }),
    ));
  it('input hanya menerima identitas dan CAS order', () => {
    for (const extra of [
      { price_override: '1.00' },
      { actor: f.actor },
      { as_of: new Date().toISOString() },
      { expected_line_version: 1 },
      { grand_total: '0.00' },
    ])
      expect(salesDraftLineReadInput.safeParse({ ...input, ...extra }).success).toBe(false);
    checks.push('STRICT_INPUT');
  });
});
