import { randomUUID } from 'node:crypto';
import type { Database } from '@tbpsr/database';
import { salesReservationFixture } from './sales-reservation.fixture.js';
import { SalesCustomerOptionsService } from '../../src/modules/sales/sales-customer-options.service.js';

export async function salesRegisteredCashFixture(db: Database) {
  const f = await salesReservationFixture(db);
  const otherType = await f.customerService.saveType(f.actor, randomUUID(), {
    code: 'CASH_OTHER',
    name: 'Tipe tunai sintetis',
  });
  const customer = await f.customerService.saveCustomer(
    f.actor,
    randomUUID(),
    f.input({ name: 'Pelanggan kontrak sintetis' }),
  );
  const segmentCustomer = await f.customerService.saveCustomer(
    f.actor,
    randomUUID(),
    f.input({ name: 'Pelanggan segmen sintetis' }),
  );
  const branchCustomer = await f.customerService.saveCustomer(
    f.actor,
    randomUUID(),
    f.input({ name: 'Pelanggan cabang sintetis', customer_type_id: otherType.id }),
  );
  const options = new SalesCustomerOptionsService(db, f.writer.access, f.runtime);
  const activatePrices = async () => {
    const from = new Date(Date.now() + 5000).toISOString();
    for (const [code, price, minimum, extra] of [
      ['CASH_BRANCH', '12.00', '9.00', { branch_id: f.branch }],
      ['CASH_SEGMENT', '11.00', '9.00', { customer_type_id: f.type.id }],
      [
        'CASH_CONTRACT',
        '9.50',
        '8.00',
        {
          customer_id: customer.id,
          branch_id: f.branch,
          contract_reference: 'Kontrak sintetis LOCAL025',
        },
      ],
    ] as const) {
      const list = await f.service.save(
        f.actor,
        randomUUID(),
        f.listInput({ code, ...extra, effective_from: from, effective_to: null }),
      );
      const item = await f.service.save(
        f.actor,
        randomUUID(),
        f.itemInput({
          sku_id: f.draftSku.id,
          unit_id: f.draftUnit.id,
          selling_price: price,
          minimum_price: minimum,
          effective_from: from,
          effective_to: null,
        }),
        undefined,
        undefined,
        list.id,
      );
      const request = await f.propose(item);
      await f.actions.record(f.checker, request.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      });
    }
    const ms = new Date(from).getTime() - Date.now() + 25;
    if (ms > 0) await new Promise((done) => setTimeout(done, ms));
  };
  return { ...f, customer, segmentCustomer, branchCustomer, otherType, options, activatePrices };
}
