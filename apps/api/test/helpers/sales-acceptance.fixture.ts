import { randomUUID } from 'node:crypto';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { salesOnlyAlternate, type salesOnlyFixture } from './sales-only.fixture.js';

export const acceptanceAlias = 'Alias kasir meter sintetis';
export async function setSalesAcceptanceAlias(f: Awaited<ReturnType<typeof salesOnlyFixture>>) {
  const products = new ProductSkuService(f.db, f.audit, f.idempotency, f.outbox);
  const current = await products.product(f.company, f.product.id);
  await products.updateProduct(f.actor, randomUUID(), f.product.id, current.version_no, {
    alias: acceptanceAlias,
  });
}
export async function pricedAcceptanceAlternate(f: Awaited<ReturnType<typeof salesOnlyFixture>>) {
  const unit = await salesOnlyAlternate(f);
  const from = new Date(Date.now() + 5000).toISOString();
  const price = await f.service.save(
    f.actor,
    randomUUID(),
    f.itemInput({
      sku_id: f.draftSku.id,
      unit_id: unit.id,
      selling_price: '10.01',
      minimum_price: '9.00',
      effective_from: from,
      effective_to: null,
    }),
    undefined,
    undefined,
    f.list.id,
  );
  const request = await f.propose(price);
  await f.actions.record(f.checker, request.id, randomUUID(), {
    action: 'APPROVE',
    expectedVersion: 1,
  });
  const wait = new Date(from).getTime() - Date.now() + 20;
  if (wait > 0) await new Promise((done) => setTimeout(done, wait));
  return unit;
}
