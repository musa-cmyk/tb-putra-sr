import { BlockList, isIP } from 'node:net';
import { Inject, Injectable } from '@nestjs/common';
import type { ServerConfig } from '@tbpsr/config';
import type { Database } from '@tbpsr/database';
import { hmacHex, normalizeHostname } from '@tbpsr/security';
import { logger } from '@tbpsr/observability';
import type { FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import { LRUCache } from 'lru-cache';
import { AppError } from '../../common/contracts.js';
import { DATABASE, SERVER_CONFIG } from '../../infrastructure/tokens.js';

export type SiteType = 'PUBLIC' | 'OPERATIONS';

export interface ResolvedTenant {
  company_id: string;
  company_hostname_id: string;
  site_type: SiteType;
  canonical_hostname: string;
  hostname: string;
  version_no: number;
  redirect_to_primary: boolean;
}

interface HostRow {
  id: string;
  company_id: string;
  hostname: string;
  site_type: SiteType;
  hostname_type: 'PRIMARY' | 'ALIAS' | 'STAGING';
  redirect_to_primary: boolean;
  version_no: number;
  canonical_hostname: string | null;
}

const NEGATIVE = Symbol('negative-hostname');

function trustedProxyList(cidrs: readonly string[]): BlockList {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [address, prefixText] = cidr.split('/');
    const family = address ? isIP(address) : 0;
    const prefix = Number(prefixText ?? (family === 4 ? 32 : 128));
    if (!address || !family || !Number.isInteger(prefix)) {
      throw new Error(`Invalid trusted proxy CIDR: ${cidr}`);
    }
    list.addSubnet(address, prefix, family === 4 ? 'ipv4' : 'ipv6');
  }
  return list;
}

@Injectable()
export class HostnameResolutionService {
  private readonly cache = new LRUCache<string, ResolvedTenant | typeof NEGATIVE>({ max: 10_000 });
  private readonly trustedProxies: BlockList;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
  ) {
    this.trustedProxies = trustedProxyList(config.trustedProxyCidrs);
  }

  async fromTrustedRequest(request: FastifyRequest, siteType: SiteType): Promise<ResolvedTenant> {
    const rawRemoteAddress = request.socket.remoteAddress;
    const remoteAddress = rawRemoteAddress?.startsWith('::ffff:')
      ? rawRemoteAddress.slice(7)
      : rawRemoteAddress;
    const family = remoteAddress ? isIP(remoteAddress) : 0;
    if (
      !remoteAddress ||
      !family ||
      !this.trustedProxies.check(remoteAddress, family === 4 ? 'ipv4' : 'ipv6')
    ) {
      logger.warn(
        {
          request_id: request.id,
          remote_address_hash: hmacHex(rawRemoteAddress ?? 'missing', this.config.tokenHmac.key),
          event: 'security.hostname.untrusted_proxy',
        },
        'trusted routed hostname rejected',
      );
      throw new AppError(404, 'PUBLIC_SITE_NOT_FOUND', 'Site not found');
    }
    const routed = request.headers[this.config.trustedHostHeader];
    if (typeof routed !== 'string' || !routed) {
      logger.warn(
        { request_id: request.id, event: 'security.hostname.missing_routed_host' },
        'trusted routed hostname missing',
      );
      throw new AppError(404, 'PUBLIC_SITE_NOT_FOUND', 'Site not found');
    }
    return this.resolve(routed, siteType);
  }

  async resolve(input: string, siteType: SiteType): Promise<ResolvedTenant> {
    let hostname: string;
    try {
      hostname = normalizeHostname(input, this.config.appEnv);
    } catch {
      throw new AppError(404, 'PUBLIC_SITE_NOT_FOUND', 'Site not found');
    }
    const key = `${this.config.appEnv}:${siteType}:${hostname}`;
    const cached = this.cache.get(key);
    if (cached === NEGATIVE) throw new AppError(404, 'PUBLIC_SITE_NOT_FOUND', 'Site not found');
    if (cached) return cached;

    const environmentClause =
      this.config.appEnv === 'production' ? sql`AND h.hostname_type <> 'STAGING'` : sql``;
    const result = await sql<HostRow>`
      SELECT h.id, h.company_id, h.hostname, h.site_type, h.hostname_type,
             h.redirect_to_primary, h.version_no,
             COALESCE(primary_host.hostname, h.hostname) AS canonical_hostname
      FROM company_hostnames h
      JOIN companies c ON c.id = h.company_id AND c.active = true
      LEFT JOIN company_hostnames primary_host
        ON primary_host.company_id = h.company_id
       AND primary_host.site_type = h.site_type
       AND primary_host.active = true
       AND primary_host.verification_status = 'VERIFIED'
       AND primary_host.is_primary = true
       AND primary_host.hostname_type <> 'STAGING'
      WHERE lower(h.hostname) = ${hostname}
        AND h.site_type = ${siteType}
        AND h.active = true
        AND h.verification_status = 'VERIFIED'
        ${environmentClause}
      LIMIT 1
    `.execute(this.db);
    const row = result.rows[0];
    if (!row || !row.canonical_hostname) {
      this.cache.set(key, NEGATIVE, { ttl: this.config.hostnameCache.negativeTtlSeconds * 1000 });
      throw new AppError(404, 'PUBLIC_SITE_NOT_FOUND', 'Site not found');
    }
    const resolved: ResolvedTenant = {
      company_id: row.company_id,
      company_hostname_id: row.id,
      site_type: row.site_type,
      canonical_hostname: row.canonical_hostname,
      hostname: row.hostname,
      version_no: row.version_no,
      redirect_to_primary: row.redirect_to_primary,
    };
    this.cache.set(key, resolved, { ttl: this.config.hostnameCache.positiveTtlSeconds * 1000 });
    return resolved;
  }

  invalidate(hostname?: string): void {
    if (!hostname) {
      this.cache.clear();
      return;
    }
    for (const key of this.cache.keys()) {
      if (key.endsWith(`:${hostname.toLowerCase()}`)) this.cache.delete(key);
    }
  }
}
