import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import type { Database, JsonValue } from '@tbpsr/database';
import type { CustomerKind } from '../../src/modules/customer-master/customer.service.js';
import { customerFixture, type CustomerFixture } from './customer.fixture.js';

const kinds = ['customer', 'customer_type', 'customer_contact', 'customer_address'] as const;
const modules = {
  customer: 'CUSTOMER',
  customer_type: 'CUSTOMER_TYPE',
  customer_contact: 'CUSTOMER_CONTACT',
  customer_address: 'CUSTOMER_ADDRESS',
};
export function customerLifecycleCases(
  setup: () => Promise<{ database: Database; close: () => Promise<void> }>,
  native: boolean,
) {
  describe('K-CUS-06 / BR-02.03 / BR-13.03 / AC-MST-02 lifecycle', () => {
    let test: Awaited<ReturnType<typeof setup>>, f: CustomerFixture, other: CustomerFixture;
    beforeAll(async () => {
      test = await setup();
      f = await customerFixture(test.database);
      other = await customerFixture(test.database);
    }, 60_000);
    afterAll(async () => test?.close());
    const reason = async (kind: CustomerKind, subject = f, module = modules[kind]) => {
      const id = randomUUID();
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by)
        VALUES(${id},${subject.company},${module},${id},'Synthetic lifecycle fixture',${subject.actor.userId})`.execute(
        f.db,
      );
      return id;
    };
    const resource = async (kind: CustomerKind, subject = f) => {
      if (kind === 'customer_type')
        return subject.service.saveType(subject.actor, randomUUID(), {
          code: randomUUID().slice(0, 32),
          name: 'Synthetic unused type',
        });
      const parent = await subject.service.saveCustomer(
        subject.actor,
        randomUUID(),
        subject.input(),
      );
      if (kind === 'customer') return parent;
      return subject.service.saveChild(subject.actor, kind, randomUUID(), {
        customer_id: parent.id,
        ...(kind === 'customer_contact'
          ? { name: 'PRIVATE-LIFECYCLE-CONTACT', is_primary: true }
          : {
              address_type: 'DELIVERY',
              label: 'Synthetic address',
              address_line: 'PRIVATE-LIFECYCLE-ADDRESS',
              is_default: true,
            }),
      });
    };
    const deactivate = (
      kind: CustomerKind,
      id: string,
      reasonId: string,
      key = randomUUID(),
      version = 1,
      notes?: string,
    ) =>
      f.service.deactivate(f.actor, kind, key, id, version, {
        reason_code_id: reasonId,
        ...(notes ? { notes } : {}),
      });

    it.each(kinds)('valid module has only proven-safe activation: %s', async (kind) => {
      const row = await resource(kind),
        reasonId = await reason(kind);
      if (kind === 'customer_contact')
        expect(await deactivate(kind, row.id, reasonId)).toMatchObject({
          active: false,
          version_no: 2,
        });
      else {
        await expect(deactivate(kind, row.id, reasonId)).rejects.toMatchObject({
          code: 'DEPENDENCY_UNAVAILABLE',
        });
        expect(await f.service.detail(f.actor, kind, row.id)).toMatchObject({
          active: true,
          version_no: 1,
        });
      }
    });
    it.each(kinds)(
      'missing, foreign, wrong-module, inactive and deleted reasons commit nothing: %s',
      async (kind) => {
        const row = await resource(kind),
          reasonId = await reason(kind),
          foreign = await reason(kind, other);
        expect(() => f.service.deactivate(f.actor, kind, randomUUID(), row.id, 1, {})).toThrow();
        for (const invalid of [
          randomUUID(),
          foreign,
          await reason(kind, f, 'INVENTORY'),
          await reason(kind, f, 'PURCHASING'),
          await reason(kind, f, modules[kind === 'customer' ? 'customer_type' : 'customer']),
        ])
          await expect(deactivate(kind, row.id, invalid)).rejects.toMatchObject({
            code: 'VALIDATION_FAILED',
            fieldErrors: [{ code: 'INVALID_REFERENCE' }],
          });
        await sql`UPDATE reason_codes SET active=false WHERE id=${reasonId}`.execute(f.db);
        await expect(deactivate(kind, row.id, reasonId)).rejects.toMatchObject({
          code: 'VALIDATION_FAILED',
        });
        await sql`UPDATE reason_codes SET active=true,deleted_at=now() WHERE id=${reasonId}`.execute(
          f.db,
        );
        await expect(deactivate(kind, row.id, reasonId)).rejects.toMatchObject({
          code: 'VALIDATION_FAILED',
        });
        expect(await f.service.detail(f.actor, kind, row.id)).toMatchObject({
          active: true,
          version_no: 1,
        });
      },
    );
    it.each(kinds)('requires_note is enforced before dependency checks: %s', async (kind) => {
      const row = await resource(kind),
        reasonId = await reason(kind);
      await sql`UPDATE reason_codes SET requires_note=true WHERE id=${reasonId}`.execute(f.db);
      await expect(deactivate(kind, row.id, reasonId)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        fieldErrors: [{ code: 'REASON_NOTE_REQUIRED' }],
      });
      if (kind === 'customer_contact')
        expect(
          await deactivate(kind, row.id, reasonId, randomUUID(), 1, 'PRIVATE-LIFECYCLE-NOTE'),
        ).toMatchObject({ active: false });
      else
        await expect(
          deactivate(kind, row.id, reasonId, randomUUID(), 1, 'Synthetic note'),
        ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    });
    it.each(kinds)('attachment-required remains unavailable with zero effect: %s', async (kind) => {
      const row = await resource(kind),
        reasonId = await reason(kind),
        key = randomUUID();
      await sql`UPDATE reason_codes SET requires_attachment=true WHERE id=${reasonId}`.execute(
        f.db,
      );
      await expect(deactivate(kind, row.id, reasonId, key)).rejects.toMatchObject({
        code: 'DEPENDENCY_UNAVAILABLE',
      });
      expect(await f.service.detail(f.actor, kind, row.id)).toMatchObject({
        active: true,
        version_no: 1,
      });
      expect(
        (
          await sql`SELECT id FROM idempotency_keys WHERE company_id=${f.company} AND key_value=${key}`.execute(
            f.db,
          )
        ).rows,
      ).toHaveLength(0);
    });
    it.each(kinds)(
      'missing permission, COMPANY DENY and cross-tenant IDs are rejected: %s',
      async (kind) => {
        const row = await resource(kind),
          reasonId = await reason(kind),
          foreign = await resource(kind, other);
        await expect(
          f.service.deactivate(f.noPermission, kind, randomUUID(), row.id, 1, {
            reason_code_id: reasonId,
          }),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(deactivate(kind, foreign.id, reasonId)).rejects.toMatchObject({
          code: 'RESOURCE_NOT_FOUND',
        });
        const isolated = await customerFixture(f.db),
          deniedRow = await resource(kind, isolated),
          deniedReason = await reason(kind, isolated);
        await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
        VALUES(${isolated.company},${isolated.actor.userId},'COMPANY',${isolated.company},'DENY',${isolated.actor.userId})`.execute(
          f.db,
        );
        await expect(
          isolated.service.deactivate(isolated.actor, kind, randomUUID(), deniedRow.id, 1, {
            reason_code_id: deniedReason,
          }),
        ).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
        expect(await f.service.detail(f.actor, kind, row.id)).toMatchObject({ active: true });
      },
    );
    it.each(kinds)('stale OCC is rejected without state/evidence mutation: %s', async (kind) => {
      const row = await resource(kind),
        reasonId = await reason(kind),
        key = randomUUID();
      await expect(deactivate(kind, row.id, reasonId, key, 2)).rejects.toMatchObject({
        code: 'VERSION_CONFLICT',
      });
      expect(
        (
          await sql`SELECT id FROM idempotency_keys WHERE company_id=${f.company} AND key_value=${key}`.execute(
            f.db,
          )
        ).rows,
      ).toHaveLength(0);
      expect(await f.service.detail(f.actor, kind, row.id)).toMatchObject({
        active: true,
        version_no: 1,
      });
    });
    it('active Customer children are not transactions and are never cascaded inactive', async () => {
      const parent = await f.service.saveCustomer(f.actor, randomUUID(), f.input());
      const contact = await f.service.saveChild(f.actor, 'customer_contact', randomUUID(), {
        customer_id: parent.id,
        name: 'Synthetic child',
        is_primary: true,
      });
      const address = await f.service.saveChild(f.actor, 'customer_address', randomUUID(), {
        customer_id: parent.id,
        address_type: 'BILLING',
        label: 'Synthetic',
        address_line: 'Synthetic',
        is_default: true,
      });
      await expect(
        deactivate('customer', parent.id, await reason('customer')),
      ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      for (const [kind, row] of [
        ['customer_contact', contact],
        ['customer_address', address],
      ] as const)
        expect(await f.service.detail(f.actor, kind, row.id)).toMatchObject({
          active: true,
          version_no: 1,
        });
    });
    it('active Customer protects its Type; inactive history retains the original FK', async () => {
      const type = await resource('customer_type'),
        parent = await f.service.saveCustomer(
          f.actor,
          randomUUID(),
          f.input({ customer_type_id: type.id }),
        ),
        reasonId = await reason('customer_type');
      await expect(deactivate('customer_type', type.id, reasonId)).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
      });
      // Test fixture only: simulate historical inactive parent, never an operational workaround.
      await sql`UPDATE customers SET active=false WHERE id=${parent.id}`.execute(f.db);
      await expect(deactivate('customer_type', type.id, reasonId)).rejects.toMatchObject({
        code: 'DEPENDENCY_UNAVAILABLE',
      });
      expect(await f.service.detail(f.actor, 'customer', parent.id)).toMatchObject({
        active: false,
        customer_type_id: type.id,
      });
    });
    it('blocked Address leaves BILLING/DELIVERY defaults and history unchanged', async () => {
      const address = await resource('customer_address');
      await expect(
        deactivate('customer_address', address.id, await reason('customer_address')),
      ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      expect(await f.service.detail(f.actor, 'customer_address', address.id)).toMatchObject({
        address_type: 'DELIVERY',
        is_default: true,
        active: true,
        version_no: 1,
      });
    });
    it('Contact deactivation retains history, audit reason and zero-or-one primary without promotion', async () => {
      const row = await resource('customer_contact'),
        reasonId = await reason('customer_contact');
      const alternate = await f.service.saveChild(f.actor, 'customer_contact', randomUUID(), {
        customer_id: row.customer_id,
        name: 'Unpromoted contact',
        is_primary: false,
      });
      await deactivate(
        'customer_contact',
        row.id,
        reasonId,
        randomUUID(),
        1,
        'PRIVATE-LIFECYCLE-NOTE',
      );
      expect(await f.service.detail(f.actor, 'customer_contact', row.id)).toMatchObject({
        id: row.id,
        customer_id: row.customer_id,
        name: row.name,
        is_primary: true,
        active: false,
        version_no: 2,
      });
      expect(await f.service.detail(f.actor, 'customer_contact', alternate.id)).toMatchObject({
        is_primary: false,
        active: true,
        version_no: 1,
      });
      const audits = (
        await sql`SELECT reason_code_id,before_json,after_json FROM audit_logs WHERE company_id=${f.company} AND entity_id=${row.id} AND action='master.customer_contact.deactivated'`.execute(
          f.db,
        )
      ).rows;
      const events = (
        await sql<{
          payload_json: JsonValue;
        }>`SELECT payload_json FROM outbox_events WHERE company_id=${f.company} AND aggregate_id=${row.id}`.execute(
          f.db,
        )
      ).rows;
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        reason_code_id: reasonId,
        before_json: { active: true, version_no: 1 },
        after_json: { active: false, version_no: 2 },
      });
      expect(events).toHaveLength(2);
      expect(events.map((event) => event.payload_json)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ reason_code_id: reasonId, active: false }),
        ]),
      );
      for (const privateValue of ['PRIVATE-LIFECYCLE-CONTACT', 'PRIVATE-LIFECYCLE-NOTE'])
        expect(JSON.stringify([audits, events])).not.toContain(privateValue);
      await expect(
        sql`DELETE FROM customer_contacts WHERE id=${row.id}`.execute(f.db),
      ).rejects.toMatchObject({ code: '23514' });
    });
    it('create/update authority alone cannot deactivate a Contact', async () => {
      const isolated = await customerFixture(f.db),
        row = await resource('customer_contact', isolated),
        reasonId = await reason('customer_contact', isolated);
      await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${isolated.company} AND role_id=${isolated.role}
        AND permission_id=(SELECT id FROM permissions WHERE code='master.customer_contact.deactivate')`.execute(
        f.db,
      );
      await expect(
        isolated.service.deactivate(isolated.actor, 'customer_contact', randomUUID(), row.id, 1, {
          reason_code_id: reasonId,
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });
    it('Contact identical replay returns original version without duplicate evidence; changed input conflicts', async () => {
      const row = await resource('customer_contact'),
        reasonId = await reason('customer_contact'),
        key = randomUUID();
      const first = await deactivate('customer_contact', row.id, reasonId, key);
      expect(await deactivate('customer_contact', row.id, reasonId, key)).toEqual(first);
      await expect(
        deactivate('customer_contact', row.id, reasonId, key, 1, 'Changed retry'),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
      await expect(
        deactivate('customer_contact', row.id, reasonId, randomUUID(), 2),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(
        (await sql`SELECT id FROM outbox_events WHERE aggregate_id=${row.id}`.execute(f.db)).rows,
      ).toHaveLength(2);
      expect(
        (
          await sql`SELECT id FROM idempotency_keys WHERE company_id=${f.company} AND key_value=${key}`.execute(
            f.db,
          )
        ).rows,
      ).toHaveLength(1);
    });
    it.each(['audit', 'outbox'] as const)(
      'Contact %s failure rolls back status/version/reason evidence/idempotency',
      async (target) => {
        const row = await resource('customer_contact'),
          reasonId = await reason('customer_contact'),
          key = randomUUID();
        const fault = vi
          .spyOn(target === 'audit' ? f.audit : f.outbox, 'append')
          .mockRejectedValueOnce(new Error('Synthetic lifecycle rollback'));
        try {
          await expect(deactivate('customer_contact', row.id, reasonId, key)).rejects.toThrow(
            'Synthetic lifecycle rollback',
          );
        } finally {
          fault.mockRestore();
        }
        expect(await f.service.detail(f.actor, 'customer_contact', row.id)).toMatchObject({
          active: true,
          version_no: 1,
        });
        expect(
          (
            await sql`SELECT id FROM audit_logs WHERE entity_id=${row.id} AND action='master.customer_contact.deactivated'`.execute(
              f.db,
            )
          ).rows,
        ).toHaveLength(0);
        expect(
          (await sql`SELECT id FROM outbox_events WHERE aggregate_id=${row.id}`.execute(f.db)).rows,
        ).toHaveLength(1);
        expect(
          (
            await sql`SELECT id FROM idempotency_keys WHERE company_id=${f.company} AND key_value=${key}`.execute(
              f.db,
            )
          ).rows,
        ).toHaveLength(0);
        expect(await deactivate('customer_contact', row.id, reasonId, key)).toMatchObject({
          active: false,
          version_no: 2,
        });
      },
    );
    it('unknown Contact consumer fails closed instead of guessing its live/history semantics', async () => {
      const row = await resource('customer_contact'),
        reasonId = await reason('customer_contact');
      await sql`CREATE TABLE customer_lifecycle_test_refs(company_id uuid,contact_id uuid,
        FOREIGN KEY(company_id,contact_id) REFERENCES customer_contacts(company_id,id))`.execute(
        f.db,
      );
      try {
        await sql`INSERT INTO customer_lifecycle_test_refs VALUES(${f.company},${row.id})`.execute(
          f.db,
        );
        await expect(deactivate('customer_contact', row.id, reasonId)).rejects.toMatchObject({
          code: 'DEPENDENCY_UNAVAILABLE',
        });
        expect(await f.service.detail(f.actor, 'customer_contact', row.id)).toMatchObject({
          active: true,
          version_no: 1,
        });
      } finally {
        await sql`DROP TABLE customer_lifecycle_test_refs`.execute(f.db);
      }
    });
    it('inactive parent blocks Contact command and preserves immutable parent lineage', async () => {
      const row = await resource('customer_contact'),
        reasonId = await reason('customer_contact');
      await sql`UPDATE customers SET active=false WHERE id=${row.customer_id}`.execute(f.db);
      await expect(deactivate('customer_contact', row.id, reasonId)).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
      });
      expect(await f.service.detail(f.actor, 'customer_contact', row.id)).toMatchObject({
        active: true,
        version_no: 1,
        customer_id: row.customer_id,
      });
    });
    if (native)
      it('concurrent Contact deactivate serializes with one winner and exact replay', async () => {
        const row = await resource('customer_contact'),
          reasonId = await reason('customer_contact'),
          keys = [randomUUID(), randomUUID()];
        const attempts = await Promise.allSettled(
          keys.map((key) => deactivate('customer_contact', row.id, reasonId, key)),
        );
        expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        expect(attempts.find((result) => result.status === 'rejected')).toMatchObject({
          reason: { code: 'VERSION_CONFLICT' },
        });
        const index = attempts.findIndex((result) => result.status === 'fulfilled');
        expect(await deactivate('customer_contact', row.id, reasonId, keys[index])).toMatchObject({
          active: false,
          version_no: 2,
        });
        expect(
          (
            await sql`SELECT id FROM audit_logs WHERE entity_id=${row.id} AND action='master.customer_contact.deactivated'`.execute(
              f.db,
            )
          ).rows,
        ).toHaveLength(1);
        expect(
          (await sql`SELECT id FROM outbox_events WHERE aggregate_id=${row.id}`.execute(f.db)).rows,
        ).toHaveLength(2);
      });
  });
}
