import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { sql, type RawBuilder, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';

const text = (max: number) =>
  z
    .string()
    .refine((v) => !v.includes('\0'), 'Invalid text character')
    .transform((v) => v.normalize('NFC').trim())
    .pipe(z.string().min(1).max(max));
const optionalText = (max: number) =>
  z
    .string()
    .refine((v) => !v.includes('\0'), 'Invalid text character')
    .transform((v) => v.normalize('NFC').trim() || null)
    .pipe(z.string().max(max).nullable())
    .nullable()
    .optional()
    .default(null);
const branchId = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const editableNullableText = (max: number) =>
  z
    .string()
    .refine((v) => !v.includes('\0'), 'Invalid text character')
    .transform((v) => v.normalize('NFC').trim() || null)
    .pipe(z.string().max(max).nullable())
    .nullable();
export const employeeMetadataSchema = z
  .object({
    employee_no: text(32),
    full_name: text(160),
    phone: editableNullableText(32),
    job_title: editableNullableText(96),
    expected_version: z.number().int().positive().max(2147483646).optional(),
  })
  .strict();
export const employeeCreateSchema = z
  .object({
    employee_no: text(32),
    full_name: text(160),
    employment_status: text(24),
    branch_id: branchId.nullable().optional().default(null),
    phone: optionalText(32),
    job_title: optionalText(96),
  })
  .strict(); // Profile only: no account, role, grant, active, credentials or assignment input.
export const employeePageSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    search: z.string().trim().max(160).optional(),
    cursor: z.string().min(1).max(2048).optional(),
    branch_id: branchId.optional(),
    active: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  })
  .strict();
const employeeRecordSchema = z
  .object({
    id: z.string().uuid(),
    employee_no: z.string(),
    full_name: z.string(),
    branch_id: z.string().uuid().nullable(),
    branch_code: z.string().nullable(),
    branch_name: z.string().nullable(),
    phone: z.string().nullable(),
    job_title: z.string().nullable(),
    employment_status: z.string(),
    active: z.boolean(),
    version_no: z.number().int().positive(),
  })
  .strict();
const createdSchema = z
  .object({
    id: z.string().uuid(),
    employee_no: z.string(),
    version_no: z.number().int().positive(),
  })
  .strict();
const cursorSchema = z
  .object({
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    employee_no: z.string().max(32),
    id: z.string().uuid(),
  })
  .strict();
export type EmployeeRecord = z.output<typeof employeeRecordSchema>;
export type EmployeeCreated = z.output<typeof createdSchema>;
type Trx = Transaction<DatabaseSchema>;

// Employee has an optional branch, never an implied warehouse/counter or login authority.
export function employeeScope(companyId: string, scopes: EffectiveScope[]): RawBuilder<boolean> {
  const match = (s: EffectiveScope) =>
    s.scope_type === 'COMPANY'
      ? sql<boolean>`${s.scope_id}::uuid=${companyId}::uuid`
      : s.scope_type === 'BRANCH'
        ? sql<boolean>`r.branch_id=${s.scope_id}::uuid`
        : sql<boolean>`false`;
  const allow = scopes.filter((s) => s.effect === 'ALLOW').map(match),
    deny = scopes.filter((s) => s.effect === 'DENY').map(match);
  return sql<boolean>`(${allow.length ? sql.join(allow, sql` OR `) : sql`false`}) AND NOT (${deny.length ? sql.join(deny, sql` OR `) : sql`false`})`;
}

