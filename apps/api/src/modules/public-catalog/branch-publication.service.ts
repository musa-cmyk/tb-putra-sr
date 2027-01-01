import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { branchPublication, type BranchPublication } from './publication.schemas.js';
import { projectPublicBranch, type PublicBranchRow } from './branch-projection.js';

type Trx = Transaction<DatabaseSchema>;
interface BranchState extends PublicBranchRow {
  id: string;
  company_id: string;
  active: boolean;
  public_enabled: boolean;
  version_no: number;
}
/** The stored address with the edited parts; parts this page does not know (plus code) stay. */
function editedAddress(stored: unknown, edited: BranchPublication['address']) {
  if (!edited) return stored;
  const base = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  return Object.fromEntries(
    Object.entries({ ...base, ...edited }).filter(([, value]) => value !== null),
  );
}
@Injectable()
export class BranchPublicationService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
  ) {}
  private async authorize(trx: Trx, actor: ActorContext, id: string, permission: string) {
    if (
      !(await this.access.hasCompanyScope(actor, trx)) ||
      !this.access.isContextAllowed(await this.access.scopes(actor, trx), actor.companyId, id)
    )
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Branch scope is required');
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Permission is required');
  }
  private async state(trx: Trx, company: string, id: string, lock = false) {
    const result =
      await sql<BranchState>`SELECT id,company_id,code,name,active,version_no,public_enabled,address_json,phone,public_whatsapp,public_map_url,business_hours_json
      FROM branches WHERE company_id=${company} AND id=${id} AND deleted_at IS NULL ${lock ? sql`FOR UPDATE` : sql``}`.execute(
        trx,
      );
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return result.rows[0];
  }
  async read(actor: ActorContext, id: string) {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await this.authorize(trx, actor, id, 'public.branch.read');
        return this.state(trx, actor.companyId, id);
      });
  }
  async preview(actor: ActorContext, id: string, input: unknown) {
    const candidate = branchPublication.parse(input);
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await this.authorize(trx, actor, id, 'public.branch.preview');
        const row = await this.state(trx, actor.companyId, id);
        if (!row.active) throw new AppError(409, 'STATE_CONFLICT', 'Branch must be active');
        const address_json = editedAddress(row.address_json, candidate.address);
        return { ...projectPublicBranch({ ...row, ...candidate, address_json }), preview: true };
      });
  }
  async command(
    actor: ActorContext,
    key: string,
    id: string,
    version: number,
    publish: boolean,
    input?: unknown,
  ) {
    const candidate = publish ? branchPublication.parse(input) : null,
      action = publish ? 'published' : 'unpublished';
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, id, 'public.branch.publish');
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`public.branch:${actor.companyId}`},0))`.execute(
        trx,
      );
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: `public.branch.${action}`,
        key,
        requestHash: this.idempotency.requestHash({ id, version, candidate }),
      });
      if (claim.replay) return claim.responseJson as unknown as BranchState;
      const before = await this.state(trx, actor.companyId, id, true);
      if (before.version_no !== version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
      if (candidate && !before.active)
        throw new AppError(409, 'STATE_CONFLICT', 'Branch must be active');
      if (candidate)
        await sql`UPDATE branches SET public_enabled=true,public_whatsapp=${candidate.public_whatsapp},public_map_url=${candidate.public_map_url},business_hours_json=${JSON.stringify(candidate.business_hours_json)}::jsonb,
        address_json=${JSON.stringify(editedAddress(before.address_json, candidate.address))}::jsonb,
        version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
          trx,
        );
      else
        await sql`UPDATE branches SET public_enabled=false,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
          trx,
        );
      const after = await this.state(trx, actor.companyId, id);
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: `public.branch.${action}`,
        entityType: 'branch',
        entityId: id,
        requestId: actor.requestId,
        before,
        after,
        branchId: id,
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'branch',
        aggregateId: id,
        eventType: `public.branch.${action}`,
        requestId: actor.requestId,
        payload: { version_no: after.version_no },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: JSON.parse(JSON.stringify(after)) as JsonValue,
        resourceType: 'branch',
        resourceId: id,
      });
      return after;
    });
  }
}
