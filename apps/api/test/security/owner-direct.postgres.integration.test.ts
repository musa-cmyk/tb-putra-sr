import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asOwner } from '../helpers/owner-direct.fixture.js';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import { ApprovalReadService } from '../../src/modules/approvals/approval-read.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';

// OWNER-DIRECT-01 (Owner 2026-12-26): the Owner's own change takes effect without the Pemeriksa,
// with a written reason; for everybody else maker and checker stay two people.
describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('OWNER-DIRECT-01 perubahan Pemilik langsung berlaku', () => {
  let db: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof pricingFixture>>,
    reads: ApprovalReadService;
  beforeAll(async () => {
    db = await pricingPostgres();
    f = await pricingFixture(db.database);
    await f.policy();
    reads = new ApprovalReadService(f.db, f.registry, new AccessPolicyService(f.db));
  }, 120_000);
  afterAll(async () => db?.close());

  const pending = async () => {
    const list = await f.service.save(f.actor, randomUUID(), f.listInput());
    const item = await f.service.save(
      f.actor,
      randomUUID(),
      f.itemInput(),
      undefined,
      undefined,
      String(list.id),
    );
    return { item, request: await f.propose(item) };
  };
  const owner = () => ({
    company: f.company,
    user: f.actor.userId,
    approverRole: f.checkerRole,
  });
  const approve = (id: string, comment?: string) =>
    f.actions.record(f.actor, id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
      ...(comment === undefined ? {} : { comment }),
    });
  const actionsOf = async (id: string) =>
    (
      await sql<{
        owner_direct: boolean;
        comment: string | null;
      }>`SELECT owner_direct,comment FROM approval_actions WHERE approval_request_id=${id}::uuid`.execute(
        f.db,
      )
    ).rows;
  const permitted = async (id: string) =>
    (await reads.detail(f.actor, id)).data.permitted_actions as string[];

  it('pembuat yang juga memegang peran Pemeriksa tetap ditolak tanpa izin Pemilik', async () => {
    const { request } = await pending();
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES(${f.company},${f.actor.userId},${f.checkerRole},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    try {
      expect(await permitted(request.id)).toEqual([]);
      await expect(approve(request.id, 'Coba')).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await actionsOf(request.id)).toEqual([]);
    } finally {
      await sql`DELETE FROM user_roles WHERE company_id=${f.company} AND user_id=${f.actor.userId}
        AND role_id=${f.checkerRole}`.execute(f.db);
    }
  }, 60_000);

  it('Pemilik memberlakukan harga sendiri: alasan wajib, tercatat, dan hanya untuk ajuannya sendiri', async () => {
    const { item, request } = await pending();
    await asOwner(f.db, owner(), async () => {
      expect(await permitted(request.id)).toEqual(['APPROVE']);
      for (const empty of [undefined, '   '])
        await expect(approve(request.id, empty)).rejects.toMatchObject({
          code: 'VALIDATION_FAILED',
        });
      await expect(
        f.actions.record(f.actor, request.id, randomUUID(), {
          action: 'REJECT',
          comment: 'Tidak jadi',
          expectedVersion: 1,
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await actionsOf(request.id)).toEqual([]);

      const done = await approve(request.id, ' Harga pabrik naik ');
      expect(done.approval.status).toBe('APPROVED');
    });
    expect(await actionsOf(request.id)).toEqual([
      { owner_direct: true, comment: 'Harga pabrik naik' },
    ]);
    const price = (
      await sql<{
        active: boolean;
      }>`SELECT active FROM price_list_items WHERE id=${String(item.id)}::uuid`.execute(f.db)
    ).rows[0]!;
    expect(price.active).toBe(true);
    const audit = (
      await sql<{ after_json: Record<string, unknown> }>`SELECT after_json FROM audit_logs
        WHERE entity_id=${request.id}::uuid AND action='approval.action.approved'`.execute(f.db)
    ).rows[0]!;
    expect(audit.after_json).toMatchObject({ owner_direct: true, reason: 'Harga pabrik naik' });
  }, 60_000);

  it('DENY tetap menang, dan Pemeriksa biasa tidak mendapat penanda Pemilik', async () => {
    const { request } = await pending();
    const deny = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by)
      VALUES(${deny},${f.company},'OWNER_DENY','Tolak',false,${f.actor.userId})`.execute(f.db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${deny},id,'DENY',${f.actor.userId} FROM permissions WHERE code='approval.owner.direct'`.execute(
      f.db,
    );
    try {
      await asOwner(f.db, owner(), async () => {
        await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
          VALUES(${f.company},${f.actor.userId},${deny},now()-interval '1 day',${f.actor.userId})`.execute(
          f.db,
        );
        await expect(approve(request.id, 'Coba')).rejects.toMatchObject({ code: 'FORBIDDEN' });
      });
    } finally {
      await sql`DELETE FROM user_roles WHERE company_id=${f.company} AND role_id=${deny}`.execute(
        f.db,
      );
      await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${deny}`.execute(
        f.db,
      );
    }
    await f.actions.record(f.checker, request.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    expect(await actionsOf(request.id)).toEqual([{ owner_direct: false, comment: null }]);
  }, 60_000);

  it('database menolak penanda Pemilik palsu', async () => {
    const { request } = await pending();
    const forge = (actor: string, comment: string | null) =>
      sql`INSERT INTO approval_actions(id,company_id,occurred_at,approval_request_id,step_no,actor_id,
          actor_role_id,action,comment,scope_type,scope_id,request_version_before,request_version_after,
          correlation_id,owner_direct)
        VALUES(${randomUUID()},${f.company},now(),${request.id},1,${actor},${f.checkerRole},'APPROVE',
          ${comment},'COMPANY',${f.company},1,2,${randomUUID()},true)`.execute(f.db);
    // The maker without the permission, and the checker who is not the maker.
    await expect(forge(f.actor.userId, 'Palsu')).rejects.toMatchObject({ code: '23514' });
    await expect(forge(f.checker.userId, 'Palsu')).rejects.toMatchObject({ code: '23514' });
    await asOwner(f.db, owner(), async () => {
      await expect(forge(f.actor.userId, ' ')).rejects.toMatchObject({ code: '23514' });
    });
    expect(await actionsOf(request.id)).toEqual([]);
  }, 60_000);
});
