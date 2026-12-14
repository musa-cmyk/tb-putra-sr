#!/usr/bin/env node
// DEMO-RESET-1 (Owner 2026-12-14): empties the ONLINE DEMO database so test imports and demo
// transactions can be thrown away. Demo only: production never runs this, and the script refuses
// anything but APP_ENV=staging plus an explicit confirmation phrase. Run inside the demo container:
//
//   docker exec -e DEMO_RESET_CONFIRM=HAPUS-SEMUA-DATA-DEMO tbpsr-demo node infra/demo/reset-demo.mjs
//   docker restart tbpsr-demo        (database release + bootstrap run again on start)
//   docker exec -e DEMO_PUBLIC_HOSTNAME=... -e DEMO_RESET_PASSWORDS=1 tbpsr-demo \
//     node infra/demo/seed/seed-demo.mjs
//
// It drops every application object in the public schema (tables, views, sequences, types,
// functions) in one transaction. Extensions and every other schema (Supabase's own auth, storage,
// ...) are left alone. Nothing is printed but object counts.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export const CONFIRM_PHRASE = 'HAPUS-SEMUA-DATA-DEMO';

/** Throws (with a plain Indonesian reason, no values) unless the reset is clearly intended. */
export function assertResetAllowed(env) {
  if (env.APP_ENV !== 'staging') throw new Error('APP_ENV harus staging; reset hanya untuk demo');
  if (env.DEMO_RESET_CONFIRM !== CONFIRM_PHRASE)
    throw new Error(`isi DEMO_RESET_CONFIRM=${CONFIRM_PHRASE} untuk benar-benar menghapus`);
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL belum diisi');
}

// Every object in public that is not part of an extension, most dependent kinds first; CASCADE
// takes care of foreign keys, triggers and indexes.
const DROP_SQL = `
DO $reset$
DECLARE item record;
BEGIN
  FOR item IN
    SELECT c.relname AS name, c.relkind AS kind FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm', 'r', 'p', 'S', 'f')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
                      AND d.objid = c.oid AND d.deptype = 'e')
      AND NOT (c.relkind = 'S' AND EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid =
               'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i')))
      AND NOT (c.relkind IN ('r', 'p') AND c.relispartition)
  LOOP
    EXECUTE format(
      CASE item.kind WHEN 'v' THEN 'DROP VIEW IF EXISTS public.%I CASCADE'
                     WHEN 'm' THEN 'DROP MATERIALIZED VIEW IF EXISTS public.%I CASCADE'
                     WHEN 'S' THEN 'DROP SEQUENCE IF EXISTS public.%I CASCADE'
                     WHEN 'f' THEN 'DROP FOREIGN TABLE IF EXISTS public.%I CASCADE'
                     ELSE 'DROP TABLE IF EXISTS public.%I CASCADE' END, item.name);
  END LOOP;
  FOR item IN
    SELECT p.oid::regprocedure::text AS signature, p.prokind AS kind FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass
                      AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format(CASE item.kind WHEN 'p' THEN 'DROP PROCEDURE IF EXISTS %s CASCADE'
                                  WHEN 'a' THEN 'DROP AGGREGATE IF EXISTS %s CASCADE'
                                  ELSE 'DROP FUNCTION IF EXISTS %s CASCADE' END, item.signature);
  END LOOP;
  FOR item IN
    SELECT t.typname AS name FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typtype IN ('e', 'd', 'c', 'r', 'm')
      AND (t.typtype <> 'c' OR EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid
                                        AND c.relkind = 'c'))
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass
                      AND d.objid = t.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('DROP TYPE IF EXISTS public.%I CASCADE', item.name);
  END LOOP;
END
$reset$;`;

const COUNT_SQL = `
SELECT
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
                      AND d.objid = c.oid AND d.deptype = 'e'))::int AS tables,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass
                      AND d.objid = p.oid AND d.deptype = 'e'))::int AS functions`;

/** Drops the demo's application objects on one pg client, in one transaction. */
export async function resetDemoDatabase(client) {
  const before = (await client.query(COUNT_SQL)).rows[0];
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '15s'");
    await client.query(DROP_SQL);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
  const after = (await client.query(COUNT_SQL)).rows[0];
  return { before, after };
}

async function main() {
  try {
    assertResetAllowed(process.env);
  } catch (error) {
    process.stderr.write(`Demo reset: DIBATALKAN — ${error.message}\n`);
    process.exit(1);
  }
  const root = new URL('../../', import.meta.url);
  const require = createRequire(new URL('packages/database/package.json', root));
  const { Client } = require('pg');
  let url = process.env.DATABASE_URL;
  if (/^postgres(ql)?:\/\/[^/]*\.supabase\.com[:/]/u.test(url) && !url.includes('sslmode='))
    url += (url.includes('?') ? '&' : '?') + 'sslmode=require&uselibpqcompat=true';
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { before, after } = await resetDemoDatabase(client);
    process.stdout.write(
      `Demo reset: SELESAI — tabel ${before.tables} → ${after.tables}, fungsi ${before.functions} → ${after.functions}.\n` +
        'Demo reset: lanjutkan dengan "docker restart tbpsr-demo", tunggu READY, lalu jalankan seed.\n',
    );
  } finally {
    await client.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
