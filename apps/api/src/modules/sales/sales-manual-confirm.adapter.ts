import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { AppError } from '../../common/contracts.js';
import { manualProposalHash, freezeManualSnapshot } from '../pricing/manual-price.contract.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import { readSalesConfirmGrant, type SalesConfirmGrant } from './sales-confirm-authority.js';
import {
  SalesManualPriceService,
  SALES_MANUAL_SUBJECT,
  SALES_MANUAL_ACTION,
  type SalesManualProposalRow,
} from './sales-manual-price.service.js';
import { manualConfirmMaterial } from './sales-manual-confirm-material.js';

type Trx = Transaction<DatabaseSchema>;
type Application = {
  id: string;
  proposal_id: string;
  sales_order_id: string;
  order_version_before: number;
  order_version_after: number;
  snapshot_hash: string;
  approval_request_id: string | null;
  approval_action_id: string | null;
  applied_by: string;
  result_json: {
    proposal_id: string;
    order_id: string;
    version_no: number;
    manual_price_applied: boolean;
    approval_request_id: string | null;
    grand_total: string;
    discount_total: string;
  };
};
type Step = {
  step_no: number;
  approver_role_id: string;
  min_approvals: number;
  allow_self_approval: boolean;
};
type Approval = {
  id: string;
  subject_id: string;
  subject_version_no: number;
  requested_by: string;
  approval_policy_id: string;
  approval_policy_version_no: number;
  proposed_payload_json: unknown;
  policy_snapshot_json: { steps: Step[] };
  scope_type: string;
  scope_id: string | null;
};
type Action = {
  id: string;
  actor_id: string;
  actor_role_id: string;
  step_no: number;
  request_version_before: number;
  request_version_after: number;
  owner_direct: boolean;
};
const conflict = (text: string) => new AppError(409, 'VERSION_CONFLICT', text);

