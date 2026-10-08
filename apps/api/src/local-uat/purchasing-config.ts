import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import type { ActorContext } from '../common/contracts.js';
import { AuditService } from '../modules/audit/audit.service.js';
import { IdempotencyService } from '../modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../modules/identity-access/access-policy.service.js';
import { OutboxService } from '../modules/outbox/outbox.service.js';
import { assertLocalApprovalSetup } from './approval-setup.js';

export const UAT_PURCHASING_SEQUENCES = {
  PURCHASE_ORDER: 'LOCAL-UAT-PO-{BR}-{SEQ}',
  GOODS_RECEIPT: 'LOCAL-UAT-GR-{BR}-{SEQ}',
  GOODS_RECEIPT_REVERSAL: 'LOCAL-UAT-GRR-{BR}-{SEQ}',
} as const;
interface PurchasingConfigResult {
  company_id: string;
  sequence_ids: string[];
  reason_code_id: string;
  seed_class: string;
  environment: string;
  replayed: boolean;
}
export async function setupUatPurchasingConfig(
  db: Database,
  config: { appEnv: string; databaseUrl: string; nodeEnv?: string },
  actor: ActorContext,
): Promise<PurchasingConfigResult> {
  assertLocalApprovalSetup(config.appEnv, config.databaseUrl, config.nodeEnv);
  const access = new AccessPolicyService(db),
    audit = new AuditService(),
    outbox = new OutboxService(),
    idempotency = new IdempotencyService();
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`system-admin-continuity:${actor.companyId}`},0))`.execute(
      trx,
    );
    const company =
      await sql`SELECT id FROM companies WHERE id=${actor.companyId} AND active FOR UPDATE`.execute(
        trx,
      );
    if (!company.rows.length) throw new Error('Active local company required');
    const identity =
      await sql`SELECT u.id FROM users u JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id WHERE u.company_id=${actor.companyId} AND u.id=${actor.userId} AND u.active AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
      AND s.id=${actor.sessionId} AND s.status='ACTIVE' AND s.revoked_at IS NULL AND s.security_epoch=${actor.securityEpoch} AND s.idle_expires_at>statement_timestamp() AND s.absolute_expires_at>statement_timestamp()
      AND EXISTS(SELECT 1 FROM user_roles ur JOIN roles r ON r.company_id=ur.company_id AND r.id=ur.role_id WHERE ur.company_id=u.company_id AND ur.user_id=u.id AND ur.effective_from<=statement_timestamp() AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp()) AND r.code='SYSTEM_ADMIN' AND r.system_role AND r.active AND r.deleted_at IS NULL)`.execute(
        trx,
      );
    if (
      !identity.rows.length ||
      !(await access.hasCompanyScope(actor, trx)) ||
      !(await access.hasPermission(actor, 'admin.approval_policy.create', trx))
    )
      throw new Error('Current administrative authority is required');
    const types = Object.keys(UAT_PURCHASING_SEQUENCES);
    const existing = await sql<{
      id: string;
      document_type: keyof typeof UAT_PURCHASING_SEQUENCES;
      branch_id: string | null;
      prefix_template: string;
      period_pattern: string;
      reset_policy: string;
      active: boolean;
      deleted_at: Date | null;
      effective_from: Date;
      effective_to: Date | null;
    }>`SELECT * FROM document_sequences WHERE company_id=${actor.companyId} AND document_type=ANY(${types}::text[]) ORDER BY document_type,id FOR UPDATE`.execute(
      trx,
    );
    const identities = new Set<string>();
    for (const row of existing.rows) {
      if (
        identities.has(row.document_type) ||
        row.branch_id !== null ||
        row.prefix_template !== UAT_PURCHASING_SEQUENCES[row.document_type] ||
        row.period_pattern !== 'NONE' ||
        row.reset_policy !== 'NONE' ||
        !row.active ||
        row.deleted_at ||
        row.effective_from > new Date() ||
        row.effective_to !== null
      )
        throw new Error('Conflicting local Purchasing sequence');
      identities.add(row.document_type);
    }
    const reasons = await sql<{
      id: string;
      module: string;
      code: string;
      name: string;
      active: boolean;
      deleted_at: Date | null;
      requires_note: boolean;
      requires_attachment: boolean;
    }>`SELECT id,module,code,name,active,deleted_at,requires_note,requires_attachment FROM reason_codes WHERE company_id=${actor.companyId} AND (upper(code)='LOCAL-UAT-PURCHASING' OR lower(name)='local uat purchasing correction') FOR UPDATE`.execute(
      trx,
    );
    const reason = reasons.rows[0];
    if (
      reasons.rows.length > 1 ||
      (reason &&
        (reason.module !== 'PURCHASING' ||
          reason.code !== 'LOCAL-UAT-PURCHASING' ||
          reason.name !== 'Local UAT Purchasing correction' ||
          !reason.active ||
          reason.deleted_at ||
          reason.requires_note ||
          reason.requires_attachment))
    )
      throw new Error('Conflicting local Purchasing reason');
    const prior = await sql<{
      response_json: Record<string, unknown>;
    }>`SELECT response_json FROM idempotency_keys WHERE company_id=${actor.companyId} AND scope='LOCAL_UAT_PURCHASING_CONFIG' AND key_value='f4-numbering-v1' FOR UPDATE`.execute(
      trx,
    );
    if (prior.rows[0]) {
      const storedResult = z
        .array(z.string().uuid())
        .safeParse(prior.rows[0].response_json.sequence_ids);
      if (!storedResult.success) throw new Error('Local Purchasing evidence is invalid');
      const stored = storedResult.data;
      if (
        existing.rows.length !== types.length ||
        !Array.isArray(stored) ||
        JSON.stringify([...stored].sort()) !==
          JSON.stringify(existing.rows.map((row) => row.id).sort()) ||
        !reason ||
        prior.rows[0].response_json.reason_code_id !== reason.id
      )
        throw new Error('Local Purchasing configuration replay drift');
      if (
        prior.rows[0].response_json.company_id !== actor.companyId ||
        prior.rows[0].response_json.seed_class !== 'BUSINESS_UAT_SEED' ||
        prior.rows[0].response_json.environment !== 'LOCAL_PRE_UAT' ||
        !stored.every((value) => typeof value === 'string')
      )
        throw new Error('Local Purchasing evidence is invalid');
      return {
        company_id: actor.companyId,
        sequence_ids: stored,
        reason_code_id: reason.id,
        seed_class: 'BUSINESS_UAT_SEED',
        environment: 'LOCAL_PRE_UAT',
        replayed: true,
      };
    }
    const ids: string[] = [];
    for (const type of types) {
      const found = existing.rows.find((row) => row.document_type === type);
      const id = found?.id ?? randomUUID();
      ids.push(id);
      if (!found)
        await sql`INSERT INTO document_sequences(id,company_id,document_type,prefix_template,period_pattern,reset_policy,effective_from,created_by) VALUES(${id},${actor.companyId},${type},${UAT_PURCHASING_SEQUENCES[type as keyof typeof UAT_PURCHASING_SEQUENCES]},'NONE','NONE',statement_timestamp(),${actor.userId})`.execute(
          trx,
        );
    }
    const reasonId = reason?.id ?? randomUUID();
    if (!reason)
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,requires_attachment,created_by) VALUES(${reasonId},${actor.companyId},'PURCHASING','LOCAL-UAT-PURCHASING','Local UAT Purchasing correction',false,false,${actor.userId})`.execute(
        trx,
      );
    const result = {
      company_id: actor.companyId,
      sequence_ids: ids,
      reason_code_id: reasonId,
      seed_class: 'BUSINESS_UAT_SEED',
      environment: 'LOCAL_PRE_UAT',
    };
    await audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'uat.purchasing_config.completed',
      entityType: 'uat_configuration',
      entityId: actor.companyId,
      requestId: actor.requestId,
      after: result,
    });
    await outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'uat_configuration',
      aggregateId: actor.companyId,
      eventType: 'uat.purchasing_config.completed',
      requestId: actor.requestId,
      payload: result,
    });
    await sql`INSERT INTO idempotency_keys(id,company_id,scope,key_value,request_hash,expires_at,created_by,response_code,response_json,resource_type,resource_id) VALUES(${randomUUID()},${actor.companyId},'LOCAL_UAT_PURCHASING_CONFIG','f4-numbering-v1',${idempotency.requestHash(UAT_PURCHASING_SEQUENCES)},'infinity',${actor.userId},200,${JSON.stringify(result)}::jsonb,'uat_configuration',${actor.companyId})`.execute(
      trx,
    );
    return { ...result, replayed: false };
  });
}
