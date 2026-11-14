import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { describe, it, expect, vi } from 'vitest';
import type { ScanEvidence } from '../../src/modules/migration-demo/demo-files.runtime.js';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesFileFixture } from '../helpers/sales-file.fixture.js';
import { saveSalesFilePhase, restoreSalesFilePhase } from '../helpers/sales-file-phase-state.js';
import { PricingService } from '../../src/modules/pricing/pricing.service.js';
import { PricingResolverService } from '../../src/modules/pricing/pricing-resolver.service.js';
import { SalesManualLimitService } from '../../src/modules/sales/sales-manual-limit.service.js';
import { SalesManualPriceService } from '../../src/modules/sales/sales-manual-price.service.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL023 pemulihan crash file', () => {
  it.skipIf(process.env.ATT_SALES_CRASH_PHASE !== 'fixture')(
    'menyiapkan PNG sintetis QUEUED pada fixture baru',
    async () => {
      const pg = await local024Postgres();
      try {
        const f = await salesFileFixture(pg.database),
          order = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
        const intake = await f.salesFiles.presign(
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
  it.skipIf(process.env.ATT_SALES_CRASH_PHASE !== 'assert')(
    'sesudah worker mati: bytes/DB/snapshot sah dan recovery tidak membuka akses',
    async () => {
      const pg = await local024Postgres();
      try {
        const { f, rows } = await restoreSalesFilePhase(pg.database),
          proof = JSON.parse(
            await readFile(
              join(process.env.LOCAL024_OUTPUT!, 'sales-file-crash-proof.json'),
              'utf8',
            ),
          ) as { result: string; intakeId: string; attachmentId: string };
        expect(proof.result).toBe('PASS');
        const order = rows[0]!;
        const manual = new SalesManualPriceService(
          f.db,
          new PricingResolverService(
            new PricingService(
              f.db,
              f.writer.access,
              f.writer.audit,
              f.writer.idempotency,
              f.writer.outbox,
            ),
          ),
          new SalesManualLimitService(
            f.db,
            new PricingService(
              f.db,
              f.writer.access,
              f.writer.audit,
              f.writer.idempotency,
              f.writer.outbox,
            ),
            f.runtime,
          ),
          f.runtime,
          f.salesFiles,
        );
        const prepared = await manual.prepare(
          f.cashier,
          randomUUID(),
          {
            order_id: order.id,
            expected_order_version: 1,
            lines: order.items.map((line) => ({
              line_id: line.id,
              price_override: '8.00',
              line_discount_amount: '0.00',
              reason_code_id: f.fileReason,
              note: 'Bukti setelah crash worker sintetis',
              attachment_ids: [proof.attachmentId],
            })),
            invoice_discount_amount: '0.00',
          },
          f.context,
        );
        const snap = (
          await sql<{
            snapshot_json: unknown;
          }>`SELECT snapshot_json FROM sales_manual_price_proposals WHERE id=${prepared.id}`.execute(
            f.db,
          )
        ).rows[0]!.snapshot_json;
        expect(JSON.stringify(snap)).toContain(f.fileInput.sha256);
        expect(JSON.stringify(snap)).toContain(proof.attachmentId);
        expect(prepared.approval_required).toBe(true);
        await expect(
          f.salesFiles.recoverInterrupted(
            { ...f.cashier, sessionId: randomUUID() },
            proof.intakeId,
          ),
        ).rejects.toMatchObject({ status: 401 });
        await expect(
          f.salesFiles.recoverInterrupted(
            { ...f.cashier, companyId: randomUUID() },
            proof.intakeId,
          ),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
          f.salesFiles.recoverInterrupted(f.cashier, proof.intakeId),
        ).rejects.toMatchObject({ status: 409 });
        expect((await f.reader.detail(f.cashier, order.id)).version_no).toBe(1);
        const nextOrder = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
        const next = await f.salesFiles.presign(
            f.cashier,
            randomUUID(),
            nextOrder.id,
            1,
            f.fileInput,
            f.context,
          ),
          url = new URL(next.upload_url, 'http://localhost');
        await f.salesFiles.upload(
          f.cashier,
          next.id,
          f.png,
          Number(url.searchParams.get('until')),
          url.searchParams.get('signature')!,
          f.context,
        );
        await f.salesFiles.queue(f.cashier, randomUUID(), next.id, f.context);
        const receipt = (
          await sql<{
            scan_evidence_json: ScanEvidence;
          }>`SELECT scan_evidence_json FROM sales_demo_file_intents WHERE id=${proof.intakeId}`.execute(
            f.db,
          )
        ).rows[0]!.scan_evidence_json;
        let release!: (value: ScanEvidence) => void;
        const stalled = new Promise<ScanEvidence>((done) => {
          release = done;
        });
        const mock = vi.spyOn(f.fileRuntime, 'scan').mockImplementationOnce(() => stalled);
        const processing = f.salesFiles.process(f.cashier, next.id);
        const rejected = expect(processing).rejects.toMatchObject({ status: 409 });
        try {
          const deadline = Date.now() + 3000;
          while (
            (
              await sql<{
                status: string;
              }>`SELECT status FROM sales_demo_file_intents WHERE id=${next.id}`.execute(f.db)
            ).rows[0]!.status !== 'SCANNING'
          ) {
            if (Date.now() > deadline) throw Error('Percobaan belum SCANNING');
            await new Promise((done) => setTimeout(done, 25));
          }
          // Fault injection DB sintetis: generasi baru, sementara callback generasi lama tertahan.
          for (const status of ['FAILED', 'QUEUED', 'SCANNING'])
            await sql`UPDATE sales_demo_file_intents SET status=${status},version_no=version_no+1 WHERE id=${next.id}`.execute(
              f.db,
            );
          release(receipt);
          await rejected;
        } finally {
          mock.mockRestore();
          release(receipt);
        }
        expect(
          (
            await sql<{
              status: string;
            }>`SELECT status FROM sales_demo_file_intents WHERE id=${next.id}`.execute(f.db)
          ).rows[0]!.status,
        ).toBe('SCANNING');
        expect(
          (
            await sql<{
              n: string;
            }>`SELECT count(*)::text n FROM attachments WHERE owning_id=${nextOrder.id}`.execute(
              f.db,
            )
          ).rows[0]!.n,
        ).toBe('0');
        const failure = vi
          .spyOn(f.writer.audit, 'append')
          .mockRejectedValueOnce(Error('Fault audit recovery sintetis'));
        try {
          await expect(f.salesFiles.recoverInterrupted(f.cashier, next.id)).rejects.toThrow(
            'Fault audit recovery sintetis',
          );
        } finally {
          failure.mockRestore();
        }
        expect(
          (
            await sql<{
              status: string;
            }>`SELECT status FROM sales_demo_file_intents WHERE id=${next.id}`.execute(f.db)
          ).rows[0]!.status,
        ).toBe('SCANNING');
        expect((await f.salesFiles.recoverInterrupted(f.cashier, next.id)).status).toBe('FAILED');
        await writeFile(
          join(process.env.LOCAL024_OUTPUT!, 'sales-file-crash-snapshot-proof.json'),
          JSON.stringify(
            {
              result: 'PASS',
              checks: [
                'RECOVERED_FILE_CANONICAL_SNAPSHOT',
                'BELOW_FLOOR_STILL_REQUIRES_APPROVAL',
                'REVOKED_SESSION_WRONG_COMPANY_RECOVERY_DENIED',
                'CLEAN_NOT_RECOVERABLE',
                'ORDER_VERSION_UNCHANGED',
                'SIMULATED_LATE_WORKER_CANNOT_ACCEPT_OR_FAIL_NEW_GENERATION',
                'RECOVERY_AUDIT_FAILURE_ROLLS_BACK_STATUS',
              ],
            },
            null,
            2,
          ),
          { flag: 'wx' },
        );
      } finally {
        await pg.close();
      }
    },
    60000,
  );
});
