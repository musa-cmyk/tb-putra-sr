import { z } from 'zod';
import { hoursSchema, safePublicText, whatsappDestination } from './public-policy.js';

const text = (maximum: number) =>
  z
    .string()
    .trim()
    .max(maximum)
    .refine((value) => safePublicText(value, maximum) !== null);
const optionalText = (maximum: number) => text(maximum).nullable().default(null);
const siteText = (maximum: number) =>
  text(maximum).refine((value) => !/<\/?[A-Za-z][^>]*>/u.test(value), 'Gunakan teks tanpa markup');
const optionalSiteText = (maximum: number) => siteText(maximum).nullable().default(null);
const attachment = z.string().uuid().nullable().default(null);
const destination = z
  .string()
  .transform((value, context) => {
    const result = whatsappDestination(value);
    if (!result) context.addIssue({ code: 'custom', message: 'Nomor WhatsApp tidak sah' });
    return result ?? z.NEVER;
  })
  .nullable()
  .default(null);
const uuid = z.string().uuid();
export const productPublication = z
  .object({
    public_slug: z
      .string()
      .min(1)
      .max(220)
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    public_name: optionalText(200),
    public_description: optionalText(10000),
    seo_title: optionalText(160),
    seo_description: optionalText(320),
    public_sort_order: z.number().int().min(-2147483648).max(2147483647).default(0),
  })
  .strict();
/** PUB-EASY-01: list and bulk command of the product catalog page. */
export const publicationList = z
  .object({
    q: z.string().trim().max(100).optional(),
    after: z.string().min(1).max(100).optional(),
    page_size: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
export type PublicationList = z.infer<typeof publicationList>;
export const publicationBulk = z
  .object({
    action: z.enum(['PUBLISH', 'UNPUBLISH']),
    /** Left out: the next 25 products the action can still change. */
    product_ids: z.array(z.string().uuid()).min(1).max(25).optional(),
  })
  .strict();
export type PublicationBulk = z.infer<typeof publicationBulk>;
export const sitePublication = z
  .object({
    profile: z
      .object({
        name: siteText(160).min(1),
        tagline: optionalSiteText(200),
        about: optionalSiteText(4000),
        logo_attachment_id: attachment,
        seo_title: optionalSiteText(160),
        seo_description: optionalSiteText(320),
      })
      .strict(),
    hero: z
      .object({
        title: optionalSiteText(160),
        body: optionalSiteText(500),
        image_attachment_id: attachment,
        cta_label: optionalSiteText(80),
        cta_target: z.enum(['/produk', '/kontak', '/lokasi']).default('/produk'),
      })
      .strict(),
    contact: z
      .object({
        phone: optionalText(32),
        email: z.email().nullable().default(null),
        whatsapp: destination,
      })
      .strict(),
    price_policy: z
      .object({
        mode: z.enum(['SHOW_PRICE', 'CONTACT_FOR_PRICE', 'HIDDEN']).default('CONTACT_FOR_PRICE'),
        price_list_id: uuid.nullable().default(null),
        branch_ids: z.array(uuid).max(100).default([]),
      })
      .strict()
      .refine(
        (value) =>
          value.mode !== 'SHOW_PRICE' || Boolean(value.price_list_id && value.branch_ids.length),
      ),
    availability_policy: z
      .object({ mode: z.literal('CONTACT_STORE') })
      .strict()
      .default({ mode: 'CONTACT_STORE' }),
    featured_policy: z
      .object({ mode: z.literal('MANUAL'), product_ids: z.array(uuid).max(100) })
      .strict()
      .default({ mode: 'MANUAL', product_ids: [] }),
    promotion: z.null().default(null),
    analytics: z
      .object({ enabled: z.literal(false) })
      .strict()
      .default({ enabled: false }),
  })
  .strict();
const siteRevision = z.number().int().min(0).max(2147483647);
export const siteCommandMetadata = z
  .object({
    expected_version: siteRevision.optional(),
    expected_setting_versions: z
      .object({
        'public_site.publication': siteRevision,
        'public_site.profile': siteRevision,
        'public_site.hero': siteRevision,
        'public_site.contact': siteRevision,
        'public_site.price_policy': siteRevision,
        'public_site.availability_policy': siteRevision,
        'public_site.featured_policy': siteRevision,
        'public_site.promotion': siteRevision,
        'public_site.analytics': siteRevision,
      })
      .strict(),
  })
  .strict();
export const sitePublishCommand = sitePublication.extend(siteCommandMetadata.shape);
export const siteApprovalRequest = z.discriminatedUnion('action', [
  siteCommandMetadata.extend({
    action: z.literal('PUBLISH'),
    candidate: sitePublication,
    supersedes_approval_request_id: uuid.optional(),
  }),
  siteCommandMetadata.extend({
    action: z.literal('UNPUBLISH'),
    supersedes_approval_request_id: uuid.optional(),
  }),
]);
// Only supported map pages are allowed; no generic redirect URLs or arbitrary domains.
export const publicMapUrl = z
  .string()
  .url()
  .max(2000)
  .refine((value) => safePublicText(value, 2000) !== null && value === value.trim())
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      ((url.hostname === 'www.google.com' && /^\/maps(?:\/|$)/.test(url.pathname)) ||
        (url.hostname === 'maps.app.goo.gl' && /^\/[A-Za-z0-9]+$/.test(url.pathname)) ||
        (url.hostname === 'www.openstreetmap.org' && url.pathname === '/'))
    );
  })
  .nullable()
  .default(null);
/** Address parts the branch page can edit; they live in the branch's canonical address_json. */
export const branchAddress = z
  .object({
    line1: text(240).min(1),
    village: optionalText(120),
    district: optionalText(120),
    city: optionalText(120),
    province: optionalText(120),
    postal_code: optionalText(16),
  })
  .strict();
export const branchPublication = z
  .object({
    /** Left out: the stored address stays as it is. */
    address: branchAddress.optional(),
    public_whatsapp: destination,
    public_map_url: publicMapUrl,
    business_hours_json: hoursSchema.nullable().default(null),
  })
  .strict();
export const publicationVersion = z
  .object({ expected_version: z.number().int().positive().optional() })
  .strict();
export type ProductPublication = z.infer<typeof productPublication>;
export type SitePublication = z.infer<typeof sitePublication>;
export type BranchPublication = z.infer<typeof branchPublication>;