@Injectable()
export class SalesManualConfirmAdapter {
  constructor(@Inject(SalesManualPriceService) readonly service: SalesManualPriceService) {}
  async evaluate(grant: SalesConfirmGrant, trx: Trx) {
    const state = readSalesConfirmGrant(grant, trx),
      company = state.actor.companyId,
      id = state.orderId;
    const header = (
      await sql<{
        version_no: number;
      }>`SELECT version_no FROM sales_orders WHERE company_id=${company} AND id=${id}::uuid FOR SHARE`.execute(
        trx,
      )
    ).rows[0]!;
    const pending = (
      await sql`SELECT p.id FROM sales_manual_price_proposals p WHERE p.company_id=${company} AND p.sales_order_id=${id}::uuid
      AND p.order_version=${header.version_no} AND NOT EXISTS(SELECT 1 FROM sales_manual_price_applications a WHERE a.company_id=p.company_id AND a.proposal_id=p.id)`.execute(
        trx,
      )
    ).rows;
    if (pending.length)
      throw new AppError(
        409,
        'DEPENDENCY_UNAVAILABLE',
        'Pengajuan harga pada versi order ini belum diterapkan; selesaikan atau tinjau ulang draf.',
      );
    const applications = (
      await sql<Application>`SELECT id,proposal_id,sales_order_id,order_version_before,order_version_after,snapshot_hash,
      approval_request_id,approval_action_id,applied_by,result_json FROM sales_manual_price_applications WHERE company_id=${company} AND sales_order_id=${id}::uuid ORDER BY order_version_after DESC,id FOR SHARE`.execute(
        trx,
      )
    ).rows;
    const current = applications.filter((a) => a.order_version_after === header.version_no);
    if (current.length > 1) throw conflict('Penerapan harga versi order tidak tunggal.');
    if (!current.length) return null;
    const application = current[0]!,
      evaluated = await this.service.reevaluateAppliedForConfirmation(
        trx,
        grant,
        application.proposal_id,
      );
    const old = evaluated.proposal.snapshot_json,
      fresh = evaluated.snapshot;
    if (
      manualProposalHash(manualConfirmMaterial(old)) !==
      manualProposalHash(manualConfirmMaterial(fresh))
    )
      throw conflict(
        'Sumber harga, limit, alasan, lampiran atau rincian diskon berubah; tinjau pengajuan kembali.',
      );
    for (const [index, line] of fresh.lines.entries()) {
      const tax = fresh.totals.lines[index]!,
        discount = formatted(
          scaled(line.calculation.line_discount_amount, 2) +
            scaled(line.calculation.invoice_discount_allocated_amount, 2),
          2,
        );
      const persisted = (
        await sql<{
          list_price: string;
          minimum_price_snapshot: string;
          tax_amount: string;
          line_total: string;
        }>`SELECT list_price,minimum_price_snapshot,tax_amount,line_total FROM sales_order_items WHERE company_id=${company} AND sales_order_id=${id}::uuid AND id=${line.line_id}::uuid FOR SHARE`.execute(
          trx,
        )
      ).rows[0];
      if (
        !persisted ||
        line.current.selling_price !== line.proposed_price ||
        line.current.discount_amount !== discount ||
        persisted.list_price !== line.original.selling_price ||
        persisted.minimum_price_snapshot !== line.original.minimum_price ||
        persisted.tax_amount !== tax.tax_amount ||
        persisted.line_total !== tax.line_total
      )
        throw conflict('Nilai tersimpan tidak cocok dengan penerapan harga yang diperiksa ulang.');
    }
    const chain = [];
    let version = header.version_no;
    for (let count = 0; count <= applications.length; count++) {
      const matches = applications.filter((a) => a.order_version_after === version);
      if (!matches.length) break;
      if (matches.length !== 1) throw conflict('Rantai penerapan harga tidak tunggal.');
      const a = matches[0]!,
        p = await this.service.proposal(trx, state.actor, a.proposal_id);
      if (
        p.sales_order_id !== id ||
        a.sales_order_id !== id ||
        a.order_version_before !== p.order_version ||
        a.order_version_after !== a.order_version_before + 1 ||
        a.snapshot_hash !== p.snapshot_hash ||
        a.result_json.proposal_id !== p.id ||
        a.result_json.order_id !== id ||
        a.result_json.version_no !== a.order_version_after ||
        !a.result_json.manual_price_applied ||
        a.result_json.approval_request_id !== a.approval_request_id ||
        a.result_json.grand_total !== p.snapshot_json.totals.grand_total ||
        a.result_json.discount_total !== p.snapshot_json.totals.discount_total
      )
        throw conflict('Rantai snapshot/proposal/penerapan harga tidak cocok.');
      chain.push({
        application_id: a.id,
        proposal_id: p.id,
        order_version_before: a.order_version_before,
        order_version_after: a.order_version_after,
        snapshot_hash: p.snapshot_hash,
      });
      version = a.order_version_before;
    }
    const approval = await this.approval(grant, trx, application, evaluated.proposal);
    return freezeManualSnapshot({
      application_id: application.id,
      proposal_id: evaluated.proposal.id,
      proposal_snapshot_hash: evaluated.proposal.snapshot_hash,
      order_version_before: application.order_version_before,
      order_version_after: application.order_version_after,
      source_order_version: version,
      chain,
      approval,
      snapshot: fresh,
      reevaluation_hash: manualProposalHash(fresh),
    });
  }
  private async approval(
    grant: SalesConfirmGrant,
    trx: Trx,
    application: Application,
    proposal: SalesManualProposalRow,
  ) {
    const state = readSalesConfirmGrant(grant, trx),
      company = state.actor.companyId;
    if (!proposal.snapshot_json.approval_required) {
      if (
        application.approval_request_id ||
        application.approval_action_id ||
        application.applied_by !== proposal.created_by
      )
        throw conflict('Bukti penerapan biasa tidak cocok.');
      return null;
    }
    if (!application.approval_request_id || !application.approval_action_id)
      throw new AppError(
        409,
        'APPROVAL_REQUIRED',
        'Harga bawah minimum memerlukan bukti checker independen.',
      );
    const request = (
      await sql<Approval>`SELECT r.id,r.subject_id,r.subject_version_no,r.requested_by,r.approval_policy_id,r.approval_policy_version_no,
      r.proposed_payload_json,r.policy_snapshot_json,r.scope_type,r.scope_id FROM approval_requests r
      JOIN approval_policies p ON p.company_id=r.company_id AND p.id=r.approval_policy_id
      WHERE r.company_id=${company} AND r.id=${application.approval_request_id}::uuid AND r.status='APPROVED'
      AND r.subject_type=${SALES_MANUAL_SUBJECT} AND r.action_code=${SALES_MANUAL_ACTION}
      AND p.active AND p.deleted_at IS NULL AND p.version_no=r.approval_policy_version_no
      AND p.effective_from<=clock_timestamp() AND (p.effective_to IS NULL OR p.effective_to>clock_timestamp()) FOR SHARE OF r,p`.execute(
        trx,
      )
    ).rows[0];
    if (
      !request ||
      request.subject_id !== proposal.id ||
      request.subject_version_no !== proposal.order_version ||
      request.requested_by !== proposal.created_by ||
      request.scope_type !== 'COUNTER' ||
      request.scope_id !== state.context.counter_id ||
      manualProposalHash(request.proposed_payload_json) !==
        manualProposalHash({
          proposal_id: proposal.id,
          snapshot_hash: proposal.snapshot_hash,
          snapshot: proposal.snapshot_json,
        })
    )
      throw conflict('Persetujuan bawah minimum tidak lagi cocok dengan pengajuan dan policy.');
    const actions = (
      await sql<Action>`SELECT id,actor_id,actor_role_id,step_no,request_version_before,request_version_after,owner_direct FROM approval_actions
      WHERE company_id=${company} AND approval_request_id=${request.id}::uuid AND action='APPROVE' ORDER BY step_no,actor_id FOR SHARE`.execute(
        trx,
      )
    ).rows;
    const final = actions.find((a) => a.id === application.approval_action_id);
    if (
      !final ||
      final.actor_id !== application.applied_by ||
      (final.actor_id === proposal.created_by && !final.owner_direct) ||
      !request.policy_snapshot_json.steps.length
    )
      throw conflict('Action independen yang menerapkan harga tidak cocok.');
    const access = this.service.pricing.access,
      checkerIds = new Set<string>();
    for (const step of request.policy_snapshot_json.steps) {
      const matching = actions.filter(
        (a) => a.step_no === step.step_no && a.actor_role_id === step.approver_role_id,
      );
      if (
        step.allow_self_approval ||
        step.min_approvals < 1 ||
        matching.length < step.min_approvals
      )
        throw conflict('Step persetujuan bawah minimum tidak lengkap.');
      for (const action of matching) {
        if (
          (action.actor_id === proposal.created_by && !action.owner_direct) ||
          action.request_version_after !== action.request_version_before + 1
        )
          throw conflict('Independensi atau versi action tidak sah.');
        const user = (
          await sql`SELECT id FROM users WHERE company_id=${company} AND id=${action.actor_id}::uuid AND active AND account_status='ACTIVE' AND deleted_at IS NULL FOR SHARE`.execute(
            trx,
          )
        ).rows;
        const identity = { companyId: company, userId: action.actor_id };
        const roles = await access.roles(identity, trx),
          scopes = await access.scopes(identity, trx);
        if (
          !user.length ||
          !roles.some((r) => r.id === action.actor_role_id) ||
          !(await access.hasPermission(identity, 'sales.price.below_minimum.approve', trx)) ||
          !(await access.hasPermission(identity, 'approval.action.create', trx)) ||
          !access.isContextAllowed(
            scopes,
            company,
            state.context.branch_id,
            state.context.warehouse_id,
            state.context.counter_id,
          )
        )
          throw new AppError(
            403,
            'FORBIDDEN',
            'Hak atau scope checker bawah minimum berubah; persetujuan harus ditinjau kembali.',
          );
        checkerIds.add(action.actor_id);
      }
    }
    return {
      request_id: request.id,
      action_id: final.id,
      policy_id: request.approval_policy_id,
      policy_version_no: request.approval_policy_version_no,
      checker_ids: [...checkerIds].sort(),
    };
  }
}
