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
  customerPage,
  matchPhone,
  matchTax,
  matchText,
  type CustomerInput,
  type CustomerPatch,
} from './customer.schemas.js';

type Trx = Transaction<DatabaseSchema>;
export type CustomerRow = Record<string, JsonValue> & { id: string; version_no: number };
type Kind = 'customer' | 'customer_type';
const table = (kind: Kind) => (kind === 'customer' ? 'customers' : 'customer_types');
const safeColumns = sql`id,company_id,customer_no,customer_type_id,name,alias,phone,email,
  CASE WHEN tax_number_ciphertext IS NULL THEN NULL ELSE 'MASKED' END AS tax_number,
  CASE WHEN identity_number_encrypted IS NULL THEN NULL ELSE 'MASKED' END AS identity_number,
  default_payment_term_days,active,version_no`;
const typeColumns = sql`id,company_id,code,name,default_payment_term_days,credit_allowed,active,version_no`;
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
      await sql<CustomerRow>`SELECT ${kind === 'customer' ? safeColumns : typeColumns}
      FROM ${sql.table(table(kind))} WHERE company_id=${actor.companyId} AND id=${id} AND deleted_at IS NULL
      ${lock ? sql`FOR UPDATE` : sql``}`.execute(trx)
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Customer resource not found');
    return row;
  }

  async list(actor: ActorContext, kind: Kind, input: z.infer<typeof customerPage>) {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, `master.${kind}.read`);
      const identity = JSON.stringify([
        actor.companyId,
        kind,
        input.search ?? null,
        input.active ?? null,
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
        await sql<CustomerRow>`SELECT ${kind === 'customer' ? safeColumns : typeColumns} FROM ${sql.table(table(kind))}
        WHERE company_id=${actor.companyId} AND deleted_at IS NULL
        ${input.active === undefined ? sql`` : sql`AND active=${input.active}`}
        ${after ? sql`AND id>${after}::uuid` : sql``}
        ${search ? (kind === 'customer' ? sql`AND (customer_no ILIKE ${search} OR name ILIKE ${search} OR alias ILIKE ${search} OR phone ILIKE ${search} OR email ILIKE ${search})` : sql`AND (code ILIKE ${search} OR name ILIKE ${search})`) : sql``}
        ORDER BY id LIMIT ${input.page_size + 1}`.execute(trx)
      ).rows;
      if (kind === 'customer')
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: 'master.customer.read',
          entityType: 'customer_list',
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
      // Audit only safe metadata. Never persist a decrypted identity or profile PII.
      if (kind === 'customer')
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: 'master.customer.read',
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
  ) {
    const action = id ? 'update' : 'create';
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, `master.${kind}.${action}`);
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
      const evidence = customerEvidence(result, fields);
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: `master.${kind}.${id ? 'updated' : 'created'}`,
        entityType: kind,
        entityId: resourceId,
        requestId: actor.requestId,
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
    });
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
      async (trx, resourceId) => {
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

  saveCustomer(
    actor: ActorContext,
    key: string,
    input: CustomerInput | Omit<CustomerPatch, 'expected_version'>,
    id?: string,
    expected?: number,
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
    );
  }
}
