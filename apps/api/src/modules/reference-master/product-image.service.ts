import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';

// IMG-01 (Owner decision 2026-11-17): one primary photo per product, stored in PostgreSQL
// (`attachment_contents`), set/removed by holders of `master.product.update` (Gudang & Admin),
// read by `master.product.read`. Bytes are accepted only when their signature is JPEG, PNG or
// WebP (never SVG/HTML); the browser shrinks photos before upload, the server caps them at 512 KiB.

export const PRODUCT_IMAGE_MAX_BYTES = 524_288;
export type ProductImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

/** Detects the image type from its leading bytes; anything else is rejected. */
export function sniffProductImage(bytes: Uint8Array): ProductImageMime | null {
  const at = (offset: number, ...values: number[]) =>
    values.every((value, index) => bytes[offset + index] === value);
  if (bytes.length >= 4 && at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (bytes.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))
    return 'image/png';
  if (bytes.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50))
    return 'image/webp';
  return null;
}

export interface ProductImageReceipt extends Record<string, JsonValue> {
  product_id: string;
  version_no: number;
  image_attachment_id: string | null;
  image_sha256: string | null;
}

type Trx = Transaction<DatabaseSchema>;

@Injectable()
export class ProductImageService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
  ) {}

  private async lock(trx: Trx, companyId: string, id: string) {
    const row = (
      await sql<{
        id: string;
        version_no: number;
        image_attachment_id: string | null;
      }>`SELECT id,version_no,image_attachment_id FROM products
        WHERE company_id=${companyId} AND id=${id}::uuid AND deleted_at IS NULL FOR UPDATE`.execute(
        trx,
      )
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return row;
  }

  private async finish(
    trx: Trx,
    actor: ActorContext,
    claimId: string,
    productId: string,
    kind: 'IMAGE_SET' | 'IMAGE_REMOVED',
    before: { image_attachment_id: string | null; version_no: number },
    receipt: ProductImageReceipt,
    detail: Record<string, JsonValue>,
  ) {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: kind === 'IMAGE_SET' ? 'master.product.image_set' : 'master.product.image_removed',
      entityType: 'product',
      entityId: productId,
      requestId: actor.requestId,
      before,
      after: { ...receipt, ...detail },
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'product',
      aggregateId: productId,
      eventType: 'master.product.changed',
      requestId: actor.requestId,
      payload: { change_kind: kind, resource: receipt },
    });
    await this.idempotency.complete(trx, {
      id: claimId,
      actorId: actor.userId,
      responseCode: 200,
      responseJson: receipt,
      resourceType: 'product',
      resourceId: productId,
    });
  }

  async set(
    actor: ActorContext,
    key: string,
    productId: string,
    expectedVersion: number,
    bytes: Buffer,
  ): Promise<ProductImageReceipt> {
    if (!key || key.length > 128)
      throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Idempotency-Key is required');
    if (bytes.length === 0 || bytes.length > PRODUCT_IMAGE_MAX_BYTES)
      throw AppError.validation('file', 'FILE_TOO_LARGE', 'Photo must be at most 512 KiB');
    const mime = sniffProductImage(bytes);
    if (!mime)
      throw AppError.validation('file', 'UNSUPPORTED_TYPE', 'Use a JPEG, PNG or WebP photo');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const requestHash = this.idempotency.requestHash({ productId, expectedVersion, sha256 });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'master.product.image.set',
        key,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as ProductImageReceipt;
      const before = await this.lock(trx, actor.companyId, productId);
      if (Number(before.version_no) !== expectedVersion)
        throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
      const attachment = randomUUID();
      const extension = mime === 'image/jpeg' ? 'jpg' : mime.slice(6);
      await sql`INSERT INTO attachments(id,company_id,storage_key,file_name,mime_type,byte_size,sha256,
          classification,uploaded_by,uploaded_at,created_by,updated_by)
        VALUES(${attachment},${actor.companyId},${`db/product-image/${attachment}`},
          ${`product-${productId}.${extension}`},${mime},${bytes.length},${sha256},'PRODUCT_IMAGE',
          ${actor.userId},now(),${actor.userId},${actor.userId})`.execute(trx);
      await sql`INSERT INTO attachment_contents(company_id,attachment_id,content,created_by)
        VALUES(${actor.companyId},${attachment},${bytes},${actor.userId})`.execute(trx);
      const updated = (
        await sql<{
          version_no: number;
        }>`UPDATE products SET image_attachment_id=${attachment}::uuid,
            version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${productId}::uuid AND version_no=${expectedVersion}
          RETURNING version_no`.execute(trx)
      ).rows[0];
      if (!updated) throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
      const receipt: ProductImageReceipt = {
        product_id: productId,
        version_no: Number(updated.version_no),
        image_attachment_id: attachment,
        image_sha256: sha256,
      };
      await this.finish(
        trx,
        actor,
        claim.id,
        productId,
        'IMAGE_SET',
        { image_attachment_id: before.image_attachment_id, version_no: Number(before.version_no) },
        receipt,
        { mime_type: mime, byte_size: bytes.length },
      );
      return receipt;
    });
  }

  async remove(
    actor: ActorContext,
    key: string,
    productId: string,
    expectedVersion: number,
  ): Promise<ProductImageReceipt> {
    if (!key || key.length > 128)
      throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Idempotency-Key is required');
    const requestHash = this.idempotency.requestHash({ productId, expectedVersion, remove: true });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'master.product.image.remove',
        key,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as ProductImageReceipt;
      const before = await this.lock(trx, actor.companyId, productId);
      if (Number(before.version_no) !== expectedVersion)
        throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
      if (!before.image_attachment_id)
        throw new AppError(409, 'STATE_CONFLICT', 'Product has no photo');
      const updated = (
        await sql<{ version_no: number }>`UPDATE products SET image_attachment_id=NULL,
            version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${productId}::uuid AND version_no=${expectedVersion}
          RETURNING version_no`.execute(trx)
      ).rows[0];
      if (!updated) throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
      const receipt: ProductImageReceipt = {
        product_id: productId,
        version_no: Number(updated.version_no),
        image_attachment_id: null,
        image_sha256: null,
      };
      await this.finish(
        trx,
        actor,
        claim.id,
        productId,
        'IMAGE_REMOVED',
        { image_attachment_id: before.image_attachment_id, version_no: Number(before.version_no) },
        receipt,
        {},
      );
      return receipt;
    });
  }

  /** Current photo of an active-or-inactive (not deleted) product; 404 when there is none. */
  async read(
    companyId: string,
    productId: string,
  ): Promise<{ bytes: Buffer; mime: ProductImageMime; sha256: string }> {
    const row = (
      await sql<{ content: Buffer; mime_type: ProductImageMime; sha256: string }>`SELECT c.content,
          a.mime_type,trim(a.sha256) AS sha256
        FROM products p
        JOIN attachments a ON a.company_id=p.company_id AND a.id=p.image_attachment_id
          AND a.classification='PRODUCT_IMAGE' AND a.deleted_at IS NULL
        JOIN attachment_contents c ON c.company_id=a.company_id AND c.attachment_id=a.id
        WHERE p.company_id=${companyId} AND p.id=${productId}::uuid AND p.deleted_at IS NULL`.execute(
        this.db,
      )
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Product photo not found');
    // Integrity: never serve bytes that no longer match the recorded digest or type.
    const bytes = Buffer.from(row.content);
    if (
      createHash('sha256').update(bytes).digest('hex') !== row.sha256 ||
      sniffProductImage(bytes) !== row.mime_type
    )
      throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Product photo is unavailable');
    return { bytes, mime: row.mime_type, sha256: row.sha256 };
  }
}
