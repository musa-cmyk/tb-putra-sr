import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { pricingFixture, pricingPostgres } from './pricing.fixture.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';

export async function publicFixture(options: { host?: string } = {}) {
  const database = await pricingPostgres();
  const f = await pricingFixture(database.database);
  const products = new ProductSkuService(f.db, f.audit, new IdempotencyService(), f.outbox);
  await sql`UPDATE categories SET name='Bahan Bangunan Demo',version_no=version_no+1 WHERE id=${f.product.category_id}`.execute(
    f.db,
  );
  await sql`UPDATE units SET name='Buah',version_no=version_no+1 WHERE id=${f.unit.id}`.execute(
    f.db,
  );
  await sql`UPDATE product_skus SET sku='BATA-DEMO',version_no=version_no+1 WHERE id=${f.sku.id}`.execute(
    f.db,
  );
  const host = options.host ?? 'review-public.localhost',
    hostnameId = randomUUID();
  await sql`INSERT INTO company_hostnames(id,company_id,hostname,site_type,hostname_type,is_primary,verification_status,verification_method,verified_at,created_by)
    VALUES(${hostnameId},${f.company},${host},'PUBLIC','PRIMARY',true,'VERIFIED','STAGING_SYSTEM',now(),${f.actor.userId})`.execute(
    f.db,
  );
  const publicationId = randomUUID();
  const setting = async (key: string, value: unknown, id = randomUUID()) => {
    await sql`INSERT INTO company_settings(id,company_id,setting_key,value_json,effective_from,created_by)
      VALUES(${id},${f.company},${key},${JSON.stringify(value)}::jsonb,now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    return id;
  };
  await setting(
    'public_site.publication',
    { enabled: true, published_at: new Date().toISOString() },
    publicationId,
  );
  await setting('public_site.profile', {
    name: 'TB Putra SR - Demo Sintetis (Data contoh)',
    tagline: 'Kebutuhan bangunan untuk rencana Anda',
    seo_title: 'TB Putra SR - Judul demo Data contoh',
    seo_description: 'Informasi demo sintetis untuk meninjau katalog dan tampilan toko.',
    about:
      'Data contoh untuk meninjau tampilan lokal. Produk dan transaksi sintetis; kontak, alamat dan jam buka demo memakai konfigurasi yang disetujui owner. Demo tidak membuat pesanan atau mengirim pesan.',
    private_note: 'PRIVATE_SITE_CANARY',
  });
  await setting('public_site.hero', {
    title: 'Temukan bahan untuk kebutuhan bangunan Anda',
    body: 'Lihat pilihan produk, lalu hubungi toko untuk harga dan ketersediaan.',
  });
  await setting('public_site.contact', {
    whatsapp: '6285642105222',
    email: 'demo@example.test',
    phone: '0856-4210-5222',
    secret: 'PRIVATE_CONTACT_CANARY',
  });
  const pricePolicyId = await setting('public_site.price_policy', {
    mode: 'CONTACT_FOR_PRICE',
    minimum_price: '999999.00',
  });
  const branch = randomUUID();
  const weekly = Object.fromEntries(
    ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'].map((day) => [
      day,
      [{ open: '08:00', close: '16:00' }],
    ]),
  );
  await sql`INSERT INTO branches(id,company_id,code,name,address_json,phone,created_by,public_enabled,public_whatsapp,public_map_url,business_hours_json)
    VALUES(${branch},${f.company},'DEMO','TB Putra SR - Data contoh',${JSON.stringify({ line1: 'Jl. Raya Kalioso, Dusun 1, Glonggong, Kec. Nogosari', city: 'Kabupaten Boyolali', province: 'Jawa Tengah', postal_code: '57378', private_note: 'PRIVATE_ADDRESS_CANARY' })}::jsonb,'0856-4210-5222',${f.actor.userId},true,'6285642105222','https://maps.app.goo.gl/z5AEZZBR24Wjz6nh9?g_st=ac',${JSON.stringify({ timezone: 'Asia/Jakarta', weekly, holiday_overrides: [] })}::jsonb)`.execute(
    f.db,
  );
  await sql`UPDATE products SET public_enabled=true,public_slug='bata-demo',public_name='Bata Demo',public_description='Bata untuk demonstrasi katalog lokal.',description='PRIVATE_PRODUCT_CANARY',version_no=version_no+1 WHERE id=${f.product.id}`.execute(
    f.db,
  );
  await sql`UPDATE product_skus SET public_enabled=true,min_stock_default=98765,version_no=version_no+1 WHERE id=${f.sku.id}`.execute(
    f.db,
  );
  const product = async (
    slug: string,
    name: string,
    flags: { product?: boolean; sku?: boolean; sales?: boolean; active?: boolean } = {},
  ) => {
    const created = await products.createProduct(f.actor, randomUUID(), {
      code: slug.toUpperCase(),
      name,
      category_id: f.product.category_id as string,
    });
    const id = created.id;
    const sku = await products.createSku(f.actor, randomUUID(), id, {
      sku: slug.toUpperCase(),
      base_unit_id: f.unit.id,
    });
    await sql`UPDATE products SET public_enabled=${flags.product ?? true},public_slug=${slug},public_description='Informasi produk sintetis',version_no=version_no+1 WHERE id=${id}`.execute(
      f.db,
    );
    await sql`UPDATE product_skus SET public_enabled=${flags.sku ?? true},sales_enabled=${flags.sales ?? true},version_no=version_no+1 WHERE id=${sku.id}`.execute(
      f.db,
    );
    if (flags.active === false)
      await sql`UPDATE products SET active=false,version_no=version_no+1 WHERE id=${id}`.execute(
        f.db,
      );
    return id;
  };
  await product('semen-demo', 'Semen Demo');
  await product('pasir-demo', 'Pasir Demo');
  await product('belum-publik', 'PRIVATE_UNPUBLISHED_CANARY', { product: false });
  await product('sku-tersembunyi', 'PRIVATE_SKU_CANARY', { sku: false });
  await product('bukan-jual', 'PRIVATE_SALES_DISABLED_CANARY', { sales: false });
  await product('nonaktif', 'PRIVATE_INACTIVE_CANARY', { active: false });
  const other = await pricingFixture(f.db);
  await sql`UPDATE products SET public_enabled=true,public_slug='bata-demo',public_name='PRIVATE_OTHER_TENANT_CANARY',version_no=version_no+1 WHERE id=${other.product.id}`.execute(
    f.db,
  );
  await sql`UPDATE product_skus SET public_enabled=true,version_no=version_no+1 WHERE id=${other.sku.id}`.execute(
    f.db,
  );
  const counts = async () =>
    (
      await sql<{
        table_name: string;
        count: string;
      }>`SELECT 'customers' table_name,count(*)::text count FROM customers UNION ALL SELECT 'stock_reservations',count(*)::text FROM stock_reservations UNION ALL SELECT 'inventory_ledger',count(*)::text FROM inventory_ledger UNION ALL SELECT 'audit_logs',count(*)::text FROM audit_logs UNION ALL SELECT 'outbox_events',count(*)::text FROM outbox_events UNION ALL SELECT 'idempotency_keys',count(*)::text FROM idempotency_keys ORDER BY table_name`.execute(
        f.db,
      )
    ).rows;
  return {
    ...f,
    host,
    hostnameId,
    publicationId,
    pricePolicyId,
    branch,
    setting,
    createPublicProduct: product,
    counts,
    close: database.close,
  };
}
