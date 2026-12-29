import { Inject, Injectable } from '@nestjs/common';
import type { ApiConfig } from '@tbpsr/config';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE, SERVER_CONFIG } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { PublicCatalogService, type ProductRow } from './public-catalog.service.js';
import {
  productPublication,
  type ProductPublication,
  type PublicationBulk,
  type PublicationList,
} from './publication.schemas.js';

type Trx = Transaction<DatabaseSchema>;
interface State {
  id: string;
  company_id: string;
  code: string;
  name: string;
  active: boolean;
  version_no: number;
  public_enabled: boolean;
  public_slug: string | null;
  public_name: string | null;
  public_description: string | null;
  seo_title: string | null;
  seo_description: string | null;
  public_sort_order: number;
  category_active: boolean;
  ever_published: boolean;
  skus: Array<{
    id: string;
    sku: string;
    active: boolean;
    sales_enabled: boolean;
    public_enabled: boolean;
    version_no: number;
    base_unit_active: boolean;
  }>;
}
interface SkuState {
  id: string;
  company_id: string;
  product_id: string;
  active: boolean;
  sales_enabled: boolean;
  public_enabled: boolean;
  version_no: number;
  base_unit_active: boolean;
}
export interface BulkResult {
  changed: number;
  skipped: Array<{
    id: string;
    name: string;
    reason: 'UNCHANGED' | 'INACTIVE' | 'NO_SELLABLE_SKU';
  }>;
  /** Products that the same command without a list would still change. */
  remaining: number;
}
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;
/** PUB-EASY-01: rows per bulk command, so one request stays short. */
const BULK_SIZE = 25;
/** A web address from a product name: "Cat Tembok 5 kg" becomes "cat-tembok-5-kg". */
export function publicSlug(value: string) {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .slice(0, 160)
    .replace(/^-+|-+$/gu, '');
}
/** A product that may be shown: itself, its category and at least one sellable SKU are active. */
const showable = sql<boolean>`(p.active AND c.active AND c.deleted_at IS NULL AND EXISTS(
  SELECT 1 FROM product_skus s JOIN units u ON u.company_id=s.company_id AND u.id=s.base_unit_id
  WHERE s.company_id=p.company_id AND s.product_id=p.id AND s.active AND s.deleted_at IS NULL
    AND s.sales_enabled AND u.active AND u.deleted_at IS NULL))`;
