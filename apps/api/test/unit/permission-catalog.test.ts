import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repositoryRoot, usedPermissionCodes } from '../helpers/permission-usage.js';

// Owner fix 2026-11-15: the catalog itself is checked against a migrated database in
// test/security/permission-catalog.postgres.integration.test.ts.
describe('permission catalog migration 000069', () => {
  it('scans endpoint and service permission checks', () => {
    const codes = usedPermissionCodes();
    expect(codes.size).toBeGreaterThan(100);
    expect(codes.has('admin.document_sequence.create')).toBe(true);
    expect(codes.has('master.payment_method.update')).toBe(true);
  });

  it('only adds catalog rows, never grants', () => {
    const text = readFileSync(
      join(repositoryRoot, 'packages/database/migrations/000069_permission_catalog_gaps.sql'),
      'utf8',
    );
    expect(text).not.toMatch(/role_permissions|user_roles|user_scopes|UPDATE |DELETE /i);
    expect(text.match(/\('5a1e0000-/g)).toHaveLength(12);
  });

  it('000070 stock location codes are catalog only and used by the API (LOC-01)', () => {
    const text = readFileSync(
      join(repositoryRoot, 'packages/database/migrations/000070_stock_location_permissions.sql'),
      'utf8',
    );
    expect(text).not.toMatch(/role_permissions|user_roles|user_scopes|UPDATE |DELETE /i);
    const codes = usedPermissionCodes();
    for (const action of ['read', 'create', 'update', 'deactivate']) {
      expect(text).toContain(`'admin.stock_location.${action}'`);
      expect(codes.has(`admin.stock_location.${action}`)).toBe(true);
    }
  });
});
