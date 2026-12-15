// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bellEntries, NotificationBell } from '../app/components/notification-bell';

const session = vi.hoisted(() => ({
  accessToken: 'token',
  profile: {
    user: { id: 'u1' },
    permissions: ['approval.request.read', 'inventory.balance.read'] as string[],
    session: { context: { company_id: 'c1' } },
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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const rupiah = (c: bigint) => 'Rp' + String(c / 100n);
const zero = {
  outstanding: '0.00',
  d1_30: '0.00',
  d31_60: '0.00',
  d61_90: '0.00',
  d90_plus: '0.00',
};

// NOTIF-01: what the bell lists, from data the account may already read.
describe('NOTIF-01 lonceng notifikasi', () => {
  it('lists approvals, low stock and overdue debt, each linking to its page', () => {
    const entries = bellEntries(
      {
        approvals: [{ id: 'a' }, { id: 'b' }],
        lowStock: { total: 3 },
        receivables: {
          totals: { ...zero, outstanding: '900000.00', d1_30: '150000.00', d90_plus: '50000.00' },
        },
      },
      false,
      rupiah,
    );
    expect(entries.map((e) => [e.key, e.count, e.href])).toEqual([
      ['approvals', 2, '/approvals'],
      ['low-stock', 3, '/inventory'],
      ['overdue', 1, '/finance/receivables'],
    ]);
    expect(entries[0]!.text).toBe('2 permintaan menunggu keputusan Anda');
    expect(entries[2]!.text).toBe('Piutang lewat jatuh tempo Rp200000');
  });

  it('is empty when nothing needs attention or nothing may be read', () => {
    expect(
      bellEntries(
        { approvals: [], lowStock: { total: 0 }, receivables: { totals: zero } },
        true,
        rupiah,
      ),
    ).toEqual([]);
    expect(bellEntries({}, false, rupiah)).toEqual([]);
  });

  it('marks a full first page of approvals as more', () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ id: String(i) }));
    expect(bellEntries({ approvals: many }, true, rupiah)[0]!.text).toBe(
      '100+ request(s) waiting for your decision',
    );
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
    render(<NotificationBell />);
    expect(urls).toEqual([]);
    expect(
      screen.getByRole('button', { name: 'Notifikasi, tidak ada yang baru' }),
    ).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_600);
    });
    expect(urls.some((u) => u.includes('/receivables'))).toBe(false);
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
});
