import { randomUUID } from 'node:crypto';
import { loadServerConfig } from '@tbpsr/config';
import { createDatabase, createPool } from '@tbpsr/database';
import { hashPassword, normalizeHostname } from '@tbpsr/security';
import { sql } from 'kysely';
import { z } from 'zod';

const inputSchema = z
  .object({
    BOOTSTRAP_COMPANY_CODE: z
      .string()
      .trim()
      .min(1)
      .max(32)
      .regex(/^[A-Z0-9_.-]+$/),
    BOOTSTRAP_COMPANY_NAME: z.string().trim().min(1).max(160),
    BOOTSTRAP_ADMIN_USERNAME: z.string().trim().min(1).max(96),
    BOOTSTRAP_ADMIN_EMAIL: z.email().max(160).optional(),
    BOOTSTRAP_ADMIN_PASSWORD: z.string().min(16).max(1024),
    BOOTSTRAP_OPERATIONS_HOSTNAME: z.string().trim().min(1).max(253),
  })
  .parse(process.env);

const config = loadServerConfig();
if (config.appEnv === 'production') {
  throw new Error(
    'Production bootstrap ceremony is outside F0-A and must be explicitly approved before use',
  );
}

const pool = createPool(config.databaseUrl);
const db = createDatabase(pool);

try {
  const result = await db.transaction().execute(async (trx) => {
    const companyId = randomUUID();
    const userId = randomUUID();
    const roleId = randomUUID();
    const hostnameId = randomUUID();
    const hostname = normalizeHostname(inputSchema.BOOTSTRAP_OPERATIONS_HOSTNAME, config.appEnv);
    const passwordHash = await hashPassword(
      inputSchema.BOOTSTRAP_ADMIN_PASSWORD,
      config.password.pepper,
      config.password.pepperId,
    );

    await sql`
      INSERT INTO companies(id, code, name, created_by)
      VALUES (${companyId}, ${inputSchema.BOOTSTRAP_COMPANY_CODE}, ${inputSchema.BOOTSTRAP_COMPANY_NAME}, NULL)
    `.execute(trx);
    await sql`
      INSERT INTO users(id, company_id, username, email, password_hash, account_status, active, created_by)
      VALUES (${userId}, ${companyId}, ${inputSchema.BOOTSTRAP_ADMIN_USERNAME},
        ${inputSchema.BOOTSTRAP_ADMIN_EMAIL ?? null}, ${passwordHash}, 'ACTIVE', true, ${userId})
    `.execute(trx);
    await sql`UPDATE companies SET created_by=${userId}, updated_by=${userId} WHERE id=${companyId}`.execute(
      trx,
    );
    await sql`
      INSERT INTO roles(id, company_id, code, name, system_role, created_by)
      VALUES (${roleId}, ${companyId}, 'SYSTEM_ADMIN', 'System Administrator', true, ${userId})
    `.execute(trx);
    await sql`
      INSERT INTO user_roles(company_id, user_id, role_id, effective_from, created_by)
      VALUES (${companyId}, ${userId}, ${roleId}, now(), ${userId})
    `.execute(trx);
    await sql`
      INSERT INTO role_permissions(company_id, role_id, permission_id, effect, created_by)
      SELECT ${companyId}, ${roleId}, id, 'ALLOW', ${userId} FROM permissions
    `.execute(trx);
    await sql`
      INSERT INTO user_scopes(company_id, user_id, scope_type, scope_id, effect, created_by)
      VALUES (${companyId}, ${userId}, 'COMPANY', ${companyId}, 'ALLOW', ${userId})
    `.execute(trx);
    await sql`
      INSERT INTO company_hostnames(
        id, company_id, hostname, site_type, hostname_type, verification_status, is_primary,
        verification_method, verified_at, verified_by, created_by
      ) VALUES (
        ${hostnameId}, ${companyId}, ${hostname}, 'OPERATIONS', 'PRIMARY', 'VERIFIED', true,
        'STAGING_SYSTEM', now(), ${userId}, ${userId}
      )
    `.execute(trx);
    return { company_id: companyId, administrator_user_id: userId, operations_hostname: hostname };
  });
  process.stdout.write(`${JSON.stringify({ seed_class: 'BOOTSTRAP_SEED', ...result })}\n`);
} finally {
  await db.destroy();
}
