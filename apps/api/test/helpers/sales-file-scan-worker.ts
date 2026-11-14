import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createPool, createDatabase, verifyMigrations } from '@tbpsr/database';
import { sql } from 'kysely';
import { prepareSalesScanPhase } from './sales-scan-phase.js';
import { recordSalesScanEvidence } from './sales-scan-evidence.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';
import { SalesFilesRuntime } from '../../src/modules/sales/sales-files.runtime.js';
import { SalesFileService } from '../../src/modules/sales/sales-file.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { ApprovalReadService } from '../../src/modules/approvals/approval-read.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';

const run = process.env.LOCAL024_RUN!,
  output = process.env.LOCAL024_OUTPUT!,
  address = process.env.PRICING_TEST_DATABASE_URL!;
assert.equal(process.env.ATT_SALES_PHASE, 'scan');
assert.match(run, /^\d{17}_[a-f0-9]{6}$/);
assert.equal(resolve(output), resolve(process.cwd(), '.local/local024-native', run));
assert.equal(process.env.PRICING_TEST_DISPOSABLE, 'true');
const url = new URL(address);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.pathname, '/pricing_test_local024_' + run);
const pool = createPool(address),
  db = createDatabase(pool);
const proof = {
  run,
  result: 'FAIL',
  browserLoaded: false,
  vitestLoaded: false,
  phase: 'ownership',
  errorCode: '',
  status: 0,
};
try {
  // Runtime memeriksa nama DB, loopback dan purpose/run sebelum mutasi apa pun.
  const runtime = await SalesDraftRuntime.verifiedDemo(db, address, run);
  proof.phase = 'migration-verification';
  await verifyMigrations(pool);
  const files = await SalesFilesRuntime.verifiedDemo(
    db,
    address,
    run,
    process.env.TBPSR_DEMO_CLAM_VOLUME!,
  );
  const uploaded = JSON.parse(
    await readFile(join(output, 'sales-file-uploaded-phase.json'), 'utf8'),
  ) as { run: string; intakeId: string };
  assert.equal(uploaded.run, run);
  const row = (
    await sql<{
      company_id: string;
      created_by: string;
      maker_session_id: string;
      maker_security_epoch: number;
    }>`SELECT company_id,created_by,maker_session_id,maker_security_epoch FROM sales_demo_file_intents WHERE id=${uploaded.intakeId} AND status='QUEUED'`.execute(
      db,
    )
  ).rows[0];
  assert.ok(row);
  const access = new AccessPolicyService(db),
    registry = new ApprovalSubjectAdapterRegistry();
  const service = new SalesFileService(
    db,
    access,
    new AuditService(),
    new OutboxService(),
    new IdempotencyService(),
    new ApprovalReadService(db, registry, access),
    runtime,
    files,
  );
  proof.phase = 'capacity';
  await prepareSalesScanPhase();
  proof.phase = 'process';
  const accepted = await service.process(
    {
      companyId: row.company_id,
      userId: row.created_by,
      sessionId: row.maker_session_id,
      securityEpoch: row.maker_security_epoch,
      requestId: randomUUID(),
    },
    uploaded.intakeId,
  );
  assert.equal(accepted.status, 'CLEAN');
  proof.phase = 'container-evidence';
  await recordSalesScanEvidence(run, output);
  await writeFile(
    join(output, 'sales-file-scanned-phase.json'),
    JSON.stringify({ run, intakeId: uploaded.intakeId, accepted, result: 'PASS' }, null, 2),
    { flag: 'wx' },
  );
  proof.result = 'PASS';
} catch (error) {
  const diagnostic = error as { code?: unknown; status?: unknown };
  proof.errorCode =
    typeof diagnostic.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(diagnostic.code)
      ? diagnostic.code
      : 'UNCLASSIFIED';
  proof.status = typeof diagnostic.status === 'number' ? diagnostic.status : 0;
  process.exitCode = 1;
  console.error(
    'Fase scanner belum lulus; guard atau pemeriksaan aktual menolak. Tidak ada detail koneksi dicetak.',
  );
} finally {
  await db.destroy();
  await writeFile(join(output, 'sales-file-worker-proof.json'), JSON.stringify(proof, null, 2));
}
