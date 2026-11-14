import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import type { Database } from '@tbpsr/database';
import { salesOnlyFixture } from './sales-only.fixture.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';

export async function salesConfirmFixture(db: Database, options: { live?: boolean } = {}) {
  const f = await salesOnlyFixture(db, options);
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
    SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='sales.order.confirm'`.execute(
    db,
  );
  const inventory = new InventoryPostingService(db, f.audit, f.idempotency, f.outbox);
  await inventory.post(f.actor, randomUUID(), {
    posting_type: 'OPENING_BALANCE',
    movement_type: 'OPENING_BALANCE',
    stock_location_id: f.location,
    sku_id: f.draftSku.id,
    quantity: '10.0000',
    occurred_at: new Date().toISOString(),
    reference_type: 'LOCAL025_FIXTURE',
    reference_id: randomUUID(),
    source_system: 'LOCAL025_SYNTHETIC',
    external_id: randomUUID(),
  });
  const confirm = new SalesConfirmService(
    db,
    f.writer.pricing,
    f.runtime,
    f.audit,
    f.outbox,
    f.idempotency,
  );
  const order = () => f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
  return { ...f, confirm, order };
}
