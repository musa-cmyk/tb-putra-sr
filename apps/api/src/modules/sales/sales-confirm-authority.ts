import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type { AccessPolicyService } from '../identity-access/access-policy.service.js';
import type { SalesDraftRuntime } from './sales-draft-runtime.js';
import { authorizeSalesPosContext, type SalesPosContext } from './sales-draft-authority.js';

type Trx = Transaction<DatabaseSchema>;
export type SalesConfirmGrant = Readonly<object>;
const grants = new WeakMap<
  object,
  {
    actor: Readonly<ActorContext>;
    context: Readonly<SalesPosContext>;
    asOf: string;
    trx: Trx;
    orderId: string;
    customerId: string | null;
  }
>();

async function authorizeOrder(
  trx: Trx,
  actor: ActorContext,
  access: AccessPolicyService,
  runtime: SalesDraftRuntime,
  context: SalesPosContext,
  id: string,
  permission:
    | 'sales.order.confirm'
    | 'sales.order.cancel'
    | 'sales.order.update'
    | 'sales.order.approve'
    | 'sales.order.post'
    | 'sales.order.void'
    | 'sales.order.credit_override',
) {
  const scopes = await authorizeSalesPosContext(trx, actor, access, runtime, permission, context);
  if (!(await access.hasPermission(actor, 'sales.order.read', trx)))
    throw new AppError(403, 'FORBIDDEN', 'Izin baca order diperlukan.');
  const order = (
    await sql<{
      branch_id: string;
      counter_id: string | null;
      customer_id: string | null;
    }>`SELECT branch_id,counter_id,customer_id FROM sales_orders
    WHERE company_id=${actor.companyId} AND id=${id}::uuid FOR UPDATE`.execute(trx)
  ).rows[0];
  if (!order || order.branch_id !== context.branch_id || order.counter_id !== context.counter_id)
    throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Order tidak tersedia dalam konteks ini.');
  const lines = (
    await sql<{ warehouse_id: string }>`SELECT sl.warehouse_id FROM sales_order_items l
    JOIN stock_locations sl ON sl.company_id=l.company_id AND sl.id=l.stock_location_id
    WHERE l.company_id=${actor.companyId} AND l.sales_order_id=${id}::uuid FOR SHARE OF l,sl`.execute(
      trx,
    )
  ).rows;
  if (
    !lines.length ||
    lines.some(
      (l) =>
        l.warehouse_id !== context.warehouse_id ||
        !access.isContextAllowed(
          scopes,
          actor.companyId,
          context.branch_id,
          l.warehouse_id,
          context.counter_id,
        ),
    )
  )
    throw new AppError(
      404,
      'RESOURCE_NOT_FOUND',
      'Seluruh lokasi order harus berada dalam scope terpilih.',
    );
  const asOf = (
    await sql<{ at: Date }>`SELECT clock_timestamp() at`.execute(trx)
  ).rows[0]!.at.toISOString();

  return {
    actor: Object.freeze({ ...actor }),
    context: Object.freeze({ ...context }),
    asOf,
    trx,
    orderId: id,
    customerId: order.customer_id,
  };
}
export async function authorizeSalesConfirm(
  trx: Trx,
  actor: ActorContext,
  access: AccessPolicyService,
  runtime: SalesDraftRuntime,
  context: SalesPosContext,
  id: string,
) {
  const state = await authorizeOrder(
      trx,
      actor,
      access,
      runtime,
      context,
      id,
      'sales.order.confirm',
    ),
    grant = Object.freeze({});
  grants.set(grant, state);
  return grant;
}
export async function authorizeSalesApprovalConfirmation(
  trx: Trx,
  actor: ActorContext,
  access: AccessPolicyService,
  runtime: SalesDraftRuntime,
  context: SalesPosContext,
  id: string,
) {
  const state = await authorizeOrder(
      trx,
      actor,
      access,
      runtime,
      context,
      id,
      'sales.order.approve',
    ),
    grant = Object.freeze({});
  grants.set(grant, state);
  return grant;
}
export type SalesCancelGrant = Readonly<object>;
const cancelGrants = new WeakMap<object, Awaited<ReturnType<typeof authorizeOrder>>>();
export async function authorizeSalesCancel(
  trx: Trx,
  actor: ActorContext,
  access: AccessPolicyService,
  runtime: SalesDraftRuntime,
  context: SalesPosContext,
  id: string,
) {
  const state = await authorizeOrder(
      trx,
      actor,
      access,
      runtime,
      context,
      id,
      'sales.order.cancel',
    ),
    grant = Object.freeze({});
  cancelGrants.set(grant, state);
  return grant;
}
export async function authorizeSalesRecovery(
  trx: Trx,
  actor: ActorContext,
  access: AccessPolicyService,
  runtime: SalesDraftRuntime,
  context: SalesPosContext,
  id: string,
  resolution: 'REVISE' | 'CANCEL',
) {
  const state = await authorizeOrder(
    trx,
    actor,
    access,
    runtime,
    context,
    id,
    resolution === 'REVISE' ? 'sales.order.update' : 'sales.order.cancel',
  );
  const grant = Object.freeze({});
  cancelGrants.set(grant, state);
  return grant;
}
export function readSalesCancelGrant(grant: SalesCancelGrant, trx: Trx) {
  const state = cancelGrants.get(grant);
  if (!state || state.trx !== trx)
    throw new AppError(403, 'FORBIDDEN', 'Otoritas pembatalan Sales tidak sah.');
  return state;
}
/** SIP-A: same branch/warehouse/counter-bound order authority as confirm, for SAL-07 post. */
export async function authorizeSalesPost(
  trx: Trx,
  actor: ActorContext,
  access: AccessPolicyService,
  runtime: SalesDraftRuntime,
  context: SalesPosContext,
  id: string,
) {
  const state = await authorizeOrder(trx, actor, access, runtime, context, id, 'sales.order.post'),
    grant = Object.freeze({});
  grants.set(grant, state);
  return grant;
}
// VOID-01 (SAL-09): the cashier requests a void at the counter where the sale was made.
export async function authorizeSalesVoid(
  trx: Trx,
  actor: ActorContext,
  access: AccessPolicyService,
  runtime: SalesDraftRuntime,
  context: SalesPosContext,
  id: string,
) {
  await authorizeOrder(trx, actor, access, runtime, context, id, 'sales.order.void');
}
// CRD-01b: the cashier requests a credit override at the counter of the sale (BR-03.09/03.11).
export async function authorizeSalesCreditOverride(
  trx: Trx,
  actor: ActorContext,
  access: AccessPolicyService,
  runtime: SalesDraftRuntime,
  context: SalesPosContext,
  id: string,
) {
  await authorizeOrder(trx, actor, access, runtime, context, id, 'sales.order.credit_override');
}
// CRD-01b: whoever may post the sale at its counter may read its credit check.
export async function authorizeSalesCreditRead(
  trx: Trx,
  actor: ActorContext,
  access: AccessPolicyService,
  runtime: SalesDraftRuntime,
  context: SalesPosContext,
  id: string,
) {
  await authorizeOrder(trx, actor, access, runtime, context, id, 'sales.order.post');
}
export function readSalesConfirmGrant(grant: SalesConfirmGrant, trx: Trx) {
  const state = grants.get(grant);
  if (!state || state.trx !== trx)
    throw new AppError(403, 'FORBIDDEN', 'Otoritas konfirmasi Sales tidak sah.');
  return state;
}
