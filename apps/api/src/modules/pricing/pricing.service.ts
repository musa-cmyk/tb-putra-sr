import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import type { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import {
  priceListCreate,
  priceListFields,
  priceListPatch,
  priceItemCreate,
  priceItemFields,
  priceItemPatch,
  pricePage,
} from './pricing.schemas.js';
export type PricingRow = Record<string, JsonValue> & {
  id: string;
  company_id: string;
  version_no: number;
  branch_id: string | null;
  active: boolean;
  effective_from: string;
  effective_to: string | null;
  price_list_id?: string;
};
export function pricingParent(row: PricingRow): string {
  if (typeof row.price_list_id !== 'string')
    throw new AppError(409, 'STATE_CONFLICT', 'Pricing parent lineage is invalid');
  return row.price_list_id;
}
export type PricingTransaction = Transaction<DatabaseSchema>;
const missing = () => new AppError(404, 'RESOURCE_NOT_FOUND', 'Pricing resource not found');
export const pricingSerialize = (row: PricingRow): PricingRow =>
  Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]),
  ) as PricingRow;
@Injectable()
export class PricingService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    readonly access: AccessPolicyService,
    readonly audit: AuditService,
    readonly idempotency: IdempotencyService,
    readonly outbox: OutboxService,
  ) {}

  async authorize(trx: PricingTransaction, actor: ActorContext, permission: string) {
    const session = (
      await sql<{
        branch_id: string | null;
        warehouse_id: string | null;
        counter_id: string | null;
      }>`
      SELECT s.selected_branch_id branch_id,s.selected_warehouse_id warehouse_id,s.selected_counter_id counter_id
      FROM users u JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id
      WHERE u.id=${actor.userId} AND u.company_id=${actor.companyId} AND u.active AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
      AND s.id=${actor.sessionId} AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL
      AND s.absolute_expires_at>now() AND s.idle_expires_at>now() FOR SHARE OF u,s`.execute(trx)
    ).rows[0];
    if (!session)
      throw new AppError(
        401,
        'AUTHENTICATION_REQUIRED',
        'Current authenticated session is required',
      );
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Pricing permission is required');
    const scopes = await this.access.scopes(actor, trx);
    if (
      !this.access.isContextAllowed(scopes, actor.companyId) ||
      !this.access.isContextAllowed(
        scopes,
        actor.companyId,
        session.branch_id,
        session.warehouse_id,
        session.counter_id,
      )
    )
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Pricing context is outside the effective scope');
    return scopes;
  }
  async row(
    trx: PricingTransaction,
    actor: ActorContext,
    id: string,
    item = false,
    lock = false,
  ): Promise<PricingRow> {
    const row = (
      await sql<PricingRow>`SELECT p.* ${
        item
          ? sql`, l.branch_id, l.customer_id, l.contract_reference,
        (p.active AND l.active AND p.effective_from<=now() AND (p.effective_to IS NULL OR p.effective_to>now())) AS currently_effective,
        (SELECT r.id FROM approval_requests r WHERE r.company_id=p.company_id AND r.subject_type='master.price_list_item' AND r.subject_id=p.id ORDER BY r.requested_at DESC,r.id DESC LIMIT 1) approval_request_id,
        (SELECT CASE WHEN r.status IN ('PENDING','IN_REVIEW') AND r.expires_at<=clock_timestamp() THEN 'EXPIRED' ELSE r.status END FROM approval_requests r WHERE r.company_id=p.company_id AND r.subject_type='master.price_list_item' AND r.subject_id=p.id ORDER BY r.requested_at DESC,r.id DESC LIMIT 1) approval_status`
          : sql``
      }
      FROM ${sql.table(item ? 'price_list_items' : 'price_lists')} p
      ${item ? sql`JOIN price_lists l ON l.company_id=p.company_id AND l.id=p.price_list_id AND l.deleted_at IS NULL` : sql``}
      WHERE p.id=${id} AND p.company_id=${actor.companyId} AND p.deleted_at IS NULL ${lock ? sql`FOR UPDATE OF p` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (
      !row ||
      !this.access.isContextAllowed(
        await this.access.scopes(actor, trx),
        actor.companyId,
        row.branch_id,
      )
    )
      throw missing();
    return pricingSerialize(row);
  }
  async list(actor: ActorContext, input: z.infer<typeof pricePage>, parent?: string) {
    return this.db.transaction().execute(async (trx) => {
      const scopes = await this.authorize(trx, actor, 'master.price_list.read');
      const customerRead = await this.access.hasPermission(actor, 'master.customer.read', trx);
      if (parent) {
        const list = await this.row(trx, actor, parent);
        if (list.customer_id && !customerRead) throw missing();
      }
      const identity = JSON.stringify([
        actor.companyId,
        parent ?? null,
        input.branch_id ?? null,
        input.active ?? null,
        input.customer_id ?? null,
      ]);
      let after: string | null = null;
      if (input.cursor) {
        try {
          const c = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')) as {
            identity: string;
            id: string;
          };
          if (
            c.identity !== identity ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c.id)
          )
            throw new Error('cursor');
          after = c.id;
        } catch {
          throw AppError.validation('cursor', 'INVALID_CURSOR', 'Cursor does not match this view');
        }
      }
      const denied = scopes
        .filter((s) => s.scope_type === 'BRANCH' && s.effect === 'DENY')
        .map((s) => s.scope_id);
      const rows = (
        await sql<PricingRow>`SELECT p.* ${
          parent
            ? sql`, l.branch_id, l.customer_id, l.contract_reference,
          (p.active AND l.active AND p.effective_from<=now() AND (p.effective_to IS NULL OR p.effective_to>now())) AS currently_effective,
        (SELECT r.id FROM approval_requests r WHERE r.company_id=p.company_id AND r.subject_type='master.price_list_item' AND r.subject_id=p.id ORDER BY r.requested_at DESC,r.id DESC LIMIT 1) approval_request_id,
        (SELECT CASE WHEN r.status IN ('PENDING','IN_REVIEW') AND r.expires_at<=clock_timestamp() THEN 'EXPIRED' ELSE r.status END FROM approval_requests r WHERE r.company_id=p.company_id AND r.subject_type='master.price_list_item' AND r.subject_id=p.id ORDER BY r.requested_at DESC,r.id DESC LIMIT 1) approval_status`
            : sql``
        } FROM ${sql.table(parent ? 'price_list_items' : 'price_lists')} p
        ${parent ? sql`JOIN price_lists l ON l.id=p.price_list_id AND l.company_id=p.company_id` : sql``}
        WHERE p.company_id=${actor.companyId} AND p.deleted_at IS NULL
        ${parent ? sql`AND p.price_list_id=${parent}` : sql``}
        ${input.branch_id ? sql`AND ${sql.ref(parent ? 'l.branch_id' : 'p.branch_id')}=${input.branch_id}` : sql``}
        ${input.customer_id ? sql`AND ${sql.ref(parent ? 'l.customer_id' : 'p.customer_id')}=${input.customer_id}` : sql``}
        ${customerRead ? sql`` : sql`AND ${sql.ref(parent ? 'l.customer_id' : 'p.customer_id')} IS NULL`}
        ${denied.length ? sql`AND (${sql.ref(parent ? 'l.branch_id' : 'p.branch_id')} IS NULL OR ${sql.ref(parent ? 'l.branch_id' : 'p.branch_id')} NOT IN (${sql.join(denied)}))` : sql``}
        ${input.active === undefined ? sql`` : sql`AND p.active=${input.active}`}
        ${after ? sql`AND p.id>${after}::uuid` : sql``} ORDER BY p.id LIMIT ${input.page_size + 1}`.execute(
          trx,
        )
      ).rows.map(pricingSerialize);
      return {
        items: rows.slice(0, input.page_size),
        next:
          rows.length > input.page_size
            ? Buffer.from(JSON.stringify({ identity, id: rows[input.page_size - 1]!.id })).toString(
                'base64url',
              )
            : null,
      };
    });
  }
  async detail(actor: ActorContext, id: string) {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'master.price_list.read');
      const row = await this.row(trx, actor, id);
      if (row.customer_id && !(await this.access.hasPermission(actor, 'master.customer.read', trx)))
        throw missing();
      return row;
    });
  }
  async validateList(
    trx: PricingTransaction,
    actor: ActorContext,
    input: z.infer<typeof priceListCreate>,
  ) {
    if (
      input.customer_id &&
      !(
        await sql`SELECT id FROM customers WHERE company_id=${actor.companyId} AND id=${input.customer_id} AND active AND deleted_at IS NULL FOR SHARE`.execute(
          trx,
        )
      ).rows[0]
    )
      throw missing();
    if (input.branch_id) {
      const branch = (
        await sql`SELECT id FROM branches WHERE company_id=${actor.companyId} AND id=${input.branch_id} AND active AND deleted_at IS NULL FOR SHARE`.execute(
          trx,
        )
      ).rows[0];
      if (
        !branch ||
        !this.access.isContextAllowed(
          await this.access.scopes(actor, trx),
          actor.companyId,
          input.branch_id,
        )
      )
        throw missing();
    }
    if (
      input.customer_type_id &&
      !(
        await sql`SELECT id FROM customer_types WHERE company_id=${actor.companyId} AND id=${input.customer_type_id} AND active AND deleted_at IS NULL FOR SHARE`.execute(
          trx,
        )
      ).rows[0]
    )
      throw missing();
  }
  async validateItem(
    trx: PricingTransaction,
    actor: ActorContext,
    parent: PricingRow,
    input: z.infer<typeof priceItemCreate>,
  ) {
    if (!parent.active) throw new AppError(409, 'STATE_CONFLICT', 'Price list is inactive');
    const now = (await sql<{ now: Date }>`SELECT clock_timestamp() AS now`.execute(trx)).rows[0]!
      .now;
    if (input.effective_from < now.toISOString())
      throw AppError.validation(
        'effective_from',
        'PAST_EFFECTIVE_DATE',
        'Pricing backdating is not authorized',
      );
    await this.validateList(
      trx,
      actor,
      priceListCreate.parse(
        Object.fromEntries(Object.keys(priceListFields.shape).map((k) => [k, parent[k]])),
      ),
    );
    if (
      input.effective_from < parent.effective_from ||
      (parent.effective_to !== null &&
        (input.effective_to === null || input.effective_to > parent.effective_to))
    )
      throw AppError.validation(
        'effective_from',
        'OUTSIDE_LIST_PERIOD',
        'Item period must be within the price list period',
      );
    const valid = (
      await sql`SELECT s.id FROM product_skus s JOIN products p ON p.id=s.product_id AND p.company_id=s.company_id JOIN units u ON u.company_id=s.company_id AND u.id=${input.unit_id}
      WHERE s.company_id=${actor.companyId} AND s.id=${input.sku_id} AND s.active AND s.sales_enabled AND s.deleted_at IS NULL AND p.active AND p.deleted_at IS NULL AND u.active AND u.deleted_at IS NULL
      AND EXISTS(SELECT 1 FROM sku_units su WHERE su.company_id=s.company_id AND su.sku_id=s.id AND su.unit_id=u.id AND su.active AND su.deleted_at IS NULL AND su.allow_sales
        AND su.effective_from<=${input.effective_from}::timestamptz AND (su.effective_to IS NULL OR ( ${input.effective_to}::timestamptz IS NOT NULL AND su.effective_to>=${input.effective_to}::timestamptz)))
      FOR SHARE OF s,p,u`.execute(trx)
    ).rows[0];
    if (!valid)
      throw AppError.validation(
        'unit_id',
        'INVALID_SALES_UNIT',
        'An active sales SKU and effective sales unit covering the item period are required',
      );
  }
  async validatePredecessor(
    trx: PricingTransaction,
    actor: ActorContext,
    parent: PricingRow,
    input: z.infer<typeof priceItemCreate>,
  ) {
    if (!input.supersedes_price_item_id) return null;
    const prior = await this.row(trx, actor, input.supersedes_price_item_id, true, true);
    if (prior.version_no !== input.supersedes_price_item_version_no)
      throw new AppError(409, 'VERSION_CONFLICT', 'Predecessor price version changed');
    if (
      !prior.active ||
      prior.price_list_id !== parent.id ||
      prior.sku_id !== input.sku_id ||
      prior.unit_id !== input.unit_id ||
      input.effective_from <= prior.effective_from ||
      (prior.effective_to !== null && input.effective_from >= prior.effective_to)
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Supersession must retain list/SKU/unit lineage and shorten the predecessor period',
      );
    return prior;
  }
  async save(
    actor: ActorContext,
    key: string,
    raw: unknown,
    id?: string,
    expected?: number,
    parentId?: string,
    // IMP-02: the legacy product import drafts prices inside its own commit transaction.
    outer?: PricingTransaction,
  ) {
    const item = Boolean(parentId),
      action = id ? 'update' : 'create';
    const patch = item ? priceItemPatch : priceListPatch;
    const input = id ? patch.parse(raw) : (item ? priceItemCreate : priceListCreate).parse(raw);
    const run = async (trx: PricingTransaction) => {
      await this.authorize(trx, actor, `master.price_list.${action}`);
      // Resource lock matches the final-approval lock and precedes draft row locks.
      if (item)
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`pricing-list:${actor.companyId}:${parentId}`},0))`.execute(
          trx,
        );
      const before = id ? await this.row(trx, actor, id, item, true) : null;
      if (item && before && before.price_list_id !== parentId) throw missing();
      const parent = item ? await this.row(trx, actor, parentId!, false, true) : null;
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: `master.price_list.${item ? 'item.' : ''}${action}`,
        key,
        requestHash: this.idempotency.requestHash({
          actorId: actor.userId,
          id: id ?? null,
          parentId: parentId ?? null,
          expected: expected ?? null,
          input,
        }),
      });
      if (claim.replay) return claim.responseJson as PricingRow;
      if (before && before.version_no !== expected)
        throw new AppError(409, 'VERSION_CONFLICT', 'Pricing version changed');
      if (before && item && before.active)
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Approved price versions are immutable; create a new non-overlapping version',
        );
      if (
        id &&
        (
          await sql`SELECT id FROM approval_requests WHERE company_id=${actor.companyId} AND subject_type='master.price_list_item' AND subject_id=${id} AND status IN ('PENDING','IN_REVIEW')`.execute(
            trx,
          )
        ).rows[0]
      )
        throw new AppError(409, 'STATE_CONFLICT', 'A pending price proposal cannot be edited');
      if (
        !item &&
        before &&
        (
          await sql`SELECT id FROM price_list_items WHERE company_id=${actor.companyId} AND price_list_id=${id} AND deleted_at IS NULL LIMIT 1`.execute(
            trx,
          )
        ).rows[0]
      )
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'A populated price list retains its scoped history; create a new list version',
        );
      const schema = item ? priceItemFields : priceListFields;
      const selected = before
        ? Object.fromEntries(Object.keys(schema.shape).map((k) => [k, before[k]]))
        : {};
      const mutable = Object.fromEntries(
        Object.entries(input).filter(([k]) => k !== 'expected_version'),
      );
      const canonical = (item ? priceItemCreate : priceListCreate).parse({
        ...selected,
        ...mutable,
      });
      if (item) {
        await this.validateItem(trx, actor, parent!, canonical as z.infer<typeof priceItemCreate>);
        await this.validatePredecessor(
          trx,
          actor,
          parent!,
          canonical as z.infer<typeof priceItemCreate>,
        );
      } else await this.validateList(trx, actor, canonical as z.infer<typeof priceListCreate>);
      if (
        (item ? parent!.customer_id : (canonical as z.infer<typeof priceListCreate>).customer_id) &&
        !(await this.access.hasPermission(actor, 'master.customer.read', trx))
      )
        throw new AppError(
          403,
          'FORBIDDEN',
          'Customer read authority is required for contract authoring',
        );
      const resourceId = id ?? randomUUID(),
        table = item ? 'price_list_items' : 'price_lists';
      const fields = Object.keys(canonical),
        values = Object.values(canonical);
      if (id)
        await sql`UPDATE ${sql.table(table)} SET ${sql.join(fields.map((k, i) => sql`${sql.ref(k)}=${values[i]}`))},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
          trx,
        );
      else
        await sql`INSERT INTO ${sql.table(table)} (id,company_id,created_by,active,${item ? sql`price_list_id,` : sql``}${sql.join(fields.map((k) => sql.ref(k)))}) VALUES(${resourceId},${actor.companyId},${actor.userId},${!item},${item ? sql`${parentId},` : sql``}${sql.join(values)})`.execute(
          trx,
        );
      const result = await this.row(trx, actor, resourceId, item);
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: `master.price_list.${item ? 'item.' : ''}${action}`,
        entityType: table,
        entityId: resourceId,
        branchId: result.branch_id,
        requestId: actor.requestId,
        before:
          before && (item || before.customer_id)
            ? { id: before.id, version_no: before.version_no, active: before.active }
            : before,
        after:
          item || result.customer_id
            ? {
                id: result.id,
                version_no: result.version_no,
                active: result.active,
                changed_fields: Object.keys(canonical),
              }
            : result,
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: item ? 'master.price_list_item' : 'master.price_list',
        aggregateId: resourceId,
        eventType: 'master.price.changed',
        requestId: actor.requestId,
        payload: { change: action, active: result.active, version_no: result.version_no },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: id ? 200 : 201,
        responseJson: result,
        resourceType: table,
        resourceId,
      });
      return result;
    };
    return outer ? run(outer) : this.db.transaction().execute(run);
  }

  /** The exact F0-B proposal that activates a draft price item (shared with the legacy import). */
  activationProposal(item: PricingRow, parent: PricingRow, reason: string) {
    return {
      sku_id: item.sku_id,
      unit_id: item.unit_id,
      selling_price: item.selling_price,
      minimum_price: item.minimum_price,
      supersedes_price_item_id: item.supersedes_price_item_id,
      supersedes_price_item_version_no: item.supersedes_price_item_version_no,
      effective_from: item.effective_from,
      effective_to: item.effective_to,
      price_list_id: parent.id,
      price_list_version_no: parent.version_no,
      ...(parent.customer_id
        ? {
            contract_customer_id: parent.customer_id,
            contract_reference: parent.contract_reference,
            contract_branch_id: parent.branch_id,
          }
        : {}),
      reason,
    };
  }
}
