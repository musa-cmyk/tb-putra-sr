import { sql, type Transaction, type RawBuilder } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type { EffectiveScope } from '../identity-access/access-policy.service.js';
import { salesManualPermissions } from './sales-manual-permissions.js';
import {
  SALES_LIMIT_SUBJECT,
  type SalesManualLimitService,
  type SalesLimitRow,
} from './sales-manual-limit.service.js';

const scope = z.enum(['COMPANY', 'BRANCH', 'ROLE', 'USER']);
export const salesLimitListQuery = z
  .object({
    scope_type: scope.optional(),
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().uuid().optional(),
  })
  .strict();
export const salesLimitTargetQuery = z
  .object({
    scope_type: scope,
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().uuid().optional(),
    search: z.string().trim().max(160).default(''),
  })
  .strict();
type Scope = z.infer<typeof scope>;
type Trx = Transaction<DatabaseSchema>;
type Target = { id: string; name: string; code: string };
type Row = Omit<SalesLimitRow, 'effective_from' | 'effective_to'> & {
  effective_from: Date;
  effective_to: Date | null;
  target_name: string;
  currently_effective: boolean;
  approval_request: {
    id: string;
    document_no: string;
    status: string;
    target_active: boolean;
  } | null;
  can_activate: boolean;
  can_deactivate: boolean;
};

