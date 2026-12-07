import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';

// ZONE-01 (Owner 2026-12-07, provisional): delivery fee zones. The Owner names each zone, lists the
// villages/districts it covers (free text) and sets one fee. Zones are deactivated, never deleted.

const money = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/u, 'Tarif harus angka rupiah tanpa minus.');
export const zoneInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    areas: z.string().trim().max(1000).default(''),
    fee: money,
    active: z.boolean().default(true),
  })
  .strict();
const zoneUpdate = zoneInput.extend({ expected_version: z.number().int().positive() }).strict();

export type DeliveryZone = {
  id: string;
  name: string;
  areas: string;
  fee: string;
  active: boolean;
  version_no: number;
};
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;

@Injectable()
export class DeliveryZoneService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AccessPolicyService) private readonly access: AccessPolicyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
  ) {}

  async list(actor: ActorContext, includeInactive = false): Promise<DeliveryZone[]> {
    if (!(await this.access.hasPermission(actor, 'master.delivery_zone.read')))
      throw new AppError(403, 'FORBIDDEN', 'Izin melihat zona ongkir diperlukan.');
    return (
      await sql<DeliveryZone>`SELECT id,name,areas,fee::text,active,version_no FROM delivery_zones
        WHERE company_id=${actor.companyId} ${includeInactive ? sql`` : sql`AND active`}
        ORDER BY fee,name`.execute(this.db)
    ).rows;
  }

  private async write(
    actor: ActorContext,
    key: string,
    scope: string,
    hashInput: unknown,
    work: (trx: Transaction<DatabaseSchema>) => Promise<DeliveryZone>,
  ): Promise<JsonValue> {
    z.string().min(1).max(128).parse(key);
    try {
      return await this.db.transaction().execute(async (trx) => {
        if (!(await this.access.hasPermission(actor, 'master.delivery_zone.manage', trx)))
          throw new AppError(403, 'FORBIDDEN', 'Izin mengatur zona ongkir diperlukan.');
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope,
          key,
          requestHash: this.idempotency.requestHash(hashInput),
        });
        if (claim.replay) return claim.responseJson as JsonValue;
        const zone = await work(trx);
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: scope,
          entityType: 'delivery_zone',
          entityId: zone.id,
          requestId: actor.requestId,
          after: zone,
        });
        await this.outbox.append(trx, {
          companyId: actor.companyId,
          aggregateType: 'delivery_zone',
          aggregateId: zone.id,
          eventType: scope,
          requestId: actor.requestId,
          payload: zone,
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 200,
          responseJson: json(zone),
          resourceType: 'delivery_zone',
          resourceId: zone.id,
        });
        return json(zone);
      });
    } catch (error) {
      const e = error as { code?: string; constraint?: string };
      if (e.code === '23505' && e.constraint === 'delivery_zones_name_uq')
        throw new AppError(409, 'STATE_CONFLICT', 'Nama zona sudah dipakai.');
      throw error;
    }
  }

  create(actor: ActorContext, key: string, raw: unknown) {
    const input = zoneInput.parse(raw);
    return this.write(
      actor,
      key,
      'master.delivery_zone.created',
      { input, actor: actor.userId },
      async (trx) =>
        (
          await sql<DeliveryZone>`INSERT INTO delivery_zones(id,company_id,name,areas,fee,active,created_by,updated_by)
          VALUES(${randomUUID()},${actor.companyId},${input.name},${input.areas},${input.fee}::numeric,
            ${input.active},${actor.userId},${actor.userId})
          RETURNING id,name,areas,fee::text,active,version_no`.execute(trx)
        ).rows[0]!,
    );
  }

  update(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = z.string().uuid().parse(rawId),
      input = zoneUpdate.parse(raw);
    return this.write(
      actor,
      key,
      'master.delivery_zone.updated',
      { id, input, actor: actor.userId },
      async (trx) => {
        const row = (
          await sql<DeliveryZone>`UPDATE delivery_zones SET name=${input.name},areas=${input.areas},
            fee=${input.fee}::numeric,active=${input.active},version_no=version_no+1,updated_at=now(),
            updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${id}::uuid AND version_no=${input.expected_version}
          RETURNING id,name,areas,fee::text,active,version_no`.execute(trx)
        ).rows[0];
        if (row) return row;
        const exists =
          await sql`SELECT 1 FROM delivery_zones WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(
            trx,
          );
        if (!exists.rows.length) throw new AppError(404, 'NOT_FOUND', 'Zona tidak ditemukan.');
        throw new AppError(409, 'VERSION_CONFLICT', 'Zona sudah diubah orang lain; muat ulang.');
      },
    );
  }
}
