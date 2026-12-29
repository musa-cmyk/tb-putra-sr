import { projectPublicBranch, type PublicBranchRow } from './branch-projection.js';
import { projectPublicSite } from './site-projection.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ApiConfig } from '@tbpsr/config';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import type { FastifyRequest } from 'fastify';
import { sql, type Transaction as KyselyTransaction } from 'kysely';
import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import { DATABASE, SERVER_CONFIG } from '../../infrastructure/tokens.js';
import { HostnameResolutionService } from '../hostname-resolution/hostname-resolution.service.js';
import { inquiryUrl, safePublicText } from './public-policy.js';
import { createHash } from 'node:crypto';
import {
  sniffProductImage,
  type ProductImageMime,
} from '../reference-master/product-image.service.js';

export const publicQuerySchema = z
  .object({
    q: z.string().trim().max(100).optional(),
    category: z.string().min(1).max(48).optional(),
    brand: z.string().min(1).max(48).optional(),
    branch: z.string().min(1).max(32).optional(),
    sort: z.enum(['public_sort_order', 'name', '-name']).default('public_sort_order'),
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(1600).optional(),
  })
  .strict();
type Query = z.infer<typeof publicQuerySchema>;
type Transaction = KyselyTransaction<DatabaseSchema>;
type ObjectValue = Record<string, unknown>;
function object(value: unknown): ObjectValue {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as ObjectValue) : {};
}
const text = safePublicText;
const siteNotFound = () => new AppError(404, 'PUBLIC_SITE_NOT_FOUND', 'Site not found');
const eligible = sql`p.active AND p.deleted_at IS NULL AND p.public_enabled
  AND c.active AND c.deleted_at IS NULL
  AND EXISTS(SELECT 1 FROM product_skus s JOIN units u ON u.company_id=s.company_id AND u.id=s.base_unit_id
    WHERE s.company_id=p.company_id AND s.product_id=p.id AND s.active AND s.deleted_at IS NULL
      AND s.sales_enabled AND s.public_enabled AND u.active AND u.deleted_at IS NULL)`;
export interface ProductRow {
  id: string;
  public_slug: string;
  name: string;
  public_description: string | null;
  seo_title: string | null;
  seo_description: string | null;
  public_sort_order: number;
  category_code: string;
  category_name: string;
  brand_code: string | null;
  brand_name: string | null;
  image_sha256: string | null;
}
// IMG-01 (Owner 2026-11-26): the product's uploaded photo is the approved public photo.
const photoJoin = sql`LEFT JOIN attachments a ON a.company_id=p.company_id AND a.id=p.image_attachment_id
  AND a.classification='PRODUCT_IMAGE' AND a.deleted_at IS NULL`;

