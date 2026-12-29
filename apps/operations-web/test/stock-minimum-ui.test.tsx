// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tbpsr/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StockMinimumContent } from '../app/inventory/minimum/minimum-workspace';
import { editableMinimum, typedMinimum } from '../app/inventory/stock-quantity';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

type Row = components['schemas']['StockMinimum'];
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-minimum-token',
  profile: {
    user: { id: '7b000000-0000-4000-8000-000000000001' },
    session: {
      id: '7b000000-0000-4000-8000-000000000002',
      version_no: 1,
      context: { company_id: '7b000000-0000-4000-8000-000000000003' },
    },
    permissions: ['inventory.balance.read', 'master.sku.update', 'master.product.read'],
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

const row = (n: number, name: string, min_stock: string, on_hand: string): Row => ({
  sku_id: `7b000000-0000-4000-8000-0000000000${n}`,
  sku: `SKU-${n}`,
  product_id: `7b000000-0000-4000-8000-0000000001${n}`,
  product_name: name,
  category_name: 'Semen',
  base_unit_code: 'SAK',
  min_stock,
  on_hand,
  sku_version_no: 4,
});
const reply = (data: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(status < 400 ? { data, meta: { next_cursor: null } } : data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
const all = [...session.profile.permissions];
let rows: Row[];
let saves: { url: string; body: Record<string, unknown>; match: string | null }[];
let answer: () => Promise<Response>;
let lists: string[];
let binding: ReturnType<typeof bindAuthenticatedApiSession>;

beforeEach(() => {
  rows = [
    row(11, 'Semen', '20.0000', '5.0000'),
    row(12, 'Paku', '0.0000', '1000.0000'),
    row(13, 'Cat', '2.5000', '2.5000'),
  ];
  saves = [];
  lists = [];
  answer = () => reply({});
  session.profile.permissions = [...all];
  binding = bindAuthenticatedApiSession(session);
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'PATCH') {
      saves.push({
        url,
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
        match: new Headers(init.headers).get('If-Match'),
      });
      return answer();
    }
    lists.push(url);
    return reply(rows);
  });
});
afterEach(() => {
  cleanup();
  binding.dispose();
  vi.unstubAllGlobals();
});
const open = async () => {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LocaleProvider>
        <StockMinimumContent />
      </LocaleProvider>
    </QueryClientProvider>,
  );
  await screen.findByText('Semen');
  return userEvent.setup();
};

describe('STOK-MIN-01 stok minimum', () => {
  it('reads numbers the way they are written in each language', () => {
    expect(typedMinimum('1.000', 'id-ID')).toBe('1000');
    expect(typedMinimum('12.500,25', 'id-ID')).toBe('12500.25');
    expect(typedMinimum('2,5', 'id-ID')).toBe('2.5');
    expect(typedMinimum('1.5', 'id-ID')).toBe('1.5');
    expect(typedMinimum('1,000', 'en-US')).toBe('1000');
    expect(typedMinimum('1.500', 'en-US')).toBe('1.500');
    expect(typedMinimum('  ', 'id-ID')).toBe('0');
    for (const bad of ['-1', 'banyak', '1.2.3', '1,23456'])
      expect(typedMinimum(bad, 'id-ID')).toBeNull();
    expect(editableMinimum('1000.0000', 'id-ID')).toBe('1000');
    expect(editableMinimum('2.5000', 'id-ID')).toBe('2,5');
    expect(editableMinimum('0.0000', 'id-ID')).toBe('');
  });

  it('shows the state of each item and saves only what changed, with its version', async () => {
    const user = await open();
    expect(screen.getAllByRole('row').slice(1)).toHaveLength(3);
    expect(screen.getByRole('row', { name: /SKU-11/ })).toHaveTextContent('Menipis');
    expect(screen.getByRole('row', { name: /SKU-12/ })).toHaveTextContent('Belum diisi');
    expect(screen.getByRole('row', { name: /SKU-13/ })).toHaveTextContent('Aman');
    expect(screen.getByRole('button', { name: 'Simpan' })).toBeDisabled();
    const nails = screen.getByRole('textbox', { name: 'Stok minimum Paku' });
    await user.type(nails, '1.000');
    const cement = screen.getByRole('textbox', { name: 'Stok minimum Semen' });
    await user.type(cement, '5');
    await user.type(cement, '{Backspace}');
    await user.click(screen.getByRole('button', { name: 'Simpan 1 perubahan' }));
    expect(await screen.findByText('Stok minimum 1 barang tersimpan.')).toBeVisible();
    expect(saves).toEqual([
      {
        url: `/api/v1/master/skus/${rows[1]!.sku_id}`,
        body: { min_stock_default: '1000', expected_version: 4 },
        match: '"v4"',
      },
    ]);
  });

  it('keeps a refused or wrong number next to its item, and retries on the new version', async () => {
    const user = await open();
    await user.type(screen.getByRole('textbox', { name: 'Stok minimum Paku' }), 'banyak');
    const cement = screen.getByRole('textbox', { name: 'Stok minimum Semen' });
    await user.clear(cement);
    await user.type(cement, '30');
    answer = () => reply({ error: { code: 'VERSION_CONFLICT', message: 'stale' } }, 409);
    rows = [{ ...rows[0]!, sku_version_no: 5 }, rows[1]!, rows[2]!];
    await user.click(screen.getByRole('button', { name: 'Simpan 2 perubahan' }));
    expect(await screen.findByText(/Isi dengan angka/)).toBeVisible();
    expect(screen.getByText(/baru saja berubah/)).toBeVisible();
    expect(cement).toHaveValue('30');
    expect(cement).toHaveAttribute('aria-invalid', 'true');
    expect(saves).toHaveLength(1);
    answer = () => reply({});
    await user.click(screen.getByRole('button', { name: 'Simpan 2 perubahan' }));
    await waitFor(() => expect(saves).toHaveLength(2));
    expect(saves[1]).toMatchObject({ match: '"v5"', body: { expected_version: 5 } });
  });

  it('searches and filters on the server', async () => {
    const user = await open();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Tampilkan' }), 'BELOW');
    await user.type(screen.getByRole('textbox', { name: 'Cari barang atau SKU' }), 'semen{Enter}');
    await waitFor(() => expect(lists.at(-1)).toContain('q=semen&status=BELOW'));
  });

  it('is read only without permission to change items', async () => {
    session.profile.permissions = ['inventory.balance.read'];
    await open();
    expect(screen.queryByRole('textbox', { name: /Stok minimum/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Simpan/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Semen' })).not.toBeInTheDocument();
  });
});
