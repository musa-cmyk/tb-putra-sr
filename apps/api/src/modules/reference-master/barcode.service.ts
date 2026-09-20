import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';

export type BarcodeTargetType = 'SKU' | 'SKU_UNIT';

export interface BarcodeAssignment extends Record<string, JsonValue> {
  registry_id: string;
  company_id: string;
  barcode: string;
  target_type: BarcodeTargetType;
  target_id: string;
  target_version_no: number;
  association_state: 'CURRENT' | 'HISTORICAL';
  claimed_at: string;
  claimed_by: string;
}

interface TargetRow {
  id: string;
  company_id: string;
  barcode: string | null;
  version_no: number;
  active: boolean;
  deleted_at: Date | null;
  product_id?: string;
  base_unit_id?: string;
  sku_id?: string;
  unit_id?: string;
  effective_from?: Date;
  effective_to?: Date | null;
  currently_effective?: boolean;
}

interface RegistryRow {
  registry_id: string;
  company_id: string;
  barcode: string;
  target_type: BarcodeTargetType;
  target_id: string;
  target_version_no: number;
  association_state: 'CURRENT' | 'HISTORICAL';
  claimed_at: Date;
  claimed_by: string;
}

function normalizeBarcode(value: string): string {
  const normalized = value.trim();
  if (!normalized) {
    throw AppError.validation('barcode', 'REQUIRED', 'Barcode is required');
  }
  if (normalized.length > 64) {
    throw AppError.validation('barcode', 'TOO_LONG', 'Barcode must not exceed 64 characters');
  }
  return normalized;
}

function databaseCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

