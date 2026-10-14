import '../../apps/api/node_modules/reflect-metadata/Reflect.js';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createPool, createDatabase } from '../../packages/database/dist/index.js';
import { StockReportService } from '../../apps/api/dist/modules/stock-demo-report/stock-report.service.js';
import { StockFilesRuntime } from '../../apps/api/dist/modules/stock-demo-report/stock-files.runtime.js';
import { AccessPolicyService } from '../../apps/api/dist/modules/identity-access/access-policy.service.js';
import { AuditService } from '../../apps/api/dist/modules/audit/audit.service.js';
import { OutboxService } from '../../apps/api/dist/modules/outbox/outbox.service.js';
import { IdempotencyService } from '../../apps/api/dist/modules/idempotency/idempotency.service.js';
const address = new URL(process.env.DATABASE_URL);
assert.equal(address.hostname, '127.0.0.1');
assert.equal(address.pathname, '/tbpsr_demo_stock_' + process.env.TBPSR_DEMO_STOCK_RUN);
assert.match(process.env.TBPSR_DEMO_STOCK_RUN, /_r\d{6}$/);
const pool = createPool(address.toString(), { max: 2 });
pool.on('error', () => {});
const db = createDatabase(pool),
  files = new StockFilesRuntime(),
  service = new StockReportService(
    db,
    new AccessPolicyService(db),
    new AuditService(),
    new OutboxService(),
    new IdempotencyService(),
    files,
  );
let result = { result: 'FAIL' };
try {
  const j = (
    await pool.query(
      "SELECT * FROM report_jobs WHERE report_code='INVENTORY_STOCK_QUANTITY_V1' AND status='COMPLETED' ORDER BY created_at DESC LIMIT 1",
    )
  ).rows[0];
  assert(j);
  const actor = {
    companyId: j.company_id,
    userId: j.requested_by,
    sessionId: j.request_session_id,
    securityEpoch: j.request_security_epoch,
    requestId: randomUUID(),
  };
  const instruction = await service.downloadInstruction(actor, j.output_attachment_id),
    url = new URL(instruction.download_url, 'http://localhost'),
    bytes = (
      await service.download(
        actor,
        j.output_attachment_id,
        Number(url.searchParams.get('until')),
        url.searchParams.get('signature'),
      )
    ).bytes;
  assert.equal(createHash('sha256').update(bytes).digest('hex'), j.source_snapshot_json.sha256);
  let denied = false;
  try {
    await service.downloadInstruction(
      { ...actor, sessionId: randomUUID() },
      j.output_attachment_id,
    );
  } catch (e) {
    denied = e.status === 401;
  }
  assert(denied);
  const location = j.source_snapshot_json.source_locations.find((l) => l.warehouse_id);
  assert(location);
  await pool.query(
    "INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES($1,$2,'WAREHOUSE',$3,'DENY',$2)",
    [actor.companyId, actor.userId, location.warehouse_id],
  );
  try {
    let blocked = false;
    try {
      await service.downloadInstruction(actor, j.output_attachment_id);
    } catch (e) {
      blocked = [403, 404].includes(e.status);
    }
    assert(blocked);
  } finally {
    await pool.query(
      "DELETE FROM user_scopes WHERE company_id=$1 AND user_id=$2 AND scope_type='WAREHOUSE' AND scope_id=$3 AND effect='DENY'",
      [actor.companyId, actor.userId, location.warehouse_id],
    );
  }
  result = {
    result: 'PASS',
    bytesHash: j.source_snapshot_json.sha256,
    jobId: j.id,
    validDownload: true,
    invalidSessionDenied: true,
    revokedLocationDenied: true,
    positiveScanRepeated: false,
  };
} catch (e) {
  result = { result: 'FAIL', errorName: e.name, code: e.code ?? null };
  process.exitCode = 1;
} finally {
  await db.destroy().catch(() => {});
  await pool.end().catch(() => {});
  console.log(JSON.stringify(result));
}
