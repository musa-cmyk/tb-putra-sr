import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { revokeAffectedUserSessions } from '@tbpsr/database';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import type { Database } from '@tbpsr/database';
import { customerFixture, type CustomerFixture } from './customer.fixture.js';
import type { CustomerRow } from '../../src/modules/customer-master/customer.service.js';
export function customerChildrenCases(
  name: string,
  setup: () => Promise<{ database: Database; close: () => Promise<void> }>,
  native: boolean,
) {
  describe(name, () => {
    let f: CustomerFixture, test: Awaited<ReturnType<typeof setup>>, parent: CustomerRow;
    beforeAll(async () => {
      test = await setup();
      f = await customerFixture(test.database);
      parent = await f.service.saveCustomer(f.actor, randomUUID(), f.input());
    }, 60_000);
    afterAll(async () => test?.close());
    const create = (
      kind: 'customer_contact' | 'customer_address',
      input: Record<string, unknown> = {},
      key = randomUUID(),
      customer = parent.id,
    ) =>
      f.service.saveChild(f.actor, kind, key, {
        customer_id: customer,
        ...(kind === 'customer_contact'
          ? { name: 'Synthetic contact' }
          : { address_type: 'BILLING', label: 'Synthetic address', address_line: 'Test address' }),
        ...input,
      });
    it.each(['customer_contact', 'customer_address'] as const)(
      'wrong company, missing permission and parent read scope: %s',
      async (kind) => {
        const other = await customerFixture(f.db),
          otherParent = await other.service.saveCustomer(other.actor, randomUUID(), other.input());
        await expect(create(kind, {}, randomUUID(), otherParent.id)).rejects.toMatchObject({
          code: 'RESOURCE_NOT_FOUND',
        });
        await expect(
          f.service.list(f.noPermission, kind, { page_size: 25, customer_id: parent.id }),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        const row = await create(kind);
        await expect(other.service.detail(other.actor, kind, row.id)).rejects.toMatchObject({
          code: 'RESOURCE_NOT_FOUND',
        });
      },
    );
    it('explicit selected-context DENY wins before child read and replay', async () => {
      const isolated = await customerFixture(f.db),
        p = await isolated.service.saveCustomer(isolated.actor, randomUUID(), isolated.input()),
        key = randomUUID(),
        input = { customer_id: p.id, name: 'Test denied' };
      await isolated.service.saveChild(isolated.actor, 'customer_contact', key, input);
      await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${isolated.company},${isolated.actor.userId},'COMPANY',${isolated.company},'DENY',${isolated.actor.userId})`.execute(
        f.db,
      );
      await expect(
        isolated.service.saveChild(isolated.actor, 'customer_contact', key, input),
      ).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
      await expect(
        isolated.service.list(isolated.actor, 'customer_contact', { page_size: 25 }),
      ).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    });
    it('child permission cannot bypass separately denied parent Customer read', async () => {
      const isolated = await customerFixture(f.db),
        p = await isolated.service.saveCustomer(isolated.actor, randomUUID(), isolated.input());
      await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${isolated.company} AND role_id=${isolated.role}
        AND permission_id=(SELECT id FROM permissions WHERE code='master.customer.read')`.execute(
        f.db,
      );
      await expect(
        isolated.service.saveChild(isolated.actor, 'customer_contact', randomUUID(), {
          customer_id: p.id,
          name: 'Denied parent',
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        isolated.service.list(isolated.actor, 'customer_address', {
          page_size: 25,
          customer_id: p.id,
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });
    it.skipIf(!native)(
      'concurrent primary contacts serialize: one winner, deterministic conflict',
      async () => {
        const p = await f.service.saveCustomer(f.actor, randomUUID(), f.input());
        const result = await Promise.allSettled(
          [0, 1].map(() => create('customer_contact', { is_primary: true }, randomUUID(), p.id)),
        );
        expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(result.find((r) => r.status === 'rejected')).toMatchObject({
          reason: { code: 'STATE_CONFLICT' },
        });
        const winner = result.find((r) => r.status === 'fulfilled');
        if (winner?.status !== 'fulfilled') throw Error('missing winner');
        await f.service.saveChild(
          f.actor,
          'customer_contact',
          randomUUID(),
          { is_primary: false },
          winner.value.id,
          1,
        );
        expect(
          await create('customer_contact', { is_primary: true }, randomUUID(), p.id),
        ).toMatchObject({ is_primary: true });
      },
    );
    it.skipIf(!native)(
      'concurrent default of same type has one winner; BILLING/DELIVERY coexist',
      async () => {
        const p = await f.service.saveCustomer(f.actor, randomUUID(), f.input());
        const result = await Promise.allSettled(
          [0, 1].map(() => create('customer_address', { is_default: true }, randomUUID(), p.id)),
        );
        expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(result.find((r) => r.status === 'rejected')).toMatchObject({
          reason: { code: 'STATE_CONFLICT' },
        });
        const delivery = await create(
          'customer_address',
          { is_default: true, address_type: 'DELIVERY' },
          randomUUID(),
          p.id,
        );
        await expect(
          f.service.saveChild(
            f.actor,
            'customer_address',
            randomUUID(),
            { address_type: 'BILLING' },
            delivery.id,
            1,
          ),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        const rows = await f.service.list(f.actor, 'customer_address', {
          page_size: 25,
          customer_id: p.id,
        });
        expect(rows.items.map((r) => r.address_type).sort()).toEqual(['BILLING', 'DELIVERY']);
      },
    );
    it.skipIf(!native).each(['customer_contact', 'customer_address'] as const)(
      'OCC concurrent update and identical replay preserve exact evidence: %s',
      async (kind) => {
        const row = await create(kind),
          input = kind === 'customer_contact' ? { role_title: 'Changed' } : { city: 'Changed' },
          key = randomUUID();
        const results = await Promise.allSettled(
          [0, 1].map(() => f.service.saveChild(f.actor, kind, randomUUID(), input, row.id, 1)),
        );
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(results.find((r) => r.status === 'rejected')).toMatchObject({
          reason: { code: 'VERSION_CONFLICT' },
        });
        const saved = await f.service.saveChild(f.actor, kind, key, input, row.id, 2);
        expect(await f.service.saveChild(f.actor, kind, key, input, row.id, 2)).toEqual(saved);
        await expect(
          f.service.saveChild(
            f.actor,
            kind,
            key,
            kind === 'customer_contact' ? { name: 'Mismatch' } : { label: 'Mismatch' },
            row.id,
            2,
          ),
        ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
        expect(
          (await sql`SELECT id FROM outbox_events WHERE aggregate_id=${row.id}`.execute(f.db)).rows,
        ).toHaveLength(3);
      },
    );
    it.each(['customer_contact', 'customer_address'] as const)(
      'database parent/company/no-delete/uniqueness guard: %s',
      async (kind) => {
        const p = await f.service.saveCustomer(f.actor, randomUUID(), f.input()),
          table = kind === 'customer_contact' ? 'customer_contacts' : 'customer_addresses';
        const row = await create(
          kind,
          kind === 'customer_contact' ? { is_primary: true } : { is_default: true },
          randomUUID(),
          p.id,
        );
        await expect(
          sql`UPDATE ${sql.table(table)} SET customer_id=${parent.id} WHERE id=${row.id}`.execute(
            f.db,
          ),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          sql`UPDATE ${sql.table(table)} SET company_id=${randomUUID()} WHERE id=${row.id}`.execute(
            f.db,
          ),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          sql`DELETE FROM ${sql.table(table)} WHERE id=${row.id}`.execute(f.db),
        ).rejects.toMatchObject({ code: '23514' });
        if (kind === 'customer_contact')
          await expect(
            sql`INSERT INTO customer_contacts(id,company_id,customer_id,name,is_primary,created_by) VALUES(${randomUUID()},${f.company},${p.id},'Direct conflicting contact',true,${f.actor.userId})`.execute(
              f.db,
            ),
          ).rejects.toMatchObject({ code: '23505' });
        else
          await expect(
            sql`INSERT INTO customer_addresses(id,company_id,customer_id,address_type,label,address_line,is_default,created_by) VALUES(${randomUUID()},${f.company},${p.id},'BILLING','Direct conflicting','Test',true,${f.actor.userId})`.execute(
              f.db,
            ),
          ).rejects.toMatchObject({ code: '23505' });
        const other = await customerFixture(f.db),
          op = await other.service.saveCustomer(other.actor, randomUUID(), other.input());
        await expect(
          sql`INSERT INTO customer_contacts(id,company_id,customer_id,name,created_by) VALUES(${randomUUID()},${f.company},${op.id},'Cross company',${f.actor.userId})`.execute(
            f.db,
          ),
        ).rejects.toMatchObject({ code: '23503' });
      },
    );
    it('parent mismatch and inactive parent cannot be used; no hidden reparenting', async () => {
      const row = await create('customer_contact'),
        p = await f.service.saveCustomer(f.actor, randomUUID(), f.input());
      await expect(
        f.service.saveChild(
          f.actor,
          'customer_contact',
          randomUUID(),
          { name: 'Wrong parent' },
          row.id,
          1,
          p.id,
        ),
      ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      await sql`UPDATE customers SET active=false WHERE id=${p.id}`.execute(f.db);
      await expect(create('customer_address', {}, randomUUID(), p.id)).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
      });
    });
    it('coordinates retain exact seven-decimal strings and cursor cannot change parent', async () => {
      const row = await create('customer_address', {
        latitude: '-6.1234567',
        longitude: '106.7654321',
      });
      expect(row).toMatchObject({ latitude: '-6.1234567', longitude: '106.7654321' });
      const p = await f.service.saveCustomer(f.actor, randomUUID(), f.input());
      await create('customer_contact', {}, randomUUID(), p.id);
      await create('customer_contact', {}, randomUUID(), p.id);
      const first = await f.service.list(f.actor, 'customer_contact', {
        page_size: 1,
        customer_id: p.id,
      });
      expect(first.next).toBeTruthy();
      await expect(
        f.service.list(f.actor, 'customer_contact', {
          page_size: 1,
          customer_id: parent.id,
          cursor: first.next!,
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    });
    it('sequential OCC, primary/default rejection and replay retain exact evidence on embedded and native engines', async () => {
      const p = await f.service.saveCustomer(f.actor, randomUUID(), f.input()),
        key = randomUUID();
      const input = { customer_id: p.id, name: 'Sequential synthetic', is_primary: true };
      const row = await f.service.saveChild(f.actor, 'customer_contact', key, input);
      expect(await f.service.saveChild(f.actor, 'customer_contact', key, input)).toEqual(row);
      await expect(
        f.service.saveChild(f.actor, 'customer_contact', key, { ...input, name: 'Mismatch' }),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
      await expect(
        create('customer_contact', { is_primary: true }, randomUUID(), p.id),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await f.service.saveChild(
        f.actor,
        'customer_contact',
        randomUUID(),
        { role_title: 'Changed' },
        row.id,
        1,
      );
      await expect(
        f.service.saveChild(
          f.actor,
          'customer_contact',
          randomUUID(),
          { name: 'Stale' },
          row.id,
          1,
        ),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      expect(
        (await sql`SELECT id FROM outbox_events WHERE aggregate_id=${row.id}`.execute(f.db)).rows,
      ).toHaveLength(2);
      await create('customer_address', { is_default: true }, randomUUID(), p.id);
      await expect(
        create('customer_address', { is_default: true }, randomUUID(), p.id),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await create(
        'customer_address',
        { is_default: true, address_type: 'DELIVERY' },
        randomUUID(),
        p.id,
      );
    });
    it.each(['append-audit', 'append-outbox'] as const)(
      'atomic rollback leaves children/idempotency/evidence unchanged: %s',
      async (failure) => {
        const key = randomUUID(),
          counts = async () =>
            (
              await sql`SELECT (SELECT count(*) FROM customer_contacts)::text children,(SELECT count(*) FROM audit_logs)::text audits,(SELECT count(*) FROM outbox_events)::text events`.execute(
                f.db,
              )
            ).rows;
        const before = await counts(),
          fault = vi
            .spyOn(failure === 'append-audit' ? f.audit : f.outbox, 'append')
            .mockRejectedValueOnce(Error('injected evidence failure'));
        await expect(create('customer_contact', {}, key)).rejects.toThrow(
          'injected evidence failure',
        );
        fault.mockRestore();
        expect(await counts()).toEqual(before);
        expect(
          (
            await sql`SELECT id FROM idempotency_keys WHERE company_id=${f.company} AND key_value=${key}`.execute(
              f.db,
            )
          ).rows,
        ).toHaveLength(0);
      },
    );
    it('PII is authorized response data but absent from read/write audit and outbox', async () => {
      const row = await create('customer_contact', {
        name: 'SYNTHETIC-PRIVATE-NAME',
        phone: '+62812345678',
        email: 'synthetic@example.invalid',
      });
      await f.service.detail(f.actor, 'customer_contact', row.id);
      const evidence =
          await sql`SELECT before_json,after_json FROM audit_logs WHERE entity_id=${row.id}`.execute(
            f.db,
          ),
        events =
          await sql`SELECT payload_json FROM outbox_events WHERE aggregate_id=${row.id}`.execute(
            f.db,
          );
      for (const secret of ['SYNTHETIC-PRIVATE-NAME', '+62812345678', 'synthetic@example.invalid'])
        expect(JSON.stringify([evidence.rows, events.rows])).not.toContain(secret);
    });
    it('deactivation preserves module, note, reference and attachment boundaries', async () => {
      const reason = randomUUID(),
        row = await create('customer_contact');
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,created_by) VALUES(${reason},${f.company},'CUSTOMER_CONTACT','TEST','Synthetic deactivation reason',true,${f.actor.userId})`.execute(
        f.db,
      );
      await expect(
        f.service.deactivate(f.actor, 'customer_contact', randomUUID(), row.id, 1, {
          reason_code_id: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await expect(
        f.service.deactivate(f.actor, 'customer_contact', randomUUID(), row.id, 1, {
          reason_code_id: reason,
        }),
      ).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        fieldErrors: [{ code: 'REASON_NOTE_REQUIRED' }],
      });
      const typeReason = randomUUID(),
        customerReason = randomUUID(),
        addressReason = randomUUID();
      for (const [reasonId, module] of [
        [typeReason, 'CUSTOMER_TYPE'],
        [customerReason, 'CUSTOMER'],
        [addressReason, 'CUSTOMER_ADDRESS'],
      ] as const)
        await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_attachment,created_by)
          VALUES(${reasonId},${f.company},${module},'TEST','Synthetic lifecycle reason',${module === 'CUSTOMER_ADDRESS'},${f.actor.userId})`.execute(
          f.db,
        );
      await expect(
        f.service.deactivate(f.actor, 'customer_type', randomUUID(), f.type.id, 1, {
          reason_code_id: typeReason,
          notes: 'Synthetic note',
        }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      const key = randomUUID();
      await expect(
        f.service.deactivate(f.actor, 'customer', key, parent.id, 1, {
          reason_code_id: customerReason,
          notes: 'Synthetic note',
        }),
      ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      await expect(
        f.service.deactivate(
          f.actor,
          'customer_address',
          randomUUID(),
          (await create('customer_address')).id,
          1,
          { reason_code_id: addressReason, notes: 'Synthetic note' },
        ),
      ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      expect(await f.service.detail(f.actor, 'customer_contact', row.id)).toMatchObject({
        active: true,
        version_no: 1,
      });
      expect(
        (await sql`SELECT id FROM idempotency_keys WHERE key_value=${key}`.execute(f.db)).rows,
      ).toHaveLength(0);
    });
    it('revoked session cannot read children or replay stored command', async () => {
      const isolated = await customerFixture(f.db),
        p = await isolated.service.saveCustomer(isolated.actor, randomUUID(), isolated.input()),
        key = randomUUID(),
        input = { customer_id: p.id, name: 'Revocation test' };
      await isolated.service.saveChild(isolated.actor, 'customer_contact', key, input);
      await f.db.transaction().execute((trx) =>
        revokeAffectedUserSessions(trx, isolated.audit, isolated.outbox, {
          actor: isolated.actor,
          userId: isolated.actor.userId,
          reason: 'Isolated regression',
        }),
      );
      await expect(
        isolated.service.saveChild(isolated.actor, 'customer_contact', key, input),
      ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
      await expect(
        isolated.service.list(isolated.actor, 'customer_contact', { page_size: 25 }),
      ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    });
  });
}
