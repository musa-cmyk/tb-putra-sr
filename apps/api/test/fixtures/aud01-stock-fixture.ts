import { z } from 'zod';
import { AppError, type ActorContext } from '../../src/common/contracts.js';
import type {
  StockAdjustmentCreateInput,
  StockAdjustmentResult,
  StockAdjustmentService,
} from '../../src/modules/inventory/stock-adjustment.service.js';
import type { ApprovalReadService } from '../../src/modules/approvals/approval-read.service.js';
import type { ApprovalActionService } from '../../src/modules/approvals/approval-action.service.js';
import type { InventoryReconciliationRuntime } from '../../src/modules/inventory-reconciliation/reconciliation.runtime.js';

// Test-only orchestration, no entry point, SQL, grant, login, file IO or module
// registration. Real use still needs an authorized runtime/profile plus every
// canonical service's own current actor/scope/approval checks. Never replace the
// real runtime gate with a no-op to execute a lab.
export interface Aud01FixtureServices {
  runtime: Pick<InventoryReconciliationRuntime, 'assertEnabled'>;
  adjustments: Pick<StockAdjustmentService, 'create' | 'submitForApproval' | 'detail' | 'post'>;
  approvalRead: Pick<ApprovalReadService, 'detail'>;
  approvalActions: Pick<ApprovalActionService, 'record'>;
}
export interface FixtureReceipt {
  stage: string;
  resource_id?: string;
  version_no?: number;
  status?: string;
}
const uuid = z.string().uuid();
const keysSchema = z
  .object({
    create: z.string().min(1).max(128),
    submit: z.string().min(1).max(128),
    approve: z.string().min(1).max(128),
    post: z.string().min(1).max(128),
  })
  .strict();
function conflict(): never {
  throw new AppError(409, 'FIXTURE_BINDING_CONFLICT', 'Fixture canonical belum cocok; hentikan');
}

// One bounded service sequence, one approval action; no automatic resubmission,
// retry, policy editing, status override or ledger/cache writes. A policy needing
// more approval votes remains blocked, with partial canonical receipts retained.
export async function postAud01StockFixture(
  services: Aud01FixtureServices,
  actors: { maker: ActorContext; checker: ActorContext },
  command: StockAdjustmentCreateInput,
  intent: z.infer<typeof keysSchema>,
  journal: (receipt: FixtureReceipt) => void | Promise<void>,
): Promise<StockAdjustmentResult> {
  services.runtime.assertEnabled();
  const canonicalActor = (actor: ActorContext) =>
    Object.freeze({
      ...structuredClone(actor),
      companyId: uuid.parse(actor.companyId).toLowerCase(),
      userId: uuid.parse(actor.userId).toLowerCase(),
      sessionId: uuid.parse(actor.sessionId).toLowerCase(),
    });
  const maker = canonicalActor(actors.maker);
  const checker = canonicalActor(actors.checker);
  const input = structuredClone(command),
    keys = keysSchema.parse(intent);
  for (const actor of [maker, checker]) {
    uuid.parse(actor.companyId);
    uuid.parse(actor.userId);
    uuid.parse(actor.sessionId);
    if (!Number.isSafeInteger(actor.securityEpoch) || actor.securityEpoch < 0) conflict();
  }
  input.warehouse_id = uuid.parse(input.warehouse_id).toLowerCase();
  if (
    maker.userId === checker.userId ||
    maker.companyId !== checker.companyId ||
    new Set(Object.values(keys)).size !== 4
  )
    conflict();
  // The actual master/reason/unit/policy validity is resolved by canonical
  // services, not synthesized as ALLOW by this helper.
  // eslint-disable-next-line prefer-const -- assigned after `bind` is created, read inside it
  let branchId: string | undefined;
  const bind = (doc: StockAdjustmentResult, expectedId?: string) => {
    uuid.parse(doc.id);
    uuid.parse(doc.branch_id);
    if (
      doc.company_id !== maker.companyId ||
      doc.warehouse_id !== input.warehouse_id ||
      doc.created_by !== maker.userId ||
      (expectedId && doc.id !== expectedId) ||
      (branchId && doc.branch_id !== branchId) ||
      !Number.isSafeInteger(doc.version_no) ||
      doc.version_no < 1
    )
      conflict();
    return doc;
  };
  const enter = async (stage: string, resource_id?: string, version_no?: number) => {
    services.runtime.assertEnabled();
    await journal({
      stage,
      ...(resource_id ? { resource_id } : {}),
      ...(version_no ? { version_no } : {}),
    });
  };
  const record = (stage: string, doc: StockAdjustmentResult) =>
    journal({ stage, resource_id: doc.id, version_no: doc.version_no, status: doc.status });
  await enter('CREATE_STARTED');
  const created = bind(
    await services.adjustments.create(maker, keys.create, structuredClone(input)),
  );
  if (created.status !== 'DRAFT') conflict();
  branchId = created.branch_id;
  await record('CREATED', created);
  await enter('SUBMIT_STARTED', created.id);
  const pending = bind(
    await services.adjustments.submitForApproval(
      maker,
      keys.submit,
      created.id,
      created.version_no,
    ),
    created.id,
  );
  if (pending.status !== 'PENDING_APPROVAL' || !uuid.safeParse(pending.approval_request_id).success)
    conflict();
  const approvalId = pending.approval_request_id!;
  await record('SUBMITTED', pending);
  await enter('APPROVAL_READ_STARTED', approvalId);
  const detail = await services.approvalRead.detail(checker, approvalId),
    a = detail.data;
  if (
    a.id !== approvalId ||
    a.subject_id !== pending.id ||
    a.subject_type !== 'inventory.stock_adjustment' ||
    a.action_code !== 'inventory.adjustment.post' ||
    !Array.isArray(a.permitted_actions) ||
    !a.permitted_actions.includes('APPROVE') ||
    !Number.isSafeInteger(detail.versionNo) ||
    detail.versionNo < 1 ||
    a.version_no !== detail.versionNo
  )
    conflict();
  await enter('APPROVE_STARTED', approvalId, detail.versionNo);
  const action = await services.approvalActions.record(checker, approvalId, keys.approve, {
    action: 'APPROVE',
    expectedVersion: detail.versionNo,
  });
  await journal({
    stage: 'APPROVAL_RECORDED',
    resource_id: action.approval.id,
    version_no: action.approval.version_no,
    status: action.approval.status,
  });
  if (
    action.approval.id !== approvalId ||
    action.approval.status !== 'APPROVED' ||
    action.action.approval_request_id !== approvalId ||
    action.action.actor_id !== checker.userId ||
    action.action.action !== 'APPROVE' ||
    action.action.request_version_before !== detail.versionNo ||
    action.action.request_version_after !== action.approval.version_no
  )
    conflict();
  await enter('FRESH_ADJUSTMENT_READ_STARTED', created.id);
  const fresh = bind(await services.adjustments.detail(maker, created.id), created.id);
  if (
    fresh.status !== 'APPROVED' ||
    fresh.approval_status !== 'APPROVED' ||
    fresh.approval_request_id !== approvalId
  )
    conflict();
  await enter('POST_STARTED', fresh.id, fresh.version_no);
  const posted = bind(
    await services.adjustments.post(maker, keys.post, fresh.id, fresh.version_no),
    fresh.id,
  );
  if (
    posted.status !== 'POSTED' ||
    posted.approval_request_id !== approvalId ||
    !uuid.safeParse(posted.inventory_posting_id).success
  )
    conflict();
  await record('POSTED', posted);
  return posted;
}
