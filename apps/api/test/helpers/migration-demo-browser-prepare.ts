import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { sql } from 'kysely';
import { hashPassword } from '@tbpsr/security';
import { createPool, createDatabase, runDatabaseRelease, verifyMigrations } from '@tbpsr/database';
import { customerFixture } from './customer.fixture.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { ReferenceMasterService } from '../../src/modules/reference-master/reference-master.service.js';

// Proses khusus persiapan; semua kredensial sintetis hanya melalui IPC privat.
export async function prepareMigrationDemoBrowser() {
  assert(
    process.send && process.env.TBPSR_DEMO_BROWSER === 'true',
    'Persiapan hanya melalui runner demo',
  );
  const url = new URL(process.env.DATABASE_URL ?? 'https://invalid');
  assert(
    url.hostname === '127.0.0.1' &&
      url.pathname === '/tbpsr_demo_import_' + process.env.TBPSR_DEMO_IMPORT_RUN,
    'Target DEMO terisolasi diperlukan',
  );
  const pool = createPool(url.toString(), { max: 2 });
  const db = createDatabase(pool);
  try {
    const identity = await pool.query<Record<string, string>>(
      "SELECT current_database() AS name,current_setting('server_version') AS version,current_setting('shared_buffers') AS buffers,current_setting('max_connections') AS connections,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full_page_writes,current_setting('synchronous_commit') AS synchronous_commit",
    );
    assert.equal(identity.rows[0].name, url.pathname.slice(1));
    assert.match(identity.rows[0].version, /^17\.9/);
    assert.equal(identity.rows[0].buffers, '32MB');
    assert.equal(identity.rows[0].connections, '20');
    for (const key of ['fsync', 'full_page_writes', 'synchronous_commit'])
      assert.equal(identity.rows[0][key], 'on');
    await runDatabaseRelease(pool);
    await verifyMigrations(pool);
    const f = await customerFixture(db),
      idem = new IdempotencyService();
    const codes = [
      'migration.manage',
      'migration.read',
      'migration.validate',
      'migration.approve',
      'migration.commit',
      'reconciliation.run',
      'attachment.create',
      'attachment.read',
      'report.read',
      'report.generate',
      'approval.request.create',
      'approval.request.read',
      'approval.action.create',
      'master.product.create',
      'master.sku.create',
    ];
    for (const code of codes) {
      await sql`INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES(${randomUUID()},${code},${code.split('.')[0]},${code.split('.').at(-1)},'DEMO sintetis',true) ON CONFLICT(code) DO NOTHING`.execute(
        db,
      );
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code=${code} ON CONFLICT DO NOTHING`.execute(
        db,
      );
    }
    const checkerRole = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by) VALUES(${checkerRole},${f.company},'DEMO_CHECKER','Pemeriksa sintetis',false,${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${f.noPermission.userId},${checkerRole},now()-interval '1 day',${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN('migration.read','migration.approve','approval.request.read','approval.action.create')`.execute(
      db,
    );
    const policy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${policy},${f.company},'migration','migration.batch.approve','COMPANY',${f.company},'{"source_system":"DEMO","import_type":"PRODUCT_SKU"}',now()-interval '1 day',${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${policy},1,${checkerRole},1,false,${f.actor.userId})`.execute(
      db,
    );
    const refs = new ReferenceMasterService(db, f.audit, idem, f.outbox);
    const category = (
      await refs.create('category', f.actor, randomUUID(), {
        code: 'DEMO',
        name: 'Kategori sintetis',
      })
    ).id;
    const unit = (
      await refs.create('unit', f.actor, randomUUID(), {
        code: 'PCS',
        name: 'Buah sintetis',
        dimension: 'COUNT',
        decimal_scale: 0,
      })
    ).id;

    const probe = createServer();
    await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((done) => probe.close(() => done()));
    // Each synthetic company gets a distinct trusted hostname; preserve the global constraint.
    // Chromium resolves .localhost to loopback without changing OS hosts or network settings.
    const host = 'site-approval-' + crypto.randomUUID() + '.localhost',
      origin = `http://${host}:${port}`,
      password = 'Data-contoh-' + crypto.randomUUID();
    const config = f.config;
    const hash = await hashPassword(password, config.password.pepper, config.password.pepperId);
    await sql`UPDATE users SET password_hash=${hash},version_no=version_no+1 WHERE company_id=${f.company} AND id IN (${f.actor.userId},${f.noPermission.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO company_hostnames(id,company_id,hostname,site_type,hostname_type,is_primary,verification_status,verification_method,verified_at,created_by)
    VALUES(${crypto.randomUUID()},${f.company},${host},'OPERATIONS','PRIMARY',true,'VERIFIED','STAGING_SYSTEM',now(),${f.actor.userId})`.execute(
      f.db,
    );

    const source = JSON.stringify({
      schema_version: 1,
      source_system: 'DEMO',
      source_version: '1',
      products: [
        {
          source_record_id: 'DEMO-BROWSER-P1',
          code: 'BROWSER-P1',
          name: 'Produk demo browser',
          category_id: category,
        },
      ],
      skus: [
        {
          source_record_id: 'DEMO-BROWSER-S1',
          product_source_record_id: 'DEMO-BROWSER-P1',
          sku: 'BROWSER-S1',
          base_unit_id: unit,
        },
      ],
    });
    return {
      port,
      origin,
      password,
      maker: f.actor.userId,
      checker: f.noPermission.userId,
      source,
      apiEnvironment: {
        JWT_ISSUER: config.jwt.issuer,
        JWT_AUDIENCE: config.jwt.audience,
        JWT_PRIVATE_KEY_PEM: config.jwt.privateKeyPem,
        JWT_PUBLIC_KEY_PEM: config.jwt.publicKeyPem,
        TOKEN_HMAC_KEY_ID: config.tokenHmac.keyId,
        TOKEN_HMAC_KEY_BASE64: config.tokenHmac.key.toString('base64'),
        ENCRYPTION_KEY_ID: config.encryption.keyId,
        ENCRYPTION_KEY_BASE64: config.encryption.key.toString('base64'),
        PASSWORD_PEPPER_ID: config.password.pepperId,
        PASSWORD_PEPPER: config.password.pepper,
      },
    };
  } finally {
    await db.destroy();
  }
}
export type DemoBrowserFixture = Awaited<ReturnType<typeof prepareMigrationDemoBrowser>>;
