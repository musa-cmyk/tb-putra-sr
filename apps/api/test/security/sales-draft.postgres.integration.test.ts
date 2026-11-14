import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesDraftFixture } from '../helpers/sales-draft.fixture.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';
import { SalesDraftWriteService } from '../../src/modules/sales/sales-draft-write.service.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL024: writer native DRAFT DEMO', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesDraftFixture>>;
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesDraftFixture(pg.database);
  }, 60000);
  afterAll(async () => {
    await pg?.close();
  });
  const create = (input = f.draftInput(), key = randomUUID()) =>
    f.writer.create(f.actor, key, input, f.context);
  const financial = async () => {
    const tables = [
      'inventory_ledger',
      'inventory_postings',
      'stock_balances',
      'stock_reservations',
    ];
    return Promise.all(
      tables.map(
        async (table) =>
          (await sql`SELECT * FROM ${sql.table(table)} ORDER BY company_id`.execute(pg.database))
            .rows,
      ),
    );
  };
  it('AC-001: create total lengkap, tax dan delta server', async () => {
    const before = await financial(),
      row = await create();
    expect(row).toMatchObject({
      status: 'DRAFT',
      payment_status: 'NOT_STARTED',
      subtotal: '10.01',
      tax_total: '1.00',
      grand_total: '11.00',
      rounding_adjustment: '-0.01',
      discount_total: '0.00',
      fee_total: '0.00',
      document_no: 'DEMO-SAL-000001',
      approval_requirements: [],
    });
    expect(row.items[0]).toMatchObject({ qty: '1.0000', line_total: '11.01' });
    expect(await financial()).toEqual(before);
    const events = (
      await sql<{
        payload_json: unknown;
      }>`SELECT payload_json FROM outbox_events WHERE aggregate_id=${row.id} AND event_type='sales.order.created'`.execute(
        pg.database,
      )
    ).rows;
    expect(events).toHaveLength(1);
    expect(JSON.stringify(row)).not.toContain('minimum_price');
  });
  it('AC-002/014: save/hold/resume resource dan snapshot tetap', async () => {
    const row = await create();
    const resumed = await f.reader.detail(f.actor, row.id);
    expect(resumed).toMatchObject({
      id: row.id,
      document_no: row.document_no,
      version_no: 1,
      rounding_adjustment: '-0.01',
    });
    const changed = await f.writer
      .update(
        f.actor,
        randomUUID(),
        row.id,
        1,
        { items: [{ ...row.items[0], line_total: undefined, qty: '2.0000' }] },
        f.context,
      )
      .catch(() => null);
    // Server-only property pada DTO harus ditolak, bukan diam-diam diabaikan.
    expect(changed).toBeNull();
    const updated = await f.writer.update(
      f.actor,
      randomUUID(),
      row.id,
      1,
      {
        items: [
          { id: row.items[0]!.id, sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '2.0000' },
        ],
      },
      f.context,
    );
    expect(updated).toMatchObject({ id: row.id, document_no: row.document_no, version_no: 2 });
    expect(updated.items[0]!.id).toBe(row.items[0]!.id);
    // One successful update emits exactly one sales.order.updated (same contract as
    // sales-settlement-intent); the rejected server-only attempt above emits nothing.
    expect(
      (
        await sql`SELECT event_type FROM outbox_events WHERE aggregate_id=${row.id} AND event_type<>'sales.order.created'`.execute(
          pg.database,
        )
      ).rows,
    ).toEqual([{ event_type: 'sales.order.updated' }]);
  });
  it('AC-004: identitas line asing dan duplikat ditolak', async () => {
    const row = await create();
    for (const ids of [[randomUUID()], [row.items[0]!.id, row.items[0]!.id]])
      await expect(
        f.writer.update(
          f.actor,
          randomUUID(),
          row.id,
          1,
          {
            items: ids.map((id) => ({
              id,
              sku_id: f.draftSku.id,
              unit_id: f.draftUnit.id,
              qty: '1',
            })),
          },
          f.context,
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect((await f.reader.detail(f.actor, row.id)).version_no).toBe(1);
  });
  it('AC-005: gross pecahan dan qty_base exact', async () => {
    const row = await create(
      f.draftInput({ items: [{ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '0.3333' }] }),
    );
    expect(row).toMatchObject({
      subtotal: '3.34',
      tax_total: '0.33',
      grand_total: '4.00',
      rounding_adjustment: '0.33',
    });
    expect((await f.reader.detail(f.actor, row.id)).items[0]).toMatchObject({
      qty_base: '0.3333',
      conversion_to_base: '1.00000000',
    });
  });
  it('AC-006: cross-company/reference ditolak tanpa write', async () => {
    const before = await f.counts();
    await expect(
      create(
        f.draftInput({ items: [{ sku_id: randomUUID(), unit_id: f.draftUnit.id, qty: '1' }] }),
      ),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    expect(await f.counts()).toEqual(before);
  });
  it('AC-007: izin read tidak memberi create/update', async () => {
    await expect(
      f.writer.create(f.noPermission, randomUUID(), f.draftInput(), f.context),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('AC-007: session/epoch revoked sebelum replay ditolak', async () => {
    const key = randomUUID();
    await create(f.draftInput(), key);
    await expect(
      f.writer.create({ ...f.actor, securityEpoch: 2 }, key, f.draftInput(), f.context),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    await sql`UPDATE user_sessions SET status='REVOKED',revoked_at=now(),revocation_reason='LOCAL024_SYNTHETIC_TEST' WHERE id=${f.actor.sessionId}`.execute(
      pg.database,
    );
    try {
      await expect(create(f.draftInput(), key)).rejects.toMatchObject({
        code: 'AUTHENTICATION_REQUIRED',
      });
    } finally {
      await sql`UPDATE user_sessions SET status='ACTIVE',revoked_at=NULL,revocation_reason=NULL WHERE id=${f.actor.sessionId}`.execute(
        pg.database,
      );
    }
  });
  it('AC-008: warehouse DENY menang dan tidak dibocorkan', async () => {
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},'WAREHOUSE',${f.warehouse},'DENY',${f.actor.userId})`.execute(
      pg.database,
    );
    try {
      await expect(create()).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    } finally {
      await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${f.actor.userId} AND scope_type='WAREHOUSE' AND scope_id=${f.warehouse} AND effect='DENY'`.execute(
        pg.database,
      );
    }
  });
  it('AC-009: konteks mismatch tidak mengikuti dropdown caller', async () => {
    await expect(
      f.writer.create(f.actor, randomUUID(), f.draftInput(), {
        ...f.context,
        warehouse_id: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
  });
  it.each(['grand_total', 'rounding_adjustment', 'status', 'payment_status'])(
    'AC-010: field %s server-only ditolak',
    async (field) => {
      const before = await f.counts();
      await expect(create({ ...f.draftInput(), [field]: '0.00' })).rejects.toThrow();
      expect(await f.counts()).toEqual(before);
    },
  );
  it('AC-011: retry identik serentak satu resource/event/nomor', async () => {
    const key = randomUUID(),
      input = f.draftInput();
    const before = await f.counts();
    const [a, b] = await Promise.all([create(input, key), create(input, key)]);
    expect(a).toEqual(b);
    const after = await f.counts();
    expect(
      Number(after.find((x) => x.table === 'sales_orders')!.count) -
        Number(before.find((x) => x.table === 'sales_orders')!.count),
    ).toBe(1);
    expect(
      (
        await sql`SELECT id FROM outbox_events WHERE aggregate_id=${a.id} AND event_type='sales.order.created'`.execute(
          pg.database,
        )
      ).rows,
    ).toHaveLength(1);
    await expect(create({ ...input, fulfillment_type: 'DELIVERY' }, key)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
    });
  });
  it('AC-011: receipt expired tidak membuat order/nomor kedua', async () => {
    const key = randomUUID();
    const row = await create(f.draftInput(), key);
    await sql`UPDATE idempotency_keys SET expires_at=now()-interval '1 day' WHERE resource_id=${row.id} AND scope LIKE 'sales.order.create:%'`.execute(
      pg.database,
    );
    const before = await f.counts();
    await expect(create(f.draftInput(), key)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(await f.counts()).toEqual(before);
  });
  it('AC-012: dua edit versi sama tepat satu menang', async () => {
    const row = await create();
    const results = await Promise.allSettled(
      ['PICKUP', 'DELIVERY'].map((fulfillment_type) =>
        f.writer.update(f.actor, randomUUID(), row.id, 1, { fulfillment_type }, f.context),
      ),
    );
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((x) => x.status === 'rejected')).toMatchObject({
      reason: { code: 'VERSION_CONFLICT' },
    });
  });
  it.each(['audit', 'outbox', 'idempotency'] as const)(
    'AC-013: fault %s rollback header/lines/event/nomor/receipt',
    async (target) => {
      const before = await f.counts(),
        seq = (
          await sql`SELECT last_value FROM document_sequences WHERE company_id=${f.company}`.execute(
            pg.database,
          )
        ).rows;
      const spy =
        target === 'idempotency'
          ? vi.spyOn(f.idempotency, 'complete')
          : vi.spyOn(f[target], 'append');
      spy.mockRejectedValueOnce(Error('Fault sintetis setelah validasi'));
      try {
        await expect(create()).rejects.toThrow('Fault sintetis');
      } finally {
        spy.mockRestore();
      }
      expect(await f.counts()).toEqual(before);
      expect(
        (
          await sql`SELECT last_value FROM document_sequences WHERE company_id=${f.company}`.execute(
            pg.database,
          )
        ).rows,
      ).toEqual(seq);
    },
  );
  it('AC-014: audit memuat sumber/versi/profile; read menyembunyikan minimum', async () => {
    const row = await create();
    const audit = (
      await sql<{
        after_json: unknown;
      }>`SELECT after_json FROM audit_logs WHERE entity_id=${row.id} AND action='sales.order.created'`.execute(
        pg.database,
      )
    ).rows;
    expect(JSON.stringify(audit)).toContain('DRAFT_REFERENCE');
    expect(JSON.stringify(audit)).toContain(f.price.id);
    expect(JSON.stringify(audit)).toContain('tax_rate_percent');
    expect(JSON.stringify(await f.reader.detail(f.actor, row.id))).not.toContain('minimum_price');
  });
  it('AC-015: unknown price tidak diisi nol', async () => {
    const before = await f.counts();
    await expect(
      create(f.draftInput({ items: [{ sku_id: f.sku.id, unit_id: f.unit.id, qty: '1' }] })),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(await f.counts()).toEqual(before);
  });
  it('AC-015: ambiguity lokasi ditolak', async () => {
    const id = randomUUID();
    await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by) VALUES(${id},${f.company},${f.branch},${f.warehouse},'WAREHOUSE','AMBIG','Ambigu sintetis',true,${f.actor.userId})`.execute(
      pg.database,
    );
    try {
      await expect(create()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    } finally {
      await sql`UPDATE stock_locations SET active=false WHERE id=${id}`.execute(pg.database);
    }
  });
  it('AC-016: provider default menolak write', async () => {
    const closed = new SalesDraftWriteService(
      f.writer.db,
      f.writer.access,
      f.writer.audit,
      f.writer.idempotency,
      f.writer.outbox,
      f.writer.pricing,
      f.writer.numbers,
      new SalesDraftRuntime(),
    );
    await expect(
      closed.create(f.actor, randomUUID(), f.draftInput(), f.context),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  });
  it('AC-016: legacy DRAFT dan transisi final ditolak', async () => {
    await expect(
      f.writer.update(
        f.actor,
        randomUUID(),
        f.first,
        1,
        { fulfillment_type: 'DELIVERY' },
        f.context,
      ),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const row = await create();
    await expect(
      sql`UPDATE sales_orders SET status='CONFIRMED' WHERE id=${row.id}`.execute(pg.database),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('AC-017: diskon/fee/override tidak dibuka sebagai default', async () => {
    for (const input of [
      f.draftInput({ adjustments: [{ amount: '1.00' }] }),
      f.draftInput({
        items: [
          { sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '1', price_override: '10.01' },
        ],
      }),
    ])
      await expect(create(input)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('Nomor berbeda pada create serentak dan tetap punya enam digit', async () => {
    const rows = await Promise.all([create(), create()]);
    expect(new Set(rows.map((x) => x.document_no)).size).toBe(2);
    expect(rows.every((x) => /^DEMO-SAL-\d{6,}$/.test(x.document_no))).toBe(true);
  });
});
