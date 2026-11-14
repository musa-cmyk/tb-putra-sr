import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type { AccessPolicyService } from '../identity-access/access-policy.service.js';
import {
  verifyAttachmentEvidence,
  UnavailableAttachmentEvidence,
  type AttachmentEvidencePort,
  type AttachmentMetadata,
} from '../files-reporting/attachment-evidence.js';
import { freezeManualSnapshot, manualProposalHash } from '../pricing/manual-price.contract.js';
import { SalesDraftLineReadService } from './sales-draft-line-read.service.js';
import type { SalesPosContext } from './sales-draft-authority.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';

import type { SalesPendingReadPermit } from './sales-pending-read-permit.js';

export const salesManualReasonModule = 'sales.price';
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const inputSchema = z
  .object({
    order_id: uuid,
    line_id: uuid,
    expected_order_version: z.number().int().min(1).max(2147483647),
    reason_code_id: uuid,
    note: z.string().trim().max(1000).nullable(),
    attachment_ids: z.array(uuid),
  })
  .strict();
export type SalesPriceAttachmentRow = AttachmentMetadata & {
  id: string;
  version_no: number;
  owning_type: string | null;
  owning_id: string | null;
  deleted_at: Date | null;
};

// Metadata/fakta dari server; bukan pernyataan CLEAN dari JSON client.
export async function inspectSalesPriceAttachment(
  row: SalesPriceAttachmentRow,
  company: string,
  order: string,
  port: AttachmentEvidencePort,
) {
  if (
    row.company_id !== company ||
    row.owning_type !== 'sales_order' ||
    row.owning_id !== order ||
    row.deleted_at !== null
  )
    throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Lampiran tidak tersedia pada order ini.');
  const verified = await verifyAttachmentEvidence(row, port);
  return Object.freeze({
    attachment_id: row.id,
    attachment_version: row.version_no,
    owning_type: 'sales_order' as const,
    owning_id: order,
    ...verified,
  });
}

// Snapshot pembacaan SB-01/04. Tidak membuat proposal/approval atau memberi izin
// override. Command lanjutan tetap memerlukan izin manual, limit dan F0-B yang sah.
export class SalesManualEvidenceReadService {
  private readonly lines: SalesDraftLineReadService;
  constructor(
    private readonly access: AccessPolicyService,
    runtime = new SalesDraftRuntime(),
    private readonly files: AttachmentEvidencePort = new UnavailableAttachmentEvidence(),
  ) {
    this.lines = new SalesDraftLineReadService(access, runtime);
  }
  async readWithinTransaction(
    actor: ActorContext,
    raw: unknown,
    context: SalesPosContext,
    trx: Transaction<DatabaseSchema>,
    pendingRead?: SalesPendingReadPermit,
  ) {
    const input = inputSchema.parse(raw);
    if (new Set(input.attachment_ids).size !== input.attachment_ids.length)
      throw AppError.validation(
        'attachment_ids',
        'DUPLICATE_ATTACHMENT',
        'Lampiran tidak boleh duplikat.',
      );
    const bound = await this.lines.bindWithinTransaction(
      actor,
      {
        order_id: input.order_id,
        line_id: input.line_id,
        expected_order_version: input.expected_order_version,
      },
      context,
      trx,
      pendingRead,
    );
    const reason = (
      await sql<{
        id: string;
        version_no: number;
        module: string;
        code: string;
        requires_note: boolean;
        requires_attachment: boolean;
      }>`SELECT id,version_no,module,code,requires_note,requires_attachment FROM reason_codes
       WHERE company_id=${actor.companyId} AND id=${input.reason_code_id}::uuid AND module=${salesManualReasonModule}
       AND active AND deleted_at IS NULL FOR SHARE`.execute(trx)
    ).rows[0];
    if (!reason)
      throw AppError.validation(
        'reason_code_id',
        'INVALID_REASON',
        'Alasan aktif untuk perubahan harga pada perusahaan ini diperlukan.',
      );
    const note = input.note || null;
    if (reason.requires_note && !note)
      throw AppError.validation('note', 'REQUIRED', 'Catatan alasan wajib diisi.');
    if (reason.requires_attachment && !input.attachment_ids.length)
      throw AppError.validation(
        'attachment_ids',
        'REQUIRED',
        'Alasan ini memerlukan lampiran yang sudah diperiksa.',
      );
    const attachments = [];
    if (
      input.attachment_ids.length &&
      !(await this.access.hasPermission(actor, 'attachment.read', trx))
    )
      throw new AppError(403, 'FORBIDDEN', 'Izin baca lampiran dan scope order diperlukan.');
    for (const id of input.attachment_ids.toSorted()) {
      const row = (
        await sql<SalesPriceAttachmentRow>`SELECT id,company_id,version_no,storage_key,file_name,mime_type,
        byte_size,sha256,classification,owning_type,owning_id,deleted_at FROM attachments
        WHERE company_id=${actor.companyId} AND id=${id}::uuid FOR SHARE`.execute(trx)
      ).rows[0];
      if (!row)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Lampiran tidak tersedia pada order ini.');
      attachments.push(
        await inspectSalesPriceAttachment(row, actor.companyId, input.order_id, this.files),
      );
    }
    // Port berkas melakukan I/O; baca/otorisasi ulang sebelum membekukan bukti.
    const current = await this.lines.readWithinTransaction(actor, bound.token, trx);
    const snapshot = {
      schema_version: 1,
      company_id: actor.companyId,
      order_id: input.order_id,
      line_id: input.line_id,
      observed_order_version: current.facts.observed_order_version,
      version_binding: 'ORDER_VERSION' as const,
      reason,
      note,
      attachments,
      line_read_fingerprint: current.read_fingerprint,
      usable_for_sale: false as const,
      final_authorized_price: null,
    };
    return freezeManualSnapshot({
      ...snapshot,
      evidence_fingerprint: manualProposalHash(snapshot),
    });
  }
}
