import { Inject, Injectable } from '@nestjs/common';
import type { Database, JsonValue } from '@tbpsr/database';
import { sql } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import {
  ApprovalRequestService,
  type ApprovalRequestCreated,
} from '../approvals/approval-request.service.js';
import {
  SKU_UNIT_CREATE_ACTION,
  SKU_UNIT_DEACTIVATE_ACTION,
  SKU_UNIT_PAYLOAD_SCHEMA_VERSION,
  SKU_UNIT_SUBJECT_TYPE,
  SKU_UNIT_SUPERSEDE_ACTION,
} from './sku-unit-approval.adapter.js';

export interface ConversionProposalInput {
  unit_id: string;
  conversion_to_base: string;
  allow_sales: boolean;
  allow_purchase: boolean;
  effective_from: string;
  effective_to?: string | null | undefined;
  expected_version: number;
  supersedes_approval_request_id?: string | null | undefined;
}

interface CurrentRevision {
  id: string;
  company_id: string;
  sku_id: string;
  unit_id: string;
  conversion_to_base: string;
  allow_sales: boolean;
  allow_purchase: boolean;
  revision_no: number;
  effective_from: Date;
  effective_to: Date | null;
  active: boolean;
}

interface ConversionReadRow {
  id: string;
  unit_id: string;
  unit_code: string;
  unit_name: string;
  barcode: string | null;
  conversion_to_base: string;
  revision_no: number;
  effective_from: Date | string;
  effective_to: Date | string | null;
  supersedes_sku_unit_id: string | null;
  active: boolean;
  allow_sales: boolean;
  allow_purchase: boolean;
  version_no: number;
  currently_effective: boolean;
}

interface PendingRow {
  id: string;
  document_no: string;
  status: string;
  version_no: number;
  action_code: string;
  requested_at: Date;
  expires_at: Date | null;
  proposed_payload_json: JsonValue;
}