const notFound = () => new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
@Injectable()
export class ProductPublicationService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(SERVER_CONFIG) readonly config: ApiConfig,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
    @Inject(PublicCatalogService) readonly catalog: PublicCatalogService,
  ) {}
  private async authorize(trx: Trx, actor: ActorContext, permission: string) {
    if (!(await this.access.hasCompanyScope(actor, trx)))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Company scope is required');
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Permission is required');
  }
  private async state(trx: Trx, company: string, id: string, lock = false): Promise<State> {
    const result =
      await sql<State>`SELECT p.id,p.company_id,p.code,p.name,p.active,p.version_no,p.public_enabled,
      p.public_slug,p.public_name,p.public_description,p.seo_title,p.seo_description,p.public_sort_order,
      (c.active AND c.deleted_at IS NULL) category_active,
      (p.public_enabled OR EXISTS(SELECT 1 FROM audit_logs a WHERE a.company_id=p.company_id AND a.entity_id=p.id AND a.action='public.product.published')) ever_published
      FROM products p JOIN categories c ON c.company_id=p.company_id AND c.id=p.category_id
      WHERE p.company_id=${company} AND p.id=${id} AND p.deleted_at IS NULL ${lock ? sql`FOR UPDATE OF p FOR SHARE OF c` : sql``}`.execute(
        trx,
      );
    const row = result.rows[0];
    if (!row) throw notFound();
    const skus = await sql<
      State['skus'][number]
    >`SELECT s.id,s.sku,s.active,s.sales_enabled,s.public_enabled,s.version_no,
      (u.active AND u.deleted_at IS NULL) base_unit_active
      FROM product_skus s JOIN units u ON u.company_id=s.company_id AND u.id=s.base_unit_id
      WHERE s.company_id=${company} AND s.product_id=${id} AND s.deleted_at IS NULL ORDER BY s.sku ${lock ? sql`FOR UPDATE OF s FOR SHARE OF u` : sql``}`.execute(
      trx,
    );
    return { ...row, skus: skus.rows };
  }
  private assertVersion(row: { version_no: number }, version: number) {
    if (row.version_no !== version)
      throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
  }
  private async validate(trx: Trx, company: string, row: State, input: ProductPublication) {
    if (!row.active || !row.category_active)
      throw new AppError(409, 'STATE_CONFLICT', 'Product and category must be active');
    if ((row.public_enabled || row.ever_published) && row.public_slug !== input.public_slug)
      throw AppError.validation(
        'public_slug',
        'PUBLISHED_SLUG_IMMUTABLE',
        'Published URL requires an approved redirect migration',
      );
    const collision =
      await sql`SELECT id FROM products WHERE company_id=${company} AND public_slug=${input.public_slug} AND id<>${row.id}`.execute(
        trx,
      );
    if (collision.rows.length)
      throw new AppError(409, 'STATE_CONFLICT', 'Public slug is already assigned');
    if (
      !row.skus.some((s) => s.active && s.sales_enabled && s.public_enabled && s.base_unit_active)
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'At least one eligible public sales SKU is required',
      );
  }
  async read(actor: ActorContext, id: string) {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await this.authorize(trx, actor, 'public.product.read');
        return { ...(await this.state(trx, actor.companyId, id)), image_classification: null };
      });
  }
  /** PUB-ADM-019: what the public catalog shows, and what it could show. */
  async list(actor: ActorContext, query: PublicationList) {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await this.authorize(trx, actor, 'public.product.read');
        const base = sql`FROM products p JOIN categories c ON c.company_id=p.company_id AND c.id=p.category_id
          LEFT JOIN brands b ON b.company_id=p.company_id AND b.id=p.brand_id AND b.active AND b.deleted_at IS NULL
          WHERE p.company_id=${actor.companyId} AND p.deleted_at IS NULL`;
        const counts = (
          await sql<{
            shown: number;
            hidden: number;
            unavailable: number;
          }>`SELECT count(*) FILTER (WHERE p.public_enabled)::int shown,
            count(*) FILTER (WHERE NOT p.public_enabled AND ${showable})::int hidden,
            count(*) FILTER (WHERE NOT p.public_enabled AND NOT ${showable})::int unavailable ${base}`.execute(
            trx,
          )
        ).rows[0]!;
        const like = query.q ? `%${query.q.replace(/[\\%_]/gu, '\\$&')}%` : null;
        const rows = (
          await sql<{
            id: string;
            code: string;
            name: string;
            category_name: string;
            brand_name: string | null;
            public_enabled: boolean;
            showable: boolean;
            has_photo: boolean;
          }>`SELECT p.id,p.code,p.name,c.name category_name,b.name brand_name,p.public_enabled,${showable} showable,
            (p.image_attachment_id IS NOT NULL) has_photo ${base}
            AND (${like}::text IS NULL OR p.name ILIKE ${like} OR p.code ILIKE ${like} OR b.name ILIKE ${like})
            AND (${query.after ?? null}::text IS NULL OR p.code>${query.after ?? null})
            ORDER BY p.code LIMIT ${query.page_size + 1}`.execute(trx)
        ).rows;
        const items = rows.slice(0, query.page_size);
        const host = (
          await sql<{
            hostname: string;
          }>`SELECT hostname FROM company_hostnames WHERE company_id=${actor.companyId} AND site_type='PUBLIC'
            AND is_primary AND active AND deleted_at IS NULL AND verification_status='VERIFIED'`.execute(
            trx,
          )
        ).rows;
        return {
          items,
          counts,
          next_after: rows.length > items.length ? items.at(-1)!.code : null,
          public_url: host.length === 1 ? `https://${host[0]!.hostname}` : null,
        };
      });
  }
  /**
   * PUB-ADM-020: shows or hides many products in one press (Owner 2026-12-29). Same rules, audit and
   * events as one product at a time; a product that may not be shown is skipped with its reason.
   */
  async bulk(actor: ActorContext, key: string, input: PublicationBulk) {
    const publish = input.action === 'PUBLISH';
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'public.product.publish');
      if (publish) await this.authorize(trx, actor, 'public.sku.publish');
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`public.product:${actor.companyId}`},0))`.execute(
        trx,
      );
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'public.product.bulk',
        key,
        requestHash: this.idempotency.requestHash(input),
      });
      if (claim.replay) return claim.responseJson as unknown as BulkResult;
      // Without a list: the next products that can still change, oldest code first.
      const pending = sql`FROM products p JOIN categories c ON c.company_id=p.company_id AND c.id=p.category_id
        WHERE p.company_id=${actor.companyId} AND p.deleted_at IS NULL
        AND ${publish ? sql`NOT p.public_enabled AND ${showable}` : sql`p.public_enabled`}`;
      const ids = input.product_ids
        ? [...new Set(input.product_ids)].sort()
        : (
            await sql<{
              id: string;
            }>`SELECT p.id ${pending} ORDER BY p.code LIMIT ${BULK_SIZE}`.execute(trx)
          ).rows.map((row) => row.id);
      const result: BulkResult = { changed: 0, skipped: [], remaining: 0 };
      for (const id of ids) {
        const before = await this.state(trx, actor.companyId, id, true);
        const skip = (reason: BulkResult['skipped'][number]['reason']) =>
          result.skipped.push({ id, name: before.name, reason });
        if (before.public_enabled === publish) {
          skip('UNCHANGED');
          continue;
        }
        if (publish) {
          const sellable = before.skus.filter(
            (s) => s.active && s.sales_enabled && s.base_unit_active,
          );
          if (!before.active || !before.category_active) {
            skip('INACTIVE');
            continue;
          }
          if (!sellable.length) {
            skip('NO_SELLABLE_SKU');
            continue;
          }
          // A choice of variants made earlier stays; otherwise every sellable one is shown.
          if (!sellable.some((s) => s.public_enabled))
            for (const sku of sellable) {
              const { rows } =
                await sql<SkuState>`UPDATE product_skus SET public_enabled=true,version_no=version_no+1,
                  updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${sku.id}
                  RETURNING id,company_id,product_id,active,sales_enabled,public_enabled,version_no`.execute(
                  trx,
                );
              await this.trace(trx, actor, 'sku', sku.id, 'published', sku, rows[0]!);
            }
          const slug = before.public_slug ?? (await this.freeSlug(trx, actor.companyId, before));
          await sql`UPDATE products SET public_enabled=true,public_slug=${slug},version_no=version_no+1,
            updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
            trx,
          );
        } else
          await sql`UPDATE products SET public_enabled=false,version_no=version_no+1,updated_at=now(),
            updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
            trx,
          );
        const after = await this.state(trx, actor.companyId, id);
        await this.trace(
          trx,
          actor,
          'product',
          id,
          publish ? 'published' : 'unpublished',
          before,
          after,
        );
        result.changed += 1;
      }
      result.remaining = (
        await sql<{ n: number }>`SELECT count(*)::int n ${pending}`.execute(trx)
      ).rows[0]!.n;
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: json(result),
        resourceType: 'product',
        resourceId: actor.companyId,
      });
      return result;
    });
  }
  private async freeSlug(trx: Trx, company: string, row: State) {
    const name = publicSlug(row.public_name ?? row.name);
    const code = publicSlug(row.code);
    const wishes = [name, [name, code].filter(Boolean).join('-'), `barang-${row.id}`];
    for (const slug of wishes) {
      if (!slug) continue;
      const taken =
        await sql`SELECT 1 FROM products WHERE company_id=${company} AND public_slug=${slug} AND id<>${row.id}`.execute(
          trx,
        );
      if (!taken.rows.length) return slug;
    }
    throw new AppError(409, 'STATE_CONFLICT', 'Public slug is already assigned');
  }
  async preview(actor: ActorContext, id: string, input: unknown) {
    const candidate = productPublication.parse(input);
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await this.authorize(trx, actor, 'public.product.preview');
        const row = await this.state(trx, actor.companyId, id);
        await this.validate(trx, actor.companyId, row, candidate);
        const mapped =
          await sql<ProductRow>`SELECT p.id,p.public_slug,COALESCE(p.public_name,p.name) name,p.public_description,p.seo_title,p.seo_description,p.public_sort_order,
        c.code category_code,c.name category_name,b.code brand_code,b.name brand_name,
        trim(a.sha256) image_sha256 FROM products p
        JOIN categories c ON c.company_id=p.company_id AND c.id=p.category_id
        LEFT JOIN brands b ON b.company_id=p.company_id AND b.id=p.brand_id AND b.active AND b.deleted_at IS NULL
        LEFT JOIN attachments a ON a.company_id=p.company_id AND a.id=p.image_attachment_id
          AND a.classification='PRODUCT_IMAGE' AND a.deleted_at IS NULL
        WHERE p.company_id=${actor.companyId} AND p.id=${id}`.execute(trx);
        const host = await sql<{
          hostname: string;
        }>`SELECT hostname FROM company_hostnames WHERE company_id=${actor.companyId}
        AND site_type='PUBLIC' AND is_primary AND active AND deleted_at IS NULL AND verification_status='VERIFIED'`.execute(
          trx,
        );
        if (host.rows.length !== 1)
          throw new AppError(409, 'STATE_CONFLICT', 'Verified public primary hostname is required');
        const settingsRows = await sql<{
          setting_key: string;
          value_json: Record<string, unknown>;
        }>`SELECT setting_key,value_json FROM company_settings
        WHERE company_id=${actor.companyId} AND setting_key IN ('public_site.profile','public_site.contact','public_site.price_policy')
        AND active AND deleted_at IS NULL AND effective_from<=now() AND (effective_to IS NULL OR effective_to>now())`.execute(
          trx,
        );
        const settings: Record<string, Record<string, unknown>> = {};
        for (const setting of settingsRows.rows) {
          if (settings[setting.setting_key])
            throw new AppError(409, 'STATE_CONFLICT', 'Ambiguous public settings');
          settings[setting.setting_key] = setting.value_json;
        }
        const source = mapped.rows[0]!;
        return {
          ...(await this.catalog.product(trx, actor.companyId, host.rows[0]!.hostname, settings, {
            ...source,
            ...candidate,
            name: candidate.public_name ?? row.name,
          })),
          preview: true,
        };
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
    const candidate = publish ? productPublication.parse(input) : null;
    const action = publish ? 'published' : 'unpublished';
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'public.product.publish');
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`public.product:${actor.companyId}`},0))`.execute(
        trx,
      );
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: `public.product.${action}`,
        key,
        requestHash: this.idempotency.requestHash({ id, version, candidate }),
      });
      if (claim.replay) return claim.responseJson as unknown as State;
      const before = await this.state(trx, actor.companyId, id, true);
      this.assertVersion(before, version);
      if (candidate) {
        await this.validate(trx, actor.companyId, before, candidate);
        await sql`UPDATE products SET public_enabled=true,public_slug=${candidate.public_slug},public_name=${candidate.public_name},
          public_description=${candidate.public_description},seo_title=${candidate.seo_title},seo_description=${candidate.seo_description},
          public_sort_order=${candidate.public_sort_order},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${id}`.execute(trx);
      } else {
        await sql`UPDATE products SET public_enabled=false,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${id}`.execute(trx);
      }
      const after = await this.state(trx, actor.companyId, id);
      await this.record(trx, actor, claim.id, 'product', id, action, before, after);
      return after;
    });
  }
  async skuCommand(
    actor: ActorContext,
    key: string,
    id: string,
    version: number,
    publish: boolean,
    parentCandidate?: unknown,
  ) {
    const action = publish ? 'published' : 'unpublished';
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'public.sku.publish');
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`public.product:${actor.companyId}`},0))`.execute(
        trx,
      );
      const candidate =
        parentCandidate === undefined ? null : productPublication.parse(parentCandidate);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: `public.sku.${action}`,
        key,
        requestHash: this.idempotency.requestHash({ id, version, candidate }),
      });
      if (claim.replay) return claim.responseJson as unknown as SkuState;
      // Parent first, then SKUs: same locking order as product publication.
      const source = await sql<{
        product_id: string;
      }>`SELECT product_id FROM product_skus WHERE company_id=${actor.companyId} AND id=${id} AND deleted_at IS NULL`.execute(
        trx,
      );
      if (!source.rows[0]) throw notFound();
      const parent = await this.state(trx, actor.companyId, source.rows[0].product_id, true);
      const result =
        await sql<SkuState>`SELECT s.id,s.company_id,s.product_id,s.active,s.sales_enabled,s.public_enabled,s.version_no,
        (u.active AND u.deleted_at IS NULL) base_unit_active FROM product_skus s JOIN units u ON u.company_id=s.company_id AND u.id=s.base_unit_id
        WHERE s.company_id=${actor.companyId} AND s.id=${id}`.execute(trx);
      const before = result.rows[0]!;
      this.assertVersion(before, version);
      if (publish) {
        if (
          !before.active ||
          !before.sales_enabled ||
          !before.base_unit_active ||
          !parent.active ||
          !parent.category_active
        )
          throw new AppError(409, 'STATE_CONFLICT', 'Active sellable SKU and parent are required');
        if (!parent.public_enabled && !candidate)
          throw AppError.validation(
            'parent_candidate',
            'REQUIRED',
            'An active parent publication candidate is required',
          );
        if (
          candidate &&
          (parent.public_enabled || parent.ever_published) &&
          parent.public_slug !== candidate.public_slug
        )
          throw AppError.validation(
            'parent_candidate.public_slug',
            'PUBLISHED_SLUG_IMMUTABLE',
            'Published URL requires an approved redirect migration',
          );
        if (candidate)
          await this.validate(
            trx,
            actor.companyId,
            {
              ...parent,
              skus: parent.skus.map((s) => (s.id === id ? { ...s, public_enabled: true } : s)),
            },
            candidate,
          );
      }
      const rows =
        await sql<SkuState>`UPDATE product_skus SET public_enabled=${publish},version_no=version_no+1,
        updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}
        RETURNING id,company_id,product_id,active,sales_enabled,public_enabled,version_no`.execute(
          trx,
        );
      const after = { ...rows.rows[0]!, base_unit_active: before.base_unit_active };
      await this.record(trx, actor, claim.id, 'sku', id, action, before, after);
      return after;
    });
  }
  /** Audit and event of one changed product or SKU. */
  private async trace(
    trx: Trx,
    actor: ActorContext,
    type: 'product' | 'sku',
    id: string,
    action: string,
    before: unknown,
    after: unknown,
  ) {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: `public.${type}.${action}`,
      entityType: type,
      entityId: id,
      requestId: actor.requestId,
      before,
      after,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: type,
      aggregateId: id,
      eventType: `public.${type}.${action}`,
      requestId: actor.requestId,
      payload: { version_no: (after as { version_no: number }).version_no },
    });
  }
  private async record(
    trx: Trx,
    actor: ActorContext,
    claimId: string,
    type: 'product' | 'sku',
    id: string,
    action: string,
    before: unknown,
    after: unknown,
  ) {
    await this.trace(trx, actor, type, id, action, before, after);
    await this.idempotency.complete(trx, {
      id: claimId,
      actorId: actor.userId,
      responseCode: 200,
      responseJson: json(after),
      resourceType: type,
      resourceId: id,
    });
  }
}
