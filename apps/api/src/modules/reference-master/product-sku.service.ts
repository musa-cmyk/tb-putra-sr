import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';

export interface ProductInput {
  code: string;
  name: string;
  alias?: string | null | undefined;
  category_id: string;
  brand_id?: string | null | undefined;
  description?: string | null | undefined;
  /** RET-02 (Owner 2026-11-26): whether the product may be returned by customers. */
  returnable?: boolean | undefined;
}

export interface ProductUpdate {
  code?: string | undefined;
  name?: string | undefined;
  alias?: string | null | undefined;
  category_id?: string | undefined;
  brand_id?: string | null | undefined;
  description?: string | null | undefined;
  returnable?: boolean | undefined;
}

export interface SkuInput {
  sku: string;
  base_unit_id: string;
  purchase_enabled?: boolean | undefined;
  sales_enabled?: boolean | undefined;
  min_stock_default?: string | undefined;
}

export interface SkuUpdate {
  sku?: string | undefined;
  base_unit_id?: string | undefined;
  purchase_enabled?: boolean | undefined;
  sales_enabled?: boolean | undefined;
  min_stock_default?: string | undefined;
}

export interface ProductPageInput {
  pageSize: number;
  cursor?: string | undefined;
  search?: string | undefined;
  active?: boolean | undefined;
  categoryId?: string | undefined;
  brandId?: string | undefined;
}

export interface SkuPageInput {
  pageSize: number;
  cursor?: string | undefined;
  search?: string | undefined;
  active?: boolean | undefined;
}

export interface MasterRow extends Record<string, JsonValue> {
  id: string;
  company_id: string;
  active: boolean;
  version_no: number;
  category_id?: string;
  brand_id?: string | null;
  product_id?: string;
  base_unit_id?: string;
  barcode?: string | null;
}

interface CursorValue {
  value: string;
  id: string;
}

function normalizeCode(value: string): string {
  return value.trim().toUpperCase();
}

function normalizeName(value: string): string {
  return value.normalize('NFC').trim().replaceAll(/\s+/gu, ' ');
}

function nullableText(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  return value?.normalize('NFC').trim().replaceAll(/\s+/gu, ' ') || null;
}

