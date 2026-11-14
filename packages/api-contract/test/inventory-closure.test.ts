import { readFile } from 'node:fs/promises';
import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

const contractPath = new URL('../openapi/v1/openapi.yaml', import.meta.url);
type Schema = {
  additionalProperties?: boolean;
  required?: string[];
  properties?: Record<string, { type?: string | string[]; $ref?: string }>;
  enum?: string[];
};
type Contract = {
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, Schema> };
};

describe('F2-A closure INV-03 reservation contract', () => {
  it('exposes only a scoped, permission-protected GET and retains canonical transfer commands', async () => {
    const document = YAML.parse(await readFile(contractPath, 'utf8')) as Contract;
    const path = document.paths['/api/v1/stock-reservations']!;
    expect(Object.keys(path)).toEqual(['get']);
    expect(path.get).toMatchObject({
      operationId: 'INV-03',
      'x-required-permission': 'inventory.reservation.read',
      'x-scope-enforcement': 'verified-company-branch-warehouse-deny-wins',
    });
    expect(document.paths['/api/v1/stock-reservations/{reservationId}/release']).toBeUndefined();
    expect(document.components.schemas.StockReservationRead).toMatchObject({
      additionalProperties: false,
    });
    for (const key of [
      'quantity_reserved_base',
      'quantity_consumed_base',
      'quantity_remaining_base',
    ]) {
      const property = document.components.schemas.StockReservationRead!.properties?.[key];
      expect(JSON.stringify(property)).toContain('#/components/schemas/InventoryQuantity');
      expect(document.components.schemas.StockReservationRead!.required).toContain(key);
    }
    expect(document.components.schemas.StockReservationStatus!.enum).toEqual([
      'ACTIVE',
      'PARTIAL',
      'CONSUMED',
      'RELEASED',
      'CANCELLED',
      // Mirrors stock_reservations_status_check (migration 000044).
      'EXPIRED',
    ]);
  });

  it('migration extends the permission catalog and read index without business authority or policies', async () => {
    const migration = await readFile(
      new URL('../../database/migrations/000021_f2a_reservation_read.sql', import.meta.url),
      'utf8',
    );
    expect(migration).toContain('inventory.reservation.read');
    expect(migration).toContain('stock_reservations');
    expect(migration).not.toMatch(
      /INSERT\s+INTO\s+(?:roles|user_roles|role_permissions|approval_policies|approval_policy_steps|stock_balances|inventory_ledger)\b/i,
    );
    expect(migration).not.toMatch(/\b(?:DROP|TRUNCATE)\b/i);
  });
});
