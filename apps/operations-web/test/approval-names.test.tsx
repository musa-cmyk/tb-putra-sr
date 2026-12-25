// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApprovalDetailContent } from '../app/approvals/[approvalId]/approval-detail-workspace';
import { ApprovalInboxContent } from '../app/approvals/approval-inbox-workspace';
import {
  collectIds,
  isTechnical,
  priceRequest,
  splitRequest,
} from '../app/approvals/approval-view';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
import { stockLookup, stockLookupPermissions } from './helpers/stock-lookups';

// APPROVAL-NAME-01: the checker must see goods, places and amounts in words before deciding.

const uid = (end: number) => `41000000-0000-4000-8000-${String(end).padStart(12, '0')}`;
const ids = {
  company: uid(1),
  warehouse: uid(2),
  reason: uid(3),
  sku: uid(4),
  location: uid(5),
  skuUnit: uid(6),
};
const approvalId = uid(10);

type Profile = ReturnType<typeof profileWith>;
const session = vi.hoisted(() => ({
  accessToken: 'token',
  profile: null as Profile | null,
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
let apiSession: ReturnType<typeof bindAuthenticatedApiSession>;

const ok = (data: unknown) =>
  Promise.resolve(
    new Response(
      JSON.stringify({
        data,
        meta: { request_id: uid(90), server_time: '2026-12-26T01:00:00.000Z', next_cursor: null },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ),
  );

const summary = {
  opname_id: uid(11),
  document_no: 'OPN-0001',
  warehouse_id: ids.warehouse,
  status: 'PENDING_APPROVAL',
};
const item = {
  id: approvalId,
  document_no: 'APR-0001',
  status: 'PENDING',
  effective_status: 'PENDING',
  version_no: 1,
  maker: { id: uid(12), username: 'pemeriksa', full_name: null },
  requested_at: '2026-12-26T00:00:00.000Z',
  subject_type: 'inventory.stock_opname',
  subject_id: uid(11),
  subject_summary: summary,
  action_code: 'inventory.opname.post',
  scope: { type: 'WAREHOUSE', id: ids.warehouse },
  current_step_no: 1,
  current_approver_role_id: uid(13),
  step_started_at: '2026-12-26T00:00:00.000Z',
  sla_due_at: null,
  is_overdue: false,
  expires_at: null,
  is_expired: false,
  is_actionable: true,
  permitted_actions: ['APPROVE', 'REJECT'],
};
const detail = {
  ...item,
  approval_policy: {
    id: uid(14),
    version_no: 1,
    module: 'inventory',
    action_code: item.action_code,
    scope_type: 'COMPANY',
    scope_id: ids.company,
    matched_conditions: {},
    effective_from: '2026-12-01T00:00:00.000Z',
    effective_to: null,
    expires_after_minutes: null,
  },
  steps: [],
  current_subject: summary,
  proposed_change: {
    warehouse_id: ids.warehouse,
    snapshot_at: '2026-12-26T00:00:00.000Z',
    line_count: 1,
    lines: [
      {
        sku_id: ids.sku,
        line_id: uid(15),
        system_qty_base: '1164.0000',
        counted_qty_base: '1165.5000',
        variance_qty_base: '1.5000',
        stock_location_id: ids.location,
        system_balance_version: 17,
      },
    ],
  },
  action_history: [],
};

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <LocaleProvider>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        {children}
      </QueryClientProvider>
    </LocaleProvider>
  );
}

function profileWith(permissions: string[]) {
  return {
    user: { id: uid(20), username: 'admin', account_status: 'ACTIVE', mfa_enabled: false },
    permissions,
    roles: [],
    effective_scopes: [],
    session: {
      id: uid(21),
      version_no: 1,
      mfa_level: 'NONE',
      context: { company_id: ids.company, branch_id: null, warehouse_id: null, counter_id: null },
    },
  };
}

const approvals = ['approval.request.read', 'approval.action.create'];
let requested: URL[] = [];

beforeEach(() => {
  requested = [];
  session.profile = profileWith([...approvals, ...stockLookupPermissions]);
  apiSession = bindAuthenticatedApiSession(session);
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    requested.push(url);
    if (url.pathname === '/api/v1/approval-requests') return ok([item]);
    if (url.pathname === `/api/v1/approval-requests/${approvalId}`) return ok(detail);
    return stockLookup(url, ids) ?? ok(null);
  });
});
afterEach(() => {
  cleanup();
  apiSession.dispose();
  vi.restoreAllMocks();
});

describe('APPROVAL-NAME-01 readable approval requests', () => {
  it('names the request, the goods, the place and the difference', async () => {
    render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Selisih stok opname' }),
    ).toBeVisible();
    const table = await screen.findByRole('table');
    expect(await within(table).findByText('Semen PC 50 kg')).toBeVisible();
    expect(within(table).getByText('1.164 Sak')).toBeVisible();
    expect(within(table).getByText('1.165,5 Sak')).toBeVisible();
    expect(within(table).getByText('+1,5 Sak')).toBeVisible();
    expect(screen.getAllByText('Gudang Utama').length).toBeGreaterThan(0);
    expect(screen.getByText('Menunggu persetujuan')).toBeVisible();
    // No internal ID and no action code is left on the page people read.
    expect(document.body.textContent).not.toMatch(/41000000-0000-4000/);
    expect(document.body.textContent).not.toContain('inventory.opname.post');
  });

  it('keeps the original data for an audit, on request', async () => {
    const user = userEvent.setup();
    render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
    await user.click(await screen.findByText('Data teknis untuk audit'));
    expect(await screen.findByText(uid(15))).toBeInTheDocument();
    expect(screen.getAllByText('inventory.opname.post').length).toBeGreaterThan(0);
  });

  it('shows the ID when the account may not read the name', async () => {
    session.profile = profileWith(approvals);
    render(<ApprovalDetailContent approvalId={approvalId} />, { wrapper: Wrapper });
    const table = await screen.findByRole('table');
    expect(within(table).getByText(ids.sku)).toBeVisible();
    expect(within(table).getByText('+1,5')).toBeVisible();
    expect(requested.some((url) => url.pathname === '/api/v1/stock-balances')).toBe(false);
  });

  it('lists requests by name and filters by type', async () => {
    const user = userEvent.setup();
    render(<ApprovalInboxContent />, { wrapper: Wrapper });
    expect(await screen.findByRole('link', { name: 'Selisih stok opname' })).toHaveAttribute(
      'href',
      `/approvals/${approvalId}`,
    );
    expect(await screen.findByText('Gudang Utama')).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Jenis permintaan'), 'Retur dari pelanggan');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await vi.waitFor(() =>
      expect(
        requested.some((url) => url.searchParams.get('action_code') === 'return.sales.create'),
      ).toBe(true),
    );
  });
});

