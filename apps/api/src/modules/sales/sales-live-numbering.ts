import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import type { ActorContext } from '../../common/contracts.js';
import type { DocumentNumberService } from '../purchasing/document-number.service.js';
import type { SalesRuntimeMode } from './sales-draft-runtime.js';

type Trx = Transaction<DatabaseSchema>;
type DemoFormat = Parameters<DocumentNumberService['allocate']>[5];

/** SIP-03: {PREFIX}/{KODE_CABANG}/{YYYYMM}/{0001}, counted per branch, reset monthly. */
export const salesLiveTemplate = (prefix: string) => `${prefix}/{BR}/{PERIOD}/{SEQ:4}`;

/**
 * Allocates a sales document number. DEMO keeps its approved company format; LIVE derives the
 * branch sequence from the approved activation (SIP-05), creating or replacing the branch row
 * when the activation prefix differs. Used sequences are never edited, only superseded.
 */
export async function allocateSalesNumber(
  trx: Trx,
  actor: ActorContext,
  numbers: DocumentNumberService,
  mode: SalesRuntimeMode,
  branchId: string,
  documentType: 'SALES_ORDER' | 'SALES_INVOICE',
  documentId: string,
  demoFormat: DemoFormat,
) {
  if (mode.kind === 'DEMO')
    return numbers.allocate(trx, actor, branchId, documentType, documentId, demoFormat);
  const template = salesLiveTemplate(
    documentType === 'SALES_ORDER' ? mode.activation.order_prefix : mode.activation.invoice_prefix,
  );
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`f4-number:${actor.companyId}:${documentType}`},0))`.execute(
    trx,
  );
  const current = (
    await sql<{
      id: string;
      prefix_template: string;
      period_pattern: string;
    }>`SELECT id,prefix_template,period_pattern FROM document_sequences
      WHERE company_id=${actor.companyId} AND branch_id=${branchId}::uuid AND document_type=${documentType}
        AND active AND deleted_at IS NULL FOR UPDATE`.execute(trx)
  ).rows[0];
  if (current && (current.prefix_template !== template || current.period_pattern !== 'YYYYMM')) {
    await sql`UPDATE document_sequences SET active=false,effective_to=greatest(clock_timestamp(),effective_from+interval '1 millisecond'),
        version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
      WHERE company_id=${actor.companyId} AND id=${current.id}::uuid`.execute(trx);
  }
  if (!current || current.prefix_template !== template || current.period_pattern !== 'YYYYMM')
    await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,
        period_pattern,reset_policy,last_value,effective_from,created_by)
      VALUES(${randomUUID()},${actor.companyId},${branchId}::uuid,${documentType},${template},
        'YYYYMM','MONTHLY',0,now(),${actor.userId})`.execute(trx);
  return numbers.allocate(trx, actor, branchId, documentType, documentId);
}
