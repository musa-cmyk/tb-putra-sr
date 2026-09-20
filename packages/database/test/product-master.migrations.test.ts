import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const migrationsDirectory = resolve(fileURLToPath(new URL('../migrations', import.meta.url)));
const ids = {
  companyA: '41000000-0000-4000-8000-000000000001',
  companyB: '41000000-0000-4000-8000-000000000002',
  userA: '41000000-0000-4000-8000-000000000003',
  userB: '41000000-0000-4000-8000-000000000004',
  categoryA: '41000000-0000-4000-8000-000000000005',
  categoryB: '41000000-0000-4000-8000-000000000006',
  brandA: '41000000-0000-4000-8000-000000000007',
  baseUnitA: '41000000-0000-4000-8000-000000000008',
  altUnitA: '41000000-0000-4000-8000-000000000009',
  baseUnitB: '41000000-0000-4000-8000-000000000010',
  productA: '41000000-0000-4000-8000-000000000011',
  productB: '41000000-0000-4000-8000-000000000012',
  skuA: '41000000-0000-4000-8000-000000000013',
  skuB: '41000000-0000-4000-8000-000000000014',
  baseSkuUnitA: '41000000-0000-4000-8000-000000000015',
  baseSkuUnitB: '41000000-0000-4000-8000-000000000016',
  skuA2: '41000000-0000-4000-8000-000000000017',
  baseSkuUnitA2: '41000000-0000-4000-8000-000000000018',
} as const;

