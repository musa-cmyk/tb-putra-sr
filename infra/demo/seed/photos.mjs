// DEMO-PHOTO-1 (Owner decision 2026-11-19, 00-governance/DEMO_PRODUCT_PHOTOS_OWNER_DECISION_2026-11-19.md):
// sample product photos for the online demo.
// The pictures in ./photos are AI-generated sample images (Canva), one per demo product, named
// after the product code and already shrunk to 640x640 JPEG without metadata. They are demo data
// only: production never runs this seed. Each photo goes through the normal IMG-01 API
// (PUT /master/products/{id}/image, raw bytes, OCC + idempotency), so the server checks size and
// type exactly as for a photo uploaded by Admin/Gudang. A photo that is already set (same
// SHA-256) is skipped, so re-running the seed changes nothing.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { stepKey } from './http.mjs';

export const PHOTO_DIR = new URL('./photos/', import.meta.url);
export const PHOTO_MAX_BYTES = 524_288;

/** Photo files shipped with the seed, as [productCode, fileName]. */
export function photoFiles(dir = PHOTO_DIR) {
  return readdirSync(dir)
    .filter((name) => /^[A-Z0-9-]+\.jpg$/.test(name))
    .sort()
    .map((name) => [name.slice(0, -4), name]);
}

export async function seedProductPhotos({ api, maker, products, log }, dir = PHOTO_DIR) {
  let set = 0;
  let same = 0;
  const missing = [];
  for (const [code, name] of photoFiles(dir)) {
    const listed = products.get(code);
    if (!listed) {
      missing.push(code);
      continue;
    }
    const bytes = readFileSync(new URL(name, dir));
    if (bytes.length > PHOTO_MAX_BYTES) throw new Error(`foto ${name} lebih dari 512 KB`);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const product = await api.get(maker(), `/api/v1/master/products/${listed.id}`);
    if (product.image_sha256 === sha256) {
      same += 1;
      continue;
    }
    await api.putBytes(maker(), `/api/v1/master/products/${product.id}/image`, bytes, {
      key: stepKey('product-photo', code, sha256),
      version: product.version_no,
    });
    set += 1;
  }
  log(
    `foto produk: ${set} dipasang, ${same} sudah sama` +
      (missing.length ? `, produk tidak ada: ${missing.join(', ')}` : ''),
  );
  return { set, same, missing };
}
