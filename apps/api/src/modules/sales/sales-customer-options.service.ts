import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Database } from '@tbpsr/database';
import type { ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import {
  authorizeSalesDraftGrant,
  parseSalesPosContext,
  type SalesPosContext,
} from './sales-draft-authority.js';

export const salesCustomerOptionsQuery = z
  .object({ q: z.string().trim().min(2).max(100) })
  .strict();
@Injectable()
export class SalesCustomerOptionsService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(SalesDraftRuntime) readonly runtime: SalesDraftRuntime,
  ) {}
  async options(actor: ActorContext, rawId: string, raw: unknown, rawContext: SalesPosContext) {
    const id = z.string().uuid().parse(rawId),
      input = salesCustomerOptionsQuery.parse(raw),
      context = parseSalesPosContext(rawContext);
    return this.db.transaction().execute(async (trx) => {
      // Pemilihan customer boleh memperbaiki draf yang customer lamanya sudah nonaktif.
      // Grant khusus operasi ini tidak dipakai untuk harga/persistensi order.
      await authorizeSalesDraftGrant(
        trx,
        actor,
        this.access,
        this.runtime,
        context,
        id,
        true,
        null,
      );
      const q = '%' + input.q.replace(/[\\%_]/g, '\\$&') + '%';
      return (
        await sql<{
          id: string;
          customer_no: string;
          name: string;
        }>`SELECT c.id,c.customer_no,c.name FROM customers c JOIN customer_types t ON t.company_id=c.company_id AND t.id=c.customer_type_id WHERE c.company_id=${actor.companyId} AND c.active AND c.deleted_at IS NULL AND t.active AND t.deleted_at IS NULL AND (c.name ILIKE ${q} OR c.customer_no ILIKE ${q}) ORDER BY c.name,c.id LIMIT 25`.execute(
          trx,
        )
      ).rows;
    });
  }
}