@Injectable()
export class PublicCatalogService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SERVER_CONFIG) private readonly config: ApiConfig,
    @Inject(HostnameResolutionService) private readonly hosts: HostnameResolutionService,
  ) {}

  private async read<T>(
    request: FastifyRequest,
    operation: (
      trx: Transaction,
      company: string,
      host: string,
      settings: Record<string, ObjectValue>,
    ) => Promise<T>,
  ): Promise<T> {
    if (request.headers['x-company-id'])
      throw AppError.validation(
        'x-company-id',
        'UNSUPPORTED_CONTEXT',
        'Public context is resolved from hostname',
      );
    const tenant = await this.hosts.fromTrustedRequest(request, 'PUBLIC');
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        // Recheck canonical state even if the hostname resolver has a cached positive entry.
        const mapped =
          await sql`SELECT 1 FROM company_hostnames h JOIN companies c ON c.id=h.company_id
        WHERE h.id=${tenant.company_hostname_id} AND h.company_id=${tenant.company_id} AND h.active
          AND h.verification_status='VERIFIED' AND h.site_type='PUBLIC' AND c.active`.execute(trx);
        if (!mapped.rows.length) throw siteNotFound();
        const rows = await sql<{
          setting_key: string;
          value_json: unknown;
        }>`SELECT setting_key,value_json FROM company_settings
        WHERE company_id=${tenant.company_id} AND active AND deleted_at IS NULL AND setting_key LIKE 'public_site.%'
          AND effective_from<=now() AND (effective_to IS NULL OR effective_to>now())`.execute(trx);
        const settings: Record<string, ObjectValue> = {};
        for (const row of rows.rows) {
          if (settings[row.setting_key]) throw siteNotFound();
          settings[row.setting_key] = object(row.value_json);
        }
        if (
          settings['public_site.publication']?.enabled !== true ||
          !text(settings['public_site.profile']?.name, 160)
        )
          throw siteNotFound();
        return operation(trx, tenant.company_id, tenant.canonical_hostname, settings);
      });
  }

  async site(request: FastifyRequest) {
    return this.read(request, async (trx, company, host, settings) => {
      const branches = await this.branchRows(trx, company);
      return projectPublicSite(host, settings, branches);
    });
  }

  async branchRows(trx: Transaction, company: string) {
    const rows =
      await sql<PublicBranchRow>`SELECT code,name,phone,address_json,public_whatsapp,public_map_url,business_hours_json FROM branches
      WHERE company_id=${company} AND active AND deleted_at IS NULL AND public_enabled ORDER BY code`.execute(
        trx,
      );
    return rows.rows.map(projectPublicBranch);
  }
  async branches(request: FastifyRequest) {
    return this.read(request, (trx, company) => this.branchRows(trx, company));
  }
  async categories(request: FastifyRequest) {
    return this.read(
      request,
      async (trx, company) =>
        (
          await sql<{ code: string; name: string }>`SELECT DISTINCT c.code,c.name FROM products p
      JOIN categories c ON c.company_id=p.company_id AND c.id=p.category_id WHERE p.company_id=${company} AND ${eligible} ORDER BY c.name,c.code`.execute(
            trx,
          )
        ).rows,
    );
  }

  /** PUB-BRAND-01: brands that have a shown product, with the categories they are shown in. */
  async brands(request: FastifyRequest) {
    return this.read(request, async (trx, company) => {
      const { rows } = await sql<{
        code: string;
        name: string;
        category_code: string;
        category_name: string;
      }>`SELECT DISTINCT b.code,b.name,c.code category_code,c.name category_name
        FROM products p JOIN categories c ON c.company_id=p.company_id AND c.id=p.category_id
        JOIN brands b ON b.company_id=p.company_id AND b.id=p.brand_id AND b.active AND b.deleted_at IS NULL
        WHERE p.company_id=${company} AND ${eligible}
        ORDER BY b.name,b.code,c.name,c.code`.execute(trx);
      const brands = new Map<
        string,
        { code: string; name: string; categories: Array<{ code: string; name: string }> }
      >();
      for (const row of rows) {
        const brand = brands.get(row.code) ?? { code: row.code, name: row.name, categories: [] };
        brand.categories.push({ code: row.category_code, name: row.category_name });
        brands.set(row.code, brand);
      }
      return [...brands.values()];
    });
  }

  private sign(value: string) {
    return createHmac('sha256', this.config.tokenHmac.key).update(value).digest('base64url');
  }
  private filterHash(company: string, query: Query) {
    return this.sign(
      JSON.stringify([
        company,
        query.q ?? '',
        query.category ?? '',
        query.brand ?? '',
        query.branch ?? '',
        query.sort,
        query.page_size,
      ]),
    );
  }
  private cursor(query: Query, company: string) {
    if (!query.cursor) return null;
    try {
      const [body, signature, ...extra] = query.cursor.split('.');
      if (!body || !signature || extra.length || !/^[A-Za-z0-9_-]+$/.test(body)) throw new Error();
      const expected = Buffer.from(this.sign(body)),
        actual = Buffer.from(signature);
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
        throw new Error();
      const parsed = z
        .object({
          value: z.union([z.string().max(200), z.number().int()]),
          slug: z.string().min(1).max(220),
          filter_hash: z.string(),
        })
        .strict()
        .parse(JSON.parse(Buffer.from(body, 'base64url').toString()));
      if (
        parsed.filter_hash !== this.filterHash(company, query) ||
        (query.sort === 'public_sort_order'
          ? typeof parsed.value !== 'number'
          : typeof parsed.value !== 'string')
      )
        throw new Error();
      return parsed;
    } catch {
      throw AppError.validation('cursor', 'INVALID_CURSOR', 'Cursor is invalid for this request');
    }
  }

  async products(request: FastifyRequest, input: unknown) {
    const query = publicQuerySchema.parse(input);
    return this.read(request, async (trx, company, host, settings) => {
      const cursor = this.cursor(query, company),
        field =
          query.sort === 'public_sort_order'
            ? sql`p.public_sort_order`
            : sql`COALESCE(p.public_name,p.name) COLLATE "C"`,
        descending = query.sort === '-name';
      const anchor = cursor
        ? descending
          ? sql`AND (${field},p.public_slug COLLATE "C") < (${cursor.value},${cursor.slug})`
          : sql`AND (${field},p.public_slug COLLATE "C") > (${cursor.value},${cursor.slug})`
        : sql``;
      const q = (query.q ?? '').replace(/[\\%_]/g, '\\$&');
      if (
        query.branch &&
        !(await this.branchRows(trx, company)).some((row) => row.code === query.branch)
      )
        throw AppError.validation('branch', 'INVALID_FILTER', 'Published branch required');
      const rows =
        await sql<ProductRow>`SELECT p.id,p.public_slug,COALESCE(p.public_name,p.name) name,p.public_description,p.seo_title,p.seo_description,p.public_sort_order,
        c.code category_code,c.name category_name,b.code brand_code,b.name brand_name,trim(a.sha256) image_sha256 FROM products p
        JOIN categories c ON c.company_id=p.company_id AND c.id=p.category_id
        LEFT JOIN brands b ON b.company_id=p.company_id AND b.id=p.brand_id AND b.active AND b.deleted_at IS NULL
        ${photoJoin}
        WHERE p.company_id=${company} AND ${eligible}
          ${q ? sql`AND (COALESCE(p.public_name,p.name) ILIKE ${'%' + q + '%'} OR b.name ILIKE ${'%' + q + '%'})` : sql``}
          ${query.category ? sql`AND c.code=${query.category}` : sql``}
          ${query.brand ? sql`AND b.code=${query.brand}` : sql``} ${anchor}
        ORDER BY ${field} ${descending ? sql`DESC` : sql`ASC`},p.public_slug COLLATE "C" ${descending ? sql`DESC` : sql`ASC`} LIMIT ${query.page_size + 1}`.execute(
          trx,
        );
      const data = await Promise.all(
        rows.rows
          .slice(0, query.page_size)
          .map((row) => this.product(trx, company, host, settings, row)),
      );
      const last = rows.rows[query.page_size - 1];
      const payload =
        last && rows.rows.length > query.page_size
          ? Buffer.from(
              JSON.stringify({
                value: query.sort === 'public_sort_order' ? last.public_sort_order : last.name,
                slug: last.public_slug,
                filter_hash: this.filterHash(company, query),
              }),
            ).toString('base64url')
          : null;
      return {
        data,
        page_size: query.page_size,
        next_cursor: payload ? payload + '.' + this.sign(payload) : null,
      };
    });
  }

  async detail(request: FastifyRequest, slug: string) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 220)
      throw new AppError(404, 'NOT_FOUND', 'Product not found');
    return this.read(request, async (trx, company, host, settings) => {
      const rows =
        await sql<ProductRow>`SELECT p.id,p.public_slug,COALESCE(p.public_name,p.name) name,p.public_description,p.seo_title,p.seo_description,p.public_sort_order,
        c.code category_code,c.name category_name,b.code brand_code,b.name brand_name,trim(a.sha256) image_sha256 FROM products p
        JOIN categories c ON c.company_id=p.company_id AND c.id=p.category_id
        LEFT JOIN brands b ON b.company_id=p.company_id AND b.id=p.brand_id AND b.active AND b.deleted_at IS NULL
        ${photoJoin}
        WHERE p.company_id=${company} AND p.public_slug=${slug} AND ${eligible}`.execute(trx);
      if (!rows.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Product not found');
      return this.product(trx, company, host, settings, rows.rows[0]);
    });
  }

  /**
   * IMG-01: the photo of a published product, by slug, on its public host only. Unpublished,
   * missing or tampered photos are a plain 404 (never enumerating).
   */
  async image(
    request: FastifyRequest,
    slug: string,
  ): Promise<{ bytes: Buffer; mime: ProductImageMime; sha256: string }> {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 220)
      throw new AppError(404, 'NOT_FOUND', 'Product photo not found');
    return this.read(request, async (trx, company) => {
      const row = (
        await sql<{
          content: Buffer;
          mime_type: ProductImageMime;
          sha256: string;
        }>`SELECT k.content,
            a.mime_type,trim(a.sha256) sha256 FROM products p
          JOIN categories c ON c.company_id=p.company_id AND c.id=p.category_id
          JOIN attachments a ON a.company_id=p.company_id AND a.id=p.image_attachment_id
            AND a.classification='PRODUCT_IMAGE' AND a.deleted_at IS NULL
          JOIN attachment_contents k ON k.company_id=a.company_id AND k.attachment_id=a.id
          WHERE p.company_id=${company} AND p.public_slug=${slug} AND ${eligible}`.execute(trx)
      ).rows[0];
      if (!row) throw new AppError(404, 'NOT_FOUND', 'Product photo not found');
      const bytes = Buffer.from(row.content);
      if (
        createHash('sha256').update(bytes).digest('hex') !== row.sha256 ||
        sniffProductImage(bytes) !== row.mime_type
      )
        throw new AppError(404, 'NOT_FOUND', 'Product photo not found');
      return { bytes, mime: row.mime_type, sha256: row.sha256 };
    });
  }

  async product(
    trx: Transaction,
    company: string,
    host: string,
    settings: Record<string, ObjectValue>,
    row: ProductRow,
  ) {
    const variants = await sql<{
      label: string;
      unit: string;
    }>`SELECT s.sku label,u.name unit FROM product_skus s JOIN units u ON u.company_id=s.company_id AND u.id=s.base_unit_id
      WHERE s.company_id=${company} AND s.product_id=${row.id} AND s.active AND s.deleted_at IS NULL AND s.sales_enabled AND s.public_enabled AND u.active AND u.deleted_at IS NULL ORDER BY s.sku`.execute(
      trx,
    );
    // SHOW_PRICE and exact availability require approved public policy integration in the next slice.
    const mode =
      settings['public_site.price_policy']?.mode === 'HIDDEN' ? 'HIDDEN' : 'CONTACT_FOR_PRICE';
    const url = `https://${host}/produk/${row.public_slug}`,
      contact = settings['public_site.contact'] ?? {};
    return {
      slug: row.public_slug,
      name: row.name,
      description: row.public_description,
      category: { code: row.category_code, name: row.category_name },
      brand: row.brand_code ? { code: row.brand_code, name: row.brand_name } : null,
      // Versioned by the photo digest so a new photo is fetched at once; null = logo placeholder.
      image_url: row.image_sha256
        ? `https://${host}/produk/${row.public_slug}/foto?v=${row.image_sha256.slice(0, 16)}`
        : null,
      variants: variants.rows,
      price: { mode },
      availability: 'CONTACT_STORE',
      branches: (await this.branchRows(trx, company)).map((branch) => ({
        code: branch.code,
        name: branch.name,
      })),
      canonical_url: url,
      seo: { title: row.seo_title, description: row.seo_description },
      inquiry_url: inquiryUrl(
        contact.whatsapp,
        `Halo ${text(settings['public_site.profile']?.name, 160)}, saya ingin menanyakan ${row.name} dari ${url}.`,
      ),
    };
  }
}
