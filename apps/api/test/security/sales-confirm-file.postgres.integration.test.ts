import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { describe, it, expect } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesFileFixture } from '../helpers/sales-file.fixture.js';
import { saveSalesFilePhase, restoreSalesFilePhase } from '../helpers/sales-file-phase-state.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { SalesManualLimitService } from '../../src/modules/sales/sales-manual-limit.service.js';
import { SalesManualPriceService } from '../../src/modules/sales/sales-manual-price.service.js';
import { SalesManualConfirmAdapter } from '../../src/modules/sales/sales-manual-confirm.adapter.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';
import { manualProposalHash } from '../../src/modules/pricing/manual-price.contract.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025 integrasi confirm lampiran wajib', () => {
  it.skipIf(process.env.LOCAL025_FILE_PHASE !== 'fixture')(
    'fixture terpisah menyiapkan satu PNG QUEUED',
    async () => {
      const pg = await local024Postgres();
      try {
        const f = await salesFileFixture(pg.database);
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='sales.order.confirm' ON CONFLICT DO NOTHING`.execute(
          f.db,
        );
        await new InventoryPostingService(
          f.db,
          f.writer.audit,
          f.writer.idempotency,
          f.writer.outbox,
        ).post(f.actor, randomUUID(), {
          posting_type: 'OPENING_BALANCE',
          movement_type: 'OPENING_BALANCE',
          stock_location_id: f.location,
          sku_id: f.draftSku.id,
          quantity: '10.0000',
          occurred_at: new Date().toISOString(),
          reference_type: 'LOCAL025_FILE_FIXTURE',
          reference_id: randomUUID(),
          source_system: 'LOCAL025_FILE_SYNTHETIC',
          external_id: randomUUID(),
        });
        const order = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context),
          intake = await f.salesFiles.presign(
            f.cashier,
            randomUUID(),
            order.id,
            1,
            f.fileInput,
            f.context,
          ),
          url = new URL(intake.upload_url, 'http://localhost');
        await f.salesFiles.upload(
          f.cashier,
          intake.id,
          f.png,
          Number(url.searchParams.get('until')),
          url.searchParams.get('signature')!,
          f.context,
        );
        expect(
          (await f.salesFiles.queue(f.cashier, randomUUID(), intake.id, f.context)).status,
        ).toBe('QUEUED');
        await saveSalesFilePhase(f, [order]);
        await writeFile(
          join(process.env.LOCAL024_OUTPUT!, 'sales-file-uploaded-phase.json'),
          JSON.stringify({ run: process.env.LOCAL024_RUN, intakeId: intake.id }),
          { flag: 'wx' },
        );
      } finally {
        await pg.close();
      }
    },
    60000,
  );
  it.skipIf(process.env.LOCAL025_FILE_PHASE !== 'assert')(
    'port/read permission terbaru wajib, confirm mengikat hash PNG CLEAN nyata',
    async () => {
      const pg = await local024Postgres(),
        output = process.env.LOCAL024_OUTPUT!,
        checks: string[] = [];
      try {
        const { f, rows } = await restoreSalesFilePhase(pg.database),
          order = rows[0]!,
          pricing = f.writer.pricing.pricing;
        const scanned = JSON.parse(
          await readFile(join(output, 'sales-file-scanned-phase.json'), 'utf8'),
        ) as { result: string; run: string; accepted: { attachment_id: string; status: string } };
        expect(scanned.result).toBe('PASS');
        expect(scanned.run).toBe(process.env.LOCAL024_RUN);
        expect(scanned.accepted.status).toBe('CLEAN');
        const attachment = scanned.accepted.attachment_id,
          limits = new SalesManualLimitService(f.db, pricing, f.runtime),
          manual = new SalesManualPriceService(
            f.db,
            f.writer.pricing,
            limits,
            f.runtime,
            f.salesFiles,
          );
        const proposal = await manual.prepare(
          f.cashier,
          randomUUID(),
          {
            order_id: order.id,
            expected_order_version: 1,
            lines: order.items.map((l) => ({
              line_id: l.id,
              price_override: '9.50',
              line_discount_amount: '0.00',
              reason_code_id: f.fileReason,
              note: 'Bukti confirm PNG sintetis',
              attachment_ids: [attachment],
            })),
            invoice_discount_amount: '0.00',
          },
          f.context,
        );
        await manual.apply(f.cashier, randomUUID(), proposal.id);
        const tables = (
          await sql<{
            table_name: string;
          }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
            f.db,
          )
        ).rows.map((r) => r.table_name);
        const snapshot = async () => {
          const r: Record<string, unknown[]> = {};
          for (const t of tables)
            r[t] = (
              await sql`SELECT to_jsonb(t) row FROM ${sql.table(t)} t ORDER BY to_jsonb(t)::text`.execute(
                f.db,
              )
            ).rows;
          return r;
        };
        const make = (m: SalesManualPriceService) =>
          new SalesConfirmService(
            f.db,
            f.writer.pricing,
            f.runtime,
            f.writer.audit,
            f.writer.outbox,
            f.writer.idempotency,
            new SalesManualConfirmAdapter(m),
          );
        const input = { expected_version: 2 },
          closed = make(new SalesManualPriceService(f.db, f.writer.pricing, limits, f.runtime)),
          closedBefore = await snapshot();
        await expect(
          closed.confirm(f.cashier, randomUUID(), order.id, input, f.context),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        expect(await snapshot()).toEqual(closedBefore);
        checks.push('MANDATORY_FILE_PROVIDER_UNAVAILABLE_NO_EFFECT');
        const role = (
          await sql<{
            id: string;
          }>`SELECT id FROM roles WHERE company_id=${f.company} AND code='CASHIER_SALES_ONLY'`.execute(
            f.db,
          )
        ).rows[0]!.id;
        await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${role} AND permission_id=(SELECT id FROM permissions WHERE code='attachment.read')`.execute(
          f.db,
        );
        const active = make(manual),
          deniedBefore = await snapshot();
        try {
          await expect(
            active.confirm(f.cashier, randomUUID(), order.id, input, f.context),
          ).rejects.toMatchObject({ code: 'FORBIDDEN' });
          expect(await snapshot()).toEqual(deniedBefore);
        } finally {
          await sql`UPDATE role_permissions SET effect='ALLOW' WHERE company_id=${f.company} AND role_id=${role} AND permission_id=(SELECT id FROM permissions WHERE code='attachment.read')`.execute(
            f.db,
          );
        }
        checks.push('MANDATORY_FILE_CURRENT_READ_PERMISSION_NO_EFFECT');
        const before = await snapshot();
        expect(
          await active.confirm(f.cashier, randomUUID(), order.id, input, f.context),
        ).toMatchObject({ status: 'CONFIRMED', version_no: 3, manual_price_applied: true });
        const after = await snapshot();
        for (const t of tables.filter(
          (t) =>
            ![
              'sales_orders',
              'sales_order_confirmations',
              'audit_logs',
              'outbox_events',
              'idempotency_keys',
            ].includes(t),
        ))
          expect(after[t]).toEqual(before[t]);
        const witness = (
          await sql<{
            snapshot_json: {
              manual_price: {
                snapshot: {
                  lines: {
                    evidence: { attachments: { attachment_id: string; sha256: string }[] };
                  }[];
                };
              };
            };
            snapshot_hash: string;
          }>`SELECT snapshot_json,snapshot_hash FROM sales_order_confirmations WHERE sales_order_id=${order.id}`.execute(
            f.db,
          )
        ).rows[0]!;
        expect(witness.snapshot_json.manual_price.snapshot.lines[0]!.evidence.attachments).toEqual([
          expect.objectContaining({ attachment_id: attachment, sha256: f.fileInput.sha256 }),
        ]);
        expect(manualProposalHash(witness.snapshot_json)).toBe(witness.snapshot_hash);
        const stored = (
          await sql<{
            storage_key: string;
            byte_size: string;
            sha256: string;
          }>`SELECT storage_key,byte_size,sha256 FROM attachments WHERE id=${attachment}::uuid`.execute(
            f.db,
          )
        ).rows[0]!;
        const bytes = await f.fileRuntime.get(stored.storage_key, {
          sha256: stored.sha256,
          byte_size: Number(stored.byte_size),
        });
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(f.fileInput.sha256);
        checks.push('REAL_CLEAN_PNG_BOUND_TO_CONFIRM_SNAPSHOT_BYTES_RETAINED');
        await writeFile(
          join(output, 'sales-confirm-file-proof.json'),
          JSON.stringify(
            {
              result: 'PASS',
              run: process.env.LOCAL024_RUN,
              checks,
              tables: tables.length,
              orderId: order.id,
              attachmentId: attachment,
              sha256: stored.sha256,
              byteSize: bytes.length,
              realClamReceiptReusedFromScanPhase: true,
              bytesRetained: true,
              newMalwareFixture: false,
            },
            null,
            2,
          ),
        );
      } finally {
        await pg.close();
      }
    },
    60000,
  );
});
