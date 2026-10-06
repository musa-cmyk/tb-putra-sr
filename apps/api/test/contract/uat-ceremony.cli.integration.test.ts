import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import {
  checkerTestDatabase,
  config,
  password,
  uatFixture,
} from '../../../../tools/bootstrap-uat-checker/test/fixtures.js';

describe.skipIf(process.env.RUN_UAT_CLI !== 'true')(
  'Explicit compiled local UAT CLI / real Nest DI',
  () => {
    let db: Database;
    let close: () => Promise<void>;
    beforeAll(async () => {
      if (!process.env.UAT_POSTGRES_URL) throw new Error('Disposable native database required');
      ({ database: db, close } = await checkerTestDatabase());
    });
    afterAll(async () => {
      await close?.();
    });
    it('creates checker, configures policies, replays and closes only its own administrative session', async () => {
      const f = await uatFixture(db, false);
      const env = {
        ...process.env,
        NODE_ENV: 'development',
        APP_ENV: 'development',
        DATABASE_URL: process.env.UAT_POSTGRES_URL,
        API_ALLOWED_ORIGINS: 'https://ops.test',
        TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
        JWT_ISSUER: config.jwt.issuer,
        JWT_AUDIENCE: config.jwt.audience,
        JWT_PRIVATE_KEY_PEM: config.jwt.privateKeyPem,
        JWT_PUBLIC_KEY_PEM: config.jwt.publicKeyPem,
        TOKEN_HMAC_KEY_ID: config.tokenHmac.keyId,
        TOKEN_HMAC_KEY_BASE64: config.tokenHmac.key.toString('base64'),
        ENCRYPTION_KEY_ID: config.encryption.keyId,
        ENCRYPTION_KEY_BASE64: config.encryption.key.toString('base64'),
        PASSWORD_PEPPER_ID: config.password.pepperId,
        PASSWORD_PEPPER: config.password.pepper,
        BOOTSTRAP_COMPANY_CODE: f.input.companyCode,
        BOOTSTRAP_ADMIN_USERNAME: f.input.administratorUsername,
        BOOTSTRAP_ADMIN_PASSWORD: password,
        UAT_CHECKER_USERNAME: f.input.checkerUsername,
        UAT_CHECKER_PASSWORD: password,
      };
      const run = async (path: string) => {
        const { stdout, stderr } = await promisify(execFile)(process.execPath, [path], {
          env,
          timeout: 30000,
        });
        expect(stderr).toBe('');
        return JSON.parse(stdout) as { replayed: boolean };
      };
      expect((await run('tools/bootstrap-uat-checker/dist/index.js')).replayed).toBe(false);
      expect((await run('tools/bootstrap-uat-checker/dist/index.js')).replayed).toBe(true);
      expect((await run('apps/api/dist/local-uat/approval-setup.cli.js')).replayed).toBe(false);
      expect((await run('apps/api/dist/local-uat/approval-setup.cli.js')).replayed).toBe(true);
      expect(
        (
          await sql`SELECT id FROM approval_policies WHERE company_id=${f.actor.companyId}`.execute(
            db,
          )
        ).rows,
      ).toHaveLength(3);
      expect(
        (
          await sql`SELECT id FROM user_sessions WHERE company_id=${f.actor.companyId} AND status='ACTIVE'`.execute(
            db,
          )
        ).rows,
      ).toHaveLength(1);
      await expect(
        f.auth.validateAccessToken(f.token, 'cli-session-preserved'),
      ).resolves.toMatchObject({ userId: f.actor.userId });
    }, 60000);
  },
);
