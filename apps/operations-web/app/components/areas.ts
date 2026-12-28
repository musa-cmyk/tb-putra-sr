// UI-COLOR-01 (Owner 2026-12-28): each part of the store's work has its own colour, the same in the
// side menu, the quick menu, the home tiles and the summary cards. Status colours are separate.
export type Area = 'sales' | 'money' | 'stock' | 'buy' | 'data' | 'check' | 'setup';

const byPath: [string, Area][] = [
  ['/admin/stock-locations', 'stock'],
  ['/admin/audit', 'check'],
  ['/payments/receipts', 'money'],
  ['/master/products', 'data'],
  ['/master/customers', 'data'],
  ['/master/pricing', 'data'],
  ['/master/reference', 'data'],
  ['/pos', 'sales'],
  ['/sales', 'sales'],
  ['/delivery', 'sales'],
  ['/cash', 'money'],
  ['/finance', 'money'],
  ['/inventory', 'stock'],
  ['/purchasing', 'buy'],
  ['/approvals', 'check'],
  ['/reports', 'check'],
];

export function areaOf(href: string): Area {
  return byPath.find(([path]) => href === path || href.startsWith(path + '/'))?.[1] ?? 'setup';
}
