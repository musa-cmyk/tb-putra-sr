import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ApiConfig } from '@tbpsr/config';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { encryptSecret, hmacHex } from '@tbpsr/security';
import { sql, type Transaction } from 'kysely';
import type { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE, SERVER_CONFIG } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import {
  customerCreate,
  customerUpdate,
  customerTypeCreate,
  customerTypeUpdate,
  matchPhone,
  matchTax,
  matchText,
  type CustomerInput,
  type CustomerPatch,
  customerContactCreate,
  customerContactUpdate,
  customerAddressCreate,
  customerAddressUpdate,
  customerChildPage,
  customerDeactivate,
} from './customer.schemas.js';

type Trx = Transaction<DatabaseSchema>;
export type CustomerRow = Record<string, JsonValue> & { id: string; version_no: number };
const customerParent = (row: CustomerRow) => {
  if (typeof row.customer_id !== 'string')
    throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Customer resource not found');
  return row.customer_id;
};
export type CustomerKind = 'customer' | 'customer_type' | 'customer_contact' | 'customer_address';
type Kind = CustomerKind;
// K-CUS-06: owner-approved applicability; never reuse another domain's reason.
const reasonModule: Record<Kind, string> = {
  customer: 'CUSTOMER',
  customer_type: 'CUSTOMER_TYPE',
  customer_contact: 'CUSTOMER_CONTACT',
  customer_address: 'CUSTOMER_ADDRESS',
};
const table = (kind: Kind) =>
  ({
    customer: 'customers',
    customer_type: 'customer_types',
    customer_contact: 'customer_contacts',
    customer_address: 'customer_addresses',
  })[kind];
const isChild = (kind: Kind) => kind === 'customer_contact' || kind === 'customer_address';
const safeColumns = sql`id,company_id,customer_no,customer_type_id,name,alias,phone,email,
  CASE WHEN tax_number_ciphertext IS NULL THEN NULL ELSE 'MASKED' END AS tax_number,
  CASE WHEN identity_number_encrypted IS NULL THEN NULL ELSE 'MASKED' END AS identity_number,
  default_payment_term_days,active,version_no`;
const typeColumns = sql`id,company_id,code,name,default_payment_term_days,credit_allowed,active,version_no`;
const columns = (kind: Kind) =>
  kind === 'customer'
    ? safeColumns
    : kind === 'customer_type'
      ? typeColumns
      : kind === 'customer_contact'
        ? sql`id,company_id,customer_id,name,role_title,phone,email,is_primary,active,version_no`
        : sql`id,company_id,customer_id,address_type,label,address_line,province,city,postal_code,latitude::text,longitude::text,is_default,active,version_no`;
export const customerEvidence = (row: CustomerRow, fields: string[]) => ({
  id: row.id,
  version_no: row.version_no,
  active: row.active ?? null,
  changed_fields: fields,
});

