import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, type ActorContext } from '../src/common/contracts.js';
import type { StockAdjustmentResult } from '../src/modules/inventory/stock-adjustment.service.js';
import type { ApprovalActionRecorded } from '../src/modules/approvals/approval-action.service.js';
import { InventoryReconciliationRuntime } from '../src/modules/inventory-reconciliation/reconciliation.runtime.js';
import {
  postAud01StockFixture,
  type Aud01FixtureServices,
  type FixtureReceipt,
} from './fixtures/aud01-stock-fixture.js';

const id = (n: number) => `6b000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const maker: ActorContext = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 2,
  requestId: id(4),
};
const checker: ActorContext = { ...maker, userId: id(5), sessionId: id(6), requestId: id(7) };
const adjustment = id(10),
  approval = id(11),
  branch = id(12),
  warehouse = id(13),
  date = '2026-11-02T00:00:00.000Z';
const command = {
  warehouse_id: warehouse,
  adjustment_type: 'LAB',
  reason_code_id: id(14),
  lines: [
    { sku_id: id(15), stock_location_id: id(16), sku_unit_id: id(17), quantity_delta: '2.0000' },
  ],
};
const keys = {
  create: 'aud01-A-create',
  submit: 'aud01-A-submit',
  approve: 'aud01-A-approve',
  post: 'aud01-A-post',
};
function doc(status: StockAdjustmentResult['status'], version: number): StockAdjustmentResult {
  return {
    id: adjustment,
    company_id: maker.companyId,
    branch_id: branch,
    warehouse_id: warehouse,
    document_no: 'SYNTHETIC-AUD01',
    adjustment_type: 'LAB',
    reason_code_id: command.reason_code_id,
    approval_request_id: status === 'DRAFT' ? null : approval,
    approval_status:
      status === 'DRAFT' ? null : status === 'PENDING_APPROVAL' ? 'PENDING' : 'APPROVED',
    effective_workflow_label: status,
    inventory_posting_id: status === 'POSTED' ? id(18) : null,
    notes: null,
    status,
    correlation_id: id(19),
    submitted_at: null,
    submitted_by: null,
    posted_at: status === 'POSTED' ? date : null,
    posted_by: status === 'POSTED' ? maker.userId : null,
    cancelled_at: null,
    cancelled_by: null,
    version_no: version,
    created_at: date,
    created_by: maker.userId,
    updated_at: date,
    updated_by: maker.userId,
    lines: [{ id: id(20), ...command.lines[0]!, qty_delta_base: '2.0000' }],
  };
}
function approved(): ApprovalActionRecorded {
  return {
    action: {
      id: id(21),
      approval_request_id: approval,
      step_no: 1,
      actor_id: checker.userId,
      actor_role_id: id(22),
      action: 'APPROVE',
      comment: null,
      scope_type: 'WAREHOUSE',
      scope_id: warehouse,
      occurred_at: date,
      request_version_before: 7,
      request_version_after: 8,
    },
    approval: {
      id: approval,
      document_no: 'SYNTHETIC-APPROVAL',
      status: 'APPROVED',
      version_no: 8,
      current_step_no: 1,
      current_approver_role_id: null,
      step_started_at: date,
      sla_due_at: null,
      decision_at: date,
    },
    subject: { id: adjustment, status: 'APPROVED', version_no: 13 },
    correlation_id: id(19),
  };
}
let services: Aud01FixtureServices, receipts: FixtureReceipt[];
const journal = async (receipt: FixtureReceipt) => {
  receipts.push(receipt);
};
const run = () => postAud01StockFixture(services, { maker, checker }, command, keys, journal);
beforeEach(() => {
  receipts = [];
  services = {
    runtime: { assertEnabled: vi.fn() },
    adjustments: {
      create: vi
        .fn<Aud01FixtureServices['adjustments']['create']>()
        .mockResolvedValue(doc('DRAFT', 1)),
      submitForApproval: vi
        .fn<Aud01FixtureServices['adjustments']['submitForApproval']>()
        .mockResolvedValue(doc('PENDING_APPROVAL', 2)),
      detail: vi
        .fn<Aud01FixtureServices['adjustments']['detail']>()
        .mockResolvedValue(doc('APPROVED', 13)),
      post: vi
        .fn<Aud01FixtureServices['adjustments']['post']>()
        .mockResolvedValue(doc('POSTED', 14)),
    },
    approvalRead: {
      detail: vi.fn<Aud01FixtureServices['approvalRead']['detail']>().mockResolvedValue({
        versionNo: 7,
        data: {
          id: approval,
          subject_id: adjustment,
          subject_type: 'inventory.stock_adjustment',
          action_code: 'inventory.adjustment.post',
          version_no: 7,
          permitted_actions: ['APPROVE'],
        },
      }),
    },
    approvalActions: {
      record: vi
        .fn<Aud01FixtureServices['approvalActions']['record']>()
        .mockResolvedValue(approved()),
    },
  };
});

describe('AUD01 canonical fixture helper, source/mock only', () => {
  it('denies before all service calls with the existing disabled runtime', async () => {
    services.runtime = new InventoryReconciliationRuntime();
    await expect(run()).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    expect(services.adjustments.create).not.toHaveBeenCalled();
    expect(receipts).toEqual([]);
  });
  it('delegates create/submit/approval/fresh read/post with exact immutable intents and fresh versions', async () => {
    const result = await run();
    expect(result.status).toBe('POSTED');
    expect(services.adjustments.create).toHaveBeenCalledWith(maker, keys.create, command);
    expect(services.adjustments.submitForApproval).toHaveBeenCalledWith(
      maker,
      keys.submit,
      adjustment,
      1,
    );
    expect(services.approvalRead.detail).toHaveBeenCalledWith(checker, approval);
    expect(services.approvalActions.record).toHaveBeenCalledWith(checker, approval, keys.approve, {
      action: 'APPROVE',
      expectedVersion: 7,
    });
    expect(services.adjustments.post).toHaveBeenCalledWith(maker, keys.post, adjustment, 13);
    expect(receipts.at(-1)).toEqual({
      stage: 'POSTED',
      resource_id: adjustment,
      version_no: 14,
      status: 'POSTED',
    });
    expect(JSON.stringify(receipts)).not.toContain('quantity_delta');
    expect(JSON.stringify(receipts)).not.toContain(keys.create);
  });
  it.each(['same-user', 'company', 'intent'])(
    'rejects invalid %s binding before mutation',
    async (kind) => {
      const actors = { maker, checker: { ...checker } },
        intent = { ...keys };
      if (kind === 'same-user') actors.checker.userId = maker.userId;
      if (kind === 'company') actors.checker.companyId = id(99);
      if (kind === 'intent') intent.submit = keys.create;
      await expect(
        postAud01StockFixture(services, actors, command, intent, journal),
      ).rejects.toMatchObject({ code: 'FIXTURE_BINDING_CONFLICT' });
      expect(services.adjustments.create).not.toHaveBeenCalled();
    },
  );
  it('rejects a UUID case alias of the maker before canonical mutation', async () => {
    const actors = { maker, checker: { ...checker, userId: maker.userId.toUpperCase() } };
    await expect(
      postAud01StockFixture(services, actors, command, keys, journal),
    ).rejects.toMatchObject({ code: 'FIXTURE_BINDING_CONFLICT' });
    expect(services.adjustments.create).not.toHaveBeenCalled();
  });
  it.each(['company_id', 'warehouse_id', 'created_by'])(
    'rejects wrong returned %s without proceeding',
    async (field) => {
      const value = { ...doc('DRAFT', 1), [field]: id(98) };
      vi.mocked(services.adjustments.create).mockResolvedValue(value);
      await expect(run()).rejects.toMatchObject({ code: 'FIXTURE_BINDING_CONFLICT' });
      expect(services.adjustments.submitForApproval).not.toHaveBeenCalled();
    },
  );
  it.each(['permitted', 'subject', 'version'])(
    'stops before approval when current %s evidence conflicts',
    async (kind) => {
      const current = await services.approvalRead.detail(checker, approval);
      vi.mocked(services.approvalRead.detail).mockClear();
      if (kind === 'permitted') current.data.permitted_actions = [];
      if (kind === 'subject') current.data.subject_id = id(99);
      if (kind === 'version') current.data.version_no = 8;
      vi.mocked(services.approvalRead.detail).mockResolvedValue(current);
      await expect(run()).rejects.toMatchObject({ code: 'FIXTURE_BINDING_CONFLICT' });
      expect(services.approvalActions.record).not.toHaveBeenCalled();
      expect(services.adjustments.post).not.toHaveBeenCalled();
    },
  );
  it('retains nonfinal approval receipt and does not force policy/votes or post', async () => {
    const action = approved();
    action.approval.status = 'IN_REVIEW';
    vi.mocked(services.approvalActions.record).mockResolvedValue(action);
    await expect(run()).rejects.toMatchObject({ code: 'FIXTURE_BINDING_CONFLICT' });
    expect(services.approvalActions.record).toHaveBeenCalledTimes(1);
    expect(receipts).toContainEqual({
      stage: 'APPROVAL_RECORDED',
      resource_id: approval,
      version_no: 8,
      status: 'IN_REVIEW',
    });
    expect(services.adjustments.post).not.toHaveBeenCalled();
  });
  it.each(['branch', 'approval', 'status'])(
    'requires current document %s before post',
    async (kind) => {
      const fresh = doc('APPROVED', 13);
      if (kind === 'branch') fresh.branch_id = id(99);
      if (kind === 'approval') fresh.approval_request_id = id(99);
      if (kind === 'status') fresh.status = 'PENDING_APPROVAL';
      vi.mocked(services.adjustments.detail).mockResolvedValue(fresh);
      await expect(run()).rejects.toMatchObject({ code: 'FIXTURE_BINDING_CONFLICT' });
      expect(services.adjustments.post).not.toHaveBeenCalled();
    },
  );
  const failures = ['create', 'submit', 'approval-read', 'approve', 'fresh-read', 'post'] as const;
  it.each(failures)('does not retry or continue after %s failure', async (stage) => {
    const sequence = [
      services.adjustments.create,
      services.adjustments.submitForApproval,
      services.approvalRead.detail,
      services.approvalActions.record,
      services.adjustments.detail,
      services.adjustments.post,
    ];
    const failureIndex = failures.indexOf(stage);
    vi.mocked(sequence[failureIndex]!).mockRejectedValueOnce(
      new AppError(409, 'SYNTHETIC_UNKNOWN_OUTCOME', 'Synthetic failure'),
    );
    await expect(run()).rejects.toMatchObject({ code: 'SYNTHETIC_UNKNOWN_OUTCOME' });
    for (let i = 0; i < sequence.length; i++)
      expect(sequence[i]).toHaveBeenCalledTimes(i <= failureIndex ? 1 : 0);
    expect(receipts.some((r) => r.stage.endsWith('_STARTED'))).toBe(true);
  });
  it('stops at an expired runtime gate after retaining the committed create receipt', async () => {
    vi.mocked(services.runtime.assertEnabled)
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {})
      .mockImplementation(() => {
        throw new AppError(409, 'DEADLINE', 'Synthetic deadline');
      });
    await expect(run()).rejects.toMatchObject({ code: 'DEADLINE' });
    expect(receipts).toContainEqual({
      stage: 'CREATED',
      resource_id: adjustment,
      version_no: 1,
      status: 'DRAFT',
    });
    expect(services.adjustments.submitForApproval).not.toHaveBeenCalled();
  });
  it('retains partial state and stops if safe receipt persistence fails', async () => {
    const sink = vi.fn(async (r: FixtureReceipt) => {
      if (r.stage === 'CREATED') throw new Error('synthetic receipt failure');
      receipts.push(r);
    });
    await expect(
      postAud01StockFixture(services, { maker, checker }, command, keys, sink),
    ).rejects.toThrow('synthetic receipt failure');
    expect(services.adjustments.create).toHaveBeenCalledTimes(1);
    expect(services.adjustments.submitForApproval).not.toHaveBeenCalled();
  });
  it('freezes intent/actors against caller mutation during the sequence', async () => {
    const input = structuredClone(command),
      actors = structuredClone({ maker, checker });
    await postAud01StockFixture(services, actors, input, keys, async (r) => {
      if (r.stage === 'CREATED') {
        actors.maker.userId = id(99);
        input.warehouse_id = id(99);
        input.lines[0]!.quantity_delta = '999.0000';
      }
    });
    expect(services.adjustments.create).toHaveBeenCalledWith(maker, keys.create, command);
    expect(services.adjustments.post).toHaveBeenCalledWith(maker, keys.post, adjustment, 13);
  });
  it('withholds an incomplete posting receipt and never tries post again', async () => {
    const posted = doc('POSTED', 14);
    posted.inventory_posting_id = null;
    vi.mocked(services.adjustments.post).mockResolvedValue(posted);
    await expect(run()).rejects.toMatchObject({ code: 'FIXTURE_BINDING_CONFLICT' });
    expect(services.adjustments.post).toHaveBeenCalledTimes(1);
    expect(receipts.some((r) => r.stage === 'POSTED')).toBe(false);
  });
});