@Injectable()
export class SkuUnitConversionService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly approvals: ApprovalRequestService,
  ) {}

  async lineage(companyId: string, skuId: string): Promise<Record<string, JsonValue>> {
    const sku = await sql<{ id: string; sku: string; base_unit_id: string; version_no: number }>`
      SELECT id,sku,base_unit_id,version_no FROM product_skus
      WHERE company_id=${companyId} AND id=${skuId} AND deleted_at IS NULL
    `.execute(this.db);
    const subject = sku.rows[0];
    if (!subject) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    const revisions = await sql<ConversionReadRow>`SELECT su.id,su.unit_id,u.code AS unit_code,
      u.name AS unit_name,su.barcode,su.conversion_to_base,su.revision_no,su.effective_from,su.effective_to,
      su.supersedes_sku_unit_id,su.active,su.allow_sales,su.allow_purchase,su.version_no,
      (su.active=true AND su.effective_from<=now() AND (su.effective_to IS NULL OR su.effective_to>now())) AS currently_effective
      FROM sku_units su JOIN units u ON u.company_id=su.company_id AND u.id=su.unit_id
      WHERE su.company_id=${companyId} AND su.sku_id=${skuId} AND su.deleted_at IS NULL
      ORDER BY u.code,su.revision_no`.execute(this.db);
    const pending = await sql<PendingRow>`SELECT id,document_no,status,version_no,action_code,
      requested_at,expires_at,proposed_payload_json FROM approval_requests
      WHERE company_id=${companyId} AND subject_type=${SKU_UNIT_SUBJECT_TYPE}
        AND subject_id=${skuId} AND status IN ('PENDING','IN_REVIEW')
      ORDER BY requested_at,id`.execute(this.db);
    return {
      sku: {
        id: subject.id,
        sku: subject.sku,
        base_unit_id: subject.base_unit_id,
        version_no: subject.version_no,
      },
      revisions: revisions.rows.map((row) => this.serialize(row)),
      pending: pending.rows.map((row) => {
        const proposal = row.proposed_payload_json as Record<string, JsonValue>;
        return {
          approval_request_id: row.id,
          document_no: row.document_no,
          status: row.status,
          version_no: row.version_no,
          action_code: row.action_code,
          requested_at: row.requested_at.toISOString(),
          expires_at: row.expires_at?.toISOString() ?? null,
          proposed_change: {
            change_kind: proposal.change_kind ?? null,
            unit_id: proposal.unit_id ?? null,
            conversion_to_base: proposal.conversion_to_base ?? null,
            allow_sales: proposal.allow_sales ?? null,
            allow_purchase: proposal.allow_purchase ?? null,
            effective_from: proposal.effective_from ?? null,
            effective_to: proposal.effective_to ?? null,
          },
        };
      }),
    };
  }

  proposeCreate(
    actor: ActorContext,
    key: string,
    skuId: string,
    input: ConversionProposalInput,
  ): Promise<ApprovalRequestCreated> {
    return this.approvals.create(actor, key, {
      subjectType: SKU_UNIT_SUBJECT_TYPE,
      subjectId: skuId,
      actionCode: SKU_UNIT_CREATE_ACTION,
      payloadSchemaVersion: SKU_UNIT_PAYLOAD_SCHEMA_VERSION,
      expectedSubjectVersion: input.expected_version,
      proposedPayload: {
        unit_id: input.unit_id,
        current_sku_unit_id: null,
        conversion_to_base: input.conversion_to_base,
        allow_sales: input.allow_sales,
        allow_purchase: input.allow_purchase,
        effective_from: input.effective_from,
        effective_to: input.effective_to ?? null,
      },
      supersedesApprovalRequestId: input.supersedes_approval_request_id ?? null,
    });
  }

  async proposeSupersede(
    actor: ActorContext,
    key: string,
    skuUnitId: string,
    input: Omit<ConversionProposalInput, 'unit_id'>,
  ): Promise<ApprovalRequestCreated> {
    const current = await this.current(actor.companyId, skuUnitId);
    return this.approvals.create(actor, key, {
      subjectType: SKU_UNIT_SUBJECT_TYPE,
      subjectId: current.sku_id,
      actionCode: SKU_UNIT_SUPERSEDE_ACTION,
      payloadSchemaVersion: SKU_UNIT_PAYLOAD_SCHEMA_VERSION,
      expectedSubjectVersion: input.expected_version,
      proposedPayload: {
        unit_id: current.unit_id,
        current_sku_unit_id: current.id,
        conversion_to_base: input.conversion_to_base,
        allow_sales: input.allow_sales,
        allow_purchase: input.allow_purchase,
        effective_from: input.effective_from,
        effective_to: input.effective_to ?? null,
      },
      supersedesApprovalRequestId: input.supersedes_approval_request_id ?? null,
    });
  }

  async proposeDeactivate(
    actor: ActorContext,
    key: string,
    skuUnitId: string,
    input: {
      effective_from: string;
      expected_version: number;
      supersedes_approval_request_id?: string | null | undefined;
    },
  ): Promise<ApprovalRequestCreated> {
    const current = await this.current(actor.companyId, skuUnitId);
    return this.approvals.create(actor, key, {
      subjectType: SKU_UNIT_SUBJECT_TYPE,
      subjectId: current.sku_id,
      actionCode: SKU_UNIT_DEACTIVATE_ACTION,
      payloadSchemaVersion: SKU_UNIT_PAYLOAD_SCHEMA_VERSION,
      expectedSubjectVersion: input.expected_version,
      proposedPayload: {
        unit_id: current.unit_id,
        current_sku_unit_id: current.id,
        conversion_to_base: current.conversion_to_base,
        allow_sales: current.allow_sales,
        allow_purchase: current.allow_purchase,
        effective_from: input.effective_from,
        effective_to: null,
      },
      supersedesApprovalRequestId: input.supersedes_approval_request_id ?? null,
    });
  }

  private async current(companyId: string, id: string): Promise<CurrentRevision> {
    const result = await sql<CurrentRevision>`SELECT id,company_id,sku_id,unit_id,
      conversion_to_base,allow_sales,allow_purchase,revision_no,effective_from,effective_to,active
      FROM sku_units WHERE company_id=${companyId} AND id=${id} AND deleted_at IS NULL
        AND effective_to IS NULL AND active=true`.execute(this.db);
    const row = result.rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return row;
  }

  private serialize(row: ConversionReadRow): Record<string, JsonValue> {
    return Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value instanceof Date ? value.toISOString() : value,
      ]),
    );
  }
}
