import { describe, expect, it } from 'vitest';
import { auditEntityTarget } from '../app/admin/audit/audit-entity-target';

const id = 'ba000000-0000-4000-8000-000000000001';
const cases = [
  ['sales_order', '/sales/orders', 'sales.order.read'],
  ['goods_receipt', '/purchasing/receipts', 'purchase.receipt.read'],
  ['supplier_invoice', '/purchasing/invoices', 'payable.invoice.read'],
  ['stock_adjustment', '/inventory/adjustments', 'inventory.adjustment.read'],
  ['stock_opname', '/inventory/opname', 'inventory.opname.read'],
  ['stock_transfer', '/inventory/transfers', 'transfer.read'],
  ['customer', '/master/customers', 'master.customer.read'],
  ['approval_request', '/approvals', 'approval.request.read'],
] as const;

describe('PRD-RPT-003 / AC-AUD-01-02 source navigation allowlist', () => {
  it.each(cases)('maps only canonical %s metadata and its read permission', (kind, path, read) => {
    expect(auditEntityTarget(kind, id.toUpperCase(), [read])).toBe(`${path}/${id}`);
    expect(
      auditEntityTarget(kind, id, ['audit.read', read.replace('.read', '.update')]),
    ).toBeNull();
  });

  it.each(['unknown', '__proto__', 'constructor', '/sales/orders', 'Sales_Order', 'sku'])(
    'withholds a destination for unlisted entity %s',
    (kind) => expect(auditEntityTarget(kind, id, ['sales.order.read'])).toBeNull(),
  );

  it.each([
    null,
    {},
    '../outside',
    `../${id}`,
    `${id}?token=synthetic`,
    `https://example.invalid/${id}`,
    `javascript:alert(1)`,
    `${id}\n`,
    'ba000000-0000-4000-0000-000000000001',
    'ba000000-0000-0000-8000-000000000001',
  ])('rejects malformed or path-bearing IDs: %j', (value) => {
    expect(auditEntityTarget('sales_order', value, ['sales.order.read'])).toBeNull();
  });

  it('does not coerce payload objects to entity types', () => {
    const toString = () => {
      throw new Error('Must not coerce payload');
    };
    expect(auditEntityTarget({ toString }, id, ['sales.order.read'])).toBeNull();
  });
});
