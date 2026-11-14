import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesFileFixture } from '../helpers/sales-file.fixture.js';
import { saveSalesFilePhase, restoreSalesFilePhase } from '../helpers/sales-file-phase-state.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import { ApprovalActionService } from '../../src/modules/approvals/approval-action.service.js';
import { ApprovalReadService } from '../../src/modules/approvals/approval-read.service.js';
import { SalesFileService } from '../../src/modules/sales/sales-file.service.js';
import { SalesManualLimitService } from '../../src/modules/sales/sales-manual-limit.service.js';
import { SalesManualPriceService } from '../../src/modules/sales/sales-manual-price.service.js';
import { SalesManualConfirmAdapter } from '../../src/modules/sales/sales-manual-confirm.adapter.js';
import { SalesReservationPolicyService } from '../../src/modules/sales/sales-reservation-policy.service.js';
import { SalesStockReservationService } from '../../src/modules/sales/sales-stock-reservation.service.js';
import {
  SalesOrderApprovalService,
  SALES_ORDER_APPROVAL_ACTION,
} from '../../src/modules/sales/sales-order-approval.service.js';
import { SalesOrderApprovalAdapter } from '../../src/modules/sales/sales-order-approval.adapter.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P8 lampiran subject order canonical', () => {
  it.skipIf(process.env.LOCAL025_FILE_PHASE !== 'fixture')(
    'fixture membuat satu PNG pada parent pickup tunai sintetis',
    async () => {
      const pg = await local024Postgres();
      try {
        const f = await salesFileFixture(pg.database);
        await f.db.transaction().execute((trx) => f.runtime.assert(trx));
        // Hanya fixture pada database disposable yang telah diverifikasi; tidak ada grant usaha.
        for (const [role, codes] of [
          [f.cashierRole, ['sales.order.confirm', 'sales.order.cancel']],
          [f.checkerRole, ['sales.order.approve', 'sales.order.read']],
        ] as const)
          await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN (${sql.join(codes)}) ON CONFLICT DO NOTHING`.execute(
            f.db,
          );
        const policy = randomUUID();
        await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${policy},${f.company},'sales',${SALES_ORDER_APPROVAL_ACTION},'COUNTER',${f.counter},'{"below_minimum":true}',now()-interval '1 day',${f.actor.userId})`.execute(
          f.db,
        );
        await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
          f.db,
        );
        await new InventoryPostingService(f.db, f.audit, f.idempotency, f.outbox).post(
          f.actor,
          randomUUID(),
          {
            posting_type: 'OPENING_BALANCE',
            movement_type: 'OPENING_BALANCE',
            stock_location_id: f.location,
            sku_id: f.draftSku.id,
            quantity: '10.0000',
            occurred_at: new Date().toISOString(),
            reference_type: 'LOCAL025_P8_FILE_FIXTURE',
            reference_id: randomUUID(),
            source_system: 'LOCAL025_P8_SYNTHETIC',
            external_id: randomUUID(),
          },
        );
        const order = await f.writer.create(
          f.cashier,
          randomUUID(),
          f.draftInput({ settlement_intent: 'CASH' }),
          f.context,
        );
        const intake = await f.salesFiles.presign(
          f.cashier,
          randomUUID(),
          order.id,
          1,
          f.fileInput,
          f.context,
        );
        const url = new URL(intake.upload_url, 'http://localhost');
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
    'checker membaca bytes subject baru; G2 mempertahankan file dan request, probe maker PENDING',
    async () => {
      const pg = await local024Postgres(),
        output = process.env.LOCAL024_OUTPUT!;
      const proof = {
        result: 'FAIL',
        run: process.env.LOCAL024_RUN,
        checks: [] as string[],
        gaps: [] as string[],
        observations: [] as { name: string; code: string }[],
        businessSourceChanged: false,
        bytesRetained: false,
        scannerReplaced: false,
      };
      try {
        const { f, rows } = await restoreSalesFilePhase(pg.database),
          order = rows[0]!;
        const scanned = JSON.parse(
          await readFile(join(output, 'sales-file-scanned-phase.json'), 'utf8'),
        ) as { run: string; result: string; accepted: { attachment_id: string; status: string } };
        expect(scanned.run).toBe(process.env.LOCAL024_RUN);
        expect(scanned.result).toBe('PASS');
        expect(scanned.accepted.status).toBe('CLEAN');
        const attachment = scanned.accepted.attachment_id,
          registry = new ApprovalSubjectAdapterRegistry(),
          access = f.writer.access;
        const audit = f.writer.audit,
          idem = f.writer.idempotency,
          outbox = f.writer.outbox;
        const reads = new ApprovalReadService(f.db, registry, access);
        const files = new SalesFileService(
          f.db,
          access,
          audit,
          outbox,
          idem,
          reads,
          f.runtime,
          f.fileRuntime,
        );
        const manual = new SalesManualPriceService(
          f.db,
          f.writer.pricing,
          new SalesManualLimitService(f.db, f.writer.pricing.pricing, f.runtime),
          f.runtime,
          files,
        );
        const requests = new ApprovalRequestService(f.db, registry, access, idem, audit, outbox),
          actions = new ApprovalActionService(f.db, registry, access, idem, audit, outbox);
        const reservations = new SalesStockReservationService(
          new SalesReservationPolicyService(f.db, f.writer.pricing.pricing, f.runtime),
        );
        const approvals = new SalesOrderApprovalService(manual, requests, reservations);
        new SalesOrderApprovalAdapter(registry, approvals).onModuleInit();
        const confirm = new SalesConfirmService(
          f.db,
          f.writer.pricing,
          f.runtime,
          audit,
          outbox,
          idem,
          new SalesManualConfirmAdapter(manual),
          reservations,
          approvals,
        );
        const prepare = (version: number) =>
          manual.prepare(
            f.cashier,
            randomUUID(),
            {
              order_id: order.id,
              expected_order_version: version,
              lines: order.items.map((l) => ({
                line_id: l.id,
                price_override: '7.00',
                line_discount_amount: '0.00',
                reason_code_id: f.fileReason,
                note: 'Bukti PNG canonical untuk subject baru dan pemulihan G2',
                attachment_ids: [attachment],
              })),
              invoice_discount_amount: '0.00',
            },
            f.context,
          );
        const first = await prepare(1);
        const pending = (await confirm.confirm(
          f.cashier,
          randomUUID(),
          order.id,
          { expected_version: 1, manual_proposal_id: first.id },
          f.context,
        )) as { version_no: number; approval_request_id: string; status: string };
        expect(pending.status).toBe('PENDING_APPROVAL');
        expect(pending.version_no).toBe(2);
        const request = pending.approval_request_id;
        const detail = await reads.detail(f.checker, request);
        expect(detail.data.subject_type).toBe('sales.order_confirmation');
        proof.checks.push('MANDATORY_REAL_CLEAN_PNG_BOUND_TO_CANONICAL_ORDER_PENDING');
        const fileState = async () => ({
          attachment: (
            await sql`SELECT to_jsonb(a) row FROM attachments a WHERE a.id=${attachment}`.execute(
              f.db,
            )
          ).rows,
          intake: (
            await sql`SELECT to_jsonb(a) row FROM sales_demo_file_intents a WHERE a.attachment_id=${attachment}`.execute(
              f.db,
            )
          ).rows,
          hash: createHash('sha256')
            .update(
              await f.fileRuntime.get(
                (
                  await sql<{
                    storage_key: string;
                  }>`SELECT storage_key FROM attachments WHERE id=${attachment}`.execute(f.db)
                ).rows[0]!.storage_key,
                { sha256: f.fileInput.sha256, byte_size: f.fileInput.byte_size },
              ),
            )
            .digest('hex'),
        });
        const originalFile = await fileState();
        const instruction = await files.instruction(f.checker, attachment, f.context, request);
        const url = new URL(instruction.download_url, 'http://localhost');
        expect(
          await files.download(
            f.checker,
            attachment,
            Number(url.searchParams.get('until')),
            url.searchParams.get('signature')!,
            f.context,
            request,
          ),
        ).toEqual(f.png);
        proof.checks.push('ASSIGNED_CHECKER_NEW_SUBJECT_DOWNLOADS_EXACT_PNG_BYTES');
        await expect(
          files.instruction(f.checker, attachment, f.context, randomUUID()),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
          files.instruction(
            f.checker,
            attachment,
            { ...f.context, warehouse_id: randomUUID() },
            request,
          ),
        ).rejects.toBeDefined();
        await expect(
          files.download(
            f.cashier,
            attachment,
            Number(url.searchParams.get('until')),
            url.searchParams.get('signature')!,
            f.context,
            request,
          ),
        ).rejects.toBeDefined();
        proof.checks.push('WRONG_ASSIGNMENT_SCOPE_AND_ACTOR_CAPABILITY_DENIED');
        const permissions = (
          await sql<{
            role_id: string;
            permission_id: string;
            effect: string;
          }>`SELECT rp.role_id,rp.permission_id,rp.effect FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.company_id=${f.company} AND p.code='attachment.read' AND EXISTS(SELECT 1 FROM user_roles ur WHERE ur.company_id=rp.company_id AND ur.role_id=rp.role_id AND ur.user_id=${f.checker.userId})`.execute(
            f.db,
          )
        ).rows;
        expect(permissions.length).toBeGreaterThan(0);
        try {
          for (const p of permissions)
            await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${p.role_id} AND permission_id=${p.permission_id}`.execute(
              f.db,
            );
          await expect(
            files.instruction(f.checker, attachment, f.context, request),
          ).rejects.toMatchObject({ status: 403 });
        } finally {
          for (const p of permissions)
            await sql`UPDATE role_permissions SET effect=${p.effect} WHERE company_id=${f.company} AND role_id=${p.role_id} AND permission_id=${p.permission_id}`.execute(
              f.db,
            );
        }
        proof.checks.push('CURRENT_ATTACHMENT_DENY_CLOSES_NEW_SUBJECT_DOWNLOAD');
        try {
          await files.instruction(f.cashier, attachment, f.context);
          proof.observations.push({ name: 'MAKER_PENDING_DOWNLOAD', code: 'ALLOWED' });
        } catch (error) {
          const e = error as { code?: string };
          proof.observations.push({ name: 'MAKER_PENDING_DOWNLOAD', code: e.code ?? 'UNKNOWN' });
          proof.gaps.push('MAKER_PENDING_DOWNLOAD_REJECTED_REQUIRES_CONTRACT_REVIEW');
        }
        await actions.record(f.checker, request, randomUUID(), {
          action: 'REJECT',
          expectedVersion: 1,
          comment: 'Penolakan canonical untuk uji pemulihan dengan lampiran',
        });
        const requestBefore = (
          await sql`SELECT to_jsonb(r) row FROM approval_requests r WHERE id=${request}`.execute(
            f.db,
          )
        ).rows;
        const revised = (await approvals.recover(
          f.cashier,
          randomUUID(),
          order.id,
          {
            expected_version: 2,
            approval_request_id: request,
            resolution: 'REVISE',
            note: 'Revisi eksplisit mempertahankan bukti PNG lama',
          },
          f.context,
        )) as { status: string; version_no: number };
        expect(revised.status).toBe('RETURNED');
        expect(revised.version_no).toBe(3);
        expect(
          (
            await sql`SELECT to_jsonb(r) row FROM approval_requests r WHERE id=${request}`.execute(
              f.db,
            )
          ).rows,
        ).toEqual(requestBefore);
        expect(await fileState()).toEqual(originalFile);
        proof.checks.push('G2_REVISE_PRESERVES_REQUEST_ATTACHMENT_RECEIPT_AND_BYTES');
        const makerInstruction = await files.instruction(f.cashier, attachment, f.context),
          makerUrl = new URL(makerInstruction.download_url, 'http://localhost');
        expect(
          await files.download(
            f.cashier,
            attachment,
            Number(makerUrl.searchParams.get('until')),
            makerUrl.searchParams.get('signature')!,
            f.context,
          ),
        ).toEqual(f.png);
        proof.checks.push('MAKER_RETURNED_DOWNLOADS_SAME_ACCEPTED_BYTES');
        const next = await prepare(3),
          pendingAgain = (await confirm.confirm(
            f.cashier,
            randomUUID(),
            order.id,
            { expected_version: 3, manual_proposal_id: next.id },
            f.context,
          )) as { status: string; version_no: number; approval_request_id: string };
        expect(pendingAgain.status).toBe('PENDING_APPROVAL');
        expect(pendingAgain.version_no).toBe(4);
        expect(pendingAgain.approval_request_id).not.toBe(request);
        const nextInstruction = await files.instruction(
            f.checker,
            attachment,
            f.context,
            pendingAgain.approval_request_id,
          ),
          nextUrl = new URL(nextInstruction.download_url, 'http://localhost');
        expect(
          await files.download(
            f.checker,
            attachment,
            Number(nextUrl.searchParams.get('until')),
            nextUrl.searchParams.get('signature')!,
            f.context,
            pendingAgain.approval_request_id,
          ),
        ).toEqual(f.png);
        expect(await fileState()).toEqual(originalFile);
        expect(
          (
            await sql`SELECT to_jsonb(r) row FROM approval_requests r WHERE id=${request}`.execute(
              f.db,
            )
          ).rows,
        ).toEqual(requestBefore);
        proof.checks.push('NEW_PROPOSAL_REUSES_SAME_PARENT_FILE_WITHOUT_REOPENING_OLD_REQUEST');
        expect(
          (
            await sql`SELECT id FROM stock_reservations WHERE sales_order_id=${order.id}`.execute(
              f.db,
            )
          ).rows,
        ).toHaveLength(0);
        proof.bytesRetained = true;
        proof.result = proof.gaps.length ? 'PASS_WITH_OPEN_OBSERVATION' : 'PASS';
      } finally {
        await writeFile(
          join(output, 'sales-order-approval-file-proof.json'),
          JSON.stringify(proof, null, 2),
          { flag: 'wx' },
        );
        await pg.close();
      }
    },
    90000,
  );
});