describe('APPROVAL-NAME-01 view rules', () => {
  it('shows a fact once and keeps a current value that differs', () => {
    const same = { faktur: 'INV-1', nilai: 'Rp 1' };
    expect(splitRequest({ summary: same, change: same, current: same })).toEqual({
      requested: same,
      current: {},
    });
    expect(
      splitRequest({
        summary: { code: 'TRF', name: 'Transfer' },
        change: { name: 'Transfer BCA' },
        current: { code: 'TRF', name: 'Transfer' },
      }),
    ).toEqual({ requested: { name: 'Transfer BCA', code: 'TRF' }, current: { name: 'Transfer' } });
  });

  it('treats only IDs without a name, versions and hashes as technical', () => {
    expect(isTechnical('sku_id', ids.sku)).toBe(false);
    expect(isTechnical('proposal_id', ids.sku)).toBe(true);
    expect(isTechnical('system_balance_version', 3)).toBe(true);
    expect(isTechnical('unknown_field', 'nilai')).toBe(false);
    expect(collectIds([{ lines: [{ sku_id: ids.sku }, { sku_id: ids.sku }] }]).item).toEqual([
      ids.sku,
    ]);
  });

  it('reads the prices of a special sale price and leaves another shape alone', () => {
    const line = {
      current: { sku_id: ids.sku, unit_id: uid(6), qty: '2.0000' },
      original: { selling_price: '72000.00', minimum_price: '70000.00' },
      proposed_price: '68000.00',
      price_net: { net_amount: '136000.00', below_floor: true },
    };
    const totals = { subtotal: '136000.00', discount_total: '0.00', grand_total: '136000.00' };
    expect(priceRequest({ snapshot: { lines: [line], totals, calculation: {} } })).toEqual({
      ...totals,
      lines: [
        {
          sku_id: ids.sku,
          qty: '2.0000',
          unit_id: uid(6),
          selling_price: '72000.00',
          minimum_price: '70000.00',
          proposed_price: '68000.00',
          net_amount: '136000.00',
          below_floor: true,
        },
      ],
    });
    expect(priceRequest({ lines: [{ sku_id: ids.sku }] })).toBeNull();
    expect(priceRequest({ faktur: 'INV-1' })).toBeNull();
  });
});
