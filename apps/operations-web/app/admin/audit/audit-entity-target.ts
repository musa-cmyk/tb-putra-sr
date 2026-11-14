import type { Locale } from '../../lib/i18n';

// Navigation hints only. Destination pages and APIs still enforce current authority and scope.
// Never use a path/URL supplied by an audit payload, or fetch the destination to discover it.
const targets = new Map<string, readonly [path: string, permission: string]>([
  ['sales_order', ['/sales/orders', 'sales.order.read']],
  ['goods_receipt', ['/purchasing/receipts', 'purchase.receipt.read']],
  ['supplier_invoice', ['/purchasing/invoices', 'payable.invoice.read']],
  ['stock_adjustment', ['/inventory/adjustments', 'inventory.adjustment.read']],
  ['stock_opname', ['/inventory/opname', 'inventory.opname.read']],
  ['stock_transfer', ['/inventory/transfers', 'transfer.read']],
  ['customer', ['/master/customers', 'master.customer.read']],
  ['approval_request', ['/approvals', 'approval.request.read']],
]);

export function auditEntityTarget(
  entityType: unknown,
  entityId: unknown,
  permissions: readonly string[],
): string | null {
  if (
    typeof entityType !== 'string' ||
    typeof entityId !== 'string' ||
    entityId.length !== 36 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(entityId)
  )
    return null;
  const target = targets.get(entityType);
  if (!target || !permissions.includes(target[1])) return null;
  return `${target[0]}/${entityId.toLowerCase()}`;
}

const messages = {
  'id-ID': {
    column: 'Dokumen sumber',
    open: 'Buka dokumen (tab baru)',
    unavailable: 'Tidak tersedia di sini',
  },
  'en-US': {
    column: 'Source document',
    open: 'Open document (new tab)',
    unavailable: 'Unavailable here',
  },
} as const;

export function auditEntityMessages(locale: Locale) {
  return messages[locale];
}
