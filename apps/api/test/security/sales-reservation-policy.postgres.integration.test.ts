import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesReservationFixture } from '../helpers/sales-reservation.fixture.js';
import type { SalesReservationPolicyRow } from '../../src/modules/sales/sales-reservation-policy.service.js';
describe.skipIf(!process.env.LOCAL024_RUN)(
  'L025-RSV-01 konfigurasi reservasi tanpa default usaha',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>,
      f: Awaited<ReturnType<typeof salesReservationFixture>>,
      tables: string[] = [],
      active: SalesReservationPolicyRow;
    const checks: string[] = [];
    const snap = async () => {
      const r: Record<string, unknown[]> = {};
      for (const t of tables)
        r[t] = (
          await sql`SELECT to_jsonb(t) row FROM ${sql.table(t)} t ORDER BY to_jsonb(t)::text`.execute(
            f.db,
          )
        ).rows;
      return r;
    };
    const reject = async (work: () => Promise<unknown>, code: string) => {
      const before = await snap();
      await expect(work()).rejects.toMatchObject({ code });
      expect(await snap()).toEqual(before);
    };
    beforeAll(async () => {
      pg = await local024Postgres();
      f = await salesReservationFixture(pg.database);
      tables = (
        await sql<{
          table_name: string;
        }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
          f.db,
        )
      ).rows.map((r) => r.table_name);
    }, 60000);
    afterAll(async () => {
      try {
        if (process.env.LOCAL024_OUTPUT)
          await writeFile(
            join(process.env.LOCAL024_OUTPUT, 'sales-reservation-policy-proof.json'),
            JSON.stringify(
              {
                result: checks.length === 8 ? 'PASS' : 'FAIL',
                checks,
                tables: tables.length,
                syntheticOnly: true,
                businessDefaultsSeeded: false,
                clientDemoActivated: false,
              },
              null,
              2,
            ),
          );
      } finally {
        await pg?.close();
      }
    });
    it('01 config kosong tidak memilih mode/timing otomatis dan tidak menulis efek', async () => {
      await reject(() => f.resolveReservationPolicy(), 'DEPENDENCY_UNAVAILABLE');
      checks.push('ABSENT_CONFIGURATION_FAIL_CLOSED_NO_EFFECT');
    });
    it('02 input lengkap wajib; scope, backdate dan kasir tanpa permission ditolak', async () => {
      for (const change of [
        { timing: 'ON_POST' },
        { expiry_mode: 'FIXED_DURATION', expiry_seconds: null },
        { expiry_mode: 'MANUAL_RELEASE', expiry_seconds: 60 },
        { expiry_mode: 'FIXED_DURATION', expiry_seconds: 0 },
      ]) {
        const before = await snap();
        await expect(
          f.policy.create(f.actor, randomUUID(), f.policyInput(change)),
        ).rejects.toThrow();
        expect(await snap()).toEqual(before);
      }
      await reject(() => f.policy.create(f.cashier, randomUUID(), f.policyInput()), 'FORBIDDEN');
      await reject(
        () => f.policy.create(f.actor, randomUUID(), f.policyInput({ scope_id: randomUUID() })),
        'SCOPE_FORBIDDEN',
      );
      await reject(
        () =>
          f.policy.create(
            f.actor,
            randomUUID(),
            f.policyInput({ effective_from: new Date(Date.now() - 1000).toISOString() }),
          ),
        'VALIDATION_FAILED',
      );
      checks.push('STRICT_INPUT_SCOPE_PERMISSION_NO_DEFAULT_EXPIRY');
    });
    it('03 draft config replay tidak aktif, SQL activation tanpa F0-B ditolak', async () => {
      const input = f.policyInput(),
        key = randomUUID(),
        row = await f.policy.create(f.actor, key, input);
      expect(row).toMatchObject({
        active: false,
        version_no: 1,
        expiry_mode: 'MANUAL_RELEASE',
        expiry_seconds: null,
      });
      const before = await snap();
      expect(await f.policy.create(f.actor, key, input)).toEqual(row);
      expect(await snap()).toEqual(before);
      await reject(() => f.resolveReservationPolicy(), 'DEPENDENCY_UNAVAILABLE');
      await reject(
        () =>
          sql`UPDATE sales_reservation_policies SET active=true,version_no=2 WHERE id=${row.id}`.execute(
            f.db,
          ),
        '23514',
      );
      checks.push('DRAFT_REPLAY_NOT_EFFECTIVE_DIRECT_SQL_BLOCKED');
    });
    it('04 aktivasi canonical independen mengikat snapshot efektif dan tidak memberi stok', async () => {
      const row = await f.policy.create(
        f.actor,
        randomUUID(),
        f.policyInput({ effective_from: new Date(Date.now() + 5000).toISOString() }),
      );
      const req = await f.policy.propose(
        f.actor,
        randomUUID(),
        row.id,
        1,
        true,
        'Aktivasi data uji',
        f.requests,
      );
      await expect(
        f.actions.record(f.actor, req.id, randomUUID(), { action: 'APPROVE', expectedVersion: 1 }),
      ).rejects.toThrow();
      const stockBefore = (
        await sql`SELECT to_jsonb(b) row FROM stock_balances b ORDER BY sku_id,stock_location_id`.execute(
          f.db,
        )
      ).rows;
      await f.actions.record(f.checker, req.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      active = await f.db.transaction().execute((trx) => f.policy.row(trx, f.actor, row.id));
      expect(active).toMatchObject({ active: true, version_no: 2, approval_request_id: req.id });
      await reject(() => f.resolveReservationPolicy(), 'DEPENDENCY_UNAVAILABLE');
      const wait = new Date(active.effective_from).getTime() - Date.now() + 30;
      if (wait > 0) await new Promise((done) => setTimeout(done, wait));
      expect(await f.resolveReservationPolicy()).toMatchObject({
        id: active.id,
        timing: 'ON_CONFIRM',
        expiry_mode: 'MANUAL_RELEASE',
        expiry_seconds: null,
        approval_request_id: req.id,
      });
      expect(
        (
          await sql`SELECT to_jsonb(b) row FROM stock_balances b ORDER BY sku_id,stock_location_id`.execute(
            f.db,
          )
        ).rows,
      ).toEqual(stockBefore);
      checks.push('CANONICAL_INDEPENDENT_EFFECTIVE_CONFIGURATION_NO_STOCK');
    }, 15000);
    it('05 konfigurasi aktif immutable dan overlap ditolak tanpa efek', async () => {
      await reject(
        () =>
          sql`UPDATE sales_reservation_policies SET expiry_mode='FIXED_DURATION',expiry_seconds=1,version_no=version_no+1 WHERE id=${active.id}`.execute(
            f.db,
          ),
        '23514',
      );
      const row = await f.policy.create(f.actor, randomUUID(), f.policyInput());
      await reject(
        () =>
          f.policy.propose(f.actor, randomUUID(), row.id, 1, true, 'Overlap fixture', f.requests),
        'STATE_CONFLICT',
      );
      checks.push('ACTIVE_POLICY_IMMUTABLE_OVERLAP_NO_EFFECT');
    });
    it('06 maker DENY dan sesi lama tidak bisa membuat/mengajukan config', async () => {
      await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${f.role} AND permission_id=(SELECT id FROM permissions WHERE code='sales.reservation.configure')`.execute(
        f.db,
      );
      try {
        await reject(() => f.policy.create(f.actor, randomUUID(), f.policyInput()), 'FORBIDDEN');
      } finally {
        await sql`UPDATE role_permissions SET effect='ALLOW' WHERE company_id=${f.company} AND role_id=${f.role} AND permission_id=(SELECT id FROM permissions WHERE code='sales.reservation.configure')`.execute(
          f.db,
        );
      }
      await reject(
        () =>
          f.policy.create(
            { ...f.actor, securityEpoch: f.actor.securityEpoch + 1 },
            randomUUID(),
            f.policyInput(),
          ),
        'AUTHENTICATION_REQUIRED',
      );
      checks.push('CONFIGURE_DENY_AND_CURRENT_SESSION_REQUIRED');
    });
    it('07 mode durasi tidak dapat meninggalkan detik kosong lewat SQL', async () => {
      await reject(
        () =>
          sql`INSERT INTO sales_reservation_policies(id,company_id,scope_type,scope_id,timing,expiry_mode,expiry_seconds,effective_from,effective_to,reason,created_by) VALUES(${randomUUID()},${f.company},'COMPANY',${f.company},'ON_CONFIRM','FIXED_DURATION',NULL,now(),NULL,'Fixture negatif',${f.actor.userId})`.execute(
            f.db,
          ),
        '23514',
      );
      checks.push('SQL_FIXED_DURATION_NULL_FORBIDDEN');
    });
    it('08 deaktivasi canonical menutup pemakaian baru tanpa menghapus histori', async () => {
      const r = await f.activateReservationPolicy(active, false);
      expect(r.row).toMatchObject({
        active: false,
        version_no: 3,
        approval_request_id: active.approval_request_id,
      });
      await reject(() => f.resolveReservationPolicy(), 'DEPENDENCY_UNAVAILABLE');
      await reject(
        () => sql`DELETE FROM sales_reservation_policies WHERE id=${active.id}`.execute(f.db),
        '23514',
      );
      checks.push('DEACTIVATION_NO_NEW_USAGE_HISTORY_RETAINED');
    });
  },
);
