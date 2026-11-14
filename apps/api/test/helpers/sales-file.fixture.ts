import { randomUUID, createHash } from 'node:crypto';

import { sql } from 'kysely';
import type { Database } from '@tbpsr/database';
import { SalesFilesRuntime } from '../../src/modules/sales/sales-files.runtime.js';
import { SalesFileService } from '../../src/modules/sales/sales-file.service.js';
import { ApprovalReadService } from '../../src/modules/approvals/approval-read.service.js';
import { syntheticPng } from './synthetic-png.js';
export { syntheticPng } from './synthetic-png.js';
import { salesManualPriceFixture } from './sales-manual-price.fixture.js';

export async function salesFileFixture(db: Database) {
  const fileRuntime = await SalesFilesRuntime.verifiedDemo(
    db,
    process.env.PRICING_TEST_DATABASE_URL!,
    process.env.LOCAL024_RUN!,
    process.env.TBPSR_DEMO_CLAM_VOLUME!,
  );
  let service: SalesFileService | undefined;
  const f = await salesManualPriceFixture(db, (base) => {
    service = new SalesFileService(
      db,
      base.writer.access,
      base.writer.audit,
      base.writer.outbox,
      base.writer.idempotency,
      new ApprovalReadService(db, base.registry, base.writer.access),
      base.runtime,
      fileRuntime,
    );
    return service;
  });
  for (const code of ['attachment.create', 'attachment.read'])
    await sql`INSERT INTO permissions(id,code,module,action,description,sensitive)
      VALUES(${randomUUID()},${code},'attachment',${code.split('.')[1]!},'Permission fixture ATT Sales',true) ON CONFLICT(code) DO NOTHING`.execute(
      db,
    );
  for (const [role, codes] of [
    [f.cashierRole, ['attachment.create', 'attachment.read']],
    [f.checkerRole, ['attachment.read']],
  ] as const)
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN (${sql.join(codes)}) ON CONFLICT DO NOTHING`.execute(
      db,
    );
  const reason = randomUUID();
  await sql`UPDATE user_sessions SET selected_branch_id=${f.branch},selected_warehouse_id=${f.warehouse},selected_counter_id=${f.counter},version_no=version_no+1 WHERE company_id=${f.company} AND id=${f.checker.sessionId}`.execute(
    db,
  );
  await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,requires_attachment,created_by)
    VALUES(${reason},${f.company},'sales.price','DEMO_FILE_PRICE','Alasan dengan bukti PNG sintetis',true,true,${f.actor.userId})`.execute(
    db,
  );
  const png = syntheticPng(),
    sha256 = createHash('sha256').update(png).digest('hex');
  return {
    ...f,
    fileRuntime,
    salesFiles: service!,
    fileReason: reason,
    png,
    fileInput: {
      file_name: 'bukti-sintetis.png',
      mime_type: 'image/png' as const,
      byte_size: png.length,
      sha256,
    },
  };
}
