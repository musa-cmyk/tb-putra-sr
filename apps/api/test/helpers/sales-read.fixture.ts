import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '@tbpsr/database';
import { pricingFixture } from './pricing.fixture.js';
export async function salesReadFixture(db: Database) {
  const f = await pricingFixture(db);
  // Kode/grant hanya pada database fixture disposable; tidak menjadi migration/izin usaha.
  await sql`INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES(${randomUUID()},'sales.order.read','sales.order','read','Baca Sales Data contoh',false) ON CONFLICT(code) DO NOTHING`.execute(
    db,
  );
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='sales.order.read' ON CONFLICT DO NOTHING`.execute(
    db,
  );
  const branch = randomUUID(),
    warehouse = randomUUID(),
    counter = randomUUID(),
    location = randomUUID();
  await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES(${branch},${f.company},'SALE_DEMO','Cabang Sales Data contoh','{}',${f.actor.userId})`.execute(
    db,
  );
  await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES(${warehouse},${f.company},${branch},'SALE_DEMO','Gudang Data contoh','{}',${f.actor.userId})`.execute(
    db,
  );
  await sql`INSERT INTO counters(id,company_id,branch_id,code,name,default_warehouse_id,created_by) VALUES(${counter},${f.company},${branch},'SALE_DEMO','Counter Data contoh',${warehouse},${f.actor.userId})`.execute(
    db,
  );
  await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by) VALUES(${location},${f.company},${branch},${warehouse},'WAREHOUSE','SALE_DEMO','Lokasi Data contoh',true,${f.actor.userId})`.execute(
    db,
  );
  await sql`UPDATE user_scopes SET scope_type='BRANCH',scope_id=${branch} WHERE company_id=${f.company} AND user_id=${f.branchOnly.userId} AND scope_type='COMPANY'`.execute(
    db,
  );
  const order = async (
    no: string,
    options: { branch?: string; counter?: string | null; location?: string; item?: boolean } = {},
  ) => {
    const id = randomUUID(),
      selectedBranch = options.branch ?? branch,
      selectedCounter = options.counter === undefined ? counter : options.counter;
    await sql`INSERT INTO sales_orders(id,company_id,branch_id,counter_id,document_no,status,order_at,fulfillment_type,subtotal,discount_total,tax_total,fee_total,grand_total,payment_status,notes,created_by)
   VALUES(${id},${f.company},${selectedBranch},${selectedCounter},${no},'DRAFT',now(),'PICKUP',10,0,0,0,10,'DATA_CONTOH','Data contoh: angka simulasi; create/confirm/post belum tersedia.',${f.actor.userId})`.execute(
      db,
    );
    if (options.item !== false)
      await sql`INSERT INTO sales_order_items(id,company_id,sales_order_id,line_no,sku_id,stock_location_id,unit_id,qty,conversion_to_base,qty_base,list_price,selling_price,minimum_price_snapshot,discount_amount,tax_amount,line_total)
   VALUES(${randomUUID()},${f.company},${id},1,${f.sku.id},${options.location ?? location},${f.unit.id},1,1,1,10,10,9.99,0,0,10)`.execute(
        db,
      );
    return id;
  };
  const customer = await f.customerService.saveCustomer(
    f.actor,
    randomUUID(),
    f.input({ name: 'Pelanggan Sales Data contoh' }),
  );
  const first = await order('DEMO-SO-001'),
    second = await order('DEMO-SO-002');
  await sql`UPDATE sales_orders SET customer_id=${customer.id},order_at='2026-10-12T03:04:00Z' WHERE id=${first}`.execute(
    db,
  );
  await sql`UPDATE sales_orders SET order_at='2026-10-12T04:05:00Z' WHERE id=${second}`.execute(db);
  const counts = async () => {
    const tables = [
      'sales_orders',
      'sales_order_items',
      'sales_order_adjustments',
      'inventory_ledger',
      'inventory_postings',
      'stock_reservations',
      'audit_logs',
      'outbox_events',
      'idempotency_keys',
    ];
    const rows = [];
    for (const table of tables)
      rows.push({
        table,
        count: (
          await sql<{ n: string }>`SELECT count(*)::text n FROM ${sql.table(table)}`.execute(db)
        ).rows[0]!.n,
      });
    return rows;
  };
  return { ...f, branch, warehouse, counter, location, customer, first, second, order, counts };
}
