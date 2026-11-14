import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { z } from 'zod';
import { AppError } from '../../common/contracts.js';

export type SalesCustomerBinding = Readonly<{
  id: string;
  version_no: number;
  customer_type_id: string;
  customer_type_version_no: number;
}>;
// Port internal: caller harus lebih dahulu mempunyai otoritas Sales terikat transaksi/order.
// Tidak membaca profil kredit, kontak, saldo atau memberikan izin Master.
export async function readSalesCustomerBinding(
  trx: Transaction<DatabaseSchema>,
  company: string,
  rawId: string | null,
): Promise<SalesCustomerBinding | null> {
  if (rawId === null) return null;
  const id = z.string().uuid().parse(rawId).toLowerCase();
  const row = (
    await sql<SalesCustomerBinding>`SELECT c.id,c.version_no,c.customer_type_id,t.version_no customer_type_version_no FROM customers c JOIN customer_types t ON t.company_id=c.company_id AND t.id=c.customer_type_id WHERE c.company_id=${company} AND c.id=${id}::uuid AND c.active AND c.deleted_at IS NULL AND t.active AND t.deleted_at IS NULL FOR SHARE OF c,t`.execute(
      trx,
    )
  ).rows[0];
  if (!row)
    throw new AppError(
      404,
      'RESOURCE_NOT_FOUND',
      'Pelanggan atau tipe pelanggan tidak aktif/tidak tersedia dalam perusahaan ini.',
    );
  return Object.freeze({ ...row });
}