@Injectable()
export class ProductSkuService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
  ) {}

  async products(
    companyId: string,
    page: ProductPageInput,
  ): Promise<{ items: MasterRow[]; next: string | null }> {
    const cursor = page.cursor ? this.decodeCursor(page.cursor) : undefined;
    const search = page.search ? `%${page.search.trim()}%` : undefined;
    const result = await sql<MasterRow>`SELECT
      p.id,p.company_id,p.code,p.name,p.alias,p.category_id,p.brand_id,p.description,p.returnable,
      p.active,p.version_no,p.created_at,p.created_by,p.updated_at,p.updated_by,p.deleted_at,
      trim(a.sha256) AS image_sha256
      FROM products p
      LEFT JOIN attachments a ON a.company_id=p.company_id AND a.id=p.image_attachment_id
      WHERE p.company_id=${companyId} AND p.deleted_at IS NULL
        ${page.active === undefined ? sql`` : sql`AND p.active=${page.active}`}
        ${page.categoryId ? sql`AND p.category_id=${page.categoryId}` : sql``}
        ${page.brandId ? sql`AND p.brand_id=${page.brandId}` : sql``}
        ${search ? sql`AND (p.code ILIKE ${search} OR p.name ILIKE ${search} OR p.alias ILIKE ${search})` : sql``}
        ${cursor ? sql`AND (p.code,p.id)>(${cursor.value},${cursor.id}::uuid)` : sql``}
      ORDER BY p.code,p.id LIMIT ${page.pageSize + 1}`.execute(this.db);
    return this.page(result.rows, page.pageSize, 'code');
  }

  async product(companyId: string, id: string): Promise<MasterRow> {
    const result = await sql<MasterRow>`SELECT
      p.id,p.company_id,p.code,p.name,p.alias,p.category_id,p.brand_id,p.description,p.returnable,
      p.active,p.version_no,p.created_at,p.created_by,p.updated_at,p.updated_by,p.deleted_at,
      trim(a.sha256) AS image_sha256
      FROM products p
      LEFT JOIN attachments a ON a.company_id=p.company_id AND a.id=p.image_attachment_id
      WHERE p.id=${id} AND p.company_id=${companyId} AND p.deleted_at IS NULL`.execute(this.db);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return this.serialize(result.rows[0]);
  }

  async createProduct(
    actor: ActorContext,
    key: string,
    input: ProductInput,
    transaction?: Transaction<DatabaseSchema>,
  ): Promise<MasterRow> {
    const value = this.canonicalProduct(input);
    const requestHash = this.idempotency.requestHash(value);
    const execute = async (trx: Transaction<DatabaseSchema>) => {
      const claim = await this.claim(trx, actor, 'master.product.create', key, requestHash);
      if (claim.replay) return claim.responseJson as MasterRow;
      await this.assertProductReferences(
        trx,
        actor.companyId,
        value.category_id,
        value.brand_id ?? null,
      );
      const id = randomUUID();
      const result = await sql<MasterRow>`INSERT INTO products(
        id,company_id,code,name,alias,category_id,brand_id,description,returnable,created_by
      ) VALUES (
        ${id},${actor.companyId},${value.code},${value.name},${value.alias ?? null},
        ${value.category_id},${value.brand_id ?? null},${value.description ?? null},
        ${value.returnable ?? true},${actor.userId}
      ) RETURNING id,company_id,code,name,alias,category_id,brand_id,description,returnable,
        active,version_no,created_at,created_by,updated_at,updated_by,deleted_at`.execute(trx);
      const response = this.serialize(result.rows[0]!);
      await this.record(trx, actor, claim.id, 201, 'product', id, 'CREATED', null, response);
      return response;
    };
    return transaction ? execute(transaction) : this.db.transaction().execute(execute);
  }

  async updateProduct(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
    input: ProductUpdate,
  ): Promise<MasterRow> {
    const value = this.canonicalProductUpdate(input);
    const requestHash = this.idempotency.requestHash({ id, expectedVersion, ...value });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(trx, actor, 'master.product.update', key, requestHash);
      if (claim.replay) return claim.responseJson as MasterRow;
      const before = await this.lockProduct(trx, actor.companyId, id);
      this.assertVersion(before, expectedVersion);
      const changesReference = value.category_id !== undefined || value.brand_id !== undefined;
      let result;
      if (changesReference) {
        const categoryId = value.category_id ?? before.category_id!;
        const brandId = value.brand_id === undefined ? (before.brand_id ?? null) : value.brand_id;
        await this.assertProductReferences(trx, actor.companyId, categoryId, brandId);
        result = await sql<MasterRow>`UPDATE products SET
          code=COALESCE(${value.code ?? null},code),name=COALESCE(${value.name ?? null},name),
          alias=CASE WHEN ${value.alias === undefined} THEN alias ELSE ${value.alias ?? null} END,
          category_id=COALESCE(${value.category_id ?? null},category_id),
          brand_id=CASE WHEN ${value.brand_id === undefined} THEN brand_id ELSE ${value.brand_id ?? null} END,
          description=CASE WHEN ${value.description === undefined} THEN description ELSE ${value.description ?? null} END,
          returnable=COALESCE(${value.returnable ?? null},returnable),
          version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
          WHERE id=${id} AND company_id=${actor.companyId}
          RETURNING id,company_id,code,name,alias,category_id,brand_id,description,returnable,
            active,version_no,created_at,created_by,updated_at,updated_by,deleted_at`.execute(trx);
      } else {
        result = await sql<MasterRow>`UPDATE products SET
          code=COALESCE(${value.code ?? null},code),name=COALESCE(${value.name ?? null},name),
          alias=CASE WHEN ${value.alias === undefined} THEN alias ELSE ${value.alias ?? null} END,
          description=CASE WHEN ${value.description === undefined} THEN description ELSE ${value.description ?? null} END,
          returnable=COALESCE(${value.returnable ?? null},returnable),
          version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
          WHERE id=${id} AND company_id=${actor.companyId}
          RETURNING id,company_id,code,name,alias,category_id,brand_id,description,returnable,
            active,version_no,created_at,created_by,updated_at,updated_by,deleted_at`.execute(trx);
      }
      const response = this.serialize(result.rows[0]!);
      await this.record(trx, actor, claim.id, 200, 'product', id, 'UPDATED', before, response);
      return response;
    });
  }

  async setProductActive(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
    active: boolean,
  ): Promise<MasterRow> {
    return this.db.transaction().execute(async (trx) => {
      const scope = `master.product.${active ? 'activate' : 'deactivate'}`;
      const claim = await this.claim(
        trx,
        actor,
        scope,
        key,
        this.idempotency.requestHash({ id, expectedVersion }),
      );
      if (claim.replay) return claim.responseJson as MasterRow;
      const before = await this.lockProduct(trx, actor.companyId, id);
      this.assertVersion(before, expectedVersion);
      if (before.active === active)
        return this.completeNoChange(trx, actor, claim.id, before, 'product');
      if (active) {
        await this.assertProductReferences(
          trx,
          actor.companyId,
          before.category_id!,
          before.brand_id ?? null,
        );
      }
      const result = await sql<MasterRow>`UPDATE products SET active=${active},
        version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
        WHERE id=${id} AND company_id=${actor.companyId}
        RETURNING id,company_id,code,name,alias,category_id,brand_id,description,returnable,
          active,version_no,created_at,created_by,updated_at,updated_by,deleted_at`.execute(trx);
      const response = this.serialize(result.rows[0]!);
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'product',
        id,
        active ? 'ACTIVATED' : 'DEACTIVATED',
        before,
        response,
      );
      return response;
    });
  }

  async skus(
    companyId: string,
    productId: string,
    page: SkuPageInput,
  ): Promise<{ items: MasterRow[]; next: string | null }> {
    await this.product(companyId, productId);
    const cursor = page.cursor ? this.decodeCursor(page.cursor) : undefined;
    const search = page.search ? `%${page.search.trim()}%` : undefined;
    const result = await sql<MasterRow>`SELECT
      s.id,s.company_id,s.product_id,s.sku,s.barcode,s.base_unit_id,s.purchase_enabled,s.sales_enabled,
      s.min_stock_default::text AS min_stock_default,      s.active,s.version_no,s.created_at,s.created_by,s.updated_at,s.updated_by,s.deleted_at
      FROM product_skus s
      WHERE s.company_id=${companyId} AND s.product_id=${productId} AND s.deleted_at IS NULL
        ${page.active === undefined ? sql`` : sql`AND s.active=${page.active}`}
        ${search ? sql`AND s.sku ILIKE ${search}` : sql``}
        ${cursor ? sql`AND (s.sku,s.id)>(${cursor.value},${cursor.id}::uuid)` : sql``}
      ORDER BY s.sku,s.id LIMIT ${page.pageSize + 1}`.execute(this.db);
    return this.page(result.rows, page.pageSize, 'sku');
  }

  async sku(companyId: string, id: string): Promise<MasterRow> {
    const result = await sql<MasterRow>`SELECT
      s.id,s.company_id,s.product_id,s.sku,s.barcode,s.base_unit_id,s.purchase_enabled,s.sales_enabled,
      s.min_stock_default::text AS min_stock_default,      s.active,s.version_no,s.created_at,s.created_by,s.updated_at,s.updated_by,s.deleted_at,
      jsonb_build_object(
        'id',u.id,'unit_id',u.unit_id,'barcode',u.barcode,
        'conversion_to_base',u.conversion_to_base::text,
        'revision_no',u.revision_no,'effective_from',u.effective_from,'effective_to',u.effective_to,
        'allow_sales',u.allow_sales,'allow_purchase',u.allow_purchase,'active',u.active
      ) AS base_sku_unit
      FROM product_skus s
      JOIN sku_units u ON u.company_id=s.company_id AND u.sku_id=s.id
        AND u.unit_id=s.base_unit_id AND u.revision_no=1 AND u.deleted_at IS NULL
      WHERE s.id=${id} AND s.company_id=${companyId} AND s.deleted_at IS NULL`.execute(this.db);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return this.serialize(result.rows[0]);
  }

  async createSku(
    actor: ActorContext,
    key: string,
    productId: string,
    input: SkuInput,
    transaction?: Transaction<DatabaseSchema>,
  ): Promise<MasterRow> {
    const value = {
      sku: normalizeCode(input.sku),
      base_unit_id: input.base_unit_id,
      purchase_enabled: input.purchase_enabled ?? true,
      sales_enabled: input.sales_enabled ?? true,
      ...(input.min_stock_default === undefined
        ? {}
        : { min_stock_default: input.min_stock_default }),
    };
    const requestHash = this.idempotency.requestHash({ productId, ...value });
    const execute = async (trx: Transaction<DatabaseSchema>) => {
      const claim = await this.claim(trx, actor, 'master.sku.create', key, requestHash);
      if (claim.replay) return claim.responseJson as MasterRow;
      await this.assertSkuReferences(trx, actor.companyId, productId, value.base_unit_id);
      const skuId = randomUUID();
      const skuResult = await sql<MasterRow>`INSERT INTO product_skus(
        id,company_id,product_id,sku,base_unit_id,purchase_enabled,sales_enabled,min_stock_default,created_by
      ) VALUES (
        ${skuId},${actor.companyId},${productId},${value.sku},${value.base_unit_id},
        ${value.purchase_enabled},${value.sales_enabled},
        ${value.min_stock_default ?? '0'}::numeric,${actor.userId}
      ) RETURNING id,company_id,product_id,sku,barcode,base_unit_id,purchase_enabled,sales_enabled,
        min_stock_default::text AS min_stock_default,active,version_no,created_at,created_by,updated_at,updated_by,deleted_at`.execute(
        trx,
      );
      const baseId = randomUUID();
      const baseResult = await sql<MasterRow>`INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,allow_sales,allow_purchase,
        revision_no,effective_from,created_by
      ) VALUES (
        ${baseId},${actor.companyId},${skuId},${value.base_unit_id},1.00000000,
        ${value.sales_enabled},${value.purchase_enabled},1,now(),${actor.userId}
      ) RETURNING id,company_id,sku_id,unit_id,conversion_to_base::text AS conversion_to_base,
        allow_sales,allow_purchase,revision_no,effective_from,effective_to,active,version_no,
        created_at,created_by,updated_at,updated_by,deleted_at`.execute(trx);
      const sku = this.serialize(skuResult.rows[0]!);
      const baseSkuUnit = this.serialize(baseResult.rows[0]!);
      const response: MasterRow = { ...sku, base_sku_unit: baseSkuUnit };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'master.sku_unit.created',
        entityType: 'sku_unit',
        entityId: baseId,
        requestId: actor.requestId,
        after: baseSkuUnit,
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sku_unit',
        aggregateId: baseId,
        eventType: 'master.sku_unit.changed',
        requestId: actor.requestId,
        payload: { change_kind: 'CREATED', automatic_base_unit: true, resource: baseSkuUnit },
      });
      await this.record(trx, actor, claim.id, 201, 'sku', skuId, 'CREATED', null, response);
      return response;
    };
    return transaction ? execute(transaction) : this.db.transaction().execute(execute);
  }

  async updateSku(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
    input: SkuUpdate,
  ): Promise<MasterRow> {
    if (input.base_unit_id !== undefined) {
      throw AppError.validation(
        'base_unit_id',
        'IMMUTABLE_FIELD',
        'base_unit_id cannot be changed after SKU creation',
      );
    }
    const value = {
      ...input,
      ...(input.sku === undefined ? {} : { sku: normalizeCode(input.sku) }),
    };
    const requestHash = this.idempotency.requestHash({ id, expectedVersion, ...value });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.claim(trx, actor, 'master.sku.update', key, requestHash);
      if (claim.replay) return claim.responseJson as MasterRow;
      const before = await this.lockSku(trx, actor.companyId, id);
      this.assertVersion(before, expectedVersion);
      const result = await sql<MasterRow>`UPDATE product_skus SET
        sku=COALESCE(${value.sku ?? null},sku),
        purchase_enabled=COALESCE(${value.purchase_enabled ?? null},purchase_enabled),
        sales_enabled=COALESCE(${value.sales_enabled ?? null},sales_enabled),
        min_stock_default=COALESCE(${value.min_stock_default ?? null}::numeric,min_stock_default),
        version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
        WHERE id=${id} AND company_id=${actor.companyId}
        RETURNING id,company_id,product_id,sku,barcode,base_unit_id,purchase_enabled,sales_enabled,
          min_stock_default::text AS min_stock_default,active,version_no,created_at,created_by,updated_at,updated_by,deleted_at`.execute(
        trx,
      );
      const response = this.serialize(result.rows[0]!);
      await this.record(trx, actor, claim.id, 200, 'sku', id, 'UPDATED', before, response);
      return response;
    });
  }

  async setSkuActive(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
    active: boolean,
  ): Promise<MasterRow> {
    return this.db.transaction().execute(async (trx) => {
      const scope = `master.sku.${active ? 'activate' : 'deactivate'}`;
      const claim = await this.claim(
        trx,
        actor,
        scope,
        key,
        this.idempotency.requestHash({ id, expectedVersion }),
      );
      if (claim.replay) return claim.responseJson as MasterRow;
      const before = await this.lockSku(trx, actor.companyId, id);
      this.assertVersion(before, expectedVersion);
      if (before.active === active)
        return this.completeNoChange(trx, actor, claim.id, before, 'sku');
      if (active) {
        await this.assertSkuReferences(
          trx,
          actor.companyId,
          before.product_id!,
          before.base_unit_id!,
        );
      }
      const result = await sql<MasterRow>`UPDATE product_skus SET active=${active},
        version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
        WHERE id=${id} AND company_id=${actor.companyId}
        RETURNING id,company_id,product_id,sku,barcode,base_unit_id,purchase_enabled,sales_enabled,
          min_stock_default::text AS min_stock_default,active,version_no,created_at,created_by,updated_at,updated_by,deleted_at`.execute(
        trx,
      );
      const response = this.serialize(result.rows[0]!);
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'sku',
        id,
        active ? 'ACTIVATED' : 'DEACTIVATED',
        before,
        response,
      );
      return response;
    });
  }

  private canonicalProduct(input: ProductInput): ProductInput {
    return {
      code: normalizeCode(input.code),
      name: normalizeName(input.name),
      alias: nullableText(input.alias),
      category_id: input.category_id,
      brand_id: input.brand_id,
      description: nullableText(input.description),
      ...(input.returnable === undefined ? {} : { returnable: input.returnable }),
    };
  }

  private canonicalProductUpdate(input: ProductUpdate): ProductUpdate {
    return {
      ...input,
      ...(input.code === undefined ? {} : { code: normalizeCode(input.code) }),
      ...(input.name === undefined ? {} : { name: normalizeName(input.name) }),
      ...(!('alias' in input) ? {} : { alias: nullableText(input.alias) }),
      ...(!('description' in input) ? {} : { description: nullableText(input.description) }),
    };
  }

  private async assertProductReferences(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    categoryId: string,
    brandId: string | null,
  ): Promise<void> {
    const result = await sql<{ category_valid: boolean; brand_valid: boolean }>`SELECT
      EXISTS(SELECT 1 FROM categories WHERE id=${categoryId} AND company_id=${companyId} AND active=true AND deleted_at IS NULL) AS category_valid,
      (${brandId}::uuid IS NULL OR EXISTS(SELECT 1 FROM brands WHERE id=${brandId} AND company_id=${companyId} AND active=true AND deleted_at IS NULL)) AS brand_valid`.execute(
      trx,
    );
    if (!result.rows[0]?.category_valid || !result.rows[0].brand_valid) {
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    }
  }

  private async assertSkuReferences(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    productId: string,
    unitId: string,
  ): Promise<void> {
    const result = await sql<{ product_valid: boolean; unit_valid: boolean }>`SELECT
      EXISTS(SELECT 1 FROM products WHERE id=${productId} AND company_id=${companyId} AND active=true AND deleted_at IS NULL) AS product_valid,
      EXISTS(SELECT 1 FROM units WHERE id=${unitId} AND company_id=${companyId} AND active=true AND deleted_at IS NULL) AS unit_valid`.execute(
      trx,
    );
    if (!result.rows[0]?.product_valid || !result.rows[0].unit_valid) {
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    }
  }

  private async lockProduct(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    id: string,
  ): Promise<MasterRow> {
    const result = await sql<MasterRow>`SELECT * FROM products
      WHERE id=${id} AND company_id=${companyId} AND deleted_at IS NULL FOR UPDATE`.execute(trx);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return this.serialize(result.rows[0]);
  }

  private async lockSku(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    id: string,
  ): Promise<MasterRow> {
    const result = await sql<MasterRow>`SELECT id,company_id,product_id,sku,barcode,base_unit_id,
      purchase_enabled,sales_enabled,min_stock_default::text AS min_stock_default,active,version_no,created_at,created_by,updated_at,updated_by,deleted_at
      FROM product_skus
      WHERE id=${id} AND company_id=${companyId} AND deleted_at IS NULL FOR UPDATE`.execute(trx);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return this.serialize(result.rows[0]);
  }

  private assertVersion(row: MasterRow, expected: number): void {
    if (Number(row.version_no) !== expected) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
    }
  }

  private claim(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    scope: string,
    key: string,
    requestHash: string,
  ) {
    return this.idempotency.claim(trx, {
      companyId: actor.companyId,
      actorId: actor.userId,
      scope,
      key,
      requestHash,
    });
  }

  private async completeNoChange(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    claimId: string,
    row: MasterRow,
    type: 'product' | 'sku',
  ): Promise<MasterRow> {
    await this.idempotency.complete(trx, {
      id: claimId,
      actorId: actor.userId,
      responseCode: 200,
      responseJson: row,
      resourceType: type,
      resourceId: row.id,
    });
    return row;
  }

  private async record(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    claimId: string,
    responseCode: number,
    type: 'product' | 'sku',
    id: string,
    changeKind: 'CREATED' | 'UPDATED' | 'ACTIVATED' | 'DEACTIVATED',
    before: MasterRow | null,
    response: MasterRow,
  ): Promise<void> {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: `master.${type}.${changeKind.toLowerCase()}`,
      entityType: type,
      entityId: id,
      requestId: actor.requestId,
      before,
      after: response,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: type,
      aggregateId: id,
      eventType: `master.${type}.changed`,
      requestId: actor.requestId,
      payload: { change_kind: changeKind, resource: response },
    });
    await this.idempotency.complete(trx, {
      id: claimId,
      actorId: actor.userId,
      responseCode,
      responseJson: response,
      resourceType: type,
      resourceId: id,
    });
  }

  private page(rows: MasterRow[], size: number, field: 'code' | 'sku') {
    const items = rows.slice(0, size).map((row) => this.serialize(row));
    const last = items.at(-1);
    const raw = last?.[field];
    return {
      items,
      next:
        rows.length > size && last && typeof raw === 'string'
          ? this.encodeCursor({ value: raw, id: last.id })
          : null,
    };
  }

  private serialize(row: MasterRow): MasterRow {
    return Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value instanceof Date ? value.toISOString() : value,
      ]),
    ) as MasterRow;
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
        typeof (parsed as CursorValue).value !== 'string' ||
        typeof (parsed as CursorValue).id !== 'string'
      ) {
        throw new Error('invalid cursor');
      }
      return parsed as CursorValue;
    } catch {
      throw AppError.validation('cursor', 'INVALID_CURSOR', 'Cursor is invalid');
    }
  }
}
