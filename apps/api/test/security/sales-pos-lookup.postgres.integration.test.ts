import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOnlyFixture, salesOnlyAlternate } from '../helpers/sales-only.fixture.js';
import { authorizeSalesDraftGrant } from '../../src/modules/sales/sales-draft-authority.js';
import { BarcodeService } from '../../src/modules/reference-master/barcode.service.js';
import { SalesPosLookupService } from '../../src/modules/sales/sales-pos-lookup.service.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';

describe.skipIf(!process.env.LOCAL024_RUN)('L024-LKP: lookup dan writer Sales-only native', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesOnlyFixture>>;
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesOnlyFixture(pg.database);
    const barcode = new BarcodeService(pg.database, f.audit, f.idempotency, f.outbox);
    await barcode.assignSku(f.actor, randomUUID(), f.draftSku.id, '00123', f.draftSku.version_no);
  }, 60000);
  afterAll(async () => {
    await pg?.close();
  });
  const lookup = (query: unknown = {}) => f.lookup.lookup(f.cashier, query, f.context);
  it('kasir scope branch tanpa Master/Inventory/Audit dapat lookup tanpa write', async () => {
    expect(await f.writer.access.permissions(f.cashier)).toEqual([
      'sales.order.create',
      'sales.order.read',
      'sales.order.update',
    ]);
    const before = await f.counts(),
      a = await lookup({ barcode: ' 00123 ' }),
      b = await lookup({ barcode: '00123' });
    expect(a.items).toHaveLength(1);
    expect(a.items[0]).toMatchObject({
      sku_id: f.draftSku.id,
      reference_price: '10.01',
      available_qty: '0.0000',
      barcode: '00123',
    });
    expect(a.context.projection_key).toBe(b.context.projection_key);
    expect(a.source_fingerprint).toBe(b.source_fingerprint);
    expect(await f.counts()).toEqual(before);
    for (const hidden of [
      'minimum_price',
      'average_cost',
      'approval',
      'price_list_id',
      'balance_version',
      'known_stock',
    ])
      expect(JSON.stringify(a)).not.toContain(hidden);
  });
  it('kasir Sales-only create/edit/resume dengan UUID/nomor dan waktu original', async () => {
    const row = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
    const original = await f.reader.detail(f.cashier, row.id);
    const projection = await lookup({ order_id: row.id });
    expect(projection.data_as_of).toBe(original.order_at);
    const updated = await f.writer.update(
      f.cashier,
      randomUUID(),
      row.id,
      1,
      {
        items: [
          { id: row.items[0]!.id, sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '2.5000' },
        ],
      },
      f.context,
    );
    expect(updated).toMatchObject({ id: row.id, document_no: row.document_no, version_no: 2 });
    expect((await f.reader.detail(f.cashier, row.id)).order_at).toBe(original.order_at);
    expect(
      (
        await sql`SELECT id FROM stock_reservations WHERE company_id=${f.company}`.execute(
          pg.database,
        )
      ).rows,
    ).toHaveLength(0);
  });
  it('jalur Master tetap tidak memberi configured price pada kasir', async () => {
    await expect(
      f.writer.pricing.resolveConfiguredLists(f.cashier, {
        sku_id: f.draftSku.id,
        unit_id: f.draftUnit.id,
        branch_id: f.branch,
        customer_id: null,
        customer_type_id: null,
        as_of: new Date().toISOString(),
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('unknown price bukan nol dan Save tidak membuat data parsial', async () => {
    const data = await lookup({ search: f.sku.sku });
    expect(data.items[0]).toMatchObject({ reference_price: null, price_available: false });
    const before = await f.counts();
    await expect(
      f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({ items: [{ sku_id: f.sku.id, unit_id: f.unit.id, qty: '1' }] }),
        f.context,
      ),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(await f.counts()).toEqual(before);
  });
  it('barcode salah/historical tidak diarahkan ke SKU baru', async () => {
    const barcode = new BarcodeService(pg.database, f.audit, f.idempotency, f.outbox);
    await sql`UPDATE product_skus SET active=false,version_no=version_no+1 WHERE company_id=${f.company} AND id=${f.draftSku.id}`.execute(
      pg.database,
    );
    try {
      expect((await barcode.lookup(f.company, '00123')).association_state).toBe('HISTORICAL');
      expect((await lookup({ barcode: '00123' })).items).toHaveLength(0);
    } finally {
      await sql`UPDATE product_skus SET active=true,version_no=version_no+1 WHERE company_id=${f.company} AND id=${f.draftSku.id}`.execute(
        pg.database,
      );
    }
    expect((await lookup({ barcode: '123' })).items).toHaveLength(0);
    expect((await lookup({ barcode: '00123' })).items).toHaveLength(1);
  });
  it('read-only tidak lookup; update-only memerlukan resource untuk resume', async () => {
    await expect(f.lookup.lookup(f.noPermission, {}, f.context)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const row = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
    await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.create')`.execute(
      pg.database,
    );
    try {
      await expect(lookup()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect((await lookup({ order_id: row.id })).items.length).toBeGreaterThan(0);
    } finally {
      await sql`UPDATE role_permissions SET effect='ALLOW' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.create')`.execute(
        pg.database,
      );
    }
  });
  it('tenant/context spoof dan DENY warehouse ditolak', async () => {
    await expect(
      f.lookup.lookup(f.cashier, {}, { ...f.context, warehouse_id: randomUUID() }),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.cashier.userId},'WAREHOUSE',${f.warehouse},'DENY',${f.actor.userId})`.execute(
      pg.database,
    );
    try {
      await expect(lookup()).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    } finally {
      await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${f.cashier.userId} AND scope_type='WAREHOUSE' AND scope_id=${f.warehouse}`.execute(
        pg.database,
      );
    }
  });
  it('session/epoch dicabut menutup lookup', async () => {
    await expect(
      f.lookup.lookup({ ...f.cashier, securityEpoch: 2 }, {}, f.context),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    await sql`UPDATE user_sessions SET status='REVOKED',revoked_at=now(),revocation_reason='SYNTHETIC' WHERE id=${f.cashier.sessionId}`.execute(
      pg.database,
    );
    try {
      await expect(lookup()).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    } finally {
      await sql`UPDATE user_sessions SET status='ACTIVE',revoked_at=NULL,revocation_reason=NULL WHERE id=${f.cashier.sessionId}`.execute(
        pg.database,
      );
    }
  });
  it('lokasi ambigu dan tanggal caller ditolak', async () => {
    await expect(lookup({ as_of: new Date().toISOString() })).rejects.toThrow();
    const location = randomUUID();
    await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by) VALUES(${location},${f.company},${f.branch},${f.warehouse},'WAREHOUSE','AMB-LKP','Contoh',true,${f.actor.userId})`.execute(
      pg.database,
    );
    try {
      await expect(lookup()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    } finally {
      await sql`UPDATE stock_locations SET active=false WHERE id=${location}`.execute(pg.database);
    }
  });
  it('resume menolak satu line tersembunyi; tidak menampilkan order parsial', async () => {
    const row = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context),
      warehouse = randomUUID(),
      location = randomUUID();
    await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES(${warehouse},${f.company},${f.branch},'LKP-HIDDEN','Gudang tersembunyi sintetis','{}',${f.actor.userId})`.execute(
      pg.database,
    );
    await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by) VALUES(${location},${f.company},${f.branch},${warehouse},'WAREHOUSE','LKP-HIDDEN','Lokasi tersembunyi',true,${f.actor.userId})`.execute(
      pg.database,
    );
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.cashier.userId},'WAREHOUSE',${warehouse},'DENY',${f.actor.userId})`.execute(
      pg.database,
    );
    await sql`UPDATE sales_order_items SET stock_location_id=${location} WHERE company_id=${f.company} AND sales_order_id=${row.id}`.execute(
      pg.database,
    );
    const before = await f.counts();
    await expect(lookup({ order_id: row.id })).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    await expect(f.reader.detail(f.cashier, row.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    expect(await f.counts()).toEqual(before);
  });
  it('grant otoritas tidak dapat dipakai ulang pada transaksi lain', async () => {
    const grant = await pg.database
      .transaction()
      .execute((trx) =>
        authorizeSalesDraftGrant(trx, f.cashier, f.writer.access, f.runtime, f.context),
      );
    await expect(
      pg.database
        .transaction()
        .execute((trx) =>
          f.writer.pricing.resolveSalesDraftWithinTransaction(
            grant,
            f.draftSku.id,
            f.draftUnit.id,
            trx,
          ),
        ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('barcode SKU dengan beberapa satuan tetap memberi pilihan eksplisit', async () => {
    const unit = await salesOnlyAlternate(f);
    const data = await lookup({ barcode: '00123' });
    expect(data.items).toHaveLength(2);
    expect(data.items.map((row) => row.unit_id).sort()).toEqual([f.draftUnit.id, unit.id].sort());
    expect(data.items.find((row) => row.unit_id === unit.id)).toMatchObject({
      conversion_to_base: '2.00000000',
      reference_price: null,
      price_available: false,
    });
    expect(await f.writer.access.permissions(f.cashier)).toEqual([
      'sales.order.create',
      'sales.order.read',
      'sales.order.update',
    ]);
  });
  it('harga ambigu tidak memilih prioritas sendiri dan simpan tetap atomik', async () => {
    const from = new Date(Date.now() + 4000).toISOString();
    const list = await f.service.save(f.actor, randomUUID(), f.listInput({ effective_from: from }));
    const price = await f.service.save(
      f.actor,
      randomUUID(),
      f.itemInput({
        sku_id: f.draftSku.id,
        unit_id: f.draftUnit.id,
        selling_price: '11.00',
        minimum_price: '9.00',
        effective_from: from,
        effective_to: null,
      }),
      undefined,
      undefined,
      list.id,
    );
    const request = await f.propose(price);
    await f.actions.record(f.checker, request.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    const wait = new Date(from).getTime() - Date.now() + 20;
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    const projection = await lookup({ barcode: '00123' });
    expect(projection.items.find((row) => row.unit_id === f.draftUnit.id)).toMatchObject({
      reference_price: null,
      price_available: false,
    });
    const before = await f.counts();
    await expect(
      f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(await f.counts()).toEqual(before);
  });
  it('ledger tanpa balance menutup lookup; unknown stock tidak menjadi nol', async () => {
    const posting = randomUUID(),
      reference = randomUUID(),
      correlation = randomUUID();
    // Fault projection hanya pada target sintetis owned; ledger append-only tetap utuh.
    await sql`INSERT INTO inventory_postings(id,company_id,occurred_at,reference_type,reference_id,posting_type,idempotency_key,correlation_id,posted_by,source_system,external_id) VALUES(${posting},${f.company},now(),'LKP_TEST',${reference},'OPENING_BALANCE',${randomUUID()},${correlation},${f.actor.userId},'LOCAL024_FAULT',${randomUUID()})`.execute(
      pg.database,
    );
    await sql`INSERT INTO inventory_ledger(id,company_id,inventory_posting_id,sequence_no,occurred_at,created_by,correlation_id,sku_id,stock_location_id,movement_type,qty_delta_base,reference_type,reference_id) VALUES(${randomUUID()},${f.company},${posting},1,now(),${f.actor.userId},${correlation},${f.draftSku.id},${f.location},'OPENING_BALANCE',1,'LKP_TEST',${reference})`.execute(
      pg.database,
    );
    const before = await f.counts();
    await expect(lookup({ barcode: '00123' })).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    expect(await f.counts()).toEqual(before);
  });
  it('default runtime tertutup dan grant JSON palsu tidak valid', async () => {
    const closed = new SalesPosLookupService(
      pg.database,
      f.writer.access,
      new SalesDraftRuntime(),
      f.writer.pricing,
    );
    await expect(closed.lookup(f.cashier, {}, f.context)).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    await expect(
      pg.database
        .transaction()
        .execute((trx) =>
          f.writer.pricing.resolveSalesDraftWithinTransaction(
            {},
            f.draftSku.id,
            f.draftUnit.id,
            trx,
          ),
        ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
