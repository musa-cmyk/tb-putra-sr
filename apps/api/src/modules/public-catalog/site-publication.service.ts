import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { PublicCatalogService } from './public-catalog.service.js';
import { sitePublication, type SitePublication } from './publication.schemas.js';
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
interface CommandSetting extends Setting {
  future: boolean;
}
export interface SiteApprovalState {
  version: number;
  versions: Record<string, number>;
  baseline_sha256: string;
  enabled: boolean;
  candidate: SitePublication;
}
export interface SiteCommandResult {
  version_no: number;
  enabled: boolean;
  published_at: string | null;
  setting_versions: Record<string, number>;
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
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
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
        WHERE company_id=${company} AND site_type='PUBLIC' AND deleted_at IS NULL ORDER BY hostname`.execute(
        trx,
      )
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
  private async validateCandidate(trx: Trx, actor: ActorContext, input: unknown) {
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
      throw new AppError(409, 'STATE_CONFLICT', 'Hostname publik tepercaya belum dikonfigurasi');
    const scopes = await this.access.scopes(actor, trx);
    for (const id of new Set(candidate.price_policy.branch_ids)) {
      if (!this.access.isContextAllowed(scopes, actor.companyId, id))
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Branch scope is required');
      const row = await sql`SELECT 1 FROM branches WHERE company_id=${actor.companyId} AND id=${id}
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
    return { candidate, hostname: primary[0]!.hostname };
  }
  async lockApproval(trx: Trx, company: string) {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`public.site:${company}`},0))`.execute(
      trx,
    );
  }
  async authorizePublisher(trx: Trx, actor: ActorContext) {
    await this.authorize(trx, actor, 'public.site.publish');
  }
  async approvalState(trx: Trx, actor: ActorContext): Promise<SiteApprovalState> {
    const rows = (
      await sql<CommandSetting>`SELECT id,setting_key,value_json,version_no,effective_from,effective_to,locked,
      effective_from>clock_timestamp() future FROM company_settings WHERE company_id=${actor.companyId}
      AND active AND deleted_at IS NULL AND setting_key IN (${sql.join(keys.map((key) => sql`${key}`))})
      AND (effective_to IS NULL OR effective_to>clock_timestamp()) ORDER BY setting_key,id`.execute(
        trx,
      )
    ).rows;
    if (
      rows.some((row) => row.future) ||
      new Set(rows.map((row) => row.setting_key)).size !== rows.length
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Konfigurasi terjadwal/bertumpang tindih perlu ditinjau',
      );
    const root = rows.find((row) => row.setting_key === 'public_site.publication');
    const versions = Object.fromEntries(
      keys.map((key) => [key, rows.find((row) => row.setting_key === key)?.version_no ?? 0]),
    );
    const hosts = (
      await sql`SELECT id,hostname,is_primary,verification_status,active,version_no,deleted_at FROM company_hostnames
      WHERE company_id=${actor.companyId} AND site_type='PUBLIC' ORDER BY id`.execute(trx)
    ).rows;
    const values = Object.fromEntries(
      rows
        .filter((row) => row.setting_key !== 'public_site.publication')
        .map((row) => {
          const name = row.setting_key.slice('public_site.'.length) as keyof typeof allowed;
          const value =
            row.value_json && typeof row.value_json === 'object' && !Array.isArray(row.value_json)
              ? (row.value_json as Record<string, unknown>)
              : {};
          return [
            name,
            name === 'promotion'
              ? row.value_json
              : Object.fromEntries(
                  allowed[name]
                    .filter((key) => Object.hasOwn(value, key))
                    .map((key) => [key, value[key]]),
                ),
          ];
        }),
    );
    const candidate = sitePublication.safeParse(values);
    const publication = z
      .object({
        enabled: z.boolean(),
        published_at: z.string().datetime({ offset: true }).nullable().default(null),
      })
      .safeParse(root?.value_json);
    if (!candidate.success || !publication.success || !root || root.version_no < 1)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Persetujuan memerlukan konfigurasi publikasi sah dengan versi positif',
      );
    return {
      version: root.version_no,
      versions,
      candidate: candidate.data,
      enabled: publication.data.enabled,
      baseline_sha256: this.idempotency.requestHash({
        settings: rows.map((row) => ({
          id: row.id,
          key: row.setting_key,
          version: row.version_no,
          hash: this.idempotency.requestHash(row.value_json),
          from: row.effective_from.toISOString(),
          to: row.effective_to?.toISOString() ?? null,
          locked: row.locked,
        })),
        hosts,
      }),
    };
  }
  async approvalCandidate(trx: Trx, actor: ActorContext, input: unknown) {
    return (await this.validateCandidate(trx, actor, input)).candidate;
  }
  assertApprovalPriceUnchanged(state: SiteApprovalState, candidate: SitePublication) {
    const canonical = (policy: SitePublication['price_policy']) => ({
      ...policy,
      price_list_id: policy.price_list_id?.toLowerCase() ?? null,
      branch_ids: [...new Set(policy.branch_ids.map((id) => id.toLowerCase()))].sort(),
    });
    if (
      this.idempotency.requestHash(canonical(state.candidate.price_policy)) !==
      this.idempotency.requestHash(canonical(candidate.price_policy))
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Jalur persetujuan ini belum mendukung perubahan kebijakan harga',
      );
  }
  async approvalDependencies(trx: Trx, actor: ActorContext, input: unknown) {
    const candidate = await this.approvalCandidate(trx, actor, input);
    const branches = (
      await sql`SELECT to_jsonb(b) value FROM branches b WHERE company_id=${actor.companyId}
      AND active AND public_enabled AND deleted_at IS NULL ORDER BY id FOR SHARE`.execute(trx)
    ).rows;
    const products = [];
    for (const id of new Set(candidate.featured_policy.product_ids)) {
      const rows = (
        await sql`SELECT to_jsonb(p) product,to_jsonb(c) category FROM products p JOIN categories c
        ON c.company_id=p.company_id AND c.id=p.category_id WHERE p.company_id=${actor.companyId} AND p.id=${id}
        ORDER BY p.id FOR SHARE OF p,c`.execute(trx)
      ).rows;
      const skus = (
        await sql`SELECT to_jsonb(s) sku,to_jsonb(u) unit FROM product_skus s JOIN units u
        ON u.company_id=s.company_id AND u.id=s.base_unit_id WHERE s.company_id=${actor.companyId} AND s.product_id=${id}
        ORDER BY s.id FOR SHARE OF s,u`.execute(trx)
      ).rows;
      products.push({ id, rows, skus });
    }
    return this.idempotency.requestHash({ branches, products });
  }
  async preview(actor: ActorContext, input: unknown) {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await sql`SET TRANSACTION READ ONLY`.execute(trx);
        await this.authorize(trx, actor, 'public.site.preview');
        const { candidate, hostname } = await this.validateCandidate(trx, actor, input);
        const settings: PublicSettings = Object.fromEntries(
          Object.entries(candidate).map(([key, value]) => [
            `public_site.${key}`,
            value && typeof value === 'object' ? value : {},
          ]),
        );
        return {
          ...projectPublicSite(
            hostname,
            settings,
            await this.catalog.branchRows(trx, actor.companyId),
          ),
          preview: true,
        };
      });
  }
  async command(
    actor: ActorContext,
    key: string,
    version: number,
    expectedSettings: Record<string, number>,
    publish: boolean,
    input?: unknown,
  ): Promise<SiteCommandResult> {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'public.site.publish');
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`public.site:${actor.companyId}`},0))`.execute(
        trx,
      );
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: publish ? 'public.site.published' : 'public.site.unpublished',
        key,
        requestHash: this.idempotency.requestHash({
          version,
          expectedSettings,
          publish,
          input: input ?? null,
        }),
      });
      if (claim.replay) return claim.responseJson as unknown as SiteCommandResult;
      const effect = await this.applyInTransaction(
        trx,
        actor,
        version,
        expectedSettings,
        publish,
        input,
        false,
      );
      const { result, affected } = effect;
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: publish ? 'public.site.published' : 'public.site.unpublished',
        entityType: 'public_site',
        entityId: actor.companyId,
        requestId: actor.requestId,
        before: effect.before,
        after: effect.after,
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'public_site',
        aggregateId: actor.companyId,
        eventType: publish ? 'public.site.published' : 'public.site.unpublished',
        requestId: actor.requestId,
        payload: { version_no: result.version_no, affected_setting_keys: affected },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: result as unknown as JsonValue,
        resourceType: 'public_site',
        resourceId: actor.companyId,
      });
      return result;
    });
  }
  // Internal transaction port: only the registered F0-B adapter uses approved=true.
  async applyInTransaction(
    trx: Trx,
    actor: ActorContext,
    version: number,
    expectedSettings: Record<string, number>,
    publish: boolean,
    input: unknown,
    approved: boolean,
  ) {
    const rows = (
      await sql<CommandSetting>`SELECT id,setting_key,value_json,version_no,effective_from,effective_to,locked,
        effective_from>clock_timestamp() future FROM company_settings
        WHERE company_id=${actor.companyId} AND active AND deleted_at IS NULL
        AND setting_key IN (${sql.join(keys.map((name) => sql`${name}`))})
        AND (effective_to IS NULL OR effective_to>clock_timestamp()) ORDER BY setting_key FOR UPDATE`.execute(
        trx,
      )
    ).rows;
    if (
      rows.some((row) => row.future) ||
      new Set(rows.map((row) => row.setting_key)).size !== rows.length
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Versi konfigurasi terjadwal atau bertumpang tindih perlu ditinjau',
      );
    const versions = Object.fromEntries(
      keys.map((name) => [name, rows.find((row) => row.setting_key === name)?.version_no ?? 0]),
    );
    const root = rows.find((row) => row.setting_key === 'public_site.publication');
    if (
      version !== (root?.version_no ?? 0) ||
      keys.some((name) => expectedSettings[name] !== versions[name]) ||
      Object.keys(expectedSettings).length !== keys.length
    )
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'Konfigurasi berubah. Muat ulang dan buat pratinjau kembali',
      );
    const affected = publish ? keys : ['public_site.publication'];
    if (
      rows.some(
        (row) => affected.includes(row.setting_key) && (row.locked || row.version_no >= 2147483647),
      )
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Konfigurasi dikunci atau versi tidak dapat dinaikkan',
      );
    const candidate = publish ? (await this.validateCandidate(trx, actor, input)).candidate : null;
    if (candidate) {
      const policyRow = rows.find((row) => row.setting_key === 'public_site.price_policy');
      const raw = policyRow?.value_json;
      const value =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {};
      // PUB-FIRST-01: a store that never published has no stored policy. PUB-CFG-02 says what then
      // applies (ask the store for the price), so the first publication may keep exactly that; without
      // this rule no store could ever publish. An empty object parses to those defaults.
      const prior = sitePublication.shape.price_policy.safeParse(
        Object.fromEntries(
          allowed.price_policy
            .filter((name) => Object.hasOwn(value, name))
            .map((name) => [name, value[name]]),
        ),
      );
      const canonical = (policy: {
        mode: string;
        price_list_id: string | null;
        branch_ids: string[];
      }) => ({
        ...policy,
        price_list_id: policy.price_list_id?.toLowerCase() ?? null,
        branch_ids: [...new Set(policy.branch_ids.map((id) => id.toLowerCase()))].sort(),
      });
      if (
        !prior.success ||
        this.idempotency.requestHash(canonical(prior.data)) !==
          this.idempotency.requestHash(canonical(candidate.price_policy))
      ) {
        await this.authorize(trx, actor, 'public.price_policy.manage');
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Perubahan kebijakan harga memerlukan konfigurasi dan jalur persetujuan yang sah',
        );
      }
    }
    if (!approved) {
      const approval = await sql`SELECT 1 FROM approval_policies WHERE company_id=${actor.companyId}
        AND active AND deleted_at IS NULL AND action_code=${publish ? 'public.site.publish' : 'public.site.unpublish'}
        AND effective_from<=clock_timestamp() AND (effective_to IS NULL OR effective_to>clock_timestamp()) LIMIT 1 FOR SHARE`.execute(
        trx,
      );
      if (approval.rows.length)
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Publikasi memerlukan jalur persetujuan yang belum selesai',
        );
    }
    const history = (
      await sql<{
        setting_key: string;
        version_no: number;
      }>`SELECT setting_key,max(version_no)::integer version_no
        FROM company_settings WHERE company_id=${actor.companyId}
        AND setting_key IN (${sql.join(keys.map((name) => sql`${name}`))}) GROUP BY setting_key`.execute(
        trx,
      )
    ).rows;
    const nextVersions = Object.fromEntries(
      affected.map((name) => [
        name,
        (history.find((row) => row.setting_key === name)?.version_no ?? 0) + 1,
      ]),
    );
    if (affected.some((name) => nextVersions[name]! > 2147483647))
      throw new AppError(409, 'STATE_CONFLICT', 'Nomor versi tidak dapat dipakai ulang');
    const time = (await sql<{ value: string }>`SELECT clock_timestamp()::text value`.execute(trx))
      .rows[0]!.value;
    const publication = {
      enabled: publish,
      published_at: publish ? new Date(time).toISOString() : null,
    };
    const values: Record<string, unknown> = candidate
      ? Object.fromEntries(
          Object.entries(candidate).map(([name, value]) => [`public_site.${name}`, value]),
        )
      : {};
    values['public_site.publication'] = publication;
    const afterSettings: Array<{
      id: string;
      key: string;
      version_no: number;
      value_sha256: string;
    }> = [];
    for (const name of affected) {
      const previous = rows.find((row) => row.setting_key === name);
      if (previous)
        await sql`UPDATE company_settings SET effective_to=${time}::timestamptz,
          version_no=version_no+1,updated_at=clock_timestamp(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${previous.id}`.execute(trx);
      const id = randomUUID();
      await sql`INSERT INTO company_settings(id,company_id,setting_key,value_json,effective_from,version_no,created_by)
          VALUES(${id},${actor.companyId},${name},${JSON.stringify(values[name])}::jsonb,${time}::timestamptz,${nextVersions[name]!},${actor.userId})`.execute(
        trx,
      );
      versions[name] = nextVersions[name]!;
      afterSettings.push({
        id,
        key: name,
        version_no: nextVersions[name]!,
        value_sha256: this.idempotency.requestHash(values[name]),
      });
    }
    const result: SiteCommandResult = {
      version_no: versions['public_site.publication']!,
      ...publication,
      setting_versions: versions,
    };
    return {
      result,
      before: {
        setting_versions: expectedSettings,
        settings: rows
          .filter((row) => affected.includes(row.setting_key))
          .map((row) => ({
            id: row.id,
            key: row.setting_key,
            version_no: row.version_no,
            value_sha256: this.idempotency.requestHash(row.value_json),
          })),
      },
      after: { ...result, settings: afterSettings },
      affected,
    };
  }
}
