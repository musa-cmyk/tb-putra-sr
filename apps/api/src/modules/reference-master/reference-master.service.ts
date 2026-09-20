import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';

export type ReferenceKind = 'category' | 'brand' | 'unit';
type ReferenceTable = 'categories' | 'brands' | 'units';
type ChangeKind = 'CREATED' | 'UPDATED' | 'ACTIVATED' | 'DEACTIVATED';

export interface ReferencePageInput {
  pageSize: number;
  cursor?: string | undefined;
  search?: string | undefined;
  active?: boolean | undefined;
}

export interface CategoryInput {
  code: string;
  name: string;
  parent_id?: string | null | undefined;
}

export interface BrandInput {
  code: string;
  name: string;
  description?: string | null | undefined;
}

export interface UnitInput {
  code: string;
  name: string;
  dimension: string;
  decimal_scale: number;
}

export interface CategoryUpdate {
  code?: string | undefined;
  name?: string | undefined;
  parent_id?: string | null | undefined;
}
export interface BrandUpdate {
  code?: string | undefined;
  name?: string | undefined;
  description?: string | null | undefined;
}
export interface UnitUpdate {
  code?: string | undefined;
  name?: string | undefined;
  dimension?: string | undefined;
  decimal_scale?: number | undefined;
}
type ReferenceInput = CategoryInput | BrandInput | UnitInput;
type ReferenceUpdate = CategoryUpdate | BrandUpdate | UnitUpdate;

export interface ReferenceRow extends Record<string, JsonValue> {
  id: string;
  company_id: string;
  code: string;
  parent_id?: string | null;
  active: boolean;
  version_no: number;
}

interface CursorValue {
  code: string;
  id: string;
}

const configuration = {
  category: { table: 'categories', event: 'master.category.changed' },
  brand: { table: 'brands', event: 'master.brand.changed' },
  unit: { table: 'units', event: 'master.unit.changed' },
} as const satisfies Record<ReferenceKind, { table: ReferenceTable; event: string }>;

function normalizeCode(value: string): string {
  return value.trim().toUpperCase();
}

function normalizeName(value: string): string {
  return value.normalize('NFC').trim().replaceAll(/\s+/gu, ' ');
}

