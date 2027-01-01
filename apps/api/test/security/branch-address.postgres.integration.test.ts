import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publicFixture } from '../helpers/public.fixture.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import { PublicCatalogModule } from '../../src/modules/public-catalog/public-catalog.module.js';
import { BranchPublicationService } from '../../src/modules/public-catalog/branch-publication.service.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';

const ready =
  process.env.RUN_POSTGRES_INTEGRATION === 'true' ||
  (Boolean(process.env.PRICING_TEST_DATABASE_URL) &&
    process.env.PRICING_TEST_DISPOSABLE === 'true');
// PUB-MAP-01: the branch address and its map, on a real PostgreSQL.
describe.skipIf(!ready)('PUB-ADM-012/013 alamat dan titik peta cabang', () => {
  let f: Awaited<ReturnType<typeof publicFixture>>,
    app: NestFastifyApplication,
    branches: BranchPublicationService;
  beforeAll(async () => {
    f = await publicFixture({ host: `peta-${randomUUID().slice(0, 8)}.localhost` });
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN ('public.branch.read','public.branch.preview','public.branch.publish')
      ON CONFLICT DO NOTHING`.execute(f.db);
    class Infra {}
    Global()(Infra);
    Module({
      providers: [
        { provide: DATABASE, useValue: f.db },
        { provide: SERVER_CONFIG, useValue: f.config },
      ],
      exports: [DATABASE, SERVER_CONFIG],
    })(Infra);
    class Application {}
    Module({
      imports: [Infra, IdentityAccessModule, PublicCatalogModule],
      providers: [
        { provide: APP_GUARD, useExisting: AuthenticationGuard },
        { provide: APP_GUARD, useExisting: AuthorizationGuard },
      ],
    })(Application);
    app = await NestFactory.create<NestFastifyApplication>(
      Application,
      new FastifyAdapter({ genReqId: () => randomUUID() }),
      { logger: false, abortOnError: false },
    );
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    branches = app.get(BranchPublicationService);
  }, 60000);
  afterAll(async () => {
    await app?.close();
    await f?.close();
  });
  const publicBranches = async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/public/branches',
      headers: { 'x-tbpsr-routed-host': f.host },
      remoteAddress: '127.0.0.1',
    });
    expect(response.statusCode).toBe(200);
    return response.json<{ data: Array<Record<string, unknown>> }>().data;
  };

  it('alamat baru tersimpan saat terbit, tampil ke publik dengan titiknya, dan bagian lain tetap', async () => {
    const before = await branches.read(f.actor, f.branch);
    const stored = before.address_json as Record<string, unknown>;
    const candidate = {
      public_whatsapp: before.public_whatsapp,
      public_map_url: 'https://www.google.com/maps/search/?api=1&query=-7.5%2C110.7',
      business_hours_json: before.business_hours_json,
      address: {
        line1: 'Jalan Uji 1',
        village: 'Desa Uji',
        district: 'Kecamatan Uji',
        city: 'Kota Uji',
        province: null,
        postal_code: null,
      },
    };
    const shown = {
      address: {
        line1: 'Jalan Uji 1',
        line2: 'Desa Uji, Kecamatan Uji',
        city: 'Kota Uji',
        province: null,
        postal_code: null,
      },
      map_point: { latitude: -7.5, longitude: 110.7 },
    };
    await expect(branches.preview(f.actor, f.branch, candidate)).resolves.toMatchObject(shown);
    expect((await branches.read(f.actor, f.branch)).address_json).toEqual(stored);

    const saved = await branches.command(
      f.actor,
      randomUUID(),
      f.branch,
      before.version_no,
      true,
      candidate,
    );
    expect(saved.address_json).toEqual({
      private_note: stored.private_note,
      line1: 'Jalan Uji 1',
      village: 'Desa Uji',
      district: 'Kecamatan Uji',
      city: 'Kota Uji',
    });
    const visible = await publicBranches();
    expect(visible).toHaveLength(1);
    expect(visible[0]).toMatchObject(shown);
    expect(JSON.stringify(visible)).not.toContain('PRIVATE_');
  });

  it('menerbitkan tanpa isian alamat tidak mengubah alamat; tautan pendek tidak memberi titik', async () => {
    const before = await branches.read(f.actor, f.branch);
    const after = await branches.command(f.actor, randomUUID(), f.branch, before.version_no, true, {
      public_map_url: 'https://maps.app.goo.gl/Contoh123',
    });
    expect(after.address_json).toEqual(before.address_json);
    expect((await publicBranches())[0]).toMatchObject({
      map_url: 'https://maps.app.goo.gl/Contoh123',
      map_point: null,
    });
  });

  it('alamat tanpa jalan ditolak dan tidak ada yang berubah', async () => {
    const before = await branches.read(f.actor, f.branch);
    await expect(
      branches.command(f.actor, randomUUID(), f.branch, before.version_no, true, {
        address: {
          line1: ' ',
          village: null,
          district: null,
          city: null,
          province: null,
          postal_code: null,
        },
      }),
    ).rejects.toThrow();
    expect(await branches.read(f.actor, f.branch)).toEqual(before);
  });
});
