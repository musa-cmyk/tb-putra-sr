import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { authorizeSalesDraftGrant, type SalesPosContext } from './sales-draft-authority.js';
import { authorizeSalesManualPosOperation } from './sales-manual-pos-authority.js';
import { salesManualReasonModule } from './sales-manual-evidence-read.service.js';
import type {
  SalesManualPriceService,
  SalesManualEvaluation,
} from './sales-manual-price.service.js';
import type { SalesFileService } from './sales-file.service.js';

const uuid = z.string().uuid();
// DTO baca khusus Sales: tidak mengirim sumber minimum/limit ke kasir.
export class SalesManualWorkspaceService {
  constructor(
    readonly manual: SalesManualPriceService,
    readonly files?: SalesFileService,
  ) {}

  async ownProposal(actor: ActorContext, id: string, context: SalesPosContext, expected: number) {
    return this.manual.db.transaction().execute(async (trx) => {
      const row = await this.manual.proposal(trx, actor, uuid.parse(id));
      await authorizeSalesManualPosOperation(
        trx,
        actor,
        this.manual.pricing.access,
        this.manual.runtime,
        context,
        'PRICE_OVERRIDE',
      );
      if (
        row.created_by !== actor.userId ||
        row.maker_session_id !== actor.sessionId ||
        row.maker_security_epoch !== actor.securityEpoch
      )
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Proposal tidak tersedia.');
      if (
        row.branch_id !== context.branch_id ||
        row.warehouse_id !== context.warehouse_id ||
        row.counter_id !== context.counter_id
      )
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Proposal tidak tersedia dalam konteks ini.');
      if (row.order_version !== expected)
        throw new AppError(409, 'VERSION_CONFLICT', 'Versi proposal tidak sesuai.');
      return this.manual.safe(row);
    });
  }

  async context(actor: ActorContext, id: string, context: SalesPosContext) {
    return this.manual.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        uuid.parse(id);
        await authorizeSalesManualPosOperation(
          trx,
          actor,
          this.manual.pricing.access,
          this.manual.runtime,
          context,
          'PRICE_OVERRIDE',
        );
        await authorizeSalesDraftGrant(
          trx,
          actor,
          this.manual.pricing.access,
          this.manual.runtime,
          context,
          id,
          true,
        );
        const order = (
          await sql<{
            id: string;
            document_no: string;
            version_no: number;
            discount_total: string;
          }>`SELECT id,document_no,version_no,discount_total FROM sales_orders WHERE company_id=${actor.companyId} AND id=${id}::uuid FOR SHARE`.execute(
            trx,
          )
        ).rows[0]!;
        const lines = (
          await sql<{
            id: string;
            line_no: number;
            sku: string;
            product_name: string;
            unit_code: string;
            qty: string;
            selling_price: string;
            discount_amount: string;
          }>`SELECT l.id,l.line_no,s.sku,p.name product_name,u.code unit_code,l.qty,l.selling_price,l.discount_amount FROM sales_order_items l
        JOIN product_skus s ON s.company_id=l.company_id AND s.id=l.sku_id JOIN products p ON p.company_id=s.company_id AND p.id=s.product_id JOIN units u ON u.company_id=l.company_id AND u.id=l.unit_id
        WHERE l.company_id=${actor.companyId} AND l.sales_order_id=${id}::uuid ORDER BY l.line_no`.execute(
            trx,
          )
        ).rows;
        const applied = (
          await sql<{
            snapshot_json: SalesManualEvaluation;
          }>`SELECT p.snapshot_json FROM sales_manual_price_applications a JOIN sales_manual_price_proposals p ON p.company_id=a.company_id AND p.id=a.proposal_id WHERE a.company_id=${actor.companyId} AND a.sales_order_id=${id}::uuid AND a.order_version_after=${order.version_no}`.execute(
            trx,
          )
        ).rows[0];
        if (
          !applied &&
          (order.discount_total !== '0.00' || lines.some((line) => line.discount_amount !== '0.00'))
        )
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Rincian diskon belum mempunyai bukti canonical.',
          );
        const reasons = (
          await sql<{
            id: string;
            name: string;
            requires_note: boolean;
            requires_attachment: boolean;
          }>`SELECT id,name,requires_note,requires_attachment FROM reason_codes WHERE company_id=${actor.companyId} AND module=${salesManualReasonModule} AND active AND deleted_at IS NULL ORDER BY name,id`.execute(
            trx,
          )
        ).rows;
        return {
          id: order.id,
          document_no: order.document_no,
          version_no: order.version_no,
          lines: lines.map((line) => ({
            id: line.id,
            line_no: line.line_no,
            sku: line.sku,
            product_name: line.product_name,
            unit_code: line.unit_code,
            qty: line.qty,
            selling_price: line.selling_price,
            line_discount_amount:
              applied?.snapshot_json.lines.find((saved) => saved.line_id === line.id)?.calculation
                .line_discount_amount ?? '0.00',
          })),
          invoice_discount_amount:
            applied?.snapshot_json.calculation.invoice_discount_total ?? '0.00',
          reasons,
          attachment_selection_available: Boolean(
            this.files?.files.enabled &&
            (await this.manual.pricing.access.hasPermission(actor, 'attachment.create', trx)) &&
            (await this.manual.pricing.access.hasPermission(actor, 'attachment.read', trx)),
          ),
          usable_for_sale: false as const,
          final_authorized_price: null,
        };
      });
  }
}
