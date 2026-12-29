import { readFile } from 'node:fs/promises';
import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

interface Schema {
  additionalProperties?: boolean;
  properties: Record<string, Schema>;
}
interface CatalogDocument {
  paths: Record<string, { get: { security: unknown[]; operationId: string } }>;
  components: { schemas: { Product: Schema; Site: Schema } };
}

describe('PUB-API-001..006 + IMG-01: kontrak katalog baca', () => {
  it('Ketujuh endpoint anonim hanya GET dengan identitas stabil dan respons tertutup', async () => {
    const document = YAML.parse(
      await readFile(new URL('../openapi/v1/public-catalog.yaml', import.meta.url), 'utf8'),
    ) as CatalogDocument;
    // IMG-01 (Owner 2026-11-26) adds the public product photo (PUB-API-003-IMG).
    expect(Object.keys(document.paths)).toHaveLength(7);
    const ids = [];
    for (const path of Object.values(document.paths)) {
      expect(Object.keys(path)).toEqual(['get']);
      expect(path.get.security).toEqual([]);
      ids.push(path.get.operationId);
    }
    expect(ids.sort()).toEqual([
      'PUB-API-001',
      'PUB-API-002',
      'PUB-API-003',
      'PUB-API-003-IMG',
      'PUB-API-004',
      'PUB-API-005',
      'PUB-API-006',
    ]);
    const product = document.components.schemas.Product;
    expect(product.additionalProperties).toBe(false);
    for (const field of [
      'minimum_price',
      'purchase_cost',
      'margin',
      'stock',
      'reserved_quantity',
      'company_id',
      'supplier',
      'customer_id',
      'id',
    ])
      expect(product.properties[field]).toBeUndefined();
    expect(product.properties.price.additionalProperties).toBe(false);
    expect(product.properties.price.properties.amount).toBeUndefined();
    const siteSeo = document.components.schemas.Site.properties.seo;
    expect(siteSeo.additionalProperties).toBe(false);
    expect(Object.keys(siteSeo.properties).sort()).toEqual(['description', 'title']);
    const publication = YAML.parse(
      await readFile(new URL('../openapi/v1/publication-site.yaml', import.meta.url), 'utf8'),
    ) as {
      components: {
        schemas: { SitePublicationPreview: { properties: { seo: { $ref: string } } } };
      };
    };
    expect(publication.components.schemas.SitePublicationPreview.properties.seo.$ref).toBe(
      './public-catalog.yaml#/components/schemas/Site/properties/seo',
    );
  });
  it('Root OpenAPI menghubungkan seluruh endpoint publik ke delta yang terdokumentasi', async () => {
    const root = YAML.parse(
      await readFile(new URL('../openapi/v1/openapi.yaml', import.meta.url), 'utf8'),
    ) as { paths: Record<string, { $ref: string }> };
    const paths = [
      'site',
      'brands',
      'products',
      'products/{slug}',
      'products/{slug}/image',
      'categories',
      'branches',
    ].map((name) => '/api/v1/public/' + name);
    for (const path of paths)
      expect(root.paths[path].$ref).toContain('./public-catalog.yaml#/paths/');
  });
});