@Injectable()
export class BarcodeService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
  ) {}

  assignSku(
    actor: ActorContext,
    key: string,
    skuId: string,
    barcode: string,
    expectedVersion: number,
  ): Promise<BarcodeAssignment> {
    return this.assign(actor, key, 'SKU', skuId, barcode, expectedVersion);
  }

  assignSkuUnit(
    actor: ActorContext,
    key: string,
    skuUnitId: string,
    barcode: string,
    expectedVersion: number,
  ): Promise<BarcodeAssignment> {
    return this.assign(actor, key, 'SKU_UNIT', skuUnitId, barcode, expectedVersion);
  }

  async lookup(companyId: string, barcode: string): Promise<BarcodeAssignment> {
    const value = normalizeBarcode(barcode);
    const result = await this.readRegistry(this.db, companyId, value);
    if (!result) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return this.serialize(result);
  }

  private async assign(
    actor: ActorContext,
    key: string,
    targetType: BarcodeTargetType,
    targetId: string,
    barcode: string,
    expectedVersion: number,
  ): Promise<BarcodeAssignment> {
    const value = normalizeBarcode(barcode);
    const scope =
      targetType === 'SKU' ? 'master.sku.barcode.assign' : 'master.sku_unit.barcode.assign';
    const requestHash = this.idempotency.requestHash({
      target_type: targetType,
      target_id: targetId,
      barcode: value,
      expected_version: expectedVersion,
    });
    try {
      return await this.db.transaction().execute(async (transaction) => {
        const claim = await this.idempotency.claim(transaction, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope,
          key,
          requestHash,
        });
        if (claim.replay) return claim.responseJson as BarcodeAssignment;

        const before = await this.lockTarget(transaction, actor.companyId, targetType, targetId);
        if (before.version_no !== expectedVersion) {
          throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
        }
        if (before.barcode !== null) {
          throw new AppError(409, 'STATE_CONFLICT', 'Target already has a permanent barcode claim');
        }
        await this.assertEligible(transaction, actor.companyId, targetType, before);

        if (targetType === 'SKU') {
          await sql`UPDATE product_skus SET barcode=${value},version_no=version_no+1,
            updated_at=now(),updated_by=${actor.userId}
            WHERE company_id=${actor.companyId} AND id=${targetId}`.execute(transaction);
        } else {
          await sql`UPDATE sku_units SET barcode=${value},version_no=version_no+1,
            updated_at=now(),updated_by=${actor.userId}
            WHERE company_id=${actor.companyId} AND id=${targetId}`.execute(transaction);
        }

        const persisted = await this.readRegistry(transaction, actor.companyId, value);
        if (
          !persisted ||
          persisted.target_type !== targetType ||
          persisted.target_id !== targetId
        ) {
          throw new AppError(409, 'STATE_CONFLICT', 'Barcode registry claim was not created');
        }
        const response = this.serialize(persisted);
        const aggregateType = targetType === 'SKU' ? 'sku' : 'sku_unit';
        await this.audit.append(transaction, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: `master.${aggregateType}.barcode_assigned`,
          entityType: aggregateType,
          entityId: targetId,
          requestId: actor.requestId,
          before: { barcode: null, version_no: before.version_no },
          after: response,
        });
        await this.outbox.append(transaction, {
          companyId: actor.companyId,
          aggregateType,
          aggregateId: targetId,
          eventType: targetType === 'SKU' ? 'master.sku.changed' : 'master.sku_unit.changed',
          requestId: actor.requestId,
          payload: { change_kind: 'BARCODE_ASSIGNED', resource: response },
        });
        await this.idempotency.complete(transaction, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 200,
          responseJson: response,
          resourceType: aggregateType,
          resourceId: targetId,
        });
        return response;
      });
    } catch (error) {
      if (databaseCode(error) === '23505') {
        throw new AppError(409, 'DUPLICATE_BUSINESS_KEY', 'Barcode is permanently reserved');
      }
      throw error;
    }
  }

  private async lockTarget(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    targetType: BarcodeTargetType,
    targetId: string,
  ): Promise<TargetRow> {
    const result =
      targetType === 'SKU'
        ? await sql<TargetRow>`SELECT id,company_id,barcode,version_no,active,deleted_at,
              product_id,base_unit_id
            FROM product_skus WHERE company_id=${companyId} AND id=${targetId}
              AND deleted_at IS NULL FOR UPDATE`.execute(transaction)
        : await sql<TargetRow>`SELECT id,company_id,barcode,version_no,active,deleted_at,
              sku_id,unit_id,effective_from,effective_to,
              (active=true AND effective_from<=now()
                AND (effective_to IS NULL OR effective_to>now())) AS currently_effective
            FROM sku_units WHERE company_id=${companyId} AND id=${targetId}
              AND deleted_at IS NULL FOR UPDATE`.execute(transaction);
    const row = result.rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return row;
  }

  private async assertEligible(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    targetType: BarcodeTargetType,
    row: TargetRow,
  ): Promise<void> {
    if (!row.active || row.deleted_at !== null) {
      throw new AppError(409, 'STATE_CONFLICT', 'Barcode target is inactive');
    }
    if (targetType === 'SKU') {
      const references = await sql<{ valid: boolean }>`SELECT
        EXISTS(SELECT 1 FROM products product WHERE product.company_id=${companyId}
          AND product.id=${row.product_id ?? null} AND product.active=true
          AND product.deleted_at IS NULL)
        AND EXISTS(SELECT 1 FROM units unit WHERE unit.company_id=${companyId}
          AND unit.id=${row.base_unit_id ?? null} AND unit.active=true
          AND unit.deleted_at IS NULL) AS valid`.execute(transaction);
      if (!references.rows[0]?.valid) {
        throw new AppError(409, 'STATE_CONFLICT', 'SKU target has inactive references');
      }
      return;
    }
    const references = await sql<{ valid: boolean }>`SELECT EXISTS(
      SELECT 1 FROM product_skus sku
      JOIN products product ON product.company_id=sku.company_id AND product.id=sku.product_id
      JOIN units unit ON unit.company_id=sku.company_id AND unit.id=${row.unit_id ?? null}
      WHERE sku.company_id=${companyId} AND sku.id=${row.sku_id ?? null}
        AND sku.active=true AND sku.deleted_at IS NULL
        AND product.active=true AND product.deleted_at IS NULL
        AND unit.active=true AND unit.deleted_at IS NULL
    ) AS valid`.execute(transaction);
    if (!row.currently_effective || !references.rows[0]?.valid) {
      throw new AppError(409, 'STATE_CONFLICT', 'SKU-unit target is not currently effective');
    }
  }

  private async readRegistry(
    executor: Database | Transaction<DatabaseSchema>,
    companyId: string,
    barcode: string,
  ): Promise<RegistryRow | undefined> {
    const result = await sql<RegistryRow>`SELECT registry.id AS registry_id,registry.company_id,
      registry.barcode,registry.target_type,
      CASE WHEN registry.target_type='SKU' THEN registry.product_sku_id ELSE registry.sku_unit_id END AS target_id,
      CASE WHEN registry.target_type='SKU' THEN sku.version_no ELSE sku_unit.version_no END AS target_version_no,
      CASE
        WHEN registry.target_type='SKU' AND sku.active=true AND sku.deleted_at IS NULL THEN 'CURRENT'
        WHEN registry.target_type='SKU_UNIT' AND sku_unit.active=true AND sku_unit.deleted_at IS NULL
          AND sku_unit.effective_from<=now()
          AND (sku_unit.effective_to IS NULL OR sku_unit.effective_to>now()) THEN 'CURRENT'
        ELSE 'HISTORICAL'
      END AS association_state,
      registry.created_at AS claimed_at,registry.created_by AS claimed_by
      FROM barcode_registry registry
      LEFT JOIN product_skus sku ON sku.company_id=registry.company_id
        AND sku.id=registry.product_sku_id
      LEFT JOIN sku_units sku_unit ON sku_unit.company_id=registry.company_id
        AND sku_unit.id=registry.sku_unit_id
      WHERE registry.company_id=${companyId} AND registry.barcode=${barcode}`.execute(executor);
    return result.rows[0];
  }

  private serialize(row: RegistryRow): BarcodeAssignment {
    return {
      registry_id: row.registry_id,
      company_id: row.company_id,
      barcode: row.barcode,
      target_type: row.target_type,
      target_id: row.target_id,
      target_version_no: row.target_version_no,
      association_state: row.association_state,
      claimed_at: row.claimed_at.toISOString(),
      claimed_by: row.claimed_by,
    };
  }
}