@Injectable()
export class EmployeeService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private async authority(trx: Trx, actor: ActorContext, permission: string, lock: boolean) {
    const session = await sql<{
      captured_at: Date;
    }>`SELECT now() AS captured_at FROM user_sessions s
      JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id JOIN companies c ON c.id=s.company_id
      WHERE s.id=${actor.sessionId} AND s.user_id=${actor.userId} AND s.company_id=${actor.companyId}
        AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL
        AND s.idle_expires_at>now() AND s.absolute_expires_at>now()
        AND u.active=true AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active=true
      ${lock ? sql`FOR UPDATE OF s,u` : sql``}`.execute(trx);
    if (!session.rows[0]) throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is not active');
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
    return {
      scopes: await this.access.scopes(actor, trx),
      captured: session.rows[0].captured_at.toISOString(),
    };
  }

  async read(actor: ActorContext, filters: z.output<typeof employeePageSchema>, id?: string) {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await sql`SET TRANSACTION READ ONLY`.execute(trx);
        const authority = await this.authority(trx, actor, 'admin.employee.read', false);
        const binding = createHash('sha256')
          .update(
            JSON.stringify({
              actor: [actor.companyId, actor.userId, actor.sessionId, actor.securityEpoch],
              filters: [
                filters.limit,
                filters.search ?? '',
                filters.branch_id ?? null,
                filters.active ?? null,
              ],
              scopes: authority.scopes
                .map((s) => `${s.scope_type}:${s.scope_id}:${s.effect}`)
                .sort(),
            }),
          )
          .digest('hex');
        let cursor: z.output<typeof cursorSchema> | undefined;
        if (filters.cursor) {
          try {
            cursor = cursorSchema.parse(
              JSON.parse(Buffer.from(filters.cursor, 'base64url').toString('utf8')),
            );
          } catch {
            throw AppError.validation('cursor', 'INVALID_CURSOR', 'Cursor is invalid');
          }
          if (cursor.binding !== binding)
            throw AppError.validation(
              'cursor',
              'INVALID_CURSOR',
              'Refresh after context or filter changes',
            );
        }
        const where = [
          sql<boolean>`r.company_id=${actor.companyId} AND r.deleted_at IS NULL`,
          employeeScope(actor.companyId, authority.scopes),
        ];
        if (id) where.push(sql<boolean>`r.id=${id}::uuid`);
        if (filters.branch_id) where.push(sql<boolean>`r.branch_id=${filters.branch_id}::uuid`);
        if (filters.active !== undefined) where.push(sql<boolean>`r.active=${filters.active}`);
        if (filters.search) {
          const p = `%${filters.search.replace(/[\\%_]/g, '\\$&')}%`;
          where.push(sql<boolean>`(r.employee_no ILIKE ${p} OR r.full_name ILIKE ${p})`);
        }
        if (cursor)
          where.push(sql<boolean>`(r.employee_no,r.id)>(${cursor.employee_no},${cursor.id}::uuid)`);
        const records = await sql<EmployeeRecord>`SELECT r.id,r.employee_no,r.full_name,r.branch_id,
        b.code AS branch_code,b.name AS branch_name,r.phone,r.job_title,r.employment_status,r.active,r.version_no
        FROM employees r LEFT JOIN branches b ON b.id=r.branch_id AND b.company_id=r.company_id
        WHERE ${sql.join(where, sql` AND `)} ORDER BY r.employee_no,r.id LIMIT ${id ? 1 : filters.limit + 1}`.execute(
          trx,
        );
        if (id && !records.rows[0])
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Employee was not found');
        const parsed = z
          .array(employeeRecordSchema)
          .safeParse(records.rows.slice(0, id ? 1 : filters.limit));
        if (!parsed.success)
          throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Employee view is unavailable');
        const items = parsed.data;
        const last = items.at(-1);
        return {
          items,
          dataAsOf: authority.captured,
          next:
            !id && records.rows.length > filters.limit && last
              ? Buffer.from(
                  JSON.stringify({ binding, employee_no: last.employee_no, id: last.id }),
                ).toString('base64url')
              : null,
        };
      });
  }

  async updateMetadata(
    actor: ActorContext,
    id: string,
    key: string,
    expected: number,
    body: unknown,
  ): Promise<EmployeeCreated> {
    id = z.string().uuid().parse(id).toLowerCase();
    z.string().min(1).max(128).parse(key);
    z.number().int().positive().max(2147483646).parse(expected);
    const input = employeeMetadataSchema.parse(body);
    if (input.expected_version !== undefined && input.expected_version !== expected)
      throw AppError.validation(
        'expected_version',
        'VERSION_MISMATCH',
        'Header and body versions must match',
      );
    try {
      return await this.db.transaction().execute(async (trx) => {
        const { scopes } = await this.authority(trx, actor, 'admin.employee.update', true);
        const current = (
          await sql<
            Pick<
              EmployeeRecord,
              | 'id'
              | 'employee_no'
              | 'full_name'
              | 'phone'
              | 'job_title'
              | 'branch_id'
              | 'version_no'
            >
          >`
        SELECT r.id,r.employee_no,r.full_name,r.phone,r.job_title,r.branch_id,r.version_no FROM employees r
        WHERE r.company_id=${actor.companyId} AND r.id=${id}::uuid AND r.deleted_at IS NULL
          AND ${employeeScope(actor.companyId, scopes)} FOR UPDATE OF r`.execute(trx)
        ).rows[0];
        if (!current) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Employee was not found');
        const metadata = {
          employee_no: input.employee_no,
          full_name: input.full_name,
          phone: input.phone,
          job_title: input.job_title,
        };
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: 'admin.employee.update',
          key,
          requestHash: this.idempotency.requestHash({
            actor: actor.userId,
            id,
            expected,
            metadata,
          }),
        });
        if (claim.replay) {
          const receipt = createdSchema.safeParse(claim.responseJson);
          if (
            !receipt.success ||
            claim.resourceType !== 'employee' ||
            claim.resourceId !== id ||
            receipt.data.id !== id ||
            receipt.data.employee_no !== input.employee_no ||
            receipt.data.version_no !== expected + 1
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
        const policies = await sql<{ id: string }>`SELECT p.id FROM approval_policies p
        WHERE p.company_id=${actor.companyId} AND p.action_code='admin.employee.update' AND p.active=true AND p.deleted_at IS NULL
          AND p.effective_from<=now() AND (p.effective_to IS NULL OR p.effective_to>now())
          AND ((p.scope_type='COMPANY' AND (p.scope_id IS NULL OR p.scope_id=${actor.companyId}::uuid))
            OR (p.scope_type='BRANCH' AND p.scope_id=${current.branch_id}::uuid)) FOR SHARE`.execute(
          trx,
        );
        if (policies.rows.length)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Configured approval is required',
            false,
            [
              {
                field: 'full_name',
                code: 'APPROVAL_REQUIRED',
                message: 'Use the configured approval workflow',
              },
            ],
            'APPROVAL_REQUIRED',
          );
        const changed = (Object.keys(metadata) as (keyof typeof metadata)[]).filter(
          (field) => metadata[field] !== current[field],
        );
        const updated = (
          await sql<EmployeeCreated>`UPDATE employees SET employee_no=${input.employee_no},full_name=${input.full_name},
        phone=${input.phone},job_title=${input.job_title},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
        WHERE company_id=${actor.companyId} AND id=${id}::uuid AND version_no=${expected}
        RETURNING id,employee_no,version_no`.execute(trx)
        ).rows[0];
        if (!updated)
          throw new AppError(409, 'VERSION_CONFLICT', 'Current resource version is required');
        const parsed = createdSchema.safeParse(updated);
        if (
          !parsed.success ||
          parsed.data.id !== id ||
          parsed.data.employee_no !== input.employee_no ||
          parsed.data.version_no !== expected + 1
        )
          throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Employee receipt is unavailable');
        const result = parsed.data;
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: 'admin.employee.updated',
          entityType: 'employee',
          entityId: id,
          requestId: actor.requestId,
          branchId: current.branch_id,
          before: { id, version_no: current.version_no, branch_id: current.branch_id },
          after: {
            id,
            version_no: result.version_no,
            branch_id: current.branch_id,
            changed_fields: changed,
          },
        });
        await this.outbox.append(trx, {
          companyId: actor.companyId,
          aggregateType: 'employee',
          aggregateId: id,
          eventType: 'admin.employee.updated',
          requestId: actor.requestId,
          payload: {
            resource_id: id,
            version_no: result.version_no,
            branch_id: current.branch_id,
            changed_fields: changed,
          },
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 200,
          responseJson: result,
          resourceType: 'employee',
          resourceId: id,
        });
        return result;
      });
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === '23505' &&
        'constraint' in error &&
        error.constraint === 'employees_number_uq'
      )
        throw new AppError(409, 'CONFLICT', 'Employee number is unavailable', false, [
          { field: 'employee_no', code: 'NOT_AVAILABLE', message: 'Choose another number' },
        ]);
      throw error;
    }
  }

  async create(actor: ActorContext, key: string, body: unknown): Promise<EmployeeCreated> {
    z.string().min(1).max(128).parse(key);
    const input = employeeCreateSchema.parse(body);
    try {
      return await this.db.transaction().execute(async (trx) => {
        const { scopes } = await this.authority(trx, actor, 'admin.employee.create', true);
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: 'admin.employee.create',
          key,
          requestHash: this.idempotency.requestHash({ actor: actor.userId, input }),
        });
        if (claim.replay) {
          const receipt = createdSchema.safeParse(claim.responseJson);
          if (
            !receipt.success ||
            claim.resourceType !== 'employee' ||
            claim.resourceId !== receipt.data.id
          )
            throw new AppError(
              503,
              'DEPENDENCY_UNAVAILABLE',
              'Stored command receipt is unavailable',
            );
          // Receipt access rechecks the current resource scope, not the original branch from the body.
          const visible = await sql<{ id: string }>`SELECT r.id FROM employees r
          WHERE r.company_id=${actor.companyId} AND r.id=${receipt.data.id}::uuid AND r.deleted_at IS NULL
            AND ${employeeScope(actor.companyId, scopes)} FOR SHARE OF r`.execute(trx);
          if (!visible.rows[0])
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Employee was not found');
          return receipt.data;
        }
        if (!this.access.isContextAllowed(scopes, actor.companyId, input.branch_id))
          throw new AppError(403, 'SCOPE_FORBIDDEN', 'Target scope is not permitted');
        if (input.branch_id) {
          const branch = await sql<{
            id: string;
          }>`SELECT id FROM branches WHERE company_id=${actor.companyId}
          AND id=${input.branch_id}::uuid AND active=true AND deleted_at IS NULL FOR SHARE`.execute(
            trx,
          );
          if (!branch.rows[0])
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Branch was not found');
        }
        // Any applicable configured create policy holds the operation. Do not interpret conditions
        // as permission to bypass approval or manufacture an approval request/activation adapter.
        const policies = await sql<{ id: string }>`SELECT p.id FROM approval_policies p
        WHERE p.company_id=${actor.companyId} AND p.action_code='admin.employee.create' AND p.active=true AND p.deleted_at IS NULL
          AND p.effective_from<=now() AND (p.effective_to IS NULL OR p.effective_to>now())
          AND ((p.scope_type='COMPANY' AND (p.scope_id IS NULL OR p.scope_id=${actor.companyId}::uuid))
            OR (p.scope_type='BRANCH' AND p.scope_id=${input.branch_id}::uuid)) FOR SHARE`.execute(
          trx,
        );
        if (policies.rows.length)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Configured approval is required',
            false,
            [
              {
                field: 'employee_no',
                code: 'APPROVAL_REQUIRED',
                message: 'Use the configured approval workflow',
              },
            ],
            'APPROVAL_REQUIRED',
          );
        const id = randomUUID();
        const created = (
          await sql<EmployeeCreated>`INSERT INTO employees(id,company_id,employee_no,branch_id,full_name,phone,job_title,employment_status,created_by)
        VALUES(${id},${actor.companyId},${input.employee_no},${input.branch_id},${input.full_name},${input.phone},${input.job_title},${input.employment_status},${actor.userId})
        RETURNING id,employee_no,version_no`.execute(trx)
        ).rows[0];
        const parsed = createdSchema.safeParse(created);
        if (!parsed.success)
          throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Employee receipt is unavailable');
        const result = parsed.data;
        // Profile contact/HR values never enter a broadly readable audit diff, event or receipt.
        const metadata = {
          id: result.id,
          version_no: result.version_no,
          branch_id: input.branch_id,
          changed_fields: Object.keys(input),
        };
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: 'admin.employee.created',
          entityType: 'employee',
          entityId: id,
          requestId: actor.requestId,
          branchId: input.branch_id,
          before: null,
          after: metadata,
        });
        await this.outbox.append(trx, {
          companyId: actor.companyId,
          aggregateType: 'employee',
          aggregateId: id,
          eventType: 'admin.employee.created',
          requestId: actor.requestId,
          payload: { resource_id: id, version_no: result.version_no, branch_id: input.branch_id },
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 201,
          responseJson: result,
          resourceType: 'employee',
          resourceId: id,
        });
        return result;
      });
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === '23505' &&
        'constraint' in error &&
        error.constraint === 'employees_number_uq'
      )
        throw new AppError(409, 'CONFLICT', 'Employee number is unavailable', false, [
          { field: 'employee_no', code: 'NOT_AVAILABLE', message: 'Choose another number' },
        ]);
      throw error;
    }
  }
}
