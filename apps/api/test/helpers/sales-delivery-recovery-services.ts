import { createPool, createDatabase } from '@tbpsr/database';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { PricingService } from '../../src/modules/pricing/pricing.service.js';
import { PricingResolverService } from '../../src/modules/pricing/pricing-resolver.service.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';
import { SalesManualLimitService } from '../../src/modules/sales/sales-manual-limit.service.js';
import { SalesManualPriceService } from '../../src/modules/sales/sales-manual-price.service.js';
import { SalesManualConfirmAdapter } from '../../src/modules/sales/sales-manual-confirm.adapter.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';

import { SalesReservationPolicyService } from '../../src/modules/sales/sales-reservation-policy.service.js';
import { SalesStockReservationService } from '../../src/modules/sales/sales-stock-reservation.service.js';
import { SalesCancelService } from '../../src/modules/sales/sales-cancel.service.js';
// Hanya rehidrasi service dari DB milik run; tidak membawa JWT/password/seed baru.
export async function deliveryRecoveryServices(
  address: string,
  run: string,
  outbox = new OutboxService(),
) {
  const database = createDatabase(createPool(address, { max: 4 }));
  try {
    const runtime = await SalesDraftRuntime.verifiedDemo(database, address, run),
      access = new AccessPolicyService(database),
      audit = new AuditService(),
      idempotency = new IdempotencyService();
    const pricing = new PricingService(database, access, audit, idempotency, outbox),
      resolver = new PricingResolverService(pricing),
      limits = new SalesManualLimitService(database, pricing, runtime),
      manual = new SalesManualPriceService(database, resolver, limits, runtime);
    const reservations = new SalesStockReservationService(
      new SalesReservationPolicyService(database, pricing, runtime),
    );
    const cancel = new SalesCancelService(
      database,
      access,
      runtime,
      audit,
      outbox,
      idempotency,
      reservations,
    );
    const confirm = new SalesConfirmService(
      database,
      resolver,
      runtime,
      audit,
      outbox,
      idempotency,
      new SalesManualConfirmAdapter(manual),
      reservations,
    );
    return { database, confirm, cancel, close: () => database.destroy() };
  } catch (error) {
    await database.destroy();
    throw error;
  }
}
