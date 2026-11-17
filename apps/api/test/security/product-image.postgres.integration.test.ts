import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { ProductImageService } from '../../src/modules/reference-master/product-image.service.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { ReferenceMasterService } from '../../src/modules/reference-master/reference-master.service.js';
import { customerFixture } from '../helpers/customer.fixture.js';
import { pricingPostgres } from '../helpers/pricing.fixture.js';

// IMG-01 (Owner decision 2026-11-17): one product photo stored in PostgreSQL, replaced or removed
// with OCC + idempotency, audit/outbox, immutable bytes and a database guard on the reference.
const png = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
    '1f15c4890000000d49444154789c6360f8cfc0f01f0005000201e2b0b3b80000000049454e44ae426082',
  'hex',
);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

describe.skipIf(process.env.RUN_POSTGRES_INTEGRATION !== 'true')('IMG-01 product photos', () => {
  let pg: Awaited<ReturnType<typeof pricingPostgres>>;
  let f: Awaited<ReturnType<typeof customerFixture>>;
  let images: ProductImageService;
  let products: ProductSkuService;
  let owner: ActorContext;
  let productId: string;
  let version = 1;

  beforeAll(async () => {
    pg = await pricingPostgres();
    f = await customerFixture(pg.database);
    owner = f.actor;
    const idempotency = new IdempotencyService();
    images = new ProductImageService(pg.database, f.audit, idempotency, f.outbox);
    products = new ProductSkuService(pg.database, f.audit, idempotency, f.outbox);
    const reference = new ReferenceMasterService(pg.database, f.audit, idempotency, f.outbox);
    const category = await reference.create('category', owner, randomUUID(), {
      code: 'IMG',
      name: 'Image test',
    });
    const product = await products.createProduct(owner, randomUUID(), {
      code: 'IMG',
      name: 'Image test product',
      category_id: category.id,
    });
    productId = product.id;
    version = product.version_no;
  }, 240_000);
  afterAll(async () => {
    await pg?.close();
  });

  it('stores a photo once per key, bumps the version and exposes its digest', async () => {
    const key = randomUUID();
    const first = await images.set(owner, key, productId, version, png);
    const replay = await images.set(owner, key, productId, version, png);
    expect(replay).toEqual(first);
    expect(first).toMatchObject({ product_id: productId, version_no: version + 1 });
    expect(first.image_sha256).toBe(digest(png));
    version = first.version_no;
    const served = await images.read(f.company, productId);
    expect(served.mime).toBe('image/png');
    expect(Buffer.compare(served.bytes, png)).toBe(0);
    const detail = await products.product(f.company, productId);
    expect(detail).toMatchObject({
      image_attachment_id: first.image_attachment_id,
      image_sha256: digest(png),
      version_no: version,
    });
    const evidence = await sql<{ audits: number; events: number; rows: number }>`SELECT
        (SELECT count(*)::int FROM audit_logs WHERE company_id=${f.company} AND entity_id=${productId}::uuid
          AND action='master.product.image_set') AS audits,
        (SELECT count(*)::int FROM outbox_events WHERE company_id=${f.company} AND aggregate_id=${productId}::uuid
          AND payload_json->>'change_kind'='IMAGE_SET') AS events,
        (SELECT count(*)::int FROM attachment_contents WHERE company_id=${f.company}) AS rows`.execute(
      pg.database,
    );
    expect(evidence.rows[0]).toEqual({ audits: 1, events: 1, rows: 1 });
  });

  it('rejects stale versions, unknown types and oversized files', async () => {
    await expect(
      images.set(owner, randomUUID(), productId, version - 1, jpeg),
    ).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    await expect(images.set(owner, randomUUID(), productId, version, svg)).rejects.toMatchObject({
      status: 422,
    });
    const huge = Buffer.concat([jpeg, Buffer.alloc(524_288)]);
    await expect(images.set(owner, randomUUID(), productId, version, huge)).rejects.toMatchObject({
      status: 422,
    });
    await expect(images.set(owner, '', productId, version, jpeg)).rejects.toMatchObject({
      status: 422,
    });
    await expect(images.set(owner, randomUUID(), randomUUID(), 1, jpeg)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('replaces the photo and keeps the old bytes as history', async () => {
    const replaced = await images.set(owner, randomUUID(), productId, version, jpeg);
    version = replaced.version_no;
    expect((await images.read(f.company, productId)).mime).toBe('image/jpeg');
    const count = await sql<{ n: number }>`SELECT count(*)::int n FROM attachment_contents
        WHERE company_id=${f.company}`.execute(pg.database);
    expect(count.rows[0]!.n).toBe(2);
  });

  it('removes the photo, then refuses to remove it twice', async () => {
    const removed = await images.remove(owner, randomUUID(), productId, version);
    version = removed.version_no;
    expect(removed).toMatchObject({ image_attachment_id: null, image_sha256: null });
    await expect(images.read(f.company, productId)).rejects.toMatchObject({ status: 404 });
    await expect(images.remove(owner, randomUUID(), productId, version)).rejects.toMatchObject({
      status: 409,
      code: 'STATE_CONFLICT',
    });
  });

  it('database refuses edits to stored bytes and links to non-photo attachments', async () => {
    await expect(
      sql`UPDATE attachment_contents SET content='\\x00'::bytea WHERE company_id=${f.company}`.execute(
        pg.database,
      ),
    ).rejects.toThrow(/immutable/);
    await expect(
      sql`DELETE FROM attachment_contents WHERE company_id=${f.company}`.execute(pg.database),
    ).rejects.toThrow(/immutable/);
    const other = randomUUID();
    await sql`INSERT INTO attachments(id,company_id,storage_key,file_name,mime_type,byte_size,sha256,
        classification,uploaded_by,uploaded_at)
      VALUES(${other},${f.company},${`test/${other}`},'x.html','text/html',4,${digest(Buffer.from('abcd'))},
        'INTERNAL',${owner.userId},now())`.execute(pg.database);
    await expect(
      sql`UPDATE products SET image_attachment_id=${other}::uuid WHERE company_id=${f.company}
        AND id=${productId}::uuid`.execute(pg.database),
    ).rejects.toThrow(/PRODUCT_IMAGE/);
  });
});
