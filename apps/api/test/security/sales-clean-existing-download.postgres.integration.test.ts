import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { createPool, createDatabase } from '@tbpsr/database';
import type { ActorContext } from '../../src/common/contracts.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';
import { SalesFilesRuntime } from '../../src/modules/sales/sales-files.runtime.js';
import { SalesFileService } from '../../src/modules/sales/sales-file.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { ApprovalReadService } from '../../src/modules/approvals/approval-read.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';

describe.skipIf(!process.env.LOCAL025_CLEAN_CLONE_RUN)(
  'LOCAL025-P9 CLEAN existing tanpa scan/grant baru',
  () => {
    it('memverifikasi provenance canonical dan menolak sesi lama melalui layanan normal', async () => {
      const sourceRun = '20261015121321200_788c05',
        address = process.env.PRICING_TEST_DATABASE_URL!;
      const output = process.env.LOCAL025_CLEAN_CLONE_OUTPUT!;
      expect(resolve(output).startsWith(resolve('.local/sales-clean-clone') + '\\')).toBe(true);
      const url = new URL(address);
      expect(url.hostname).toBe('127.0.0.1');
      expect(url.pathname).toBe('/pricing_test_local024_' + sourceRun);
      const source = '.local/local024-native/' + sourceRun;
      const saved = JSON.parse(await readFile(source + '/sales-file-phase-state.json', 'utf8')) as {
        run: string;
        company: string;
        cashier: ActorContext;
        checker: ActorContext;
        context: { branch_id: string; warehouse_id: string; counter_id: string };
        rows: { id: string }[];
      };
      const scanned = JSON.parse(
        await readFile(source + '/sales-file-scanned-phase.json', 'utf8'),
      ) as {
        result: string;
        accepted: { attachment_id: string; order_id: string; sha256: string; byte_size: number };
      };
      expect(saved.run).toBe(sourceRun);
      expect(scanned.result).toBe('PASS');
      const pool = createPool(address),
        db = createDatabase(pool);
      const proof = {
        result: 'FAIL',
        checks: [] as string[],
        blockers: [] as string[],
        sourceRun,
        cloneRun: process.env.LOCAL025_CLEAN_CLONE_RUN,
        canonicalMetadata: false,
        scanCalled: false,
        grantChanged: false,
        assignmentCreated: false,
        sessionChanged: false,
        positiveDownload: false,
        sessionEligibility: [] as { actor: string; eligible: boolean }[],
        negativeErrors: [] as { actor: string; code: string; status: number }[],
        tables: 0,
      };
      try {
        const runtime = await SalesDraftRuntime.verifiedDemo(db, address, sourceRun);
        const filesRuntime = await SalesFilesRuntime.verifiedDemo(
          db,
          address,
          sourceRun,
          'tbpsr_demo_clamav_20261013t053710z_data',
        );
        const access = new AccessPolicyService(db),
          audit = new AuditService(),
          outbox = new OutboxService(),
          idem = new IdempotencyService();
        const service = new SalesFileService(
          db,
          access,
          audit,
          outbox,
          idem,
          new ApprovalReadService(db, new ApprovalSubjectAdapterRegistry(), access),
          runtime,
          filesRuntime,
        );
        const row = (
          await sql<{
            company_id: string;
            storage_key: string;
            file_name: string;
            mime_type: string;
            byte_size: string;
            sha256: string;
            classification: string;
            owning_type: string;
            owning_id: string;
            sales_order_id: string;
            status: string;
            evidence_same: boolean;
            scan_evidence_json: {
              provider: string;
              engine_version: string;
              result: string;
              definition_version: string;
              scanned_at: string;
              definition_built_at: string;
            };
          }>`SELECT a.company_id,a.storage_key,a.file_name,a.mime_type,a.byte_size::text,a.sha256,a.classification,a.owning_type,a.owning_id,f.sales_order_id,f.status,(a.accepted_evidence_json=f.scan_evidence_json) evidence_same,f.scan_evidence_json FROM attachments a JOIN sales_demo_file_intents f ON f.company_id=a.company_id AND f.attachment_id=a.id WHERE a.company_id=${saved.company} AND a.id=${scanned.accepted.attachment_id} AND a.deleted_at IS NULL`.execute(
            db,
          )
        ).rows[0]!;
        expect(row).toBeDefined();
        expect(row.status).toBe('CLEAN');
        expect(row.evidence_same).toBe(true);
        expect(row.owning_type).toBe('sales_order');
        expect(row.owning_id).toBe(scanned.accepted.order_id);
        expect(row.sales_order_id).toBe(row.owning_id);
        expect(saved.rows.some((o) => o.id === row.owning_id)).toBe(true);
        expect(row.sha256).toBe(scanned.accepted.sha256);
        expect(Number(row.byte_size)).toBe(74);
        expect(row.scan_evidence_json.provider).toBe('ClamAV');
        expect(row.scan_evidence_json.engine_version).toBe('1.5.4');
        expect(row.scan_evidence_json.result).toBe('CLEAN');
        expect(
          Date.parse(row.scan_evidence_json.scanned_at) -
            Date.parse(row.scan_evidence_json.definition_built_at),
        ).toBeLessThanOrEqual(86400000);
        const tables = (
          await sql<{
            table_name: string;
          }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
            db,
          )
        ).rows.map((r) => r.table_name);
        proof.tables = tables.length;
        const digest = async () => {
          const result: Record<string, string> = {};
          for (const t of tables) {
            const q = await sql<{
              hash: string;
            }>`SELECT md5(coalesce(string_agg(to_jsonb(r)::text,E'\n' ORDER BY to_jsonb(r)::text),'')) hash FROM ${sql.table(t)} r`.execute(
              db,
            );
            result[t] = q.rows[0]!.hash;
          }
          return result;
        };
        const before = await digest();
        const evidence = await service.inspect(row);
        expect(evidence?.accepted).toBe(true);
        expect(evidence?.scan).toBe('CLEAN');
        expect(createHash('sha256').update(evidence!.bytes).digest('hex')).toBe(row.sha256);
        proof.canonicalMetadata = true;
        proof.checks.push('EXISTING_CLEAN_METADATA_RECEIPT_PARENT_COMPANY_BYTES_VALID_NO_RESCAN');
        for (const [name, actor] of [
          ['maker', saved.cashier],
          ['checker', saved.checker],
        ] as const) {
          const live = (
            await sql<{
              eligible: boolean;
            }>`SELECT EXISTS(SELECT 1 FROM users u JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id WHERE u.company_id=${actor.companyId} AND u.id=${actor.userId} AND u.active AND u.account_status='ACTIVE' AND u.deleted_at IS NULL AND s.id=${actor.sessionId} AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL AND s.idle_expires_at>now() AND s.absolute_expires_at>now()) eligible`.execute(
              db,
            )
          ).rows[0]!.eligible;
          proof.sessionEligibility.push({ actor: name, eligible: live });
        }
        const maker = proof.sessionEligibility.find((s) => s.actor === 'maker')!;
        if (!maker.eligible) {
          let caught = false;
          try {
            await service.instruction(saved.cashier, scanned.accepted.attachment_id, saved.context);
          } catch (error) {
            const e = error as { code: string; status: number };
            proof.negativeErrors.push({ actor: 'maker', code: e.code, status: e.status });
            expect(e.status).toBe(401);
            caught = true;
          }
          expect(caught).toBe(true);
          proof.checks.push('NORMAL_DOWNLOAD_INSTRUCTION_REJECTS_EXPIRED_OR_REVOKED_MAKER_SESSION');
          proof.blockers.push(
            'Sesi maker existing kedaluwarsa/dicabut; tidak memperpanjang atau mengganti kredensial aplikasi untuk uji positif tanpa otoritas yang sah.',
          );
        } else {
          const instruction = await service.instruction(
              saved.cashier,
              scanned.accepted.attachment_id,
              saved.context,
            ),
            link = new URL(instruction.download_url, 'http://localhost');
          const bytes = await service.download(
            saved.cashier,
            scanned.accepted.attachment_id,
            Number(link.searchParams.get('until')),
            link.searchParams.get('signature')!,
            saved.context,
          );
          expect(createHash('sha256').update(bytes).digest('hex')).toBe(row.sha256);
          proof.positiveDownload = true;
          proof.checks.push('EXISTING_AUTHORIZED_MAKER_DOWNLOADS_SAME_BYTES');
        }
        await expect(
          service.instruction(saved.cashier, randomUUID(), saved.context),
        ).rejects.toMatchObject({ status: 404 });
        proof.checks.push('UNKNOWN_FILE_REMAINS_SCOPED_NOT_FOUND');
        const order = (
          await sql<{
            status: string;
            version_no: number;
          }>`SELECT status,version_no FROM sales_orders WHERE company_id=${saved.company} AND id=${row.owning_id}`.execute(
            db,
          )
        ).rows[0]!;
        const orderPermission = await access.hasPermission(saved.checker, 'sales.order.approve');
        const existingBindings = (
          await sql<{
            count: string;
          }>`SELECT count(*)::text count FROM approval_requests WHERE company_id=${saved.company} AND subject_type='sales.order_confirmation'`.execute(
            db,
          )
        ).rows[0]!.count;
        await writeFile(
          join(output, 'canonical-provenance.json'),
          JSON.stringify(
            {
              sourceRun,
              order,
              attachmentId: scanned.accepted.attachment_id,
              parentMatches: true,
              companyMatches: true,
              sha256: row.sha256,
              byteSize: Number(row.byte_size),
              scanReceipt: row.scan_evidence_json,
              checkerHasOrderApprove: orderPermission,
              existingOrderSubjectRequests: Number(existingBindings),
            },
            null,
            2,
          ),
          { flag: 'wx' },
        );
        if (!orderPermission || existingBindings === '0')
          proof.blockers.push(
            'Subject order baru belum mempunyai izin/assignment existing pada dataset ini; tidak menambah grant atau mengarang request.',
          );
        if (!proof.positiveDownload) {
          expect(await digest()).toEqual(before);
          proof.checks.push('ALL_PUBLIC_TABLES_UNCHANGED_NO_NEW_GRANT_SESSION_ASSIGNMENT_OR_AUDIT');
        }
        proof.result = proof.blockers.length
          ? 'PASS_PROVENANCE_AND_NEGATIVE_AUTH_POSITIVE_BLOCKED'
          : 'PASS';
      } finally {
        await writeFile(
          join(output, 'clean-existing-download-proof.json'),
          JSON.stringify(proof, null, 2),
          { flag: 'wx' },
        );
        await db.destroy();
      }
    }, 60000);
  },
);