@Injectable()
export class ReferenceMasterService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
  ) {}

  list(
    kind: ReferenceKind,
    companyId: string,
    page: ReferencePageInput,
  ): Promise<{ items: ReferenceRow[]; next: string | null }> {
    const cursor = page.cursor ? this.decodeCursor(page.cursor) : undefined;
    const table = configuration[kind].table;
    const search = page.search ? `%${page.search.trim()}%` : undefined;
    return sql<ReferenceRow>`
      SELECT * FROM ${sql.table(table)}
      WHERE company_id=${companyId} AND deleted_at IS NULL
        ${page.active === undefined ? sql`` : sql`AND active=${page.active}`}
        ${search ? sql`AND (code ILIKE ${search} OR name ILIKE ${search})` : sql``}
        ${cursor ? sql`AND (code, id) > (${cursor.code}, ${cursor.id}::uuid)` : sql``}
      ORDER BY code, id
      LIMIT ${page.pageSize + 1}
    `
      .execute(this.db)
      .then((result) => {
        const items = result.rows.slice(0, page.pageSize).map((row) => this.serialize(row));
        const last = items.at(-1);
        return {
          items,
          next:
            result.rows.length > page.pageSize && last
              ? this.encodeCursor({ code: String(last.code), id: last.id })
              : null,
        };
      });
  }

  async detail(kind: ReferenceKind, companyId: string, id: string): Promise<ReferenceRow> {
    const result = await sql<ReferenceRow>`
      SELECT * FROM ${sql.table(configuration[kind].table)}
      WHERE id=${id} AND company_id=${companyId} AND deleted_at IS NULL
    `.execute(this.db);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return this.serialize(result.rows[0]);
  }

  async create(
    kind: ReferenceKind,
    actor: ActorContext,
    key: string,
    input: ReferenceInput,
  ): Promise<ReferenceRow> {
    const canonical = this.canonicalize(kind, input);
    const operation = `master.${kind}.create`;
    const requestHash = this.idempotency.requestHash(canonical);
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: operation,
        key,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as ReferenceRow;
      if (kind === 'category') {
        await this.assertCategoryParent(
          trx,
          actor.companyId,
          (canonical as CategoryInput).parent_id ?? null,
        );
      }
      const id = randomUUID();
      const response = await this.insert(trx, kind, id, actor, canonical);
      await this.record(trx, actor, claim.id, 201, kind, id, 'CREATED', null, response);
      return response;
    });
  }

  async update(
    kind: ReferenceKind,
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
    input: ReferenceUpdate,
  ): Promise<ReferenceRow> {
    const canonical = this.canonicalizeUpdate(kind, input);
    const operation = `master.${kind}.update`;
    const requestHash = this.idempotency.requestHash({ id, expectedVersion, ...canonical });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: operation,
        key,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as ReferenceRow;
      const before = await this.lock(trx, kind, actor.companyId, id);
      this.assertVersion(before, expectedVersion);
      if (kind === 'category' && 'parent_id' in canonical) {
        await this.assertCategoryParent(trx, actor.companyId, canonical.parent_id ?? null);
      }
      const response = await this.applyUpdate(trx, kind, id, actor, canonical);
      await this.record(trx, actor, claim.id, 200, kind, id, 'UPDATED', before, response);
      return response;
    });
  }

  async setActive(
    kind: ReferenceKind,
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
    active: boolean,
  ): Promise<ReferenceRow> {
    const change: ChangeKind = active ? 'ACTIVATED' : 'DEACTIVATED';
    const operation = `master.${kind}.${active ? 'activate' : 'deactivate'}`;
    const requestHash = this.idempotency.requestHash({ id, expectedVersion });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: operation,
        key,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as ReferenceRow;
      const before = await this.lock(trx, kind, actor.companyId, id);
      this.assertVersion(before, expectedVersion);
      if (before.active === active) {
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 200,
          responseJson: before,
          resourceType: kind,
          resourceId: id,
        });
        return before;
      }
      await this.assertLifecycleAllowed(trx, kind, before, active);
      const result = await sql<ReferenceRow>`
        UPDATE ${sql.table(configuration[kind].table)}
        SET active=${active}, version_no=version_no+1, updated_at=now(), updated_by=${actor.userId}
        WHERE id=${id} AND company_id=${actor.companyId}
        RETURNING *
      `.execute(trx);
      const response = this.serialize(result.rows[0]!);
      await this.record(trx, actor, claim.id, 200, kind, id, change, before, response);
      return response;
    });
  }

  private canonicalize(kind: ReferenceKind, input: ReferenceInput): ReferenceInput {
    const common = { code: normalizeCode(input.code), name: normalizeName(input.name) };
    if (kind === 'category') return { ...common, parent_id: (input as CategoryInput).parent_id };
    if (kind === 'brand') {
      const brand = input as BrandInput;
      return {
        ...common,
        description:
          brand.description === undefined ? undefined : brand.description?.trim() || null,
      };
    }
    const unit = input as UnitInput;
    return { ...common, dimension: unit.dimension.trim(), decimal_scale: unit.decimal_scale };
  }

  private canonicalizeUpdate(kind: ReferenceKind, input: ReferenceUpdate): ReferenceUpdate {
    const result: Record<string, unknown> = { ...input };
    if (input.code !== undefined) result.code = normalizeCode(input.code);
    if (input.name !== undefined) result.name = normalizeName(input.name);
    if (kind === 'brand' && 'description' in input && input.description !== undefined) {
      result.description = input.description?.trim() || null;
    }
    if (kind === 'unit' && 'dimension' in input && input.dimension !== undefined) {
      result.dimension = input.dimension.trim();
    }
    return result;
  }

  private async insert(
    trx: Transaction<DatabaseSchema>,
    kind: ReferenceKind,
    id: string,
    actor: ActorContext,
    input: ReferenceInput,
  ): Promise<ReferenceRow> {
    if (kind === 'category') {
      const category = input as CategoryInput;
      const result = await sql<ReferenceRow>`INSERT INTO categories(
        id,company_id,parent_id,code,name,created_by
      ) VALUES (
        ${id},${actor.companyId},${category.parent_id ?? null},${category.code},${category.name},${actor.userId}
      ) RETURNING *`.execute(trx);
      return this.serialize(result.rows[0]!);
    }
    if (kind === 'brand') {
      const brand = input as BrandInput;
      const result = await sql<ReferenceRow>`INSERT INTO brands(
        id,company_id,code,name,description,created_by
      ) VALUES (
        ${id},${actor.companyId},${brand.code},${brand.name},${brand.description ?? null},${actor.userId}
      ) RETURNING *`.execute(trx);
      return this.serialize(result.rows[0]!);
    }
    const unit = input as UnitInput;
    const result = await sql<ReferenceRow>`INSERT INTO units(
      id,company_id,code,name,dimension,decimal_scale,created_by
    ) VALUES (
      ${id},${actor.companyId},${unit.code},${unit.name},${unit.dimension},${unit.decimal_scale},${actor.userId}
    ) RETURNING *`.execute(trx);
    return this.serialize(result.rows[0]!);
  }

  private async applyUpdate(
    trx: Transaction<DatabaseSchema>,
    kind: ReferenceKind,
    id: string,
    actor: ActorContext,
    input: ReferenceUpdate,
  ): Promise<ReferenceRow> {
    let result;
    if (kind === 'category') {
      const value = input as CategoryUpdate;
      result = await sql<ReferenceRow>`UPDATE categories SET
        code=COALESCE(${value.code ?? null},code), name=COALESCE(${value.name ?? null},name),
        parent_id=CASE WHEN ${value.parent_id === undefined} THEN parent_id ELSE ${value.parent_id ?? null} END,
        version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
        WHERE id=${id} AND company_id=${actor.companyId} RETURNING *`.execute(trx);
    } else if (kind === 'brand') {
      const value = input as BrandUpdate;
      result = await sql<ReferenceRow>`UPDATE brands SET
        code=COALESCE(${value.code ?? null},code), name=COALESCE(${value.name ?? null},name),
        description=CASE WHEN ${value.description === undefined} THEN description ELSE ${value.description ?? null} END,
        version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
        WHERE id=${id} AND company_id=${actor.companyId} RETURNING *`.execute(trx);
    } else {
      const value = input as UnitUpdate;
      result = await sql<ReferenceRow>`UPDATE units SET
        code=COALESCE(${value.code ?? null},code), name=COALESCE(${value.name ?? null},name),
        dimension=COALESCE(${value.dimension ?? null},dimension),
        decimal_scale=COALESCE(${value.decimal_scale ?? null},decimal_scale),
        version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
        WHERE id=${id} AND company_id=${actor.companyId} RETURNING *`.execute(trx);
    }
    return this.serialize(result.rows[0]!);
  }

  private async lock(
    trx: Transaction<DatabaseSchema>,
    kind: ReferenceKind,
    companyId: string,
    id: string,
  ): Promise<ReferenceRow> {
    const result = await sql<ReferenceRow>`SELECT * FROM ${sql.table(configuration[kind].table)}
      WHERE id=${id} AND company_id=${companyId} AND deleted_at IS NULL FOR UPDATE`.execute(trx);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return this.serialize(result.rows[0]);
  }

  private assertVersion(row: ReferenceRow, expected: number): void {
    if (Number(row.version_no) !== expected) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
    }
  }

  private async assertCategoryParent(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    parentId: string | null,
  ): Promise<void> {
    if (!parentId) return;
    const result = await sql<{ valid: boolean }>`SELECT EXISTS(SELECT 1 FROM categories
      WHERE id=${parentId} AND company_id=${companyId} AND active=true AND deleted_at IS NULL) AS valid`.execute(
      trx,
    );
    if (!result.rows[0]?.valid) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
  }

  private async assertLifecycleAllowed(
    trx: Transaction<DatabaseSchema>,
    kind: ReferenceKind,
    row: ReferenceRow,
    activating: boolean,
  ): Promise<void> {
    if (activating && kind === 'category' && row.parent_id) {
      await this.assertCategoryParent(trx, row.company_id, row.parent_id);
      return;
    }
    if (activating) return;
    let result;
    if (kind === 'category') {
      result = await sql<{ used: boolean }>`SELECT EXISTS(
        SELECT 1 FROM categories WHERE company_id=${row.company_id} AND parent_id=${row.id} AND active=true AND deleted_at IS NULL
        UNION ALL SELECT 1 FROM products WHERE company_id=${row.company_id} AND category_id=${row.id} AND active=true AND deleted_at IS NULL
      ) AS used`.execute(trx);
    } else if (kind === 'brand') {
      result = await sql<{ used: boolean }>`SELECT EXISTS(SELECT 1 FROM products
        WHERE company_id=${row.company_id} AND brand_id=${row.id} AND active=true AND deleted_at IS NULL) AS used`.execute(
        trx,
      );
    } else {
      result = await sql<{ used: boolean }>`SELECT EXISTS(
        SELECT 1 FROM product_skus WHERE company_id=${row.company_id} AND base_unit_id=${row.id} AND active=true AND deleted_at IS NULL
        UNION ALL SELECT 1 FROM sku_units WHERE company_id=${row.company_id} AND unit_id=${row.id}
          AND active=true AND deleted_at IS NULL AND (effective_to IS NULL OR effective_to>now())
      ) AS used`.execute(trx);
    }
    if (result.rows[0]?.used) {
      throw new AppError(409, 'STATE_CONFLICT', 'Reference is still used by an active record');
    }
  }

  private async record(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    claimId: string,
    responseCode: number,
    kind: ReferenceKind,
    id: string,
    change: ChangeKind,
    before: ReferenceRow | null,
    response: ReferenceRow,
  ): Promise<void> {
    const action = `master.${kind}.${change.toLowerCase()}`;
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action,
      entityType: kind,
      entityId: id,
      requestId: actor.requestId,
      before,
      after: response,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: kind,
      aggregateId: id,
      eventType: configuration[kind].event,
      requestId: actor.requestId,
      payload: { change_kind: change, resource: response },
    });
    await this.idempotency.complete(trx, {
      id: claimId,
      actorId: actor.userId,
      responseCode,
      responseJson: response,
      resourceType: kind,
      resourceId: id,
    });
  }

  private serialize(row: ReferenceRow): ReferenceRow {
    return Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value instanceof Date ? value.toISOString() : value,
      ]),
    ) as ReferenceRow;
  }

  private encodeCursor(value: CursorValue): string {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
  }

  private decodeCursor(value: string): CursorValue {
    try {
      const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        typeof (parsed as CursorValue).code !== 'string' ||
        typeof (parsed as CursorValue).id !== 'string'
      ) {
        throw new Error('invalid');
      }
      return parsed as CursorValue;
    } catch {
      throw AppError.validation('cursor', 'INVALID_CURSOR', 'Cursor is invalid');
    }
  }
}
