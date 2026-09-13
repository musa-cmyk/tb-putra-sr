import { resolveTxt } from 'node:dns/promises';
import { randomUUID } from 'node:crypto';
import { connect } from 'node:tls';
import { Inject, Injectable } from '@nestjs/common';
import type { ServerConfig } from '@tbpsr/config';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { hmacHex, normalizeHostname } from '@tbpsr/security';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE, SERVER_CONFIG } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { HostnameResolutionService, type SiteType } from './hostname-resolution.service.js';

interface HostAdminRow {
  id: string;
  company_id: string;
  hostname: string;
  site_type: SiteType;
  hostname_type: 'PRIMARY' | 'ALIAS' | 'STAGING';
  verification_status: 'PENDING' | 'VERIFIED' | 'REVOKED';
  is_primary: boolean;
  redirect_to_primary: boolean;
  verification_method: 'DNS_TXT' | 'MANAGED_DOMAIN' | 'STAGING_SYSTEM' | null;
  verified_at: Date | null;
  active: boolean;
  version_no: number;
  created_at: Date;
  updated_at: Date;
}

function publicRow(row: HostAdminRow): Record<string, JsonValue> {
  return {
    id: row.id,
    company_id: row.company_id,
    hostname: row.hostname,
    site_type: row.site_type,
    hostname_type: row.hostname_type,
    verification_status: row.verification_status,
    is_primary: row.is_primary,
    redirect_to_primary: row.redirect_to_primary,
    verification_method: row.verification_method,
    verified_at: row.verified_at?.toISOString() ?? null,
    active: row.active,
    version_no: row.version_no,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

@Injectable()
export class HostnameAdministrationService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
    private readonly resolver: HostnameResolutionService,
  ) {}

  async list(companyId: string): Promise<Record<string, JsonValue>[]> {
    const result = await sql<HostAdminRow>`
      SELECT id, company_id, hostname, site_type, hostname_type, verification_status,
             is_primary, redirect_to_primary, verification_method, verified_at, active,
             version_no, created_at, updated_at
      FROM company_hostnames WHERE company_id = ${companyId} AND deleted_at IS NULL
      ORDER BY hostname
    `.execute(this.db);
    return result.rows.map(publicRow);
  }

  private verificationToken(companyId: string, idempotencyKey: string, hostname: string): string {
    return Buffer.from(
      hmacHex(`hostname:${companyId}:${idempotencyKey}:${hostname}`, this.config.tokenHmac.key),
      'hex',
    ).toString('base64url');
  }

  async create(
    actor: ActorContext,
    idempotencyKey: string,
    input: {
      hostname: string;
      site_type: SiteType;
      hostname_type: 'PRIMARY' | 'ALIAS' | 'STAGING';
      redirect_to_primary?: boolean;
      verification_method: 'DNS_TXT' | 'MANAGED_DOMAIN' | 'STAGING_SYSTEM';
    },
  ): Promise<Record<string, JsonValue>> {
    const hostname = normalizeHostname(input.hostname, this.config.appEnv);
    if (input.hostname_type === 'STAGING' && this.config.appEnv === 'production') {
      throw AppError.validation(
        'hostname_type',
        'WRONG_ENVIRONMENT',
        'STAGING hostname is not allowed in production',
      );
    }
    const requestHash = this.idempotency.requestHash({ ...input, hostname });
    const result = await this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'PUB-ADM-016',
        key: idempotencyKey,
        requestHash,
      });
      const token = this.verificationToken(actor.companyId, idempotencyKey, hostname);
      if (claim.replay) {
        return { ...(claim.responseJson as Record<string, JsonValue>), verification_token: token };
      }
      const id = randomUUID();
      const tokenHash = hmacHex(token, this.config.tokenHmac.key);
      const isPrimary = input.hostname_type === 'PRIMARY';
      try {
        await sql`
          INSERT INTO company_hostnames(
            id, company_id, hostname, site_type, hostname_type, is_primary,
            redirect_to_primary, verification_method, verification_token_hash, created_by
          ) VALUES (
            ${id}, ${actor.companyId}, ${hostname}, ${input.site_type}, ${input.hostname_type},
            ${isPrimary}, ${input.redirect_to_primary ?? false}, ${input.verification_method},
            ${tokenHash}, ${actor.userId}
          )
        `.execute(trx);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new AppError(409, 'DUPLICATE_BUSINESS_KEY', 'Hostname is already registered');
        }
        throw error;
      }
      const safe = {
        id,
        company_id: actor.companyId,
        hostname,
        site_type: input.site_type,
        hostname_type: input.hostname_type,
        verification_status: 'PENDING',
        is_primary: isPrimary,
        redirect_to_primary: input.redirect_to_primary ?? false,
        verification_method: input.verification_method,
        version_no: 1,
        verification_record: `_tbpsr-verification.${hostname}`,
      } satisfies Record<string, JsonValue>;
      await this.writeControlPlane(trx, actor, 'public.hostname.created', id, null, safe);
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: safe,
        resourceType: 'company_hostname',
        resourceId: id,
      });
      return { ...safe, verification_token: token };
    });
    this.resolver.invalidate(hostname);
    return result;
  }

  async verify(
    actor: ActorContext,
    idempotencyKey: string,
    hostnameId: string,
    expectedVersion: number,
    verificationToken: string,
  ): Promise<Record<string, JsonValue>> {
    return this.mutate(
      actor,
      idempotencyKey,
      'PUB-ADM-017',
      hostnameId,
      expectedVersion,
      { verification_fingerprint: hmacHex(verificationToken, this.config.tokenHmac.key) },
      async (trx, row) => {
        if (row.verification_status !== 'PENDING') {
          throw new AppError(409, 'STATE_CONFLICT', 'Only a pending hostname can be verified');
        }
        const expectedHash = hmacHex(verificationToken, this.config.tokenHmac.key);
        const hash = await sql<{ verification_token_hash: string | null }>`
        SELECT verification_token_hash FROM company_hostnames WHERE id = ${hostnameId}
      `.execute(trx);
        if (hash.rows[0]?.verification_token_hash !== expectedHash) {
          throw AppError.validation(
            'verification_token',
            'INVALID',
            'Hostname verification failed',
          );
        }
        await this.verifyOwnership(row, verificationToken);
        await sql`
        UPDATE company_hostnames SET verification_status = 'VERIFIED', verified_at = now(),
          verified_by = ${actor.userId}, verification_token_hash = NULL,
          version_no = version_no + 1, updated_at = now(), updated_by = ${actor.userId}
        WHERE id = ${hostnameId}
      `.execute(trx);
        return {
          ...publicRow(row),
          verification_status: 'VERIFIED',
          version_no: row.version_no + 1,
        };
      },
    );
  }

  async revoke(
    actor: ActorContext,
    idempotencyKey: string,
    hostnameId: string,
    expectedVersion: number,
    reason: string,
  ): Promise<Record<string, JsonValue>> {
    return this.mutate(
      actor,
      idempotencyKey,
      'PUB-ADM-018',
      hostnameId,
      expectedVersion,
      { reason },
      async (trx, row) => {
        if (row.verification_status === 'REVOKED') return publicRow(row);
        await sql`
        UPDATE company_hostnames SET verification_status = 'REVOKED', active = false,
          version_no = version_no + 1, updated_at = now(), updated_by = ${actor.userId}
        WHERE id = ${hostnameId}
      `.execute(trx);
        return {
          ...publicRow(row),
          verification_status: 'REVOKED',
          active: false,
          version_no: row.version_no + 1,
          revocation_reason: reason,
        };
      },
    );
  }

  private async mutate(
    actor: ActorContext,
    key: string,
    operation: string,
    hostnameId: string,
    expectedVersion: number,
    requestIdentity: Record<string, JsonValue>,
    handler: (
      trx: Transaction<DatabaseSchema>,
      row: HostAdminRow,
    ) => Promise<Record<string, JsonValue>>,
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({
      hostnameId,
      expectedVersion,
      ...requestIdentity,
    });
    const result = await this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: operation,
        key,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const selected = await sql<HostAdminRow>`
        SELECT id, company_id, hostname, site_type, hostname_type, verification_status,
               is_primary, redirect_to_primary, verification_method, verified_at, active,
               version_no, created_at, updated_at
        FROM company_hostnames
        WHERE id = ${hostnameId} AND company_id = ${actor.companyId} AND deleted_at IS NULL
        FOR UPDATE
      `.execute(trx);
      const row = selected.rows[0];
      if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
      if (row.version_no !== expectedVersion)
        throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
      const after = await handler(trx, row);
      await this.writeControlPlane(
        trx,
        actor,
        operation === 'PUB-ADM-017' ? 'public.hostname.verified' : 'public.hostname.revoked',
        hostnameId,
        publicRow(row),
        after,
      );
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: after,
        resourceType: 'company_hostname',
        resourceId: hostnameId,
      });
      return after;
    });
    const hostname = typeof result.hostname === 'string' ? result.hostname : undefined;
    this.resolver.invalidate(hostname);
    return result;
  }

  private async writeControlPlane(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    action: string,
    id: string,
    before: unknown,
    after: unknown,
  ): Promise<void> {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action,
      entityType: 'company_hostname',
      entityId: id,
      requestId: actor.requestId,
      before,
      after,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'company_hostname',
      aggregateId: id,
      eventType: 'public.hostname.changed',
      requestId: actor.requestId,
      payload: { action },
    });
  }

  private async verifyOwnership(row: HostAdminRow, token: string): Promise<void> {
    if (this.config.appEnv === 'development' || this.config.appEnv === 'test') return;
    if (row.verification_method !== 'DNS_TXT') {
      throw new AppError(
        503,
        'DEPENDENCY_UNAVAILABLE',
        'Production hostname verifier is not configured',
        true,
      );
    }
    let values: string[][];
    try {
      values = await resolveTxt(`_tbpsr-verification.${row.hostname}`);
    } catch {
      throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'DNS verification is unavailable', true);
    }
    if (!values.some((value) => value.join('') === token)) {
      throw AppError.validation(
        'verification_token',
        'DNS_PROOF_MISSING',
        'DNS ownership proof is not ready',
      );
    }
    await new Promise<void>((resolve, reject) => {
      const socket = connect(
        { host: row.hostname, port: 443, servername: row.hostname, timeout: 5_000 },
        () => {
          socket.end();
          resolve();
        },
      );
      socket.on('error', reject);
      socket.on('timeout', () => socket.destroy(new Error('TLS readiness timeout')));
    }).catch(() => {
      throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'TLS readiness is unavailable', true);
    });
  }
}
