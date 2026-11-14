import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';

type Trx = Transaction<DatabaseSchema>;
export type SalesPendingReadPermit = Readonly<object>;
const permits = new WeakMap<
  object,
  {
    trx: Trx;
    company: string;
    order: string;
    maker: string;
    session: string;
    epoch: number;
    version: number;
  }
>();

// Port pembacaan internal: tidak memberi izin PATCH atau command dan tidak menerima snapshot caller.
export async function bindSalesPendingRead(trx: Trx, company: string, attemptId: string) {
  const row = (
    await sql<{
      sales_order_id: string;
      pending_version: number;
      maker_id: string;
      maker_session_id: string;
      maker_security_epoch: number;
    }>`
    SELECT a.sales_order_id,a.pending_version,a.maker_id,a.maker_session_id,a.maker_security_epoch
    FROM sales_order_approval_attempts a JOIN sales_orders o ON o.company_id=a.company_id AND o.id=a.sales_order_id
    WHERE a.company_id=${company} AND a.id=${attemptId}::uuid AND o.status='PENDING_APPROVAL' AND o.version_no=a.pending_version FOR SHARE OF a,o`.execute(
      trx,
    )
  ).rows[0];
  if (!row)
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Attempt tidak lagi terikat versi pesanan menunggu.',
    );
  const permit = Object.freeze({});
  permits.set(permit, {
    trx,
    company,
    order: row.sales_order_id,
    maker: row.maker_id,
    session: row.maker_session_id,
    epoch: row.maker_security_epoch,
    version: row.pending_version,
  });
  return permit;
}
export function verifySalesPendingRead(
  permit: SalesPendingReadPermit | undefined,
  trx: Trx,
  actor: ActorContext,
  order: string,
  version?: number,
) {
  const state = permit && permits.get(permit);
  if (
    !state ||
    state.trx !== trx ||
    state.company !== actor.companyId ||
    state.order !== order ||
    state.maker !== actor.userId ||
    state.session !== actor.sessionId ||
    state.epoch !== actor.securityEpoch ||
    (version !== undefined && state.version !== version)
  )
    throw new AppError(
      403,
      'FORBIDDEN',
      'Bukti pembacaan pending tidak sah untuk sesi/transaksi ini.',
    );
  return state;
}