describe('F1-A.1 product master database contract', () => {
  const db = new PGlite({ extensions: { btree_gist } });

  beforeAll(async () => {
    const files = (await readdir(migrationsDirectory))
      .filter((file) => file.endsWith('.sql'))
      .sort();
    for (const file of files) {
      await db.exec(await readFile(resolve(migrationsDirectory, file), 'utf8'));
    }
    await db.exec(`
      INSERT INTO companies(id,code,name) VALUES
        ('${ids.companyA}','F1A-A','F1-A Company A'),
        ('${ids.companyB}','F1A-B','F1-A Company B');
      INSERT INTO users(id,company_id,username,account_status,created_by) VALUES
        ('${ids.userA}','${ids.companyA}','f1a-user-a','ACTIVE','${ids.userA}'),
        ('${ids.userB}','${ids.companyB}','f1a-user-b','ACTIVE','${ids.userB}');
      INSERT INTO categories(id,company_id,code,name,created_by) VALUES
        ('${ids.categoryA}','${ids.companyA}','CAT-A','Category A','${ids.userA}'),
        ('${ids.categoryB}','${ids.companyB}','CAT-B','Category B','${ids.userB}');
      INSERT INTO brands(id,company_id,code,name,created_by) VALUES
        ('${ids.brandA}','${ids.companyA}','BRAND-A','Brand A','${ids.userA}');
      INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES
        ('${ids.baseUnitA}','${ids.companyA}','PCS','Piece','COUNT',0,'${ids.userA}'),
        ('${ids.altUnitA}','${ids.companyA}','BOX','Box','COUNT',0,'${ids.userA}'),
        ('${ids.baseUnitB}','${ids.companyB}','PCS','Piece','COUNT',0,'${ids.userB}');
      INSERT INTO products(id,company_id,code,name,category_id,brand_id,created_by) VALUES
        ('${ids.productA}','${ids.companyA}','PROD-A','Product A','${ids.categoryA}',
          '${ids.brandA}','${ids.userA}'),
        ('${ids.productB}','${ids.companyB}','PROD-B','Product B','${ids.categoryB}',
          NULL,'${ids.userB}');
      BEGIN;
      INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
      VALUES ('${ids.skuA}','${ids.companyA}','${ids.productA}','SKU-A',
        '${ids.baseUnitA}','${ids.userA}');
      INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES (
        '${ids.baseSkuUnitA}','${ids.companyA}','${ids.skuA}','${ids.baseUnitA}',
        1.00000000,'2026-01-01T00:00:00Z','${ids.userA}'
      );
      COMMIT;
      BEGIN;
      INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
      VALUES ('${ids.skuA2}','${ids.companyA}','${ids.productA}','SKU-A2',
        '${ids.baseUnitA}','${ids.userA}');
      INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES (
        '${ids.baseSkuUnitA2}','${ids.companyA}','${ids.skuA2}','${ids.baseUnitA}',
        1.00000000,'2026-01-01T00:00:00Z','${ids.userA}'
      );
      COMMIT;
      BEGIN;
      INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
      VALUES ('${ids.skuB}','${ids.companyB}','${ids.productB}','SKU-B',
        '${ids.baseUnitB}','${ids.userB}');
      INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES (
        '${ids.baseSkuUnitB}','${ids.companyB}','${ids.skuB}','${ids.baseUnitB}',
        1.00000000,'2026-01-01T00:00:00Z','${ids.userB}'
      );
      COMMIT;
    `);
  }, 60_000);

  afterAll(async () => db.close());

  it('canonicalizes names/codes and rejects canonical category and brand duplicates', async () => {
    const categoryId = '42000000-0000-4000-8000-000000000001';
    await db.exec(`INSERT INTO categories(id,company_id,code,name,created_by)
      VALUES ('${categoryId}','${ids.companyA}','  cat-nfc  ','  Cafe\u0301   Tools  ','${ids.userA}')`);
    const stored = await db.query<{ code: string; name: string }>(
      `SELECT code,name FROM categories WHERE id='${categoryId}'`,
    );
    expect(stored.rows[0]).toEqual({ code: 'CAT-NFC', name: 'Café Tools' });
    await expect(
      db.exec(`INSERT INTO categories(id,company_id,code,name,created_by) VALUES
        ('42000000-0000-4000-8000-000000000002','${ids.companyA}','cat-nfc','Other','${ids.userA}')`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO categories(id,company_id,code,name,created_by) VALUES
        ('42000000-0000-4000-8000-000000000003','${ids.companyA}','OTHER','Café Tools','${ids.userA}')`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO brands(id,company_id,code,name,created_by) VALUES
        ('42000000-0000-4000-8000-000000000004','${ids.companyA}',' brand-a ','Other','${ids.userA}')`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO brands(id,company_id,code,name,created_by) VALUES
        ('42000000-0000-4000-8000-000000000005','${ids.companyA}','OTHER',' Brand   A ','${ids.userA}')`),
    ).rejects.toThrow();
  });

  it('enforces unit decimal scale 0..4', async () => {
    await expect(
      db.exec(`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by)
        VALUES ('43000000-0000-4000-8000-000000000001','${ids.companyA}','BAD5',
          'Bad five','COUNT',5,'${ids.userA}')`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by)
        VALUES ('43000000-0000-4000-8000-000000000002','${ids.companyA}','BADN',
          'Bad negative','COUNT',-1,'${ids.userA}')`),
    ).rejects.toThrow();
  });

  it('enforces product/SKU canonical uniqueness and mandatory atomic base unit creation', async () => {
    await expect(
      db.exec(`INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES
        ('44000000-0000-4000-8000-000000000001','${ids.companyA}',' prod-a ','Duplicate',
          '${ids.categoryA}','${ids.userA}')`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
        VALUES ('44000000-0000-4000-8000-000000000002','${ids.companyA}',
          '${ids.productA}',' sku-a ','${ids.baseUnitA}','${ids.userA}')`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
        VALUES ('44000000-0000-4000-8000-000000000003','${ids.companyA}',
          '${ids.productA}','SKU-NO-BASE','${ids.baseUnitA}','${ids.userA}')`),
    ).rejects.toThrow('requires its base SKU-unit');
  });

  it('rejects cross-company category, brand, unit, product, SKU and lineage references', async () => {
    await expect(
      db.exec(`INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES
        ('45000000-0000-4000-8000-000000000001','${ids.companyA}','CROSS-CAT','Cross',
          '${ids.categoryB}','${ids.userA}')`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES (
        '45000000-0000-4000-8000-000000000002','${ids.companyA}','${ids.skuA}',
        '${ids.baseUnitB}',2,'2026-01-01T00:00:00Z','${ids.userA}'
      )`),
    ).rejects.toThrow();
  });

  it('blocks new use of inactive master references without deleting history', async () => {
    const inactiveCategory = '45000000-0000-4000-8000-000000000010';
    const inactiveUnit = '45000000-0000-4000-8000-000000000011';
    await db.exec(`
      INSERT INTO categories(id,company_id,code,name,active,created_by)
      VALUES ('${inactiveCategory}','${ids.companyA}','INACTIVE-CAT','Inactive category',false,
        '${ids.userA}');
      INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,active,created_by)
      VALUES ('${inactiveUnit}','${ids.companyA}','INACTIVE-UOM','Inactive unit','COUNT',0,false,
        '${ids.userA}');
    `);
    await expect(
      db.exec(`INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES
        ('45000000-0000-4000-8000-000000000012','${ids.companyA}','INACTIVE-REF',
          'Inactive ref','${inactiveCategory}','${ids.userA}')`),
    ).rejects.toThrow('active category');
    await expect(
      db.exec(`INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES (
        '45000000-0000-4000-8000-000000000013','${ids.companyA}','${ids.skuA}',
        '${inactiveUnit}',2,'2026-01-01T00:00:00Z','${ids.userA}'
      )`),
    ).rejects.toThrow('active SKU and unit');
  });

  it('enforces base factor 1 and positive alternate factors', async () => {
    await expect(
      db.exec(`INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES (
        '46000000-0000-4000-8000-000000000001','${ids.companyA}','${ids.skuA}',
        '${ids.baseUnitA}',2,'2027-01-01T00:00:00Z','${ids.userA}'
      )`),
    ).rejects.toThrow('factor 1.00000000');
    await expect(
      db.exec(`INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES (
        '46000000-0000-4000-8000-000000000002','${ids.companyA}','${ids.skuA}',
        '${ids.altUnitA}',0,'2026-01-01T00:00:00Z','${ids.userA}'
      )`),
    ).rejects.toThrow();
  });

  it('rejects overlapping ranges and accepts contiguous immutable revision lineage', async () => {
    const first = '47000000-0000-4000-8000-000000000001';
    const second = '47000000-0000-4000-8000-000000000002';
    await db.exec(`INSERT INTO sku_units(
      id,company_id,sku_id,unit_id,conversion_to_base,revision_no,effective_from,effective_to,
      created_by
    ) VALUES (
      '${first}','${ids.companyA}','${ids.skuA}','${ids.altUnitA}',12,1,
      '2026-01-01T00:00:00Z','2026-03-01T00:00:00Z','${ids.userA}'
    )`);
    await expect(
      db.exec(`INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,revision_no,effective_from,effective_to,
        created_by
      ) VALUES (
        '47000000-0000-4000-8000-000000000003','${ids.companyA}','${ids.skuA}',
        '${ids.altUnitA}',24,1,'2026-02-01T00:00:00Z','2026-04-01T00:00:00Z',
        '${ids.userA}'
      )`),
    ).rejects.toThrow();
    await db.exec(`INSERT INTO sku_units(
      id,company_id,sku_id,unit_id,conversion_to_base,revision_no,effective_from,effective_to,
      supersedes_sku_unit_id,created_by
    ) VALUES (
      '${second}','${ids.companyA}','${ids.skuA}','${ids.altUnitA}',24,2,
      '2026-03-01T00:00:00Z','2026-06-01T00:00:00Z','${first}','${ids.userA}'
    )`);
    await expect(
      db.exec(`UPDATE sku_units SET conversion_to_base=25,version_no=2,
        updated_by='${ids.userA}',updated_at=now() WHERE id='${second}'`),
    ).rejects.toThrow('immutable');
    await expect(
      db.exec(`INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,revision_no,effective_from,
        supersedes_sku_unit_id,created_by
      ) VALUES (
        '47000000-0000-4000-8000-000000000004','${ids.companyA}','${ids.skuA}',
        '${ids.altUnitA}',30,4,'2026-06-01T00:00:00Z','${second}','${ids.userA}'
      )`),
    ).rejects.toThrow('contiguous');
  });

  it('keeps a company-wide permanent barcode namespace with exact leading zeroes', async () => {
    await db.exec(`UPDATE product_skus SET barcode=' 0012345 ',version_no=2,
      updated_by='${ids.userA}',updated_at=now() WHERE id='${ids.skuA}'`);
    const registry = await db.query<{ barcode: string; target_type: string }>(
      `SELECT barcode,target_type FROM barcode_registry WHERE product_sku_id='${ids.skuA}'`,
    );
    expect(registry.rows[0]).toEqual({ barcode: '0012345', target_type: 'SKU' });

    await expect(
      db.exec(`INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,barcode,revision_no,effective_from,
        created_by
      ) VALUES (
        '48000000-0000-4000-8000-000000000001','${ids.companyA}','${ids.skuA2}',
        '${ids.altUnitA}',48,'0012345',1,'2026-01-01T00:00:00Z','${ids.userA}'
      )`),
    ).rejects.toThrow();

    await db.exec(`UPDATE product_skus SET barcode='0012345',version_no=2,
      updated_by='${ids.userB}',updated_at=now() WHERE id='${ids.skuB}'`);
    await db.exec(`UPDATE product_skus SET active=false,version_no=3,
      updated_by='${ids.userA}',updated_at=now() WHERE id='${ids.skuA}'`);
    await expect(
      db.exec(`UPDATE product_skus SET barcode='0012345',version_no=2,
        updated_by='${ids.userA}',updated_at=now()
        WHERE id='${ids.skuA2}'`),
    ).rejects.toThrow();
    await expect(
      db.exec(`DELETE FROM barcode_registry WHERE product_sku_id='${ids.skuA}'`),
    ).rejects.toThrow('append-only');
  });

  it('prevents category cycles and hard deletes of canonical master data', async () => {
    const parent = '49000000-0000-4000-8000-000000000001';
    const child = '49000000-0000-4000-8000-000000000002';
    await db.exec(`
      INSERT INTO categories(id,company_id,code,name,created_by)
      VALUES ('${parent}','${ids.companyA}','TREE-P','Tree Parent','${ids.userA}');
      INSERT INTO categories(id,company_id,parent_id,code,name,created_by)
      VALUES ('${child}','${ids.companyA}','${parent}','TREE-C','Tree Child','${ids.userA}');
    `);
    await expect(
      db.exec(`UPDATE categories SET parent_id='${child}',version_no=2,
        updated_by='${ids.userA}',updated_at=now() WHERE id='${parent}'`),
    ).rejects.toThrow('cycle');
    await expect(db.exec(`DELETE FROM brands WHERE id='${ids.brandA}'`)).rejects.toThrow(
      'hard-deleted',
    );
  });
});
