import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { organizationScope, type OrganizationKind } from './organization-read.service.js';

export function organizationNameSchema(kind: OrganizationKind) {
  return z
    .object({
      name: z
        .string()
        .transform((v) => v.normalize('NFC').trim().replace(/\s+/gu, ' '))
        .pipe(
          z
            .string()
            .min(1)
            .max(kind === 'counter' ? 96 : 160),
        ),
      comment: z.string().trim().min(1).max(2000),
      expected_version: z.number().int().positive().max(2147483647).optional(),
    })
    .strict(); // No code/parent/active/flag/approval overrides in this path.
}
const resultSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().min(1).max(160),
    version_no: z.number().int().positive(),
  })
  .strict();
export type OrganizationNameResult = z.output<typeof resultSchema>;
const tables = { branch: 'branches', warehouse: 'warehouses', counter: 'counters' } as const;
interface Current extends OrganizationNameResult {
  branch_id: string | null;
  default_warehouse_id: string | null;
  public_enabled: boolean | null;
}

@Injectable()
export class OrganizationNameService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async update(
    actor: ActorContext,
    kind: OrganizationKind,
    id: string,
    key: string,
    expected: number,
    body: unknown,
  ): Promise<OrganizationNameResult> {
    id = z.string().uuid().parse(id).toLowerCase();
    z.string().min(1).max(128).parse(key);
    z.number().int().positive().max(2147483647).parse(expected);
    const input = organizationNameSchema(kind).parse(body);
    if (input.expected_version !== undefined && input.expected_version !== expected)
      throw AppError.validation(
        'expected_version',
        'VERSION_MISMATCH',
        'Header and body versions must match',
      );
    const action = `admin.${kind}.update`;
    return this.db.transaction().execute(async (trx) => {
      // Same session/user lock discipline as existing privileged master commands.
      const session = await sql<{ id: string }>`SELECT s.id FROM user_sessions s
        JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id
        JOIN companies c ON c.id=s.company_id
        WHERE s.id=${actor.sessionId} AND s.user_id=${actor.userId} AND s.company_id=${actor.companyId}
          AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE'
          AND s.idle_expires_at>now() AND s.absolute_expires_at>now()
          AND u.active=true AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active=true
        FOR UPDATE OF s,u`.execute(trx);
      if (!session.rows[0])
        throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is not active');
      if (!(await this.access.hasPermission(actor, action, trx)))
        throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
      const scopes = await this.access.scopes(actor, trx);
      const current = (
        await sql<Current>`SELECT r.id,r.name,r.version_no,
        ${kind === 'branch' ? sql`r.public_enabled` : sql`NULL::boolean AS public_enabled`},
        ${kind === 'branch' ? sql`NULL::uuid AS branch_id` : sql`r.branch_id`},
        ${kind === 'counter' ? sql`r.default_warehouse_id` : sql`NULL::uuid AS default_warehouse_id`}
        FROM ${sql.table(tables[kind])} r
        WHERE r.company_id=${actor.companyId} AND r.id=${id}::uuid AND r.deleted_at IS NULL
          AND ${organizationScope(kind, actor.companyId, scopes)} FOR UPDATE OF r`.execute(trx)
      ).rows[0];
      if (!current) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource was not found');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: action,
        key,
        requestHash: this.idempotency.requestHash({
          actor: actor.userId,
          kind,
          id,
          expected,
          name: input.name,
          comment: input.comment,
        }),
      });
      if (claim.replay) {
        // Current authority and visibility were checked before exposing the receipt.
        const receipt = resultSchema.safeParse(claim.responseJson);
        if (
          !receipt.success ||
          receipt.data.id !== id ||
          claim.resourceId !== id ||
          claim.resourceType !== kind
        )
          throw new AppError(
            503,
            'DEPENDENCY_UNAVAILABLE',
            'Stored command receipt is unavailable',
          );
        return receipt.data;
      }
      if (current.version_no !== expected)
        throw new AppError(409, 'VERSION_CONFLICT', 'Current resource version is required');
      if (kind === 'branch' && current.public_enabled !== false)
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Published branch name requires a controlled workflow',
          false,
          [
            {
              field: 'name',
              code: 'APPROVAL_REQUIRED',
              message: 'Public branch name is protected',
            },
          ],
          'APPROVAL_REQUIRED',
        );
      const branch = kind === 'branch' ? id : current.branch_id;
      const warehouse = kind === 'warehouse' ? id : current.default_warehouse_id;
      const counter = kind === 'counter' ? id : null;
      const policies = await sql<{ id: string }>`SELECT p.id FROM approval_policies p
        WHERE p.company_id=${actor.companyId} AND p.action_code=${action} AND p.active=true AND p.deleted_at IS NULL
          AND p.effective_from<=now() AND (p.effective_to IS NULL OR p.effective_to>now())
          AND ((p.scope_type='COMPANY' AND (p.scope_id IS NULL OR p.scope_id=${actor.companyId}::uuid))
            OR (p.scope_type='BRANCH' AND p.scope_id=${branch}::uuid)
            OR (p.scope_type='WAREHOUSE' AND p.scope_id=${warehouse}::uuid)
            OR (p.scope_type='COUNTER' AND p.scope_id=${counter}::uuid)) FOR SHARE`.execute(trx);
      // Do not guess a condition or synthesize an approval adapter. A configured
      // update policy keeps the operation blocked until that flow is available.
      if (policies.rows.length)
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Configured approval is required',
          false,
          [
            {
              field: 'name',
              code: 'APPROVAL_REQUIRED',
              message: 'Use the configured approval workflow',
            },
          ],
          'APPROVAL_REQUIRED',
        );
      const updated = (
        await sql<OrganizationNameResult>`UPDATE ${sql.table(tables[kind])}
        SET name=${input.name},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
        WHERE company_id=${actor.companyId} AND id=${id}::uuid AND version_no=${expected}
        RETURNING id,name,version_no`.execute(trx)
      ).rows[0];
      if (!updated)
        throw new AppError(409, 'VERSION_CONFLICT', 'Current resource version is required');
      const response = resultSchema.parse(updated);
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: `admin.${kind}.updated`,
        entityType: kind,
        entityId: id,
        requestId: actor.requestId,
        branchId: branch,
        before: { name: current.name, version_no: current.version_no },
        after: { ...response, changed_fields: ['name'], comment: input.comment },
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: kind,
        aggregateId: id,
        eventType: `admin.${kind}.updated`,
        requestId: actor.requestId,
        payload: { changed_fields: ['name'], resource: response },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: response,
        resourceType: kind,
        resourceId: id,
      });
      return response; // Transaction commit must resolve before the caller receives data.
    });
  }
}
