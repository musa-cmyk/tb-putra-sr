import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { committedMigrationsDirectory, createPool } from '../src/index.js';
import { runMigrations } from '../src/migrate.js';
// @ts-expect-error plain ESM script without types
import { resetDemoDatabase } from '../../../infra/demo/reset-demo.mjs';

// DEMO-RESET-1 on a throwaway database: drops every application object, keeps extensions, and the
// committed migrations apply again from scratch afterwards.
const runNative = process.env.RUN_POSTGRES_INTEGRATION === 'true';

describe.skipIf(!runNative)('DEMO-RESET-1 PostgreSQL reset of the demo database', () => {
  const name = `reset_demo_${randomUUID().slice(0, 8)}`;
  let admin: Client;
  let url: string;

  beforeAll(async () => {
    const base = process.env.DATABASE_URL;
    if (!base) throw new Error('DATABASE_URL is required');
    admin = new Client({ connectionString: base });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    const parsed = new URL(base);
    parsed.pathname = `/${name}`;
    url = parsed.toString();
  });

  afterAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  it('empties the public schema, keeps extensions, and migrates again', async () => {
    const pool = createPool(url);
    const first = await runMigrations(pool, committedMigrationsDirectory());
    expect(first.length).toBeGreaterThan(100);
    await pool.query(`INSERT INTO companies(id,code,name) VALUES ($1,'RST','Reset')`, [
      randomUUID(),
    ]);
    await pool.end();

    const client = new Client({ connectionString: url });
    await client.connect();
    const { before, after } = await resetDemoDatabase(client);
    expect(before.tables).toBeGreaterThan(100);
    expect(after).toEqual({ tables: 0, functions: 0 });
    const left = await client.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S')`,
    );
    expect(left.rows[0].n).toBe(0);
    const extension = await client.query(
      `SELECT count(*)::int AS n FROM pg_extension WHERE extname='btree_gist'`,
    );
    expect(extension.rows[0].n).toBe(1);
    await client.end();

    const again = createPool(url);
    expect((await runMigrations(again, committedMigrationsDirectory())).length).toBe(first.length);
    await again.end();
  });
});
