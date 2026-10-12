import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { PublicCatalogService } from './public-catalog.service.js';
import { sitePublication } from './publication.schemas.js';
import { projectPublicSite, type PublicSettings } from './site-projection.js';

type Trx = Transaction<DatabaseSchema>;
const allowed = {
  publication: ['enabled', 'published_at'],
  profile: ['name', 'tagline', 'about', 'logo_attachment_id', 'seo_title', 'seo_description'],
  hero: ['title', 'body', 'image_attachment_id', 'cta_label', 'cta_target'],
  contact: ['phone', 'email', 'whatsapp'],
  price_policy: ['mode', 'price_list_id', 'branch_ids'],
  availability_policy: ['mode'],
  featured_policy: ['mode', 'product_ids'],
  promotion: [],
  analytics: ['enabled'],
} as const;
const keys = Object.keys(allowed).map((key) => `public_site.${key}`);
interface Setting {
  id: string;
  setting_key: string;
  value_json: unknown;
  version_no: number;
  effective_from: Date;
  effective_to: Date | null;
  locked: boolean;
}
export interface SiteHostView {
  hostname: string;
  is_primary: boolean;
  verification_status: string;
  active: boolean;
}
@Injectable()
export class SitePublicationService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(PublicCatalogService) readonly catalog: PublicCatalogService,
  ) {}
  private async authorize(trx: Trx, actor: ActorContext, permission: string) {
    if (!(await this.access.hasCompanyScope(actor, trx)))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Company scope is required');
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Permission is required');
  }
  private async hosts(trx: Trx, company: string) {
    return (
      await sql<SiteHostView>`SELECT hostname,is_primary,verification_status,active FROM company_hostnames
        WHERE company_id=${company} AND site_type='PUBLIC' ORDER BY hostname`.execute(trx)
    ).rows;
  }
  async read(actor: ActorContext) {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await sql`SET TRANSACTION READ ONLY`.execute(trx);
        await this.authorize(trx, actor, 'public.site.read');
        const rows = (
          await sql<Setting>`SELECT id,setting_key,value_json,version_no,effective_from,effective_to,locked
          FROM company_settings WHERE company_id=${actor.companyId} AND active AND deleted_at IS NULL
          AND setting_key IN (${sql.join(keys.map((key) => sql`${key}`))})
          AND effective_from<=now() AND (effective_to IS NULL OR effective_to>now())
          ORDER BY setting_key`.execute(trx)
        ).rows;
        if (new Set(rows.map((row) => row.setting_key)).size !== rows.length)
          throw new AppError(409, 'STATE_CONFLICT', 'Konfigurasi situs efektif bertumpang tindih');
        const settings = rows.map((row) => {
          const key = row.setting_key.slice('public_site.'.length) as keyof typeof allowed;
          const value =
            row.value_json && typeof row.value_json === 'object' && !Array.isArray(row.value_json)
              ? (row.value_json as Record<string, unknown>)
              : {};
          const picked = Object.fromEntries(
            allowed[key]
              .filter((field) => Object.hasOwn(value, field))
              .map((field) => [field, value[field]]),
          );
          const schema =
            key === 'publication'
              ? z
                  .object({
                    enabled: z.boolean(),
                    published_at: z.string().datetime({ offset: true }).nullable().default(null),
                  })
                  .strict()
              : key === 'promotion'
                ? z.null()
                : sitePublication.shape[key];
          const parsed = schema.safeParse(key === 'promotion' ? row.value_json : picked);
          const publicValue: Record<string, unknown> | null =
            parsed.success && parsed.data && typeof parsed.data === 'object' ? parsed.data : null;
          return {
            key: row.setting_key,
            value: publicValue,
            valid: parsed.success,
            version_no: row.version_no,
            effective_from: row.effective_from,
            effective_to: row.effective_to,
            locked: row.locked,
          };
        });
        const publication = settings.find((row) => row.key === 'public_site.publication');
        return {
          settings,
          hostname_summary: await this.hosts(trx, actor.companyId),
          publication: {
            configured: Boolean(publication),
            enabled: publication?.value?.enabled === true,
            published_at: publication?.value?.published_at ?? null,
            version_no: publication?.version_no ?? 0,
          },
        };
      });
  }
  async preview(actor: ActorContext, input: unknown) {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await sql`SET TRANSACTION READ ONLY`.execute(trx);
        await this.authorize(trx, actor, 'public.site.preview');
        const candidate = sitePublication.parse(input);
        if (candidate.profile.logo_attachment_id || candidate.hero.image_attachment_id)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Gambar perlu melalui pengelolaan aset yang disetujui',
          );
        if (candidate.price_policy.mode === 'SHOW_PRICE')
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Harga publik belum memiliki konfigurasi yang dapat dipakai',
          );
        const primary = (await this.hosts(trx, actor.companyId)).filter(
          (host) => host.active && host.is_primary && host.verification_status === 'VERIFIED',
        );
        if (primary.length !== 1)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Hostname publik tepercaya belum dikonfigurasi',
          );
        const scopes = await this.access.scopes(actor, trx);
        for (const id of new Set(candidate.price_policy.branch_ids)) {
          if (!this.access.isContextAllowed(scopes, actor.companyId, id))
            throw new AppError(403, 'SCOPE_FORBIDDEN', 'Branch scope is required');
          const row =
            await sql`SELECT 1 FROM branches WHERE company_id=${actor.companyId} AND id=${id}
          AND active AND deleted_at IS NULL AND public_enabled`.execute(trx);
          if (!row.rows.length)
            throw AppError.validation(
              'price_policy.branch_ids',
              'INVALID_REFERENCE',
              'Cabang publik tidak tersedia',
            );
        }
        for (const id of new Set(candidate.featured_policy.product_ids)) {
          const row =
            await sql`SELECT 1 FROM products p JOIN categories c ON c.company_id=p.company_id AND c.id=p.category_id
          WHERE p.company_id=${actor.companyId} AND p.id=${id} AND p.active AND p.public_enabled AND p.deleted_at IS NULL
          AND c.active AND c.deleted_at IS NULL AND EXISTS(SELECT 1 FROM product_skus s JOIN units u
          ON u.company_id=s.company_id AND u.id=s.base_unit_id WHERE s.company_id=p.company_id AND s.product_id=p.id
          AND s.active AND s.sales_enabled AND s.public_enabled AND s.deleted_at IS NULL AND u.active AND u.deleted_at IS NULL)`.execute(
              trx,
            );
          if (!row.rows.length)
            throw AppError.validation(
              'featured_policy.product_ids',
              'INVALID_REFERENCE',
              'Produk publik tidak tersedia',
            );
        }
        const settings: PublicSettings = Object.fromEntries(
          Object.entries(candidate).map(([key, value]) => [
            `public_site.${key}`,
            value && typeof value === 'object' ? value : {},
          ]),
        );
        return {
          ...projectPublicSite(
            primary[0]!.hostname,
            settings,
            await this.catalog.branchRows(trx, actor.companyId),
          ),
          preview: true,
        };
      });
  }
}
