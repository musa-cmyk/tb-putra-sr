import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type { AccessPolicyService } from '../identity-access/access-policy.service.js';
import {
  authorizeSalesDraftGrant,
  parseSalesPosContext,
  type SalesPosContext,
} from './sales-draft-authority.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import { calculateSalesDiscounts } from './sales-discount-calculation.js';

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const inputSchema = z
  .object({ order_id: uuid, expected_order_version: z.number().int().min(1).max(2147483647) })
  .strict();

// Bagian pertama SB-01/05. Tidak menerima harga/diskon atau total dari caller;
// LOCAL024 existing tetap profil tanpa diskon/fee/override. Kalkulator positif
// tersedia internal untuk provider/command lanjutan, bukan aktivasi DRAFT baru.
export class SalesDraftDiscountReadService {
  constructor(
    private readonly access: AccessPolicyService,
    private readonly runtime = new SalesDraftRuntime(),
  ) {}

  async readWithinTransaction(
    actor: ActorContext,
    raw: unknown,
    rawContext: SalesPosContext,
    trx: Transaction<DatabaseSchema>,
  ) {
    const input = inputSchema.parse(raw),
      context = parseSalesPosContext(rawContext);
    await authorizeSalesDraftGrant(
      trx,
      actor,
      this.access,
      this.runtime,
      context,
      input.order_id,
      true,
    );
    const header = (
      await sql<{
        version_no: number;
        currency_code: string;
        subtotal: string;
        discount_total: string;
        fee_total: string;
      }>`SELECT version_no,currency_code,subtotal,discount_total,fee_total FROM sales_orders
       WHERE company_id=${actor.companyId} AND id=${input.order_id}::uuid FOR SHARE`.execute(trx)
    ).rows[0]!;
    if (header.version_no !== input.expected_order_version)
      throw new AppError(409, 'VERSION_CONFLICT', 'Order berubah; hitung ulang seluruh pengajuan.');
    const rows = (
      await sql<{
        line_id: string;
        line_no: number;
        qty: string;
        selling_price: string;
        line_discount_amount: string;
      }>`SELECT id line_id,line_no,qty,selling_price,discount_amount line_discount_amount FROM sales_order_items
       WHERE company_id=${actor.companyId} AND sales_order_id=${input.order_id}::uuid ORDER BY line_no FOR SHARE`.execute(
        trx,
      )
    ).rows;
    if (
      header.currency_code !== 'IDR' ||
      header.discount_total !== '0.00' ||
      header.fee_total !== '0.00' ||
      rows.some((line) => line.line_discount_amount !== '0.00')
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Profil DRAFT LOCAL024 saat ini harus benar-benar tanpa diskon dan fee.',
      );
    const result = calculateSalesDiscounts({
      company_id: actor.companyId,
      order_id: input.order_id,
      expected_order_version: header.version_no,
      lines: rows,
      invoice_discount_amount: '0.00',
    });
    if (result.subtotal !== header.subtotal)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Subtotal tersimpan tidak cocok dengan fakta canonical.',
      );
    return result;
  }
}
