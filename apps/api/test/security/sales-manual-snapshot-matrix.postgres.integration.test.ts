import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOnlyFixture } from '../helpers/sales-only.fixture.js';
import { SalesDraftLineReadService } from '../../src/modules/sales/sales-draft-line-read.service.js';
import { SalesDraftDiscountReadService } from '../../src/modules/sales/sales-draft-discount-read.service.js';
import {
  SalesManualEvidenceReadService,
  salesManualReasonModule,
} from '../../src/modules/sales/sales-manual-evidence-read.service.js';
import { assertCurrentManualProposal } from '../../src/modules/pricing/manual-price.contract.js';
import { salesManualPermissions } from '../../src/modules/sales/sales-manual-permissions.js';

type Trx = Transaction<DatabaseSchema>;
type Input = { order_id: string; line_id: string; expected_order_version: number };

describe.skipIf(!process.env.LOCAL024_RUN)(
  'SB-01/04/05: matriks integrasi snapshot dan versi',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>;
    let f: Awaited<ReturnType<typeof salesOnlyFixture>>;
    let lineReader: SalesDraftLineReadService;
    let discountReader: SalesDraftDiscountReadService;
    let evidenceReader: SalesManualEvidenceReadService;
    let reason: string;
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
    const noWrite = async (id: string, action: () => Promise<unknown>) => {
      const before = await snapshot();
      await action();
      expect(await snapshot()).toEqual(before);
      checks.push({ id, result: 'PASS', unchangedTables: tables.length });
    };
    const evidenceInput = (input: Input) => ({
      ...input,
      reason_code_id: reason,
      note: 'Catatan integrasi sintetis',
      attachment_ids: [],
    });
    const componentReads = (trx: Trx, input: Input) => [
      () => lineReader.bindWithinTransaction(f.cashier, input, f.context, trx),
      () =>
        discountReader.readWithinTransaction(
          f.cashier,
          { order_id: input.order_id, expected_order_version: input.expected_order_version },
          f.context,
          trx,
        ),
      () => evidenceReader.readWithinTransaction(f.cashier, evidenceInput(input), f.context, trx),
    ];
    const rejectEvery = async (trx: Trx, input: Input, code: string) => {
      for (const read of componentReads(trx, input))
        await expect(read()).rejects.toMatchObject({ code });
    };
    const readFrame = async (trx: Trx, input: Input) => {
      const line = (await lineReader.bindWithinTransaction(f.cashier, input, f.context, trx))
        .snapshot;
      const discounts = await discountReader.readWithinTransaction(
        f.cashier,
        { order_id: input.order_id, expected_order_version: input.expected_order_version },
        f.context,
        trx,
      );
      const evidence = await evidenceReader.readWithinTransaction(
        f.cashier,
        evidenceInput(input),
        f.context,
        trx,
      );
      expect(evidence.line_read_fingerprint).toBe(line.read_fingerprint);
      expect([line.facts.order_id, discounts.order_id, evidence.order_id]).toEqual(
        Array(3).fill(input.order_id),
      );
      expect([
        line.facts.observed_order_version,
        discounts.observed_order_version,
        evidence.observed_order_version,
      ]).toEqual(Array(3).fill(input.expected_order_version));
      expect(discounts.lines.find((row) => row.line_id === input.line_id)).toMatchObject({
        qty: line.facts.qty,
        selling_price: line.facts.selling_price,
      });
      expect([
        line.facts.usable_for_sale,
        discounts.usable_for_sale,
        evidence.usable_for_sale,
      ]).toEqual([false, false, false]);
      return { line, discounts, evidence };
    };
    const prepare = (input: Input) =>
      pg.database.transaction().execute((trx) => readFrame(trx, input));
    const newDraft = async () => {
      const input = f.draftInput({
        items: [
          { sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '1.0000' },
          { sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '2.0000' },
        ],
      });
      const key = randomUUID(),
        row = await f.writer.create(f.cashier, key, input, f.context);
      return {
        row,
        input,
        key,
        read: {
          order_id: row.id,
          line_id: row.items[0]!.id,
          expected_order_version: row.version_no,
        },
      };
    };
    const patchOther = (row: Awaited<ReturnType<typeof newDraft>>['row'], qty: string) => ({
      items: row.items.map((line, index) => ({
        id: line.id,
        sku_id: f.draftSku.id,
        unit_id: f.draftUnit.id,
        qty: index === 1 ? qty : line.qty,
      })),
    });
    const rollback = async (action: (trx: Trx) => Promise<unknown>) => {
      const marker = new Error('ROLLBACK_SYNTHETIC_MATRIX');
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
      lineReader = new SalesDraftLineReadService(f.writer.access, f.runtime);
      discountReader = new SalesDraftDiscountReadService(f.writer.access, f.runtime);
      evidenceReader = new SalesManualEvidenceReadService(f.writer.access, f.runtime);
      reason = randomUUID();
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,created_by) VALUES(${reason},${f.company},${salesManualReasonModule},'DEMO_MATRIX_REASON','Alasan matriks sintetis',true,${f.actor.userId})`.execute(
        pg.database,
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
        const grants = pg
          ? (
              await sql<{
                n: string;
              }>`SELECT count(*)::text n FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE p.code IN (${sql.join(Object.values(salesManualPermissions))})`.execute(
                pg.database,
              )
            ).rows[0]!.n
          : null;
        expect(grants).toBe('0');
        if (process.env.LOCAL024_OUTPUT)
          await writeFile(
            join(process.env.LOCAL024_OUTPUT, 'sales-snapshot-matrix-proof.json'),
            JSON.stringify(
              {
                scope: 'SALES_SNAPSHOT_INTEGRATION_MATRIX',
                checks,
                tables: tables.length,
                newManualPermissionGrants: grants,
                limitComposition: 'PENDING',
                persistedProposal: false,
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
    it('tiga pembaca menghasilkan fakta order/line/versi yang konsisten pada transaksi yang sama', async () => {
      const d = await newDraft();
      await noWrite('CONSISTENT_FRAME', async () => {
        const a = await prepare(d.read),
          b = await prepare(d.read);
        expect(a).toEqual(b);
        expect(a.discounts.subtotal).toBe('30.03');
        expect(Object.isFrozen(a.evidence.reason)).toBe(true);
      });
    });
    it('edit baris lain lewat writer membatalkan seluruh snapshot versi lama meski baris sasaran tetap', async () => {
      const d = await newDraft(),
        old = await prepare(d.read);
      const changed = await f.writer.update(
        f.cashier,
        randomUUID(),
        d.row.id,
        1,
        patchOther(d.row, '3.0000'),
        f.context,
      );
      await noWrite('OTHER_LINE_ORDER_CAS', async () => {
        await pg.database
          .transaction()
          .execute((trx) => rejectEvery(trx, d.read, 'VERSION_CONFLICT'));
        const fresh = await prepare({ ...d.read, expected_order_version: changed.version_no });
        expect(fresh.line.facts.qty).toBe(old.line.facts.qty);
        expect(fresh.discounts.subtotal).toBe('40.04');
        for (const [a, b] of [
          [old.line.read_fingerprint, fresh.line.read_fingerprint],
          [old.discounts.calculation_fingerprint, fresh.discounts.calculation_fingerprint],
          [old.evidence.evidence_fingerprint, fresh.evidence.evidence_fingerprint],
        ])
          expect(() => assertCurrentManualProposal(a!, b!)).toThrow();
        expect(old.evidence.observed_order_version).toBe(1);
        expect(old.discounts.subtotal).toBe('30.03');
      });
    });
    it('UUID baris yang benar-benar dihapus tidak dapat dipakai kembali pada versi order terbaru', async () => {
      const d = await newDraft();
      await prepare(d.read);
      const kept = d.row.items[1]!;
      const changed = await f.writer.update(
        f.cashier,
        randomUUID(),
        d.row.id,
        1,
        { items: [{ id: kept.id, sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: kept.qty }] },
        f.context,
      );
      await noWrite('REMOVED_LINE_NEW_VERSION', () =>
        pg.database.transaction().execute(async (trx) => {
          const input = { ...d.read, expected_order_version: changed.version_no };
          await expect(
            lineReader.bindWithinTransaction(f.cashier, input, f.context, trx),
          ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
          await expect(
            evidenceReader.readWithinTransaction(f.cashier, evidenceInput(input), f.context, trx),
          ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
          const discounts = await discountReader.readWithinTransaction(
            f.cashier,
            { order_id: input.order_id, expected_order_version: input.expected_order_version },
            f.context,
            trx,
          );
          expect(discounts.lines.map((line) => line.line_id)).toEqual([kept.id]);
        }),
      );
    });
    it('replay create/update identik tidak mengubah frame terbaru atau membuat efek ganda', async () => {
      const d = await newDraft(),
        key = randomUUID(),
        patch = patchOther(d.row, '3.0000');
      const updated = await f.writer.update(f.cashier, key, d.row.id, 1, patch, f.context);
      const input = { ...d.read, expected_order_version: updated.version_no },
        before = await prepare(input);
      await noWrite('REPLAY_FRAME_STABLE', async () => {
        expect(await f.writer.create(f.cashier, d.key, d.input, f.context)).toEqual(d.row);
        expect(await f.writer.update(f.cashier, key, d.row.id, 1, patch, f.context)).toEqual(
          updated,
        );
        expect(await prepare(input)).toEqual(before);
      });
    });
    it('pencabutan sesi sesudah frame dibuat menolak ketiga pembaca tanpa sisa perubahan', async () => {
      const d = await newDraft();
      await prepare(d.read);
      await noWrite('REVOKED_AFTER_FRAME', () =>
        rollback(async (trx) => {
          await sql`UPDATE user_sessions SET status='REVOKED',revoked_at=now(),revocation_reason='Uji matriks sintetis' WHERE id=${f.cashier.sessionId}`.execute(
            trx,
          );
          await rejectEvery(trx, d.read, 'AUTHENTICATION_REQUIRED');
        }),
      );
    });
    it('satu lokasi tersembunyi menolak semua pembaca, termasuk baris sasaran yang masih terlihat', async () => {
      const d = await newDraft();
      await prepare(d.read);
      await noWrite('WHOLE_ORDER_SCOPE_AFTER_FRAME', () =>
        rollback(async (trx) => {
          const warehouse = randomUUID(),
            location = randomUUID();
          await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES(${warehouse},${f.company},${f.branch},'MATRIX_HIDDEN','Gudang fault sintetis','{}',${f.actor.userId})`.execute(
            trx,
          );
          await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by) VALUES(${location},${f.company},${f.branch},${warehouse},'WAREHOUSE','MATRIX_HIDDEN','Lokasi fault sintetis',true,${f.actor.userId})`.execute(
            trx,
          );
          await sql`UPDATE sales_order_items SET stock_location_id=${location} WHERE id=${d.row.items[1]!.id}`.execute(
            trx,
          );
          await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.cashier.userId},'WAREHOUSE',${warehouse},'DENY',${f.actor.userId})`.execute(
            trx,
          );
          await rejectEvery(trx, d.read, 'RESOURCE_NOT_FOUND');
        }),
      );
    });
    it('dua edit canonical bersaing menghasilkan satu versi pemenang dan hanya frame pemenang yang terbaca', async () => {
      const d = await newDraft(),
        old = await prepare(d.read);
      // Dua permintaan edit dalam SATU kasus concurrency; kampanye tes tetap tunggal.
      const results = await Promise.allSettled(
        ['3.0000', '4.0000'].map((qty) =>
          f.writer.update(f.cashier, randomUUID(), d.row.id, 1, patchOther(d.row, qty), f.context),
        ),
      );
      const success = results.filter((result) => result.status === 'fulfilled');
      expect(success).toHaveLength(1);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: 'VERSION_CONFLICT' },
      });
      const winner = success[0]!;
      if (winner.status !== 'fulfilled') throw Error('Pemenang edit tidak tersedia.');
      await noWrite('RACING_WRITERS_FRAME_WINNER', async () => {
        await pg.database
          .transaction()
          .execute((trx) => rejectEvery(trx, d.read, 'VERSION_CONFLICT'));
        const fresh = await prepare({ ...d.read, expected_order_version: winner.value.version_no });
        expect(fresh.discounts.lines.map((line) => line.qty)).toEqual(
          winner.value.items.map((line) => line.qty),
        );
        expect(fresh.evidence.evidence_fingerprint).not.toBe(old.evidence.evidence_fingerprint);
      });
    });
  },
);