@Injectable()
export class CustomerMasterService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(SERVER_CONFIG) private readonly config: ApiConfig,
    private readonly access: AccessPolicyService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
  ) {}

  private async authorize(trx: Trx, actor: ActorContext, permission: string) {
    const session = (
      await sql<{
        selected_branch_id: string | null;
        selected_warehouse_id: string | null;
        selected_counter_id: string | null;
      }>`
      SELECT s.selected_branch_id,s.selected_warehouse_id,s.selected_counter_id
      FROM users u JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id
      WHERE u.id=${actor.userId} AND u.company_id=${actor.companyId} AND u.active AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
        AND s.id=${actor.sessionId} AND s.status='ACTIVE' AND s.revoked_at IS NULL AND s.security_epoch=${actor.securityEpoch}
        AND s.absolute_expires_at>now() AND s.idle_expires_at>now() FOR SHARE OF u,s`.execute(trx)
    ).rows[0];
    if (!session)
      throw new AppError(
        401,
        'AUTHENTICATION_REQUIRED',
        'Current authenticated session is required',
      );
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Customer permission is required');
    const scopes = await this.access.scopes(actor, trx);
    if (
      !this.access.isContextAllowed(scopes, actor.companyId) ||
      !this.access.isContextAllowed(
        scopes,
        actor.companyId,
        session.selected_branch_id,
        session.selected_warehouse_id,
        session.selected_counter_id,
      )
    ) {
      throw new AppError(
        403,
        'SCOPE_FORBIDDEN',
        'Customer Master requires effective company authority',
      );
    }
  }

  private async row(
    trx: Trx,
    actor: ActorContext,
    kind: Kind,
    id: string,
    lock = false,
  ): Promise<CustomerRow> {
    const row = (
      await sql<CustomerRow>`SELECT ${columns(kind)}
      FROM ${sql.table(table(kind))} WHERE company_id=${actor.companyId} AND id=${id} AND deleted_at IS NULL
      ${lock ? sql`FOR UPDATE` : sql``}`.execute(trx)
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Customer resource not found');
    return row;
  }

  async list(actor: ActorContext, kind: Kind, input: z.infer<typeof customerChildPage>) {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, `master.${kind}.read`);
      if (isChild(kind)) {
        await this.authorize(trx, actor, 'master.customer.read');
        if (input.customer_id) await this.row(trx, actor, 'customer', input.customer_id);
      }
      const identity = JSON.stringify([
        actor.companyId,
        kind,
        input.search ?? null,
        input.active ?? null,
        ...(isChild(kind) ? [input.customer_id ?? null] : []),
      ]);
      let after: string | undefined;
      if (input.cursor) {
        try {
          const cursor = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')) as {
            identity?: string;
            id?: string;
          };
          if (
            cursor.identity !== identity ||
            !cursor.id ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor.id)
          )
            throw new Error('cursor');
          after = cursor.id;
        } catch {
          throw AppError.validation('cursor', 'INVALID_CURSOR', 'Cursor does not match this view');
        }
      }
      const search = input.search ? `%${input.search.replace(/[\\%_]/g, '\\$&')}%` : null;
      const rows = (
        await sql<CustomerRow>`SELECT ${columns(kind)} FROM ${sql.table(table(kind))}
        WHERE company_id=${actor.companyId} AND deleted_at IS NULL
        ${input.active === undefined ? sql`` : sql`AND active=${input.active}`}
        ${isChild(kind) && input.customer_id ? sql`AND customer_id=${input.customer_id}` : sql``}
        ${after ? sql`AND id>${after}::uuid` : sql``}
        ${search ? (kind === 'customer' ? sql`AND (customer_no ILIKE ${search} OR name ILIKE ${search} OR alias ILIKE ${search} OR phone ILIKE ${search} OR email ILIKE ${search})` : kind === 'customer_type' ? sql`AND (code ILIKE ${search} OR name ILIKE ${search})` : kind === 'customer_contact' ? sql`AND (name ILIKE ${search} OR phone ILIKE ${search} OR email ILIKE ${search})` : sql`AND (label ILIKE ${search} OR city ILIKE ${search})`) : sql``}
        ORDER BY id LIMIT ${input.page_size + 1}`.execute(trx)
      ).rows;
      if (kind !== 'customer_type')
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: `master.${kind}.read`,
          entityType: `${kind}_list`,
          entityId: actor.companyId,
          requestId: actor.requestId,
          after: { result_count: Math.min(rows.length, input.page_size) },
        });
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
  async detail(actor: ActorContext, kind: Kind, id: string) {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, `master.${kind}.read`);
      const row = await this.row(trx, actor, kind, id);
      if (isChild(kind)) {
        await this.authorize(trx, actor, 'master.customer.read');
        await this.row(trx, actor, 'customer', customerParent(row));
      }
      // Audit only safe metadata. Never persist a decrypted identity or profile PII.
      if (kind !== 'customer_type')
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: `master.${kind}.read`,
          entityType: kind,
          entityId: id,
          requestId: actor.requestId,
          after: customerEvidence(row, []),
        });
      return row;
    });
  }

  private async command(
    actor: ActorContext,
    kind: Kind,
    key: string,
    input: unknown,
    id: string | undefined,
    expected: number | undefined,
    fields: string[],
    execute: (trx: Trx, id: string, before?: CustomerRow) => Promise<void>,
    parentId?: string,
    action = id ? 'update' : 'create',
    reasonCodeId?: string,
    outer?: Trx,
  ) {
    // IMP-01: a migration commit runs every row inside its own transaction (outer).
    const run = async (trx: Trx) => {
      await this.authorize(trx, actor, `master.${kind}.${action}`);
      if (isChild(kind)) {
        await this.authorize(trx, actor, 'master.customer.read');
        const child = id ? await this.row(trx, actor, kind, id) : undefined;
        const parent = await this.row(
          trx,
          actor,
          'customer',
          child ? customerParent(child) : parentId!,
          true,
        );
        if (parentId && parent.id !== parentId)
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Customer resource not found');
        if (!parent.active)
          throw new AppError(409, 'STATE_CONFLICT', 'Active parent Customer is required');
      }
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: `master.${kind}.${action}`,
        key,
        requestHash: hmacHex(
          this.idempotency.requestHash({
            actor: actor.userId,
            id: id ?? null,
            expected: expected ?? null,
            ...(parentId ? { parentId } : {}),
            input,
          }),
          this.config.encryption.key,
        ),
      });
      if (claim.replay) return claim.responseJson as CustomerRow;
      const before = id ? await this.row(trx, actor, kind, id, true) : undefined;
      if (before && before.version_no !== expected)
        throw new AppError(409, 'VERSION_CONFLICT', 'Current resource version is required');
      const resourceId = id ?? randomUUID();
      await execute(trx, resourceId, before);
      const result = await this.row(trx, actor, kind, resourceId);
      const evidence = {
        ...customerEvidence(result, fields),
        ...(reasonCodeId ? { reason_code_id: reasonCodeId } : {}),
      };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: `master.${kind}.${action === 'deactivate' ? 'deactivated' : id ? 'updated' : 'created'}`,
        entityType: kind,
        entityId: resourceId,
        requestId: actor.requestId,
        ...(reasonCodeId ? { reasonCodeId } : {}),
        ...(before ? { before: customerEvidence(before, fields) } : {}),
        after: evidence,
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: kind,
        aggregateId: resourceId,
        eventType: `master.${kind}.changed`,
        requestId: actor.requestId,
        payload: evidence,
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: id ? 200 : 201,
        responseJson: result,
        resourceType: kind,
        resourceId,
      });
      return result;
    };
    return outer ? run(outer) : this.db.transaction().execute(run);
  }

  saveType(
    actor: ActorContext,
    key: string,
    input: { code?: string | undefined; name?: string | undefined },
    id?: string,
    expected?: number,
  ) {
    input = id ? customerTypeUpdate.parse(input) : customerTypeCreate.parse(input);
    return this.command(
      actor,
      'customer_type',
      key,
      input,
      id,
      expected,
      Object.keys(input),
      async (trx, resourceId, before) => {
        if (before && !before.active)
          throw new AppError(409, 'STATE_CONFLICT', 'Inactive Customer Type cannot be edited');
        if (id)
          await sql`UPDATE customer_types SET code=COALESCE(${input.code ?? null},code),name=COALESCE(${input.name ?? null},name),
        version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${resourceId}`.execute(
            trx,
          );
        else
          await sql`INSERT INTO customer_types(id,company_id,code,name,created_by)
        VALUES(${resourceId},${actor.companyId},${input.code!},${input.name!},${actor.userId})`.execute(
            trx,
          );
      },
    );
  }

  saveChild(
    actor: ActorContext,
    kind: 'customer_contact' | 'customer_address',
    key: string,
    value: unknown,
    id?: string,
    expected?: number,
    parentId?: string,
    outer?: Trx,
  ) {
    const schema =
      kind === 'customer_contact'
        ? id
          ? customerContactUpdate
          : customerContactCreate
        : id
          ? customerAddressUpdate
          : customerAddressCreate;
    const parsed = schema.parse(value);
    const input: Record<string, unknown> = { ...parsed };
    delete input.expected_version;
    const parent =
      parentId ?? (typeof input.customer_id === 'string' ? input.customer_id : undefined);
    if (parentId && input.customer_id && input.customer_id !== parentId)
      throw AppError.validation(
        'customer_id',
        'PARENT_MISMATCH',
        'Customer parent must match the route',
      );
    return this.command(
      actor,
      kind,
      key,
      input,
      id,
      expected,
      Object.keys(input),
      async (trx, resourceId, before) => {
        if (before && !before.active)
          throw new AppError(409, 'STATE_CONFLICT', 'Inactive Customer record cannot be edited');
        const next = { ...before, ...input };
        const flag = kind === 'customer_contact' ? 'is_primary' : 'is_default';
        if (next[flag]) {
          const used = (
            await sql`SELECT id FROM ${sql.table(table(kind))}
          WHERE company_id=${actor.companyId} AND customer_id=${String(next.customer_id)} AND id<>${resourceId}
          AND active AND deleted_at IS NULL AND ${sql.ref(flag)}
          ${kind === 'customer_address' ? sql`AND address_type=${String(next.address_type)}` : sql``} LIMIT 1`.execute(
              trx,
            )
          ).rows;
          if (used.length)
            throw new AppError(
              409,
              'STATE_CONFLICT',
              'An active primary/default already exists. Update that record with its current version first.',
            );
        }
        const entries = Object.entries(input);
        if (id)
          await sql`UPDATE ${sql.table(table(kind))} SET ${sql.join(entries.map(([field, value]) => sql`${sql.ref(field)}=${value ?? null}`))},
        version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${resourceId}`.execute(
            trx,
          );
        else
          await sql`INSERT INTO ${sql.table(table(kind))}(id,company_id,created_by,${sql.join(entries.map(([field]) => sql.ref(field)))})
        VALUES(${resourceId},${actor.companyId},${actor.userId},${sql.join(entries.map(([, value]) => sql`${value ?? null}`))})`.execute(
            trx,
          );
      },
      parent,
      undefined,
      undefined,
      outer,
    );
  }

  deactivate(
    actor: ActorContext,
    kind: Kind,
    key: string,
    id: string,
    expected: number,
    value: unknown,
  ) {
    const input = customerDeactivate.parse(value);
    return this.command(
      actor,
      kind,
      key,
      input,
      id,
      expected,
      ['active'],
      async (trx, _id, before) => {
        if (!before?.active)
          throw new AppError(409, 'STATE_CONFLICT', 'Customer record is already inactive');
        const reason = (
          await sql<{
            requires_note: boolean;
            requires_attachment: boolean;
          }>`SELECT requires_note,requires_attachment FROM reason_codes
        WHERE company_id=${actor.companyId} AND id=${input.reason_code_id}
          AND module=${reasonModule[kind]} AND active AND deleted_at IS NULL FOR SHARE`.execute(trx)
        ).rows[0];
        if (!reason)
          throw AppError.validation(
            'reason_code_id',
            'INVALID_REFERENCE',
            'An active canonical reason for this Customer resource and company is required',
          );
        if (reason.requires_note && !input.notes?.trim())
          throw AppError.validation('notes', 'REASON_NOTE_REQUIRED', 'This reason requires a note');
        if (reason.requires_attachment)
          throw new AppError(
            409,
            'DEPENDENCY_UNAVAILABLE',
            'Canonical attachment verification is unavailable',
          );
        if (kind === 'customer_type') {
          const used = (
            await sql`SELECT id FROM customers WHERE company_id=${actor.companyId} AND customer_type_id=${id}
          AND active AND deleted_at IS NULL LIMIT 1`.execute(trx)
          ).rows;
          if (used.length)
            throw new AppError(
              409,
              'STATE_CONFLICT',
              'Customer Type is required by an active Customer',
            );
        }
        if (kind !== 'customer_contact') {
          // K-CUS-06: active profile children are not transactions. Customer
          // Sales/Finance, Type pricing, and Address Delivery checks remain
          // unavailable; absence of their tables is not a successful check.
          throw new AppError(
            409,
            'DEPENDENCY_UNAVAILABLE',
            `${kind === 'customer' ? 'Customer Sales/Finance' : kind === 'customer_type' ? 'Customer Type pricing' : 'Customer Address Delivery'} reference verification is unavailable`,
          );
        }
        // The locked schema has no transaction consumer of customer_contacts.
        // Freeze FK DDL during the check/update and fail closed if a later module
        // adds a consumer whose live/history semantics have not been implemented.
        // This does not treat ordinary audit/outbox history as an active consumer.
        await sql`LOCK TABLE customer_contacts IN ROW EXCLUSIVE MODE`.execute(trx);
        const dependencies = (
          await sql<{ present: boolean }>`SELECT EXISTS (
            SELECT 1 FROM pg_constraint WHERE contype='f'
              AND confrelid='public.customer_contacts'::regclass
          ) AS present`.execute(trx)
        ).rows[0];
        if (!dependencies || dependencies.present)
          throw new AppError(
            409,
            'DEPENDENCY_UNAVAILABLE',
            'Customer Contact consumer reference verification is unavailable',
          );
        await sql`UPDATE customer_contacts SET active=false,version_no=version_no+1,
          updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${id}`.execute(trx);
      },
      undefined,
      'deactivate',
      input.reason_code_id,
    );
  }

  saveCustomer(
    actor: ActorContext,
    key: string,
    input: CustomerInput | Omit<CustomerPatch, 'expected_version'>,
    id?: string,
    expected?: number,
    outer?: Trx,
  ) {
    input = id ? customerUpdate.parse(input) : customerCreate.parse(input);
    return this.command(
      actor,
      'customer',
      key,
      input,
      id,
      expected,
      Object.keys(input),
      async (trx, resourceId, before) => {
        if (before && !before.active)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Inactive customer cannot be edited in this batch',
          );
        const next = { ...before, ...input };
        const type = (
          await sql`SELECT id FROM customer_types WHERE company_id=${actor.companyId} AND id=${String(next.customer_type_id)}
        AND active AND deleted_at IS NULL FOR SHARE`.execute(trx)
        ).rows[0];
        if (!type)
          throw AppError.validation(
            'customer_type_id',
            'INVALID_REFERENCE',
            'An active Customer Type in this company is required',
          );
        // Serialize candidate check + write in the company. Shared phone/email is
        // only a candidate, never a unique identity or an automatic merge.
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`customer-match:${actor.companyId}`},0))`.execute(
          trx,
        );
        const raw = id
          ? (
              await sql<{
                tax_match_hmac: string | null;
              }>`SELECT tax_match_hmac FROM customers WHERE company_id=${actor.companyId} AND id=${id}`.execute(
                trx,
              )
            ).rows[0]
          : undefined;
        // Key rotation must not make older tax fingerprints invisible to review.
        // Canonical key migration is a separate operation, never a silent rewrite.
        if (input.tax_number) {
          const legacy = (
            await sql`SELECT id FROM customers WHERE company_id=${actor.companyId}
            AND deleted_at IS NULL AND tax_number_key_id IS NOT NULL
            AND tax_number_key_id<>${this.config.encryption.keyId} LIMIT 1`.execute(trx)
          ).rows[0];
          if (legacy)
            throw new AppError(
              409,
              'STATE_CONFLICT',
              'Sensitive identity matching requires canonical key migration',
              false,
              [
                {
                  field: 'tax_number',
                  code: 'CUSTOMER_IDENTITY_KEY_MIGRATION_REQUIRED',
                  message:
                    'Sensitive identity matching is unavailable until key migration is complete',
                },
              ],
            );
        }
        const taxMatch =
          input.tax_number === undefined
            ? (raw?.tax_match_hmac ?? null)
            : input.tax_number === null
              ? null
              : hmacHex(
                  `customer-tax:${actor.companyId}:${matchTax(input.tax_number)}`,
                  this.config.encryption.key,
                );
        const name = matchText(String(next.name)),
          alias = matchText(next.alias as string | null),
          phone = matchPhone(next.phone as string | null),
          email = matchText(next.email as string | null);
        const number = (
          await sql`SELECT id FROM customers WHERE company_id=${actor.companyId} AND customer_no=${String(next.customer_no)} AND id<>${resourceId}`.execute(
            trx,
          )
        ).rows;
        if (number.length)
          throw new AppError(409, 'DUPLICATE_BUSINESS_KEY', 'Customer number already exists');
        const candidates = (
          await sql`SELECT id FROM customers WHERE company_id=${actor.companyId} AND id<>${resourceId} AND deleted_at IS NULL
        AND (name_match=${name} OR (${alias}::text IS NOT NULL AND (name_match=${alias} OR alias_match=${alias}))
          OR alias_match=${name} OR (${phone}::text IS NOT NULL AND phone_match=${phone})
          OR (${email}::text IS NOT NULL AND email_match=${email}) OR (${taxMatch}::text IS NOT NULL AND tax_match_hmac=${taxMatch})) LIMIT 1`.execute(
            trx,
          )
        ).rows;
        if (candidates.length)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'A duplicate candidate requires verification; the authorized verification policy is not yet configured',
            false,
            [
              {
                field: 'name',
                code: 'CUSTOMER_DUPLICATE_REVIEW_REQUIRED',
                message:
                  'Candidate data requires authorized review. No merge or override was performed.',
              },
            ],
          );
        const changes: Record<string, unknown> = {
          ...input,
          name_match: name,
          alias_match: alias,
          phone_match: phone,
          email_match: email,
        };
        delete changes.identity_number;
        delete changes.tax_number;
        if (input.tax_number !== undefined) {
          const encrypted = input.tax_number
            ? encryptSecret(
                input.tax_number,
                this.config.encryption.key,
                this.config.encryption.keyId,
              )
            : null;
          changes.tax_number_ciphertext = encrypted?.ciphertext ?? null;
          changes.tax_number_key_id = encrypted?.keyId ?? null;
          changes.tax_match_hmac = taxMatch;
        }
        if (input.identity_number !== undefined) {
          const encrypted = input.identity_number
            ? encryptSecret(
                input.identity_number,
                this.config.encryption.key,
                this.config.encryption.keyId,
              )
            : null;
          changes.identity_number_encrypted = encrypted
            ? JSON.stringify({
                key_id: encrypted.keyId,
                ciphertext: encrypted.ciphertext.toString('base64'),
              })
            : null;
        }
        if (id) {
          const sets = Object.entries(changes).map(
            ([field, value]) => sql`${sql.ref(field)}=${value ?? null}`,
          );
          await sql`UPDATE customers SET ${sql.join(sets)},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${resourceId}`.execute(trx);
        } else {
          const entries = Object.entries(changes);
          await sql`INSERT INTO customers(id,company_id,created_by,${sql.join(entries.map(([field]) => sql.ref(field)))})
          VALUES(${resourceId},${actor.companyId},${actor.userId},${sql.join(entries.map(([, value]) => sql`${value ?? null}`))})`.execute(
            trx,
          );
        }
      },
      undefined,
      undefined,
      undefined,
      outer,
    );
  }
}
