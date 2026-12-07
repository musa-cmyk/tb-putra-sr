import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Database, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';

// FEE-01 (Owner 2026-12-07, provisional): restocking fee rates for sales returns, by the condition
// the goods are received in. No setting = 0% (no fee). The Owner changes them; history is in audit.
const pct = z
  .string()
  .regex(/^\d{1,2}(?:\.\d{1,2})?$/u, 'Persen harus angka 0 sampai 50.')
  .refine((v) => Number(v) <= 50, 'Persen paling besar 50.');
const input = z
  .object({
    sellable_pct: pct,
    damaged_pct: pct,
    expected_version: z.number().int().positive().nullable(),
  })
  .strict();
type Settings = { sellable_pct: string; damaged_pct: string; version_no: number | null };
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;

@Injectable()
export class ReturnFeeService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AccessPolicyService) private readonly access: AccessPolicyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
  ) {}

  async read(actor: ActorContext): Promise<Settings> {
    const row = (
      await sql<Settings>`SELECT sellable_pct::text,damaged_pct::text,version_no FROM return_fee_settings
        WHERE company_id=${actor.companyId}`.execute(this.db)
    ).rows[0];
    return row ?? { sellable_pct: '0.00', damaged_pct: '0.00', version_no: null };
  }

  async save(actor: ActorContext, key: string, raw: unknown) {
    const data = input.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.db.transaction().execute(async (trx) => {
      if (!(await this.access.hasPermission(actor, 'master.return_fee.manage', trx)))
        throw new AppError(403, 'FORBIDDEN', 'Izin mengatur biaya restocking diperlukan.');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'master.return_fee.save',
        key,
        requestHash: this.idempotency.requestHash({ data, actor: actor.userId }),
      });
      if (claim.replay) return claim.responseJson as JsonValue;
      const before = (
        await sql<Settings>`SELECT sellable_pct::text,damaged_pct::text,version_no FROM return_fee_settings
          WHERE company_id=${actor.companyId} FOR UPDATE`.execute(trx)
      ).rows[0];
      if ((before?.version_no ?? null) !== data.expected_version)
        throw new AppError(
          409,
          'VERSION_CONFLICT',
          'Pengaturan sudah diubah orang lain; muat ulang.',
        );
      const saved = (
        before
          ? await sql<Settings>`UPDATE return_fee_settings SET sellable_pct=${data.sellable_pct}::numeric,
              damaged_pct=${data.damaged_pct}::numeric,version_no=version_no+1,updated_by=${actor.userId},
              updated_at=now() WHERE company_id=${actor.companyId}
              RETURNING sellable_pct::text,damaged_pct::text,version_no`.execute(trx)
          : await sql<Settings>`INSERT INTO return_fee_settings(company_id,sellable_pct,damaged_pct,updated_by)
              VALUES(${actor.companyId},${data.sellable_pct}::numeric,${data.damaged_pct}::numeric,${actor.userId})
              RETURNING sellable_pct::text,damaged_pct::text,version_no`.execute(trx)
      ).rows[0]!;
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'master.return_fee.saved',
        entityType: 'return_fee_settings',
        entityId: actor.companyId,
        requestId: actor.requestId,
        before: json(before ?? null),
        after: json(saved),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'return_fee_settings',
        aggregateId: actor.companyId,
        eventType: 'master.return_fee.saved',
        requestId: actor.requestId,
        payload: json(saved) as Record<string, JsonValue>,
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: json(saved),
        resourceType: 'return_fee_settings',
        resourceId: actor.companyId,
      });
      return json(saved);
    });
  }
}
