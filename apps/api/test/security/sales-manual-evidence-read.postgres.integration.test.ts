import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOnlyFixture } from '../helpers/sales-only.fixture.js';
import {
  SalesManualEvidenceReadService,
  salesManualReasonModule,
} from '../../src/modules/sales/sales-manual-evidence-read.service.js';

describe.skipIf(!process.env.LOCAL024_RUN)(
  'SB-01/04: snapshot alasan terikat DRAFT canonical',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>;
    let f: Awaited<ReturnType<typeof salesOnlyFixture>>;
    let service: SalesManualEvidenceReadService;
    let input: {
      order_id: string;
      line_id: string;
      expected_order_version: number;
      reason_code_id: string;
      note: string | null;
      attachment_ids: string[];
    };
    let foreignLine: string;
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
    const read = (trx: Transaction<DatabaseSchema>, raw: unknown = input) =>
      service.readWithinTransaction(f.cashier, raw, f.context, trx);
    const readonlyCheck = async (id: string, action: () => Promise<unknown>) => {
      const before = await snapshot();
      await action();
      expect(await snapshot()).toEqual(before);
      checks.push(id);
    };
    const rollback = async (action: (trx: Transaction<DatabaseSchema>) => Promise<unknown>) => {
      const marker = new Error('ROLLBACK_SYNTHETIC_REASON');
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
      service = new SalesManualEvidenceReadService(f.writer.access, f.runtime);
      const row = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context),
        other = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
      foreignLine = other.items[0]!.id;
      const reason = randomUUID();
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,requires_attachment,created_by) VALUES(${reason},${f.company},${salesManualReasonModule},'DEMO_PRICE_REASON','Alasan harga sintetis',true,false,${f.actor.userId})`.execute(
        pg.database,
      );
      input = {
        order_id: row.id,
        line_id: row.items[0]!.id,
        expected_order_version: 1,
        reason_code_id: reason,
        note: '  Catatan sintetis  ',
        attachment_ids: [],
      };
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
            join(process.env.LOCAL024_OUTPUT, 'sales-manual-evidence-proof.json'),
            JSON.stringify(
              {
                scope: 'SALES_BINDING_PART3_EVIDENCE_READ',
                checks,
                tables: tables.length,
                persistedProposal: false,
                filePositiveNative: 'NOT_RUN_NO_ATTACHMENT_GRANTS',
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
    it('alasan canonical, catatan trim dan versi order menjadi snapshot beku deterministik', async () =>
      readonlyCheck('CANONICAL_REASON_SNAPSHOT', () =>
        pg.database.transaction().execute(async (trx) => {
          const a = await read(trx);
          expect(a).toEqual(await read(trx));
          expect(a).toMatchObject({
            order_id: input.order_id,
            line_id: input.line_id,
            observed_order_version: 1,
            version_binding: 'ORDER_VERSION',
            note: 'Catatan sintetis',
            attachments: [],
            reason: { id: input.reason_code_id, module: salesManualReasonModule, version_no: 1 },
            usable_for_sale: false,
            final_authorized_price: null,
          });
          expect(Object.isFrozen(a.reason)).toBe(true);
        }),
      ));
    it('catatan wajib yang kosong ditolak', async () =>
      readonlyCheck('NOTE_REQUIRED', () =>
        pg.database.transaction().execute(async (trx) => {
          await expect(read(trx, { ...input, note: '   ' })).rejects.toMatchObject({
            fieldErrors: [
              { field: 'note', code: 'REQUIRED', message: 'Catatan alasan wajib diisi.' },
            ],
          });
        }),
      ));
    it.each(['inactive', 'wrong_module'])('alasan %s ditolak', async (kind) =>
      readonlyCheck('REASON_' + kind, () =>
        rollback(async (trx) => {
          if (kind === 'inactive')
            await sql`UPDATE reason_codes SET active=false WHERE id=${input.reason_code_id}`.execute(
              trx,
            );
          else
            await sql`UPDATE reason_codes SET module='sales.return' WHERE id=${input.reason_code_id}`.execute(
              trx,
            );
          await expect(read(trx)).rejects.toMatchObject({
            fieldErrors: [
              expect.objectContaining({ field: 'reason_code_id', code: 'INVALID_REASON' }),
            ],
          });
        }),
      ),
    );
    it('versi alasan atau catatan berubah menghasilkan fingerprint berbeda', async () =>
      readonlyCheck('MATERIAL_REASON_CHANGE', () =>
        rollback(async (trx) => {
          const a = await read(trx),
            b = await read(trx, { ...input, note: 'Catatan lain' });
          expect(a.evidence_fingerprint).not.toBe(b.evidence_fingerprint);
          await sql`UPDATE reason_codes SET version_no=version_no+1 WHERE id=${input.reason_code_id}`.execute(
            trx,
          );
          expect((await read(trx)).evidence_fingerprint).not.toBe(a.evidence_fingerprint);
        }),
      ));
    it('lampiran yang diwajibkan tidak boleh diabaikan', async () =>
      readonlyCheck('ATTACHMENT_REQUIRED', () =>
        rollback(async (trx) => {
          await sql`UPDATE reason_codes SET requires_attachment=true WHERE id=${input.reason_code_id}`.execute(
            trx,
          );
          await expect(read(trx)).rejects.toMatchObject({
            fieldErrors: [expect.objectContaining({ field: 'attachment_ids', code: 'REQUIRED' })],
          });
        }),
      ));
    it('Sales saja tidak memperoleh akses attachment secara otomatis', async () =>
      readonlyCheck('ATTACHMENT_PERMISSION', () =>
        pg.database.transaction().execute(async (trx) => {
          await expect(
            read(trx, { ...input, attachment_ids: [randomUUID()] }),
          ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        }),
      ));
    it('baris order lain dan order stale ditolak sebelum bukti alasan', async () =>
      readonlyCheck('LINE_ORDER_VERSION', () =>
        pg.database.transaction().execute(async (trx) => {
          await expect(read(trx, { ...input, line_id: foreignLine })).rejects.toMatchObject({
            code: 'RESOURCE_NOT_FOUND',
          });
          await expect(read(trx, { ...input, expected_order_version: 2 })).rejects.toMatchObject({
            code: 'VERSION_CONFLICT',
          });
        }),
      ));
    it('perusahaan palsu tidak dapat membaca alasan', async () =>
      readonlyCheck('COMPANY_ISOLATION', () =>
        pg.database.transaction().execute(async (trx) => {
          await expect(
            service.readWithinTransaction(
              { ...f.cashier, companyId: randomUUID() },
              input,
              f.context,
              trx,
            ),
          ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
        }),
      ));
    it('klaim clean dari caller dan ID lampiran duplikat ditolak', async () =>
      readonlyCheck('STRICT_FILE_INPUT', () =>
        pg.database.transaction().execute(async (trx) => {
          await expect(read(trx, { ...input, scan: 'CLEAN' })).rejects.toMatchObject({
            name: 'ZodError',
          });
          const id = randomUUID();
          await expect(read(trx, { ...input, attachment_ids: [id, id] })).rejects.toMatchObject({
            fieldErrors: [
              expect.objectContaining({ field: 'attachment_ids', code: 'DUPLICATE_ATTACHMENT' }),
            ],
          });
        }),
      ));
  },
);
