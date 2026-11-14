import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '@tbpsr/database';
import type { ActorContext } from '../../src/common/contracts.js';
import { salesManualPriceFixture } from './sales-manual-price.fixture.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';
import { SalesManualConfirmAdapter } from '../../src/modules/sales/sales-manual-confirm.adapter.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';

export async function salesConfirmManualFixture(db: Database) {
  const f = await salesManualPriceFixture(db);
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='sales.order.confirm' ON CONFLICT DO NOTHING`.execute(
    db,
  );
  await new InventoryPostingService(db, f.audit, f.idempotency, f.outbox).post(
    f.actor,
    randomUUID(),
    {
      posting_type: 'OPENING_BALANCE',
      movement_type: 'OPENING_BALANCE',
      stock_location_id: f.location,
      sku_id: f.draftSku.id,
      quantity: '10.0000',
      occurred_at: new Date().toISOString(),
      reference_type: 'LOCAL025_MANUAL_FIXTURE',
      reference_id: randomUUID(),
      source_system: 'LOCAL025_MANUAL_SYNTHETIC',
      external_id: randomUUID(),
    },
  );
  const adapter = new SalesManualConfirmAdapter(f.manual);
  const confirm = new SalesConfirmService(
    db,
    f.writer.pricing,
    f.runtime,
    f.audit,
    f.outbox,
    f.idempotency,
    adapter,
  );
  const applied = async (
    options: {
      price?: string;
      lineDiscount?: string;
      invoice?: string;
      qtys?: string[];
      actor?: ActorContext;
      prepareOnly?: boolean;
    } = {},
  ) => {
    const actor = options.actor ?? f.cashier;
    const order = await f.writer.create(
      actor,
      randomUUID(),
      f.draftInput({
        items: (options.qtys ?? ['1.0000']).map((qty) => ({
          sku_id: f.draftSku.id,
          unit_id: f.draftUnit.id,
          qty,
        })),
      }),
      f.context,
    );
    const input = {
      order_id: order.id,
      expected_order_version: 1,
      lines: order.items.map((line) => ({
        line_id: line.id,
        price_override: options.price ?? '9.50',
        line_discount_amount: options.lineDiscount ?? '0.00',
        reason_code_id: f.manualReason,
        note: 'Konfirmasi manual sintetis',
        attachment_ids: [],
      })),
      invoice_discount_amount: options.invoice ?? '0.00',
    };
    const proposal = await f.manual.prepare(actor, randomUUID(), input, f.context);
    let approvalId: string | null = null;
    if (!options.prepareOnly) {
      if (proposal.approval_required) {
        const req = await f.manual.requestApproval(actor, randomUUID(), proposal.id, f.requests);
        approvalId = req.id;
        await f.actions.record(f.checker, req.id, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 1,
        });
      } else await f.manual.apply(actor, randomUUID(), proposal.id);
    }
    return { order, proposal, approvalId, actor, input };
  };
  return { ...f, confirm, adapter, applied };
}
