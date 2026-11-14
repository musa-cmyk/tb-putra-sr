import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { z } from 'zod';
import type { ActorContext } from '../../common/contracts.js';
import type { AccessPolicyService } from '../identity-access/access-policy.service.js';
import type { SalesDraftRuntime } from './sales-draft-runtime.js';
import {
  authorizeSalesPosContext,
  parseSalesPosContext,
  type SalesPosContext,
} from './sales-draft-authority.js';
import { salesManualPermissions } from './sales-manual-permissions.js';

const operationSchema = z.enum(['PRICE_OVERRIDE', 'LIMIT_MANAGE', 'BELOW_MINIMUM_APPROVE']);

// Prasyarat izin/konteks POS saja; bukan konfigurasi limit, approval atau izin POST.
// Command/adapter selanjutnya wajib mengikat order/version/config/reason/file dan
// checker independen pada transaksi yang sama. Tidak menerima kode izin dari API.
export async function authorizeSalesManualPosOperation(
  trx: Transaction<DatabaseSchema>,
  actor: ActorContext,
  access: AccessPolicyService,
  runtime: SalesDraftRuntime,
  rawContext: SalesPosContext,
  rawOperation: unknown,
) {
  const operation = operationSchema.parse(rawOperation),
    context = parseSalesPosContext(rawContext);
  const permission = salesManualPermissions[operation];
  await authorizeSalesPosContext(trx, actor, access, runtime, permission, context);
  return Object.freeze({
    operation,
    permission_code: permission,
    usable_for_sale: false as const,
    approval_recorded: false as const,
  });
}
