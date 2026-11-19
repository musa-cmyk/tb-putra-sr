import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { DatabaseSchema } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { AuditService } from '../audit/audit.service.js';

interface Sequence {
  id: string;
  branch_id: string | null;
  prefix_template: string;
  period_pattern: string;
  last_value: string;
}

/**
 * SETUP-01 (DEMO-B3d): a numbering template has exactly one sequence token — {SEQ} or the
 * zero-padded {SEQ:n} (n = 1..19) — and otherwise only {BR} and {PERIOD}; no control characters.
 */
export function isSupportedNumberTemplate(template: string): boolean {
  return (
    (template.match(/\{SEQ(?::(?:[1-9]|1[0-9]))?\}/gu) ?? []).length === 1 &&
    !/\{(?!SEQ(?::(?:[1-9]|1[0-9]))?\}|BR\}|PERIOD\})/u.test(template) &&
    // eslint-disable-next-line no-control-regex -- deliberately rejects control characters
    !/[\u0000-\u001f\u007f]/u.test(template)
  );
}

/** SETUP-01 (DEMO-B3b): document types whose numbering an administrator may propose. */
export const PROPOSABLE_DOCUMENT_TYPES = [
  'PAYMENT_RECEIPT',
  'CASH_SESSION',
  'PURCHASE_ORDER',
  'GOODS_RECEIPT',
  'GOODS_RECEIPT_REVERSAL',
] as const;
export type ProposableDocumentType = (typeof PROPOSABLE_DOCUMENT_TYPES)[number];

export function renderDocumentNumber(
  template: string,
  value: string,
  branch: string,
  period: string,
): string {
  // {SEQ} or zero-padded {SEQ:n} (n = 1..19; SIP-03 uses {SEQ:4}).
  const sequenceToken = /\{SEQ(?::([1-9]|1[0-9]))?\}/gu;
  if (
    !/\{SEQ(?::(?:[1-9]|1[0-9]))?\}/u.test(template) ||
    /\{(?!SEQ(?::(?:[1-9]|1[0-9]))?\}|BR\}|PERIOD\})/u.test(template)
  ) {
    throw new AppError(409, 'STATE_CONFLICT', 'Document sequence template is unsupported');
  }
  const number = template
    .replace(sequenceToken, (_token, width?: string) =>
      width ? value.padStart(Number(width), '0') : value,
    )
    .replaceAll('{BR}', branch)
    .replaceAll('{PERIOD}', period);
  if (!number.trim() || number.length > 96)
    throw new AppError(409, 'STATE_CONFLICT', 'Document sequence format is invalid');
  return number;
}

@Injectable()
export class DocumentNumberService {
  constructor(private readonly audit: AuditService) {}

  async allocate(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    branchId: string,
    documentType: string,
    documentId: string,
    format?: { sequenceScope: 'COMPANY'; template: string; period: 'NONE'; minimumDigits: number },
  ): Promise<string> {
    // Serialize replacement configurations as well as allocations on the same row.
    // Company fallback sequences share this lock across all branches.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`f4-number:${actor.companyId}:${documentType}`},0))`.execute(
      trx,
    );
    const result =
      await sql<Sequence>`SELECT id,branch_id,prefix_template,period_pattern,last_value::text
      FROM document_sequences WHERE company_id=${actor.companyId} AND document_type=${documentType}
        AND (branch_id=${branchId} OR branch_id IS NULL) AND active AND deleted_at IS NULL
        AND effective_from<=now() AND (effective_to IS NULL OR effective_to>now())
      ORDER BY (branch_id IS NOT NULL) DESC FOR UPDATE`.execute(trx);
    const preferred = result.rows.filter((row) => row.branch_id === branchId);
    const candidates = preferred.length ? preferred : result.rows;
    if (candidates.length !== 1)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'No unambiguous effective document sequence applies',
      );
    const sequence = candidates[0]!;
    if (
      format &&
      (sequence.branch_id !== null ||
        sequence.prefix_template !== format.template ||
        sequence.period_pattern !== format.period ||
        !Number.isSafeInteger(format.minimumDigits) ||
        format.minimumDigits < 1 ||
        format.minimumDigits > 19)
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Document sequence does not match the approved format',
      );
    if (
      !['NONE', 'YYYY', 'YYYYMM'].includes(sequence.period_pattern) ||
      (sequence.period_pattern !== 'NONE' && !sequence.prefix_template.includes('{PERIOD}'))
    ) {
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Resetting document sequence requires an explicit period in its format',
      );
    }
    const context = await sql<{ code: string; year: string; month: string }>`SELECT code,
      to_char(now() AT TIME ZONE 'Asia/Jakarta','YYYY') AS year,
      to_char(now() AT TIME ZONE 'Asia/Jakarta','YYYYMM') AS month
      FROM branches WHERE company_id=${actor.companyId} AND id=${branchId} AND active AND deleted_at IS NULL`.execute(
      trx,
    );
    const branch = context.rows[0];
    if (!branch) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Branch not found');
    const period =
      sequence.period_pattern === 'NONE'
        ? 'NONE'
        : sequence.period_pattern === 'YYYY'
          ? branch.year
          : branch.month;
    const prior = await sql<{
      value: string;
    }>`SELECT coalesce(max(a.allocated_value),0)::text AS value FROM document_number_allocations a
      JOIN document_sequences s ON s.company_id=a.company_id AND s.id=a.sequence_id
      WHERE a.company_id=${actor.companyId} AND a.document_type=${documentType} AND a.period_key=${period}
        AND s.branch_id IS NOT DISTINCT FROM ${sequence.branch_id}::uuid`.execute(trx);
    const next = (
      BigInt(prior.rows[0]!.value) + 1n >
      (sequence.period_pattern === 'NONE' ? BigInt(sequence.last_value) + 1n : 1n)
        ? BigInt(prior.rows[0]!.value) + 1n
        : sequence.period_pattern === 'NONE'
          ? BigInt(sequence.last_value) + 1n
          : 1n
    ).toString();
    const allocation = await sql<{
      last_value: string;
    }>`INSERT INTO document_sequence_periods(company_id,sequence_id,period_key,last_value)
      VALUES(${actor.companyId},${sequence.id},${period},${next}::bigint)
      ON CONFLICT(company_id,sequence_id,period_key) DO UPDATE SET last_value=greatest(document_sequence_periods.last_value+1,${next}::bigint)
      RETURNING last_value::text`.execute(trx);
    const value = allocation.rows[0]!.last_value;
    const number = renderDocumentNumber(
      sequence.prefix_template,
      format ? value.padStart(format.minimumDigits, '0') : value,
      branch.code,
      period,
    );
    await sql`UPDATE document_sequences SET last_value=${value}::bigint,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
      WHERE company_id=${actor.companyId} AND id=${sequence.id}`.execute(trx);
    await sql`INSERT INTO document_number_allocations(id,company_id,sequence_id,document_type,document_id,document_no,period_key,allocated_value,actor_id)
      VALUES(${randomUUID()},${actor.companyId},${sequence.id},${documentType},${documentId},${number},${period},${value}::bigint,${actor.userId})`.execute(
      trx,
    );
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'document.number.allocated',
      entityType: 'document_sequence',
      entityId: sequence.id,
      requestId: actor.requestId,
      branchId,
      after: {
        document_type: documentType,
        document_id: documentId,
        document_no: number,
        period,
        value,
      },
    });
    return number;
  }
}
