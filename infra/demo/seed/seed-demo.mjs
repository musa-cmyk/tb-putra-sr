#!/usr/bin/env node
// Online demo seed (DEMO-ONLINE-1, stage B). Run inside the running demo container:
//   docker exec tbpsr-demo node infra/demo/seed/seed-demo.mjs
// Idempotent: a rerun replays existing records. New demo passwords are written once to a private
// file (never to stdout or logs); DEMO_RESET_PASSWORDS=1 issues new ones. DEMO_ACCOUNT_PASSWORD gives
// every demo account except admin the same Owner-chosen password, on every run.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { client } from './http.mjs';
import {
  fixedDemoPassword,
  seedAccounts,
  withSeedAuthority,
  withSeedChecker,
} from './accounts.mjs';
import { approver, seedCatalog } from './catalog.mjs';
import { seedConfiguration } from './config.mjs';
import { seedBranches } from './branches.mjs';
import { seedProductPhotos } from './photos.mjs';
import { seedOperationsHostnames, seedPublicHostname } from './public-host.mjs';

const root = new URL('../../../', import.meta.url);
const env = { ...process.env };
const fail = (message) => {
  process.stderr.write(`Demo seed: ${message}\n`);
  process.exit(1);
};
for (const name of ['DATABASE_URL', 'PASSWORD_PEPPER', 'BOOTSTRAP_ADMIN_PASSWORD'])
  if (!env[name]) fail(`missing environment ${name}`);
if ((env.APP_ENV ?? 'staging') !== 'staging') fail('APP_ENV must be staging for the online demo');
const host = (env.DEMO_HOSTNAME ?? env.RENDER_EXTERNAL_HOSTNAME ?? '').toLowerCase();
if (!host) fail('missing DEMO_HOSTNAME');
env.PASSWORD_PEPPER_ID ??= 'demo-pepper-1';
try {
  fixedDemoPassword(env);
} catch (error) {
  fail(error.message);
}
const output = env.DEMO_SEED_OUTPUT ?? '/tmp/tbpsr-demo-akun.txt';
let url = env.DATABASE_URL;
if (/^postgres(ql)?:\/\/[^/]*\.supabase\.com[:/]/.test(url) && !url.includes('sslmode='))
  url += `${url.includes('?') ? '&' : '?'}sslmode=require&uselibpqcompat=true`;

const { sql } = await import(
  pathToFileURL(createRequire(new URL('packages/database/package.json', root)).resolve('kysely'))
    .href
);
const database = await import(new URL('packages/database/dist/index.js', root).href);
const { hashPassword, verifyPassword } = await import(
  new URL('packages/security/dist/index.js', root).href
);
const pool = database.createPool(url, { max: 2 });
const db = database.createDatabase(pool);
const log = (message) => process.stdout.write(`Demo seed: ${message}\n`);

const api = client({ base: `http://127.0.0.1:${env.DEMO_API_PORT ?? '4000'}`, host });
try {
  const registered = (
    await sql`SELECT h.company_id FROM company_hostnames h
      WHERE lower(h.hostname)=${host} AND h.active AND h.site_type='OPERATIONS'`.execute(db)
  ).rows;
  if (registered.length !== 1) fail(`hostname ${host} is not the registered demo hostname`);
  // Sessions left by an interrupted earlier seed run would hit the per-user session limit.
  await sql`UPDATE user_sessions SET status='REVOKED',revoked_at=statement_timestamp(),revocation_reason='demo seed restart',
      version_no=version_no+1
    WHERE company_id=${registered[0].company_id}::uuid AND client_name='demo-seed' AND status='ACTIVE'`.execute(
    db,
  );
  const company = registered[0].company_id;
  const adminRow = (
    await sql`SELECT id FROM users WHERE company_id=${company}::uuid
      AND username=${env.BOOTSTRAP_ADMIN_USERNAME ?? 'admin'} AND account_status='ACTIVE'`.execute(
      db,
    )
  ).rows[0];
  if (!adminRow) fail('bootstrap admin not found or not active');
  api.useCompany(company);
  env.adminUserId = adminRow.id;
  const me = { user: { id: adminRow.id } };
  const security = { hashPassword, verifyPassword, appendAuditLog: database.appendAuditLog };
  const result = await withSeedAuthority(
    { db, sql, company, adminUserId: me.user.id, security, log },
    async () => {
      // A fresh session sees the temporary authority; old seed sessions are ended first.
      const relogin = async () => {
        await api.logoutAll();
        return api.login(
          env.BOOTSTRAP_ADMIN_USERNAME ?? 'admin',
          env.BOOTSTRAP_ADMIN_PASSWORD,
          'admin',
        );
      };
      const owner = await relogin();
      // Each new password is written the moment it is set, so a later failure never loses it.
      const onCredential = (c) => {
        if (!existsSync(output))
          writeFileSync(
            output,
            `Akun demo TB Putra SR — https://${host}\nSimpan di tempat aman, lalu hapus file ini.\n\n`,
            { mode: 0o600 },
          );
        appendFileSync(
          output,
          `${c.label.padEnd(10)} username: ${c.username}   password: ${c.password}\n`,
        );
      };
      const accounts = await seedAccounts({
        api,
        db,
        sql,
        admin: owner,
        relogin,
        company,
        log,
        env,
        security,
        onCredential,
      });
      const maker = accounts.token;
      await seedPublicHostname({
        api,
        admin: () => maker,
        hostname: env.DEMO_PUBLIC_HOSTNAME,
        log,
        db,
        sql,
        company,
        adminUserId: env.adminUserId,
        security,
      });
      await seedOperationsHostnames({
        api,
        admin: () => maker,
        hostnames: env.DEMO_OPERATIONS_HOSTNAMES,
        log,
        db,
        sql,
        company,
        adminUserId: env.adminUserId,
        security,
      });
      const place = (
        await sql`SELECT w.id AS warehouse, l.id AS location FROM warehouses w
          JOIN stock_locations l ON l.company_id=w.company_id AND l.warehouse_id=w.id
          WHERE w.company_id=${company}::uuid AND w.active AND l.active
          ORDER BY w.created_at, l.created_at LIMIT 1`.execute(db)
      ).rows[0];
      if (!place) throw new Error('gudang/lokasi stok hasil bootstrap tidak ditemukan');
      await withSeedChecker(
        { api, db, sql, admin: () => maker, company, security, env, log },
        async (checker) => {
          const catalog = await seedCatalog({
            api,
            maker: () => maker,
            approve: approver(api, checker),
            company,
            warehouse: place.warehouse,
            location: place.location,
            log,
          });
          await seedProductPhotos({ api, maker: () => maker, products: catalog.products, log });
          await seedConfiguration({
            api,
            db,
            sql,
            maker: () => maker,
            approve: approver(api, checker),
            company,
            env,
            security,
            log,
          });
          await seedBranches(
            {
              api,
              db,
              sql,
              maker: () => maker,
              approve: approver(api, checker),
              company,
              env,
              security,
              log,
            },
            {
              catalog,
              accounts: { ...accounts, admin: () => maker },
              onCredential,
            },
          );
        },
      );
      return accounts;
    },
  );
  if (result.credentials.length)
    log(`password akun baru ditulis ke ${output} (${result.credentials.length} akun)`);
  else log('tidak ada password baru (akun sudah aktif)');
  log('SELESAI');
} catch (error) {
  process.stderr.write(
    `Demo seed: GAGAL — ${error instanceof Error ? error.message : 'unknown error'}\n`,
  );
  process.exitCode = 1;
} finally {
  await api.logoutAll();
  await pool.end();
}
