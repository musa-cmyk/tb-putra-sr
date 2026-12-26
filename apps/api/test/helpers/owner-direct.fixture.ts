import { randomUUID } from 'node:crypto';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';

/**
 * OWNER-DIRECT-01: makes one test account the store Owner for the length of `work`: the approver
 * role of the policy plus `approval.owner.direct`. Everything is taken away again, because the
 * permission catalog test expects that nobody holds a catalog-only permission.
 */
export async function asOwner(
  db: Database,
  input: { company: string; user: string; approverRole: string; permissions?: string[] },
  work: () => Promise<void>,
): Promise<void> {
  const role = randomUUID();
  await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by)
    VALUES(${role},${input.company},${`OWNER_${role.slice(0, 8).toUpperCase()}`},'Pemilik uji',false,${input.user})`.execute(
    db,
  );
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
    SELECT ${input.company},${role},id,'ALLOW',${input.user} FROM permissions
    WHERE code IN (${sql.join(['approval.owner.direct', ...(input.permissions ?? [])])})`.execute(
    db,
  );
  // A fixture account may already hold the approver role; then it keeps it.
  const held = (
    await sql`SELECT 1 FROM user_roles WHERE company_id=${input.company} AND user_id=${input.user}
      AND role_id=${input.approverRole} AND (effective_to IS NULL OR effective_to>now())`.execute(
      db,
    )
  ).rows.length;
  const roles = held ? [role] : [role, input.approverRole];
  for (const added of roles)
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES(${input.company},${input.user},${added},now()-interval '1 day',${input.user})`.execute(
      db,
    );
  try {
    await work();
  } finally {
    await sql`DELETE FROM user_roles WHERE company_id=${input.company} AND user_id=${input.user}
      AND role_id IN (${sql.join(roles)})`.execute(db);
    await sql`DELETE FROM role_permissions WHERE company_id=${input.company} AND role_id=${role}::uuid`.execute(
      db,
    );
  }
}
