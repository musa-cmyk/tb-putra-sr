// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotificationBell } from '../app/components/notification-bell';
import {
  attentionEntries,
  badgeText,
  menuBadges,
  resetAttention,
  useAttention,
} from '../app/lib/attention';

const session = vi.hoisted(() => ({
  accessToken: 'token',
  profile: {
    user: { id: 'u1' },
    permissions: ['approval.request.read', 'inventory.balance.read'] as string[],
    session: { context: { company_id: 'c1', branch_id: null as string | null } },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('../app/lib/i18n', async (original) => ({
  ...(await original<object>()),
  useLocale: () => ({ locale: 'id-ID', setLocale: () => undefined }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
const respond = (data: unknown) =>
  new Response(JSON.stringify({ data, meta: { request_id: 'x', server_time: 'x' } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
afterEach(() => {
  cleanup();
  resetAttention();
  session.profile.user = { id: 'u1' };
  session.profile.permissions = ['approval.request.read', 'inventory.balance.read'];
  session.profile.session.context = { company_id: 'c1', branch_id: null };
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const rupiah = (c: bigint) => 'Rp' + String(c / 100n);
const row = (status: string, more: object = {}) => ({ id: 'x', status, ...more });
function Bell() {
  return <NotificationBell {...useAttention()} />;
}
const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(1_600);
  });

// NOTIF-01: what the bell lists, from data the account may already read.
describe('NOTIF-01 daftar yang perlu perhatian', () => {
  it('lists each kind of work with its number and page', () => {
    const entries = attentionEntries(
      {
        approvals: { count: 2 },
        'low-stock': { count: 3 },
        overdue: { count: 4, cents: 20_000_000n },
        'transfers-in': { count: 0 },
      },
      false,
      rupiah,
    );
    expect(entries.map((e) => [e.key, e.count, e.href, e.tone])).toEqual([
      ['approvals', 2, '/approvals', 'wait'],
      ['low-stock', 3, '/inventory/minimum', 'bad'],
      ['overdue', 4, '/finance/receivables', 'bad'],
    ]);
    expect(entries[0]!.text).toBe('2 permintaan menunggu keputusan Anda');
    expect(entries[2]!.text).toBe('4 pelanggan lewat jatuh tempo, Rp200000');
  });

  it('is empty when nothing needs attention or nothing may be read', () => {
    expect(attentionEntries({ approvals: { count: 0 } }, true, rupiah)).toEqual([]);
    expect(attentionEntries({}, false, rupiah)).toEqual([]);
  });

  it('shows at most two digits', () => {
    expect([badgeText(7), badgeText(99), badgeText(100)]).toEqual(['7', '99', '99+']);
  });

  it('UI-BADGE-01 adds up work of one menu entry and turns red when any of it is late', () => {
    const badges = menuBadges(
      attentionEntries(
        { 'transfers-in': { count: 2 }, 'transfers-out': { count: 1 }, payables: { count: 5 } },
        false,
        rupiah,
      ),
    );
    expect(badges.get('/inventory/transfers')).toEqual({
      count: 3,
      text: '2 transfer gudang belum diterima. 1 transfer gudang siap dikirim',
      tone: 'wait',
    });
    // Supplier debt is paid on its own page but numbered on the "Pembelian" entry.
    expect(badges.get('/purchasing')).toMatchObject({ count: 5, tone: 'bad' });
  });
});

describe('NOTIF-01 tombol lonceng', () => {
  it('loads after the page settles, shows the count, opens a list and closes with Escape', async () => {
    vi.useFakeTimers();
    const urls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/approval-requests')) return respond([{ id: 'a' }]);
      if (url.includes('/low-stock')) return respond({ total: 2, items: [] });
      return respond(null);
    });
    render(<Bell />);
    expect(urls).toEqual([]);
    expect(
      screen.getByRole('button', { name: 'Notifikasi, tidak ada yang baru' }),
    ).toBeInTheDocument();
    await settle();
    // Only what this account may do: no debt, supplier, transfer or return reads.
    expect(urls).toHaveLength(2);
    const bell = screen.getByRole('button', { name: 'Notifikasi, 3 baru' });
    fireEvent.click(bell);
    expect(bell).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: /1 permintaan menunggu/u })).toHaveAttribute(
      'href',
      '/approvals',
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(bell).toHaveAttribute('aria-expanded', 'false');
    expect(bell).toHaveFocus();
  });

  it('keeps the numbers while pages change, and the last good one when a read fails', async () => {
    vi.useFakeTimers();
    let fail = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (fail) throw new TypeError('offline');
      return String(input).includes('/low-stock') ? respond({ total: 2 }) : respond([]);
    });
    const first = render(<Bell />);
    await settle();
    first.unmount();
    fail = true;
    render(<Bell />);
    expect(screen.getByRole('button', { name: 'Notifikasi, 2 baru' })).toBeInTheDocument();
    await settle();
    expect(screen.getByRole('button', { name: 'Notifikasi, 2 baru' })).toBeInTheDocument();
  });

  it('starts empty for another person or place', async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).includes('/low-stock') ? respond({ total: 2 }) : respond([]),
    );
    const first = render(<Bell />);
    await settle();
    first.unmount();
    session.profile.user = { id: 'u2' };
    render(<Bell />);
    expect(
      screen.getByRole('button', { name: 'Notifikasi, tidak ada yang baru' }),
    ).toBeInTheDocument();
  });
});

describe('UI-BADGE-01 hitungan pekerjaan gudang', () => {
  it('counts only transfers of the own branch and only work this account may do', async () => {
    vi.useFakeTimers();
    session.profile.permissions = [
      // One branch only: the server refuses company-wide receivables, so they are not asked for.
      'finance.receivable.read',
      'transfer.read',
      'transfer.receive',
      'delivery.order.read',
      'delivery.dispatch',
      'return.sales.read',
      'return.sales.receive',
    ];
    session.profile.session.context = { company_id: 'c1', branch_id: 'pst' };
    const urls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('status=IN_TRANSIT'))
        return respond([
          row('IN_TRANSIT', { destination_branch_id: 'pst' }),
          row('IN_TRANSIT', { destination_branch_id: 'smu' }),
        ]);
      if (url.includes('/delivery-orders')) return respond([row('READY'), row('READY')]);
      if (url.includes('/sales-returns'))
        return respond({ items: [row('APPROVED'), row('RECEIVED'), row('REQUESTED')] });
      return respond([]);
    });
    render(<Bell />);
    await settle();
    expect(urls.some((u) => u.includes('status=WAITING') || u.includes('status=APPROVED'))).toBe(
      false,
    );
    expect(urls.some((u) => u.includes('/receivables'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Notifikasi, 4 baru' }));
    expect(screen.getAllByRole('link').map((l) => l.textContent)).toEqual([
      '2 pengiriman belum berangkat',
      '1 transfer gudang belum diterima',
      '1 retur belum selesai',
    ]);
  });
});
