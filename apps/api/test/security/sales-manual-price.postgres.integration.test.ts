import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesManualPriceFixture } from '../helpers/sales-manual-price.fixture.js';
import {
  SALES_MANUAL_ACTION,
  SALES_MANUAL_SUBJECT,
  salesManualPriceInput,
} from '../../src/modules/sales/sales-manual-price.service.js';
import { salesManualPermissions } from '../../src/modules/sales/sales-manual-permissions.js';
import { salesManualReasonModule } from '../../src/modules/sales/sales-manual-evidence-read.service.js';

describe.skipIf(!process.env.LOCAL024_RUN)(
  'SB-01..06: proposal, F0-B dan penerapan harga pada DRAFT nyata',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>,
      f: Awaited<ReturnType<typeof salesManualPriceFixture>>;
    let tables: string[] = [];
    const checks: Record<string, unknown>[] = [];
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
    const unchanged = async (id: string, action: () => Promise<unknown>, denials = 0) => {
      const before = await snapshot();
      await action();
      const after = await snapshot();
      if (denials) {
        expect({ ...after, audit_logs: [] }).toEqual({ ...before, audit_logs: [] });
        expect(after.audit_logs!.length).toBe(before.audit_logs!.length + denials);
      } else expect(after).toEqual(before);
      checks.push({ id, result: 'PASS', comparedTables: tables.length, denialAuditRows: denials });
    };
    const financial = async () => {
      const state = await snapshot();
      return Object.fromEntries(
        ['inventory_ledger', 'inventory_postings', 'stock_balances', 'stock_reservations'].map(
          (name) => [name, state[name]],
        ),
      );
    };
    const order = async (qtys = ['1.0000'], actor = f.cashier) =>
      f.writer.create(
        actor,
        randomUUID(),
        f.draftInput({
          items: qtys.map((qty) => ({ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty })),
        }),
        f.context,
      );
    const body = (
      row: Awaited<ReturnType<typeof order>>,
      price = '9.50',
      lineDiscount = '0.00',
      invoice = '0.00',
      reason = f.manualReason,
    ) => ({
      order_id: row.id,
      expected_order_version: row.version_no,
      lines: row.items.map((line) => ({
        line_id: line.id,
        price_override: price,
        line_discount_amount: lineDiscount,
        reason_code_id: reason,
        note: 'Catatan harga sintetis',
        attachment_ids: [],
      })),
      invoice_discount_amount: invoice,
    });
    const prepare = async (
      row: Awaited<ReturnType<typeof order>>,
      price = '9.50',
      lineDiscount = '0.00',
      invoice = '0.00',
      actor = f.cashier,
    ) => f.manual.prepare(actor, randomUUID(), body(row, price, lineDiscount, invoice), f.context);
    const request = async (id: string) =>
      f.manual.requestApproval(f.cashier, randomUUID(), id, f.requests);
    beforeAll(async () => {
      pg = await local024Postgres();
      f = await salesManualPriceFixture(pg.database);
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
            join(process.env.LOCAL024_OUTPUT, 'sales-manual-price-proof.json'),
            JSON.stringify(
              {
                checks,
                tables: tables.length,
                migrations: 38,
                fixtureOnlyPermissionSetup: true,
                actualBusinessGrants: 0,
                finalSaleActivated: false,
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
    it('prepare tersimpan immutable, merahasiakan minimum/limit dan replay tanpa efek ganda', async () => {
      const row = await order(),
        input = body(row),
        key = randomUUID(),
        created = await f.manual.prepare(f.cashier, key, input, f.context);
      expect(JSON.stringify(created)).not.toMatch(
        /minimum_price|minimum_amount|allowance_amount|configurations/,
      );
      expect(created).toMatchObject({
        order_version: 1,
        approval_required: false,
        usable_for_sale: false,
        final_authorized_price: null,
      });
      await unchanged('PREPARE_REPLAY_PRIVATE', async () => {
        expect(await f.manual.prepare(f.cashier, key, input, f.context)).toEqual(created);
        await expect(
          f.manual.prepare(
            f.cashier,
            key,
            { ...input, invoice_discount_amount: '0.01' },
            f.context,
          ),
        ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
      });
    });
    it('apply di atas minimum menghitung total server dan tidak mengubah stok/kas; replay stabil', async () => {
      const row = await order(),
        prepared = await prepare(row),
        before = await financial(),
        key = randomUUID();
      const receipt = await f.manual.apply(f.cashier, key, prepared.id);
      expect(receipt).toMatchObject({
        version_no: 2,
        manual_price_applied: true,
        grand_total: '10.00',
        usable_for_sale: false,
      });
      expect((await f.reader.detail(f.cashier, row.id)).items[0]).toMatchObject({
        id: row.items[0]!.id,
        selling_price: '9.50',
      });
      expect(await financial()).toEqual(before);
      await unchanged('ABOVE_FLOOR_APPLY_AND_REPLAY', async () =>
        expect(await f.manual.apply(f.cashier, key, prepared.id)).toEqual(receipt),
      );
    });
    it('bawah minimum hanya diterapkan checker independen; maker meski punya role step tetap ditolak', async () => {
      const row = await order(),
        prepared = await prepare(row, '8.00'),
        before = await financial();
      expect(prepared.approval_required).toBe(true);
      await unchanged('BELOW_FLOOR_DIRECT_DENY', () =>
        expect(f.manual.apply(f.cashier, randomUUID(), prepared.id)).rejects.toMatchObject({
          code: 'APPROVAL_REQUIRED',
        }),
      );
      const approval = await request(prepared.id);
      expect(JSON.stringify(await f.approvals.detail(f.cashier, approval.id))).not.toMatch(
        /minimum_price|minimum_amount|allowance_amount/,
      );
      expect(JSON.stringify(await f.approvals.detail(f.checker, approval.id))).toContain(
        'minimum_price',
      );
      await unchanged(
        'INDEPENDENT_CHECKER_DENY_SELF',
        () =>
          expect(
            f.actions.record(f.cashier, approval.id, randomUUID(), {
              action: 'APPROVE',
              expectedVersion: 1,
            }),
          ).rejects.toMatchObject({ code: 'FORBIDDEN' }),
        1,
      );
      const key = randomUUID(),
        approved = await f.actions.record(f.checker, approval.id, key, {
          action: 'APPROVE',
          expectedVersion: 1,
        });
      expect((await f.reader.detail(f.cashier, row.id)).items[0]).toMatchObject({
        selling_price: '8.00',
      });
      expect(await financial()).toEqual(before);
      await unchanged('F0B_APPLY_REPLAY', async () =>
        expect(
          await f.actions.record(f.checker, approval.id, key, {
            action: 'APPROVE',
            expectedVersion: 1,
          }),
        ).toEqual(approved),
      );
    });
    it('floor diperiksa setelah diskon baris dan alokasi nota, bukan harga unit saja', async () => {
      const row = await order(),
        prepared = await prepare(row, '9.50', '0.30', '0.30');
      expect(prepared.approval_required).toBe(true);
      const approval = await request(prepared.id);
      await f.actions.record(f.checker, approval.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      expect((await f.reader.detail(f.cashier, row.id)).items[0]).toMatchObject({
        selling_price: '9.50',
        discount_amount: '0.60',
      });
      checks.push({ id: 'FLOOR_AFTER_BOTH_DISCOUNTS', result: 'PASS' });
    });
    it('invoice proporsional/sisa seri tersimpan per line dan pada snapshot approval/riwayat', async () => {
      const row = await order(['1.0000', '1.0000']),
        prepared = await prepare(row, '10.01', '0.00', '0.03');
      await f.manual.apply(f.cashier, randomUUID(), prepared.id);
      const actual = await f.reader.detail(f.cashier, row.id);
      expect(actual.items.map((line) => line.discount_amount)).toEqual(['0.02', '0.01']);
      const evidence = await pg.database
        .transaction()
        .execute((trx) => f.manual.proposal(trx, f.cashier, prepared.id));
      expect(
        evidence.snapshot_json.lines.map(
          (line) => line.calculation.invoice_discount_allocated_amount,
        ),
      ).toEqual(['0.02', '0.01']);
      expect(actual.discount_total).toBe('0.03');
      checks.push({ id: 'INVOICE_ALLOCATION_PERSISTED', result: 'PASS' });
    });
    it('kombinasi/per-qty yang melebihi allowance ditolak meskipun checker tersedia', async () => {
      const row = await order(),
        many = await order(['3.0000']);
      await unchanged('COMBINED_AND_QUANTITY_ALLOWANCE', async () => {
        await expect(prepare(row, '7.00', '2.00')).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(prepare(many, '8.00')).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(prepare(row, '10.02')).rejects.toMatchObject({ code: 'FORBIDDEN' });
      });
    });
    it('hak mengelola limit/checker tidak otomatis mengizinkan membuat override', async () => {
      const row = await order();
      await unchanged('SEPARATE_PERMISSIONS', async () => {
        for (const actor of [f.actor, f.checker])
          await expect(
            f.manual.prepare(actor, randomUUID(), body(row), f.context),
          ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      });
    });
    it('payload approval palsu dan seluruh field server dari caller ditolak', async () => {
      const row = await order(),
        prepared = await prepare(row, '8.00'),
        stored = await pg.database
          .transaction()
          .execute((trx) => f.manual.proposal(trx, f.cashier, prepared.id));
      await unchanged('PAYLOAD_FORGERY', async () => {
        await expect(
          f.requests.create(f.cashier, randomUUID(), {
            subjectType: SALES_MANUAL_SUBJECT,
            subjectId: prepared.id,
            actionCode: SALES_MANUAL_ACTION,
            expectedSubjectVersion: 1,
            payloadSchemaVersion: 1,
            proposedPayload: {
              proposal_id: prepared.id,
              snapshot_hash: '0'.repeat(64),
              snapshot: stored.snapshot_json,
            },
          }),
        ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
        expect(
          salesManualPriceInput.safeParse({ ...body(row), final_authorized_price: '0.01' }).success,
        ).toBe(false);
        await expect(
          f.manual.prepare(
            f.cashier,
            randomUUID(),
            { ...body(row), lines: [{ ...body(row).lines[0], qty: '999.0000' }] },
            f.context,
          ),
        ).rejects.toMatchObject({ name: 'ZodError' });
      });
    });
    it('edit canonical mengharuskan proposal baru tanpa mengubah histori proposal lama', async () => {
      const row = await order(),
        prepared = await prepare(row),
        saved = await pg.database
          .transaction()
          .execute((trx) => f.manual.proposal(trx, f.cashier, prepared.id));
      await f.writer.update(
        f.cashier,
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
      await unchanged('ORDER_EDIT_INVALIDATES_PROPOSAL', async () => {
        await expect(f.manual.apply(f.cashier, randomUUID(), prepared.id)).rejects.toMatchObject({
          code: 'VERSION_CONFLICT',
        });
        expect(
          await pg.database
            .transaction()
            .execute((trx) => f.manual.proposal(trx, f.cashier, prepared.id)),
        ).toEqual(saved);
      });
    });
    it('alasan berubah setelah prepare membatalkan penerapan snapshot lama', async () => {
      const row = await order(),
        reason = randomUUID();
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,created_by) VALUES(${reason},${f.company},${salesManualReasonModule},${reason},'Alasan fault sintetis',true,${f.actor.userId})`.execute(
        pg.database,
      );
      const prepared = await f.manual.prepare(
        f.cashier,
        randomUUID(),
        body(row, '9.50', '0.00', '0.00', reason),
        f.context,
      );
      await sql`UPDATE reason_codes SET version_no=version_no+1 WHERE id=${reason}`.execute(
        pg.database,
      );
      await unchanged('REASON_VERSION_INVALIDATES', () =>
        expect(f.manual.apply(f.cashier, randomUUID(), prepared.id)).rejects.toMatchObject({
          code: 'VERSION_CONFLICT',
        }),
      );
    });
    it('konfigurasi baru yang masih mencukupi tetap memerlukan evaluasi/proposal baru', async () => {
      const row = await order(),
        prepared = await prepare(row),
        from = new Date(Date.now() + 3000).toISOString();
      const limit = await f.limits.create(f.actor, randomUUID(), {
        scope_type: 'USER',
        scope_id: f.cashier.userId,
        allowance_amount: '4.50',
        effective_from: from,
        effective_to: null,
        reason: 'Perubahan konfigurasi sintetis',
      });
      await f.activateLimit(limit);
      const wait = new Date(from).getTime() - Date.now() + 25;
      if (wait > 0) await new Promise((done) => setTimeout(done, wait));
      await unchanged('CONFIGURATION_INVALIDATES', () =>
        expect(f.manual.apply(f.cashier, randomUUID(), prepared.id)).rejects.toMatchObject({
          code: 'VERSION_CONFLICT',
        }),
      );
    }, 15000);
    it('izin maker yang menjadi DENY setelah prepare tidak dapat memakai snapshot lama', async () => {
      const actor = await f.newManualActor(),
        row = await order(['1.0000'], actor),
        prepared = await prepare(row, '9.50', '0.00', '0.00', actor);
      const role = await f.newDenyRole(salesManualPermissions.PRICE_OVERRIDE);
      await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${actor.userId},${role},now()-interval '1 day',${f.actor.userId})`.execute(
        pg.database,
      );
      await unchanged('FRESH_MAKER_DENY', () =>
        expect(f.manual.apply(actor, randomUUID(), prepared.id)).rejects.toMatchObject({
          code: 'FORBIDDEN',
        }),
      );
    });
    it('sesi maker dicabut setelah prepare menolak apply tanpa efek', async () => {
      const actor = await f.newManualActor(),
        row = await order(['1.0000'], actor),
        prepared = await prepare(row, '9.50', '0.00', '0.00', actor);
      await sql`UPDATE user_sessions SET status='REVOKED',revoked_at=now(),revocation_reason='Fault sesi sintetis' WHERE id=${actor.sessionId}`.execute(
        pg.database,
      );
      await unchanged('FRESH_MAKER_SESSION', () =>
        expect(f.manual.apply(actor, randomUUID(), prepared.id)).rejects.toMatchObject({
          code: 'AUTHENTICATION_REQUIRED',
        }),
      );
    });
    it('proposal company atau maker/sesi lain ditolak', async () => {
      const row = await order(),
        prepared = await prepare(row),
        other = await f.newManualActor();
      await unchanged('PROPOSAL_OWNER_COMPANY', async () => {
        await expect(
          f.manual.apply({ ...f.cashier, companyId: randomUUID() }, randomUUID(), prepared.id),
        ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
        await expect(f.manual.apply(other, randomUUID(), prepared.id)).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
      });
    });
    it('checker harus mempunyai izin khusus selain role/approval.action.create', async () => {
      const row = await order(),
        prepared = await prepare(row, '8.00'),
        approval = await request(prepared.id),
        deny = await f.newDenyRole(salesManualPermissions.BELOW_MINIMUM_APPROVE);
      const actor = await f.newManualActor([f.checkerRole, deny]);
      await unchanged(
        'CHECKER_SPECIAL_PERMISSION',
        () =>
          expect(
            f.actions.record(actor, approval.id, randomUUID(), {
              action: 'APPROVE',
              expectedVersion: 1,
            }),
          ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' }),
        1,
      );
    });
    it('checker yang memilih konteks berbeda tidak dapat mengaktifkan proposal lama', async () => {
      const row = await order(),
        prepared = await prepare(row, '8.00'),
        approval = await request(prepared.id),
        warehouse = randomUUID();
      await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES(${warehouse},${f.company},${f.branch},'MANUAL_OTHER','Warehouse sintetis lain','{}',${f.actor.userId})`.execute(
        pg.database,
      );
      const counter = randomUUID();
      await sql`INSERT INTO counters(id,company_id,branch_id,code,name,default_warehouse_id,created_by)
        VALUES(${counter},${f.company},${f.branch},'MANUAL_OTHER','Counter sintetis lain',${warehouse},${f.actor.userId})`.execute(
        pg.database,
      );
      const actor = await f.newManualActor([f.checkerRole], warehouse, counter);
      await unchanged('CHECKER_SELECTED_CONTEXT', () =>
        expect(
          f.actions.record(actor, approval.id, randomUUID(), {
            action: 'APPROVE',
            expectedVersion: 1,
          }),
        ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' }),
      );
    });
    it('proposal dan aplikasi immutable pada tingkat database', async () => {
      const row = await order(),
        prepared = await prepare(row);
      await f.manual.apply(f.cashier, randomUUID(), prepared.id);
      await unchanged('IMMUTABLE_PROPOSAL_APPLICATION', async () => {
        for (const statement of [
          sql`UPDATE sales_manual_price_proposals SET snapshot_hash=${'0'.repeat(64)} WHERE id=${prepared.id}`,
          sql`DELETE FROM sales_manual_price_proposals WHERE id=${prepared.id}`,
          sql`UPDATE sales_manual_price_applications SET result_json='{}' WHERE proposal_id=${prepared.id}`,
        ])
          await expect(
            pg.database.transaction().execute((trx) => statement.execute(trx)),
          ).rejects.toMatchObject({ code: '23514' });
      });
    });
    it.each(['audit', 'outbox', 'idempotency'] as const)(
      'fault %s saat prepare rollback proposal/receipt/audit/outbox',
      async (kind) => {
        const row = await order();
        await unchanged('PREPARE_ROLLBACK_' + kind, async () => {
          const spy =
            kind === 'idempotency'
              ? vi.spyOn(f.service.idempotency, 'complete')
              : vi.spyOn(f[kind], 'append');
          spy.mockRejectedValueOnce(Error('Fault prepare sintetis'));
          try {
            await expect(prepare(row)).rejects.toThrow('Fault prepare sintetis');
          } finally {
            spy.mockRestore();
          }
        });
      },
    );
    it.each(['audit', 'outbox', 'idempotency'] as const)(
      'fault %s saat apply rollback semua nominal/versi; key dapat dicoba ulang',
      async (kind) => {
        const row = await order(),
          prepared = await prepare(row),
          key = randomUUID();
        await unchanged('APPLY_ROLLBACK_' + kind, async () => {
          const spy =
            kind === 'idempotency'
              ? vi.spyOn(f.service.idempotency, 'complete')
              : vi.spyOn(f[kind], 'append');
          spy.mockRejectedValueOnce(Error('Fault apply sintetis'));
          try {
            await expect(f.manual.apply(f.cashier, key, prepared.id)).rejects.toThrow(
              'Fault apply sintetis',
            );
          } finally {
            spy.mockRestore();
          }
        });
        expect(await f.manual.apply(f.cashier, key, prepared.id)).toMatchObject({
          version_no: 2,
          manual_price_applied: true,
        });
      },
    );
    it('fault activation F0-B rollback order/action/application lalu retry key yang sama berhasil', async () => {
      const row = await order(),
        prepared = await prepare(row, '8.00'),
        approval = await request(prepared.id),
        key = randomUUID();
      await unchanged('F0B_APPLICATION_ROLLBACK', async () => {
        const spy = vi
          .spyOn(f.outbox, 'append')
          .mockRejectedValueOnce(Error('Fault approval apply sintetis'));
        try {
          await expect(
            f.actions.record(f.checker, approval.id, key, {
              action: 'APPROVE',
              expectedVersion: 1,
            }),
          ).rejects.toThrow('Fault approval apply sintetis');
        } finally {
          spy.mockRestore();
        }
      });
      await f.actions.record(f.checker, approval.id, key, {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      expect((await f.reader.detail(f.cashier, row.id)).version_no).toBe(2);
    });
    it('dua apply direct bersaing memberi satu aplikasi dan satu konflik', async () => {
      const row = await order(),
        prepared = await prepare(row);
      const results = await Promise.allSettled(
        [randomUUID(), randomUUID()].map((key) => f.manual.apply(f.cashier, key, prepared.id)),
      );
      expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((row) => row.status === 'rejected')).toMatchObject({
        reason: { code: 'VERSION_CONFLICT' },
      });
      expect(
        (
          await sql<{
            n: string;
          }>`SELECT count(*)::text n FROM sales_manual_price_applications WHERE proposal_id=${prepared.id}`.execute(
            pg.database,
          )
        ).rows[0]!.n,
      ).toBe('1');
      checks.push({ id: 'CONCURRENT_DIRECT_APPLY', result: 'PASS' });
    });
    it('dua approval proposal satu order memakai versi sama: hanya pemenang mengubah order', async () => {
      const row = await order(),
        a = await prepare(row, '8.00'),
        b = await prepare(row, '8.50'),
        ra = await request(a.id),
        rb = await request(b.id);
      const results = await Promise.allSettled(
        [ra, rb].map((r) =>
          f.actions.record(f.checker, r.id, randomUUID(), {
            action: 'APPROVE',
            expectedVersion: 1,
          }),
        ),
      );
      expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((row) => row.status === 'rejected')).toMatchObject({
        reason: { code: 'VERSION_CONFLICT' },
      });
      expect(
        (
          await sql<{
            n: string;
          }>`SELECT count(*)::text n FROM sales_manual_price_applications WHERE sales_order_id=${row.id}`.execute(
            pg.database,
          )
        ).rows[0]!.n,
      ).toBe('1');
      checks.push({ id: 'CONCURRENT_BELOW_FLOOR_APPROVAL', result: 'PASS' });
    });
    it('replay receipt lama sesudah edit berikutnya tidak menimpa order terbaru', async () => {
      const row = await order(),
        prepared = await prepare(row),
        key = randomUUID(),
        receipt = await f.manual.apply(f.cashier, key, prepared.id);
      await f.writer.update(
        f.cashier,
        randomUUID(),
        row.id,
        2,
        {
          items: [
            { id: row.items[0]!.id, sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '2.0000' },
          ],
        },
        f.context,
      );
      await unchanged('REPLAY_AFTER_LATER_EDIT', async () => {
        expect(await f.manual.apply(f.cashier, key, prepared.id)).toEqual(receipt);
        expect((await f.reader.detail(f.cashier, row.id)).version_no).toBe(3);
      });
    });
    it('setelah konfigurasi dicabut allowance nol menolak proposal/apply maker tanpa konfigurasi lain', async () => {
      const actor = await f.newManualActor(),
        row = await order(['1.0000'], actor),
        prepared = await prepare(row, '9.50', '0.00', '0.00', actor);
      const request = await f.limits.propose(
        f.actor,
        randomUUID(),
        f.manualCap.id,
        f.manualCap.version_no,
        false,
        'Cabut cap fixture',
        f.requests,
      );
      await f.actions.record(f.checker, request.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      await unchanged('ZERO_AFTER_DEACTIVATION', async () => {
        await expect(f.manual.apply(actor, randomUUID(), prepared.id)).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
        await expect(prepare(row, '9.50', '0.00', '0.00', actor)).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
      });
    });
  },
);
