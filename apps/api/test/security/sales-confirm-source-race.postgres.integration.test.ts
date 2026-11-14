import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { describe, beforeAll, afterAll, it, expect, vi } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesRegisteredCashFixture } from '../helpers/sales-registered-cash.fixture.js';
import { ReferenceMasterService } from '../../src/modules/reference-master/reference-master.service.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P6 AC-CMD02 sumber bersamaan', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesRegisteredCashFixture>>,
    policy: Awaited<ReturnType<typeof activate>>;
  const proof = {
    result: 'FAIL',
    checks: [] as string[],
    blocking: [] as { stage: string; holderPid: number; waiterPids: number[] }[],
    tables: 94,
    fixtureOnly: true,
  };
  function gate() {
    let release!: () => void;
    const promise = new Promise<void>((done) => {
      release = done;
    });
    return { promise, release };
  }
  async function within<T>(promise: Promise<T>, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, fail) => {
          timer = setTimeout(() => fail(Error('Barrier timeout: ' + label)), 10000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  function holdAudit(id: string) {
    const entered = gate(),
      resume = gate(),
      original = f.audit.append.bind(f.audit);
    let pid = 0,
      used = false;
    const spy = vi.spyOn(f.audit, 'append').mockImplementation(async (trx, input) => {
      const value = await original(trx, input);
      if (!used && input.entityId === id) {
        used = true;
        pid = (await sql<{ pid: number }>`SELECT pg_backend_pid() pid`.execute(trx)).rows[0]!.pid;
        entered.release();
        await within(resume.promise, 'release audit');
      }
      return value;
    });
    return {
      entered: () => within(entered.promise, 'enter audit'),
      resume: resume.release,
      pid: () => pid,
      restore: () => spy.mockRestore(),
    };
  }
  async function blocked(stage: string, pid: number) {
    const deadline = Date.now() + 7000;
    for (;;) {
      const rows = (
        await sql<{
          pid: number;
        }>`SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND ${pid}::integer=ANY(pg_blocking_pids(pid))`.execute(
          f.db,
        )
      ).rows;
      if (rows.length) {
        proof.blocking.push({ stage, holderPid: pid, waiterPids: rows.map((r) => r.pid) });
        return;
      }
      if (Date.now() > deadline)
        throw Error('Tidak ada blocking canonical yang terbukti: ' + stage);
      await new Promise((done) => setTimeout(done, 25));
    }
  }
  const observed = <T>(p: Promise<T>) =>
    p.then(
      (value) => ({ ok: true as const, value }),
      (error) => ({
        ok: false as const,
        error: error as { code?: string; status?: number; message?: string },
      }),
    );
  const draft = (delivery = false) =>
    f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({
        customer_id: f.customer.id,
        ...(delivery ? { fulfillment_type: 'DELIVERY' } : {}),
      }),
      f.context,
    );
  const confirm = (id: string, key = randomUUID()) =>
    f.deliveryConfirm.confirm(f.cashier, key, id, { expected_version: 1 }, f.context);
  async function salesState() {
    const state: Record<string, unknown[]> = {};
    for (const t of [
      'sales_orders',
      'sales_order_items',
      'sales_order_adjustments',
      'sales_order_confirmations',
      'sales_order_cancellations',
      'stock_reservations',
      'stock_balances',
      'inventory_ledger',
      'inventory_postings',
    ])
      state[t] = (
        await sql`SELECT to_jsonb(t) row FROM ${sql.table(t)} t ORDER BY to_jsonb(t)::text`.execute(
          f.db,
        )
      ).rows;
    state.audit = (
      await sql`SELECT to_jsonb(t) row FROM audit_logs t WHERE action LIKE 'sales.order.%' ORDER BY to_jsonb(t)::text`.execute(
        f.db,
      )
    ).rows;
    state.events = (
      await sql`SELECT to_jsonb(t) row FROM outbox_events t WHERE event_type LIKE 'sales.order.%' ORDER BY to_jsonb(t)::text`.execute(
        f.db,
      )
    ).rows;
    state.keys = (
      await sql`SELECT to_jsonb(t) row FROM idempotency_keys t WHERE scope LIKE 'sales.order.%' ORDER BY to_jsonb(t)::text`.execute(
        f.db,
      )
    ).rows;
    return state;
  }
  async function version(table: string, id: string) {
    return (
      await sql<{
        version_no: number;
      }>`SELECT version_no FROM ${sql.table(table)} WHERE company_id=${f.company} AND id=${id}::uuid`.execute(
        f.db,
      )
    ).rows[0]!.version_no;
  }
  async function activate() {
    const row = await f.policy.create(
      f.actor,
      randomUUID(),
      f.policyInput({ effective_from: new Date(Date.now() + 2000).toISOString() }),
    );
    const request = await f.policy.propose(
        f.actor,
        randomUUID(),
        row.id,
        1,
        true,
        'Aktivasi konfigurasi race sintetis',
        f.requests,
      ),
      key = randomUUID();
    const result = await f.actions.record(f.checker, request.id, key, {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    const wait = new Date(row.effective_from).getTime() - Date.now() + 25;
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    return { id: row.id, request, key, result };
  }
  async function sourceWins(
    id: string,
    change: () => Promise<unknown>,
    order: string,
    code: string,
    stage: string,
  ) {
    const before = await salesState(),
      hold = holdAudit(id),
      source = observed(change());
    let command: ReturnType<typeof observed> | undefined;
    try {
      await hold.entered();
      command = observed(confirm(order));
      await blocked(stage, hold.pid());
      hold.resume();
      expect((await source).ok).toBe(true);
      const result = await command;
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatchObject({ code });
      expect(await salesState()).toEqual(before);
    } finally {
      hold.resume();
      await source;
      if (command) await command;
      hold.restore();
    }
  }
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesRegisteredCashFixture(pg.database);
    policy = await activate();
  }, 60000);
  afterAll(async () => {
    try {
      if (process.env.LOCAL024_OUTPUT)
        await writeFile(
          join(process.env.LOCAL024_OUTPUT, 'sales-confirm-source-race-proof.json'),
          JSON.stringify(
            { ...proof, result: proof.checks.length === 8 ? 'PASS' : 'FAIL' },
            null,
            2,
          ),
        );
    } finally {
      vi.restoreAllMocks();
      await pg?.close();
    }
  });
  it('01 customer update commit dahulu: confirm menunggu lalu konflik tanpa efek', async () => {
    const o = await draft(),
      v = await version('customers', f.customer.id);
    await sourceWins(
      f.customer.id,
      () =>
        f.customerService.saveCustomer(
          f.actor,
          randomUUID(),
          { name: 'Pelanggan race versi ' + (v + 1) },
          f.customer.id,
          v,
        ),
      o.id,
      'VERSION_CONFLICT',
      'CUSTOMER_SOURCE_FIRST',
    );
    proof.checks.push('CUSTOMER_BEFORE_CONFIRM_VERSION_CONFLICT_NO_SALES_EFFECT');
  }, 20000);
  it('02 confirm dahulu: customer update menunggu, snapshot lama konsisten dan replay tepat', async () => {
    const o = await draft(),
      v = await version('customers', f.customer.id),
      key = randomUUID(),
      hold = holdAudit(o.id),
      command = observed(confirm(o.id, key));
    let change: ReturnType<typeof observed> | undefined;
    try {
      await hold.entered();
      change = observed(
        f.customerService.saveCustomer(
          f.actor,
          randomUUID(),
          { name: 'Customer sesudah konfirmasi ' + (v + 1) },
          f.customer.id,
          v,
        ),
      );
      await blocked('CONFIRM_BEFORE_CUSTOMER', hold.pid());
      hold.resume();
      const result = await command;
      expect(result.ok).toBe(true);
      expect((await change).ok).toBe(true);
      const witness = (
        await sql<{
          snapshot_json: { customer_binding: { version_no: number } };
        }>`SELECT snapshot_json FROM sales_order_confirmations WHERE sales_order_id=${o.id}`.execute(
          f.db,
        )
      ).rows[0]!;
      expect(witness.snapshot_json.customer_binding.version_no).toBe(v);
      expect(await version('customers', f.customer.id)).toBe(v + 1);
      const before = await salesState();
      if (result.ok) expect(await confirm(o.id, key)).toEqual(result.value);
      expect(await salesState()).toEqual(before);
    } finally {
      hold.resume();
      await command;
      if (change) await change;
      hold.restore();
    }
    proof.checks.push('CONFIRM_FIRST_CUSTOMER_LOCK_SNAPSHOT_AND_EXACT_REPLAY');
  }, 20000);
  it('03 tipe customer berubah saat confirm: konflik versi tanpa efek', async () => {
    const o = await draft(),
      v = await version('customer_types', f.type.id);
    await sourceWins(
      f.type.id,
      () =>
        f.customerService.saveType(
          f.actor,
          randomUUID(),
          { name: 'Tipe race ' + (v + 1) },
          f.type.id,
          v,
        ),
      o.id,
      'VERSION_CONFLICT',
      'CUSTOMER_TYPE_SOURCE_FIRST',
    );
    proof.checks.push('CUSTOMER_TYPE_CONCURRENT_VERSION_CONFLICT');
  }, 20000);
  it('04 master menolak nonaktif unit terpakai; sumber unit rusak adversarial ditolak saat race', async () => {
    const o = await draft(),
      v = await version('units', f.draftUnit.id),
      reference = new ReferenceMasterService(f.db, f.audit, f.idempotency, f.outbox);
    await expect(
      reference.setActive('unit', f.actor, randomUUID(), f.draftUnit.id, v, false),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    // Negatif SQL hanya fixture; bukan klaim command Master mengizinkan lifecycle tersebut.
    const before = await salesState(),
      entered = gate(),
      resume = gate();
    let pid = 0;
    const source = observed(
      f.db.transaction().execute(async (trx) => {
        await sql`UPDATE units SET active=false,version_no=version_no+1 WHERE company_id=${f.company} AND id=${f.draftUnit.id}`.execute(
          trx,
        );
        pid = (await sql<{ pid: number }>`SELECT pg_backend_pid() pid`.execute(trx)).rows[0]!.pid;
        entered.release();
        await within(resume.promise, 'release adversarial unit');
      }),
    );
    let command: ReturnType<typeof observed> | undefined;
    try {
      await within(entered.promise, 'enter adversarial unit');
      command = observed(confirm(o.id));
      await blocked('ADVERSARIAL_UNIT_SOURCE_FIRST', pid);
      resume.release();
      expect((await source).ok).toBe(true);
      const result = await command;
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatchObject({ code: 'VERSION_CONFLICT' });
      expect(await salesState()).toEqual(before);
    } finally {
      resume.release();
      await source;
      if (command) await command;
      await sql`UPDATE units SET active=true,version_no=version_no+1 WHERE company_id=${f.company} AND id=${f.draftUnit.id}`.execute(
        f.db,
      );
    }
    proof.checks.push('CANONICAL_UNIT_LIFECYCLE_GUARD_AND_ADVERSARIAL_RACE_FAIL_CLOSED');
  }, 20000);
  it('05 supersession harga canonical saat confirm: source versi baru tidak digabung', async () => {
    const o = await draft(),
      v = await version('price_list_items', f.price.id);
    const item = await f.service.save(
      f.actor,
      randomUUID(),
      f.itemInput({
        sku_id: f.draftSku.id,
        unit_id: f.draftUnit.id,
        selling_price: '11.50',
        minimum_price: '9.00',
        effective_from: new Date(Date.now() + 3600000).toISOString(),
        effective_to: null,
        supersedes_price_item_id: f.price.id,
        supersedes_price_item_version_no: v,
      }),
      undefined,
      undefined,
      f.list.id,
    );
    const req = await f.propose(item);
    await sourceWins(
      item.id,
      () =>
        f.actions.record(f.checker, req.id, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
      o.id,
      'VERSION_CONFLICT',
      'PRICE_SUPERSESSION_FIRST',
    );
    expect(await version('price_list_items', f.price.id)).toBe(v + 1);
    proof.checks.push('CANONICAL_PRICE_SUPERSESSION_CONCURRENT_CONFLICT');
  }, 20000);
  it('06 checker menonaktifkan config dahulu: confirm menolak tanpa reservasi parsial', async () => {
    const o = await draft(true),
      req = await f.policy.propose(
        f.actor,
        randomUUID(),
        policy.id,
        2,
        false,
        'Deaktivasi race sintetis',
        f.requests,
      );
    await sourceWins(
      policy.id,
      () =>
        f.actions.record(f.checker, req.id, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
      o.id,
      'DEPENDENCY_UNAVAILABLE',
      'POLICY_DEACTIVATION_FIRST',
    );
    proof.checks.push('POLICY_DEACTIVATION_FIRST_NO_PARTIAL_RESERVATION');
  }, 20000);
  it('07 confirm memakai config dahulu: checker menunggu; cancel tetap melepas stok', async () => {
    policy = await activate();
    const o = await draft(true),
      req = await f.policy.propose(
        f.actor,
        randomUUID(),
        policy.id,
        2,
        false,
        'Deaktivasi sesudah confirm sintetis',
        f.requests,
      ),
      hold = holdAudit(o.id),
      command = observed(confirm(o.id));
    let change: ReturnType<typeof observed> | undefined;
    try {
      await hold.entered();
      change = observed(
        f.actions.record(f.checker, req.id, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
      );
      await blocked('CONFIRM_BEFORE_POLICY_DEACTIVATION', hold.pid());
      hold.resume();
      expect((await command).ok).toBe(true);
      expect((await change).ok).toBe(true);
      expect(await version('sales_reservation_policies', policy.id)).toBe(3);
      expect(
        (
          await sql`SELECT id FROM stock_reservations WHERE sales_order_id=${o.id} AND status='ACTIVE'`.execute(
            f.db,
          )
        ).rows,
      ).toHaveLength(1);
      await f.cancel.cancel(
        f.cashier,
        randomUUID(),
        o.id,
        {
          expected_version: 2,
          reason_code_id: f.cancelReason,
          note: 'Lepas cadangan fixture race',
        },
        f.context,
      );
      expect(
        (
          await sql`SELECT id FROM stock_reservations WHERE sales_order_id=${o.id} AND status='ACTIVE'`.execute(
            f.db,
          )
        ).rows,
      ).toHaveLength(0);
    } finally {
      hold.resume();
      await command;
      if (change) await change;
      hold.restore();
    }
    proof.checks.push('CONFIRM_FIRST_POLICY_SERIALIZATION_CANCEL_RELEASE');
  }, 25000);
  it('08 replay persetujuan config tidak terjebak dengan confirm yang memegang company lock', async () => {
    policy = await activate();
    const o = await draft(true),
      entered = gate(),
      resume = gate(),
      original = f.policy.row.bind(f.policy);
    let used = false;
    const spy = vi.spyOn(f.policy, 'row').mockImplementation(async (trx, actor, id, lock) => {
      const row = await original(trx, actor, id, lock);
      if (!used && actor.userId === f.cashier.userId && id === policy.id) {
        used = true;
        entered.release();
        await within(resume.promise, 'release policy read');
      }
      return row;
    });
    const command = observed(confirm(o.id));
    try {
      await within(entered.promise, 'enter policy read');
      const replay = await within(
        f.actions.record(f.checker, policy.request.id, policy.key, {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
        'canonical approval replay',
      );
      expect(replay).toEqual(policy.result);
      resume.release();
      expect((await command).ok).toBe(true);
      await f.cancel.cancel(
        f.cashier,
        randomUUID(),
        o.id,
        {
          expected_version: 2,
          reason_code_id: f.cancelReason,
          note: 'Lepas cadangan sesudah replay',
        },
        f.context,
      );
    } finally {
      resume.release();
      await command;
      spy.mockRestore();
    }
    proof.checks.push('APPROVED_REQUEST_REPLAY_DURING_CONFIRM_NO_LOCK_INVERSION');
  }, 25000);
});