// LIM-UI: server-only pilihan target minimal; tidak memberi akses IAM/Master umum.
export class SalesManualLimitReadService {
  constructor(readonly limits: SalesManualLimitService) {}
  private async authorize(trx: Trx, actor: ActorContext) {
    await this.limits.runtime.assert(trx);
    const scopes = await this.limits.pricing.authorize(
      trx,
      actor,
      salesManualPermissions.LIMIT_MANAGE,
    );
    const access = this.limits.pricing.access;
    const global = access.isContextAllowed(scopes, actor.companyId);
    const branches = scopes
      .filter(
        (s) =>
          s.scope_type === 'BRANCH' &&
          s.effect === 'ALLOW' &&
          access.isContextAllowed(scopes, actor.companyId, s.scope_id),
      )
      .map((s) => s.scope_id);
    const allowed: Scope[] = global
      ? ['COMPANY', 'BRANCH', 'ROLE', 'USER']
      : branches.length
        ? ['BRANCH']
        : [];
    if (!allowed.length)
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Cakupan pengelolaan batas belum tersedia.');
    return { scopes, global, branches, allowed };
  }
  private branchPredicate(
    scopes: EffectiveScope[],
    global: boolean,
    branches: string[],
    column: RawBuilder<unknown>,
  ) {
    if (!global)
      return branches.length
        ? sql<boolean>`${column} IN (${sql.join(branches)})`
        : sql<boolean>`false`;
    const denied = scopes
      .filter((s) => s.scope_type === 'BRANCH' && s.effect === 'DENY')
      .map((s) => s.scope_id);
    return denied.length
      ? sql<boolean>`${column} NOT IN (${sql.join(denied)})`
      : sql<boolean>`true`;
  }
  private async audit(
    trx: Trx,
    actor: ActorContext,
    action: string,
    entityId: string,
    after: Record<string, unknown>,
  ) {
    await this.limits.pricing.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action,
      entityType: SALES_LIMIT_SUBJECT,
      entityId,
      requestId: actor.requestId,
      after,
    });
  }
  async targets(actor: ActorContext, raw: unknown) {
    const input = salesLimitTargetQuery.parse(raw);
    return this.limits.db.transaction().execute(async (trx) => {
      const state = await this.authorize(trx, actor);
      if (!state.allowed.includes(input.scope_type))
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Jenis target berada di luar cakupan Anda.');
      const branch = this.branchPredicate(state.scopes, state.global, state.branches, sql`id`);
      const source = {
        COMPANY: sql<Target>`SELECT id,name,code FROM companies WHERE id=${actor.companyId} AND active`,
        BRANCH: sql<Target>`SELECT id,name,code FROM branches WHERE company_id=${actor.companyId} AND active AND deleted_at IS NULL AND ${branch}`,
        ROLE: sql<Target>`SELECT id,name,code FROM roles WHERE company_id=${actor.companyId} AND active AND deleted_at IS NULL`,
        USER: sql<Target>`SELECT id,username name,username code FROM users WHERE company_id=${actor.companyId} AND active AND deleted_at IS NULL`,
      }[input.scope_type];
      const rows = (
        await sql<Target>`SELECT * FROM (${source}) target WHERE ${input.cursor ? sql`id>${input.cursor}::uuid` : sql`true`} AND (name ILIKE ${'%' + input.search + '%'} OR code ILIKE ${'%' + input.search + '%'}) ORDER BY id LIMIT ${input.page_size + 1}`.execute(
          trx,
        )
      ).rows;
      const items = rows.slice(0, input.page_size),
        next = rows.length > input.page_size ? items.at(-1)!.id : null;
      await this.audit(trx, actor, 'sales.manual_limit.targets_read', actor.companyId, {
        scope_type: input.scope_type,
        count: items.length,
      });
      return { items, next_cursor: next, allowed_scope_types: state.allowed };
    });
  }
  async list(actor: ActorContext, raw: unknown) {
    const input = salesLimitListQuery.parse(raw);
    return this.limits.db.transaction().execute(async (trx) => {
      const state = await this.authorize(trx, actor);
      if (input.scope_type && !state.allowed.includes(input.scope_type))
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Jenis target berada di luar cakupan Anda.');
      const branches = this.branchPredicate(
        state.scopes,
        state.global,
        state.branches,
        sql`l.scope_id`,
      );
      const visible = sql`(
     (l.scope_type='COMPANY' AND l.scope_id=${actor.companyId}::uuid AND ${state.global}) OR
     (l.scope_type='BRANCH' AND ${branches} AND EXISTS(SELECT 1 FROM branches t WHERE t.company_id=l.company_id AND t.id=l.scope_id AND t.active AND t.deleted_at IS NULL)) OR
     (l.scope_type='ROLE' AND ${state.global} AND EXISTS(SELECT 1 FROM roles t WHERE t.company_id=l.company_id AND t.id=l.scope_id AND t.active AND t.deleted_at IS NULL)) OR
     (l.scope_type='USER' AND ${state.global} AND EXISTS(SELECT 1 FROM users t WHERE t.company_id=l.company_id AND t.id=l.scope_id AND t.active AND t.deleted_at IS NULL)))`;
      const readApproval = await this.limits.pricing.access.hasPermission(
        actor,
        'approval.request.read',
        trx,
      );
      const rows = (
        await sql<Row>`SELECT l.id,l.company_id,l.scope_type,l.scope_id,l.allowance_amount,l.currency_code,l.effective_from,l.effective_to,l.reason,l.active,l.version_no,l.approval_request_id,l.deactivation_request_id,l.created_by,
     CASE l.scope_type WHEN 'COMPANY' THEN (SELECT name FROM companies WHERE id=l.scope_id) WHEN 'BRANCH' THEN (SELECT name FROM branches WHERE company_id=l.company_id AND id=l.scope_id) WHEN 'ROLE' THEN (SELECT name FROM roles WHERE company_id=l.company_id AND id=l.scope_id) ELSE (SELECT username FROM users WHERE company_id=l.company_id AND id=l.scope_id) END target_name,
     (l.active AND l.effective_from<=clock_timestamp() AND (l.effective_to IS NULL OR l.effective_to>clock_timestamp())) currently_effective,
     CASE WHEN ${readApproval} THEN (SELECT jsonb_build_object('id',r.id,'document_no',r.document_no,'status',CASE WHEN r.status IN ('PENDING','IN_REVIEW') AND r.expires_at<=clock_timestamp() THEN 'EXPIRED' ELSE r.status END,'target_active',(r.proposed_payload_json->>'target_active')::boolean) FROM approval_requests r WHERE r.company_id=l.company_id AND r.subject_type=${SALES_LIMIT_SUBJECT} AND r.subject_id=l.id ORDER BY r.requested_at DESC,r.id DESC LIMIT 1) ELSE NULL END approval_request,
     (NOT l.active AND l.deactivation_request_id IS NULL AND l.effective_from>clock_timestamp() AND NOT EXISTS(SELECT 1 FROM approval_requests r WHERE r.company_id=l.company_id AND r.subject_type=${SALES_LIMIT_SUBJECT} AND r.subject_id=l.id AND r.status IN ('PENDING','IN_REVIEW') AND (r.expires_at IS NULL OR r.expires_at>clock_timestamp()))) can_activate,
     (l.active AND NOT EXISTS(SELECT 1 FROM approval_requests r WHERE r.company_id=l.company_id AND r.subject_type=${SALES_LIMIT_SUBJECT} AND r.subject_id=l.id AND r.status IN ('PENDING','IN_REVIEW') AND (r.expires_at IS NULL OR r.expires_at>clock_timestamp()))) can_deactivate
     FROM sales_manual_limits l WHERE l.company_id=${actor.companyId} AND ${visible} AND ${input.scope_type ? sql`l.scope_type=${input.scope_type}` : sql`true`} AND ${input.cursor ? sql`l.id>${input.cursor}::uuid` : sql`true`} ORDER BY l.id LIMIT ${input.page_size + 1}`.execute(
          trx,
        )
      ).rows;
      const items = rows.slice(0, input.page_size).map((row) => ({
        ...row,
        effective_from: row.effective_from.toISOString(),
        effective_to: row.effective_to?.toISOString() ?? null,
      }));
      await this.audit(trx, actor, 'sales.manual_limit.list_read', actor.companyId, {
        scope_type: input.scope_type ?? null,
        count: items.length,
      });
      return {
        items,
        next_cursor: rows.length > input.page_size ? items.at(-1)!.id : null,
        allowed_scope_types: state.allowed,
        default_allowance_amount: '0.00',
        combination: 'PRICE_REDUCTION_PLUS_LINE_AND_INVOICE_DISCOUNTS' as const,
        precedence: 'MINIMUM_APPLICABLE' as const,
      };
    });
  }
  async detail(actor: ActorContext, id: string) {
    return this.limits.db.transaction().execute(async (trx) => {
      const row = await this.limits.row(trx, actor, id);
      await this.limits.authorizeManager(trx, actor, row);
      await this.audit(trx, actor, 'sales.manual_limit.detail_read', row.id, {
        scope_type: row.scope_type,
        version_no: row.version_no,
      });
      return row;
    });
  }
}
