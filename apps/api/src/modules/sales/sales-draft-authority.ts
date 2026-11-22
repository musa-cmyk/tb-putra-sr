import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type { AccessPolicyService } from '../identity-access/access-policy.service.js';
import type { SalesDraftRuntime } from './sales-draft-runtime.js';
import type { SalesManualPermissionCode } from './sales-manual-permissions.js';
import { readSalesCustomerBinding, type SalesCustomerBinding } from './sales-customer-context.js';

import {
  verifySalesPendingRead,
  type SalesPendingReadPermit,
} from './sales-pending-read-permit.js';

export type SalesPosContext = { branch_id: string; warehouse_id: string; counter_id: string };
type Trx = Transaction<DatabaseSchema>;
export type SalesDraftGrant = Readonly<object>;
const grants = new WeakMap<
  object,
  {
    actor: Readonly<ActorContext>;
    context: Readonly<SalesPosContext>;
    asOf: string;
    trx: Trx;
    orderId: string | null;
    customer: SalesCustomerBinding | null;
  }
>();
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
export function parseSalesPosContext(raw: SalesPosContext): SalesPosContext {
  return {
    branch_id: uuid.parse(raw.branch_id),
    warehouse_id: uuid.parse(raw.warehouse_id),
    counter_id: uuid.parse(raw.counter_id),
  };
}
export async function authorizeSalesPosContext(
  trx: Trx,
  actor: ActorContext,
  access: AccessPolicyService,
  runtime: SalesDraftRuntime,
  permission:
    | 'sales.order.create'
    | 'sales.order.update'
    | 'sales.order.confirm'
    | 'sales.order.cancel'
    | 'sales.order.approve'
    | 'sales.order.post'
    | 'sales.order.void'
    | 'sales.order.credit_override'
    | SalesManualPermissionCode,
  context: SalesPosContext,
) {
  await runtime.mode(trx, actor.companyId);
  const identity =
    await sql`SELECT u.id FROM users u JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id
    WHERE u.company_id=${actor.companyId} AND u.id=${actor.userId} AND u.active AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
    AND s.id=${actor.sessionId} AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL
    AND s.absolute_expires_at>now() AND s.idle_expires_at>now() AND s.selected_branch_id=${context.branch_id}::uuid
    AND s.selected_counter_id=${context.counter_id}::uuid AND s.selected_warehouse_id=${context.warehouse_id}::uuid FOR SHARE OF u,s`.execute(
      trx,
    );
  if (!identity.rows.length)
    throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Sesi dan konteks POS aktif diperlukan.');
  if (!(await access.hasPermission(actor, permission, trx)))
    throw new AppError(403, 'FORBIDDEN', 'Izin aksi draf diperlukan.');
  const scopes = await access.scopes(actor, trx);
  if (
    !access.isContextAllowed(
      scopes,
      actor.companyId,
      context.branch_id,
      context.warehouse_id,
      context.counter_id,
    )
  )
    throw new AppError(403, 'SCOPE_FORBIDDEN', 'Konteks draf berada di luar izin.');
  const counter =
    await sql`SELECT c.id FROM counters c JOIN branches b ON b.company_id=c.company_id AND b.id=c.branch_id
    JOIN warehouses w ON w.company_id=c.company_id AND w.branch_id=c.branch_id AND w.id=${context.warehouse_id}::uuid
    WHERE c.company_id=${actor.companyId} AND c.id=${context.counter_id}::uuid AND c.branch_id=${context.branch_id}::uuid
    AND c.active AND c.deleted_at IS NULL AND b.active AND b.deleted_at IS NULL AND w.active AND w.deleted_at IS NULL FOR SHARE OF c,b,w`.execute(
      trx,
    );
  if (!counter.rows.length)
    throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Konteks POS tidak tersedia.');
  return scopes;
}
export async function authorizeSalesDraftGrant(
  trx: Trx,
  actor: ActorContext,
  access: AccessPolicyService,
  runtime: SalesDraftRuntime,
  context: SalesPosContext,
  orderId?: string,
  readForResume = true,
  targetCustomerId?: string | null,
  pendingRead?: SalesPendingReadPermit,
) {
  const scopes = await authorizeSalesPosContext(
    trx,
    actor,
    access,
    runtime,
    orderId ? 'sales.order.update' : 'sales.order.create',
    context,
  );
  let asOf: string,
    customerId = targetCustomerId ?? null;
  if (orderId) {
    uuid.parse(orderId);
    if (readForResume && !(await access.hasPermission(actor, 'sales.order.read', trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin baca draf diperlukan.');
    const row = (
      await sql<{
        branch_id: string;
        counter_id: string | null;
        order_at: Date;
        status: string;
        customer_id: string | null;
        fulfillment_type: string;
        version_no: number;
      }>`SELECT branch_id,counter_id,order_at,status,customer_id,fulfillment_type,version_no FROM sales_orders WHERE company_id=${actor.companyId} AND id=${orderId}::uuid FOR SHARE`.execute(
        trx,
      )
    ).rows[0];
    if (!row || row.branch_id !== context.branch_id || row.counter_id !== context.counter_id)
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Draf tidak tersedia dalam konteks ini.');
    const locations = (
      await sql<{
        warehouse_id: string;
      }>`SELECT sl.warehouse_id FROM sales_order_items l JOIN stock_locations sl ON sl.company_id=l.company_id AND sl.id=l.stock_location_id WHERE l.company_id=${actor.companyId} AND l.sales_order_id=${orderId}::uuid FOR SHARE OF l,sl`.execute(
        trx,
      )
    ).rows;
    if (
      !locations.length ||
      locations.some(
        (l) =>
          !access.isContextAllowed(
            scopes,
            actor.companyId,
            row.branch_id,
            l.warehouse_id,
            row.counter_id,
          ),
      )
    )
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Draf tidak tersedia dalam scope lengkap.');
    const profile = (await runtime.mode(trx, actor.companyId)).profile;
    const marker =
      await sql`SELECT id FROM audit_logs WHERE company_id=${actor.companyId} AND entity_id=${orderId}::uuid AND action='sales.order.created' AND after_json->>'draft_profile'=${profile}`.execute(
        trx,
      );
    if (pendingRead) verifySalesPendingRead(pendingRead, trx, actor, orderId, row.version_no);
    if (
      (!['DRAFT', 'RETURNED'].includes(row.status) &&
        !(pendingRead && row.status === 'PENDING_APPROVAL')) ||
      !marker.rows.length ||
      !['PICKUP', 'DELIVERY'].includes(row.fulfillment_type)
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Lookup kasir tahap ini hanya draf/revisi demo pickup/delivery.',
      );
    asOf = row.order_at.toISOString();
    customerId = targetCustomerId === undefined ? row.customer_id : targetCustomerId;
  } else
    asOf = (
      await sql<{ now: Date }>`SELECT clock_timestamp() now`.execute(trx)
    ).rows[0]!.now.toISOString();
  const grant = Object.freeze({});
  const customer = await readSalesCustomerBinding(trx, actor.companyId, customerId);
  grants.set(grant, {
    actor: Object.freeze({ ...actor }),
    context: Object.freeze({ ...context }),
    asOf,
    trx,
    orderId: orderId ?? null,
    customer,
  });
  return grant;
}
// Bukti otoritas hanya hidup di memori transaksi; tidak dapat dipalsukan dari JSON/API.
export function readSalesDraftGrant(grant: SalesDraftGrant, trx: Trx) {
  const state = grants.get(grant);
  if (!state || state.trx !== trx)
    throw new AppError(403, 'FORBIDDEN', 'Otoritas transaksi Sales tidak sah.');
  return state;
}
