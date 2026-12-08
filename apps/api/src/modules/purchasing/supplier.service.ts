import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ApiConfig } from '@tbpsr/config';
import { encryptSecret } from '@tbpsr/security';
import { sql } from 'kysely';
import type { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { SERVER_CONFIG } from '../../infrastructure/tokens.js';
import {
  PurchasingKernel,
  conflict,
  current,
  json,
  type PurchasingRecord,
  type PurchasingTransaction,
} from './purchasing-kernel.service.js';
import type { supplierSchema, contactSchema } from './purchasing.schemas.js';

@Injectable()
export class SupplierService {
  constructor(
    readonly kernel: PurchasingKernel,
    @Inject(SERVER_CONFIG) private readonly config: ApiConfig,
  ) {}
  async contacts(
    actor: ActorContext,
    supplierId?: string,
    input: { page_size: number; cursor?: string | undefined } = { page_size: 25 },
  ): Promise<PurchasingRecord> {
    return this.kernel.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'master.supplier_contact.read');
      if (supplierId) await this.row(trx, actor, supplierId);
      const rows = (
        await sql<PurchasingRecord>`SELECT id,supplier_id,name,role_title,phone,email,is_primary,active,version_no FROM supplier_contacts WHERE company_id=${actor.companyId} AND deleted_at IS NULL ${supplierId ? sql`AND supplier_id=${supplierId}` : sql``} ${input.cursor ? sql`AND id>${input.cursor}::uuid` : sql``} ORDER BY id LIMIT ${input.page_size + 1}`.execute(
          trx,
        )
      ).rows;
      return json({
        items: rows.slice(0, input.page_size),
        next_cursor: rows.length > input.page_size ? rows[input.page_size - 1]!.id : null,
      }) as PurchasingRecord;
    });
  }
  async contactDetail(actor: ActorContext, id: string): Promise<PurchasingRecord> {
    return this.kernel.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'master.supplier_contact.read');
      const row = (
        await sql<PurchasingRecord>`SELECT id,supplier_id,name,role_title,phone,email,is_primary,active,version_no FROM supplier_contacts WHERE company_id=${actor.companyId} AND id=${id} AND deleted_at IS NULL`.execute(
          trx,
        )
      ).rows[0];
      if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Supplier contact not found');
      return json(row) as PurchasingRecord;
    });
  }
  async contactOwner(actor: ActorContext, id: string, permission: string): Promise<string> {
    return this.kernel.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, permission);
      const row = (
        await sql<{
          supplier_id: string;
        }>`SELECT supplier_id FROM supplier_contacts WHERE company_id=${actor.companyId} AND id=${id} AND deleted_at IS NULL`.execute(
          trx,
        )
      ).rows[0];
      if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Supplier contact not found');
      return row.supplier_id;
    });
  }
  async authorize(
    trx: PurchasingTransaction,
    actor: ActorContext,
    permission: string,
  ): Promise<void> {
    await this.kernel.authorize(trx, actor, permission);
    if (!(await this.kernel.access.hasCompanyScope(actor, trx)))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Supplier Master requires company scope');
  }
  async row(
    trx: PurchasingTransaction,
    actor: ActorContext,
    id: string,
    lock = false,
  ): Promise<PurchasingRecord> {
    const result =
      await sql<PurchasingRecord>`SELECT id,company_id,supplier_no,name,phone,email,address_json,default_payment_term_days,active,version_no,
      CASE WHEN tax_number_ciphertext IS NULL THEN NULL ELSE 'MASKED' END AS tax_number FROM suppliers WHERE company_id=${actor.companyId} AND id=${id} AND deleted_at IS NULL ${lock ? sql`FOR UPDATE` : sql``}`.execute(
        trx,
      );
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Supplier not found');
    return result.rows[0];
  }
  async detail(actor: ActorContext, id: string): Promise<PurchasingRecord> {
    return this.kernel.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'master.supplier.read');
      const row = await this.row(trx, actor, id);
      const contacts = (await this.kernel.access.hasPermission(
        actor,
        'master.supplier_contact.read',
        trx,
      ))
        ? await sql<PurchasingRecord>`SELECT id,name,role_title,phone,email,is_primary,active,version_no FROM supplier_contacts WHERE company_id=${actor.companyId} AND supplier_id=${id} AND deleted_at IS NULL ORDER BY name,id`.execute(
            trx,
          )
        : null;
      return { ...row, ...(contacts ? { contacts: contacts.rows } : {}) };
    });
  }
  async save(
    actor: ActorContext,
    key: string,
    input: Omit<z.infer<typeof supplierSchema>, 'tax_number'> & {
      tax_number?: string | null | undefined;
    },
    id?: string,
    expected?: number,
    outer?: PurchasingTransaction,
  ): Promise<PurchasingRecord> {
    const permission = id ? 'master.supplier.update' : 'master.supplier.create';
    return this.kernel.command(
      actor,
      permission,
      key,
      'supplier.save',
      { id: id ?? null, expected: expected ?? null, input },
      (trx) => this.authorize(trx, actor, permission),
      async (trx) => {
        const supplierId = id ?? randomUUID();
        if (id) {
          const row = await this.row(trx, actor, id, true);
          current({ version_no: Number(row.version_no) }, expected!);
        }
        const secret = input.tax_number
          ? encryptSecret(
              input.tax_number,
              this.config.encryption.key,
              this.config.encryption.keyId,
            )
          : null;
        if (id)
          await sql`UPDATE suppliers SET supplier_no=${input.supplier_no},name=${input.name},phone=${input.phone},email=${input.email},address_json=${JSON.stringify(input.address_json)}::jsonb,default_payment_term_days=${input.default_payment_term_days},tax_number_ciphertext=${input.tax_number === undefined ? sql`tax_number_ciphertext` : (secret?.ciphertext ?? null)},tax_number_key_id=${input.tax_number === undefined ? sql`tax_number_key_id` : (secret?.keyId ?? null)},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
            trx,
          );
        else
          await sql`INSERT INTO suppliers(id,company_id,supplier_no,name,phone,email,address_json,default_payment_term_days,tax_number_ciphertext,tax_number_key_id,created_by)
        VALUES(${supplierId},${actor.companyId},${input.supplier_no},${input.name},${input.phone},${input.email},${JSON.stringify(input.address_json)}::jsonb,${input.default_payment_term_days},${secret?.ciphertext ?? null},${secret?.keyId ?? null},${actor.userId})`.execute(
            trx,
          );
        const row = await this.row(trx, actor, supplierId);
        await this.kernel.evidence(
          trx,
          actor,
          'master.supplier',
          supplierId,
          id ? 'master.supplier.updated' : 'master.supplier.created',
          row,
        );
        return row;
      },
      outer,
    );
  }
  async deactivate(
    actor: ActorContext,
    id: string,
    key: string,
    expected: number,
  ): Promise<PurchasingRecord> {
    return this.kernel.command(
      actor,
      'master.supplier.deactivate',
      key,
      'supplier.deactivate',
      { id, expected },
      (trx) => this.authorize(trx, actor, 'master.supplier.deactivate'),
      async (trx) => {
        const row = await this.row(trx, actor, id, true);
        current({ version_no: Number(row.version_no) }, expected);
        await sql`UPDATE suppliers SET active=false,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
          trx,
        );
        const result = await this.row(trx, actor, id);
        await this.kernel.evidence(
          trx,
          actor,
          'master.supplier',
          id,
          'master.supplier.deactivated',
          result,
        );
        return result;
      },
    );
  }
  async contact(
    actor: ActorContext,
    supplierId: string,
    key: string,
    input: z.infer<typeof contactSchema>,
    id?: string,
    expected?: number,
  ): Promise<PurchasingRecord> {
    const permission = id ? 'master.supplier_contact.update' : 'master.supplier_contact.create';
    return this.kernel.command(
      actor,
      permission,
      key,
      'supplier.contact',
      { supplierId, id: id ?? null, expected: expected ?? null, input },
      (trx) => this.authorize(trx, actor, permission),
      async (trx) => {
        const supplier = await this.row(trx, actor, supplierId, true);
        if (!supplier.active) conflict('Active supplier is required');
        const contactId = id ?? randomUUID();
        if (id) {
          const existing = await sql<{
            version_no: number;
          }>`SELECT version_no FROM supplier_contacts WHERE company_id=${actor.companyId} AND supplier_id=${supplierId} AND id=${id} AND deleted_at IS NULL FOR UPDATE`.execute(
            trx,
          );
          if (!existing.rows[0])
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Supplier contact not found');
          current(existing.rows[0], expected!);
          await sql`UPDATE supplier_contacts SET name=${input.name},role_title=${input.role_title},phone=${input.phone},email=${input.email},is_primary=${input.is_primary},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
            trx,
          );
        } else
          await sql`INSERT INTO supplier_contacts(id,company_id,supplier_id,name,role_title,phone,email,is_primary,created_by) VALUES(${contactId},${actor.companyId},${supplierId},${input.name},${input.role_title},${input.phone},${input.email},${input.is_primary},${actor.userId})`.execute(
            trx,
          );
        const result =
          await sql<PurchasingRecord>`SELECT id,supplier_id,name,role_title,phone,email,is_primary,active,version_no FROM supplier_contacts WHERE company_id=${actor.companyId} AND id=${contactId}`.execute(
            trx,
          );
        const row = json(result.rows[0]) as PurchasingRecord;
        await this.kernel.evidence(
          trx,
          actor,
          'master.supplier_contact',
          contactId,
          id ? 'master.supplier_contact.updated' : 'master.supplier_contact.created',
          row,
        );
        return row;
      },
    );
  }
  async deactivateContact(
    actor: ActorContext,
    supplierId: string,
    id: string,
    key: string,
    expected: number,
  ): Promise<PurchasingRecord> {
    return this.kernel.command(
      actor,
      'master.supplier_contact.deactivate',
      key,
      'supplier.contact.deactivate',
      { supplierId, id, expected },
      (trx) => this.authorize(trx, actor, 'master.supplier_contact.deactivate'),
      async (trx) => {
        await this.row(trx, actor, supplierId, true);
        const row = await sql<{
          version_no: number;
        }>`SELECT version_no FROM supplier_contacts WHERE company_id=${actor.companyId} AND supplier_id=${supplierId} AND id=${id} FOR UPDATE`.execute(
          trx,
        );
        if (!row.rows[0])
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Supplier contact not found');
        current(row.rows[0], expected);
        const result =
          await sql<PurchasingRecord>`UPDATE supplier_contacts SET active=false,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id} RETURNING id,supplier_id,name,active,version_no`.execute(
            trx,
          );
        const evidence = json(result.rows[0]) as PurchasingRecord;
        await this.kernel.evidence(
          trx,
          actor,
          'master.supplier_contact',
          id,
          'master.supplier_contact.deactivated',
          evidence,
        );
        return evidence;
      },
    );
  }
}
