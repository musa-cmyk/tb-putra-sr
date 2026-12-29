'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tbpsr/api-client';
import { Button, Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { Quantity } from '../../components/quantity';
import { IconButton } from '../../components/tidy';
import { ApiError, apiRequest } from '../../lib/api';
import { withErrorTrace } from '../../lib/error-feedback';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { editableMinimum, quantityDifference, typedMinimum } from '../stock-quantity';

type Row = components['schemas']['StockMinimum'];
type Status = '' | 'BELOW' | 'SET' | 'UNSET';
/** What the user typed for one item, kept while they search or turn the page. */
type Draft = { row: Row; typed: string };

const words = {
  id: {
    title: 'Stok minimum',
    help: 'Isi batas stok tiap barang. Kalau stok di gudang yang bisa Anda lihat turun di bawah batas itu, barang muncul di sini paling atas, di Beranda, dan di lonceng. Kosongkan bila barang tidak perlu dipantau.',
    search: 'Cari barang atau SKU',
    find: 'Cari',
    show: 'Tampilkan',
    all: 'Semua barang',
    below: 'Stok menipis',
    set: 'Sudah diisi',
    unset: 'Belum diisi',
    item: 'Barang',
    stock: 'Stok sekarang',
    minimum: 'Stok minimum',
    status: 'Status',
    low: 'Menipis',
    enough: 'Aman',
    unwatched: 'Belum diisi',
    minimumOf: (name: string) => `Stok minimum ${name}`,
    save: (n: number) => (n ? `Simpan ${n} perubahan` : 'Simpan'),
    saving: 'Menyimpan…',
    saved: (n: number) => `Stok minimum ${n} barang tersimpan.`,
    invalid: 'Isi dengan angka, misalnya 20 atau 2,5.',
    conflict: 'Data barang ini baru saja berubah. Periksa, lalu simpan lagi.',
    failed: 'Belum tersimpan. Coba lagi.',
    forbidden: 'Akun Anda tidak boleh mengubah stok minimum.',
    unavailable: 'Daftar barang tidak dapat dimuat.',
    retry: 'Coba lagi',
    loading: 'Memuat barang…',
    empty: 'Tidak ada barang yang cocok.',
    noneLow: 'Tidak ada stok yang menipis.',
    previous: 'Halaman sebelumnya',
    next: 'Halaman berikutnya',
    pages: 'Halaman daftar barang',
  },
  en: {
    title: 'Minimum stock',
    help: 'Set the stock limit of each item. When the stock you can see drops below it, the item comes first here, on Home and in the bell. Leave it empty when the item needs no watching.',
    search: 'Search item or SKU',
    find: 'Search',
    show: 'Show',
    all: 'All items',
    below: 'Low stock',
    set: 'Filled in',
    unset: 'Not filled in',
    item: 'Item',
    stock: 'Stock now',
    minimum: 'Minimum stock',
    status: 'Status',
    low: 'Low',
    enough: 'Fine',
    unwatched: 'Not filled in',
    minimumOf: (name: string) => `Minimum stock of ${name}`,
    save: (n: number) => (n ? `Save ${n} change(s)` : 'Save'),
    saving: 'Saving…',
    saved: (n: number) => `Minimum stock of ${n} item(s) saved.`,
    invalid: 'Enter a number, for example 20 or 2.5.',
    conflict: 'This item has just changed. Check it, then save again.',
    failed: 'Not saved yet. Try again.',
    forbidden: 'Your account may not change the minimum stock.',
    unavailable: 'The item list cannot be loaded.',
    retry: 'Try again',
    loading: 'Loading items…',
    empty: 'No items match.',
    noneLow: 'No item is low on stock.',
    previous: 'Previous page',
    next: 'Next page',
    pages: 'Item list pages',
  },
};

export function StockMinimumContent() {
  const { accessToken, profile } = useSession();
  const { locale } = useLocale();
  const t = words[locale === 'en-US' ? 'en' : 'id'];
  const cache = useQueryClient();
  const companyId = profile?.session.context.company_id;
  const canEdit = Boolean(profile?.permissions.includes('master.sku.update'));
  const canOpen = Boolean(profile?.permissions.includes('master.product.read'));
  // The product page links here with the SKU to change.
  const asked = useSearchParams().get('q')?.slice(0, 160) ?? '';
  const [search, setSearch] = useState(asked);
  const [filters, setFilters] = useState<{ q: string; status: Status }>({ q: asked, status: '' });
  const [pages, setPages] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const request = {
    ...(accessToken ? { accessToken } : {}),
    ...(companyId ? { companyId } : {}),
  };
  const cursor = pages.at(-1);
  const list = useQuery({
    queryKey: ['stock-minimums', companyId, filters, cursor],
    enabled: Boolean(accessToken && companyId),
    queryFn: () => {
      const params = new URLSearchParams({ page_size: '25' });
      if (filters.q) params.set('q', filters.q);
      if (filters.status) params.set('status', filters.status);
      if (cursor) params.set('cursor', cursor);
      return apiRequest<Row[]>(`/api/v1/stock-minimums?${params}`, request);
    },
  });
  const rows = list.data?.data ?? [];
  const next = list.data?.meta.next_cursor ?? null;
  const changed = Object.values(drafts);

  const save = useMutation({
    mutationFn: async () => {
      const wrong: Record<string, string> = {};
      const done: string[] = [];
      for (const { row, typed } of changed) {
        const minimum = typedMinimum(typed, locale);
        if (minimum === null) {
          wrong[row.sku_id] = t.invalid;
          continue;
        }
        try {
          await apiRequest(`/api/v1/master/skus/${encodeURIComponent(row.sku_id)}`, {
            ...request,
            method: 'PATCH',
            idempotent: true,
            expectedVersion: row.sku_version_no,
            body: { min_stock_default: minimum, expected_version: row.sku_version_no },
          });
          done.push(row.sku_id);
        } catch (error) {
          const code = error instanceof ApiError ? error.code : '';
          wrong[row.sku_id] = withErrorTrace(
            code === 'VERSION_CONFLICT'
              ? t.conflict
              : ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(code)
                ? t.forbidden
                : t.failed,
            error instanceof ApiError ? error : {},
          );
        }
      }
      return { wrong, done };
    },
    onSuccess: async ({ wrong, done }) => {
      setProblems(wrong);
      setDrafts((now) =>
        Object.fromEntries(Object.entries(now).filter(([id]) => !done.includes(id))),
      );
      const fresh = await list.refetch();
      // A row that changed meanwhile is saved against its new version on the next try.
      setDrafts((now) =>
        Object.fromEntries(
          Object.entries(now).map(([id, draft]) => [
            id,
            { ...draft, row: fresh.data?.data.find((row) => row.sku_id === id) ?? draft.row },
          ]),
        ),
      );
      if (done.length)
        await Promise.all([
          cache.invalidateQueries({ queryKey: ['stock-minimums'] }),
          cache.invalidateQueries({ queryKey: ['dashboard-low-stock'] }),
        ]);
    },
  });

  function type(row: Row, typed: string) {
    setDrafts((now) => {
      const { [row.sku_id]: _old, ...rest } = now;
      return typed.trim() === editableMinimum(row.min_stock, locale)
        ? rest
        : { ...rest, [row.sku_id]: { row, typed } };
    });
    setProblems(({ [row.sku_id]: _gone, ...rest }) => rest);
  }
  function show(changes: Partial<typeof filters>) {
    setPages([]);
    setFilters((now) => ({ ...now, ...changes }));
  }
  const stateOf = (row: Row) =>
    /^0*(\.0*)?$/.test(row.min_stock)
      ? 'off'
      : quantityDifference(row.on_hand, row.min_stock)?.startsWith('-')
        ? 'bad'
        : 'good';

  return (
    <PageShell eyebrow="STOK-MIN-01 / INV-06" title={t.title} help={t.help}>
      <section className="card">
        <form
          className="search-row"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            show({ q: search.trim() });
          }}
        >
          <input
            aria-label={t.search}
            placeholder={t.search}
            value={search}
            maxLength={160}
            onChange={(event) => setSearch(event.target.value)}
          />
          <select
            aria-label={t.show}
            value={filters.status}
            onChange={(event) => show({ status: event.target.value as Status })}
          >
            <option value="">{t.all}</option>
            <option value="BELOW">{t.below}</option>
            <option value="SET">{t.set}</option>
            <option value="UNSET">{t.unset}</option>
          </select>
          <Button type="submit" className="secondary">
            {t.find}
          </Button>
        </form>
        <form
          id="stock-minimum-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (changed.length && !save.isPending) save.mutate();
          }}
        >
          {canEdit ? (
            <div className="page-actions">
              <Button type="submit" disabled={!changed.length || save.isPending}>
                {save.isPending ? t.saving : t.save(changed.length)}
              </Button>
            </div>
          ) : null}
          <div aria-live="polite">
            {save.data?.done.length && !save.isPending ? (
              <Notice kind="success">{t.saved(save.data.done.length)}</Notice>
            ) : null}
          </div>
          {list.isPending ? <p className="loading-text">{t.loading}</p> : null}
          {list.isError ? (
            <Notice kind="error">
              {withErrorTrace(t.unavailable, list.error instanceof ApiError ? list.error : {})}{' '}
              <button
                type="button"
                className="secondary inline-action"
                onClick={() => void list.refetch()}
              >
                {t.retry}
              </button>
            </Notice>
          ) : null}
          {list.data && !rows.length ? (
            <Notice>{filters.status === 'BELOW' && !filters.q ? t.noneLow : t.empty}</Notice>
          ) : null}
          {rows.length ? (
            <div className="table-wrap" tabIndex={0} role="region" aria-label={t.title}>
              <table className="minimum-table">
                <thead>
                  <tr>
                    <th scope="col">{t.item}</th>
                    <th scope="col" className="num">
                      {t.stock}
                    </th>
                    <th scope="col">{t.minimum}</th>
                    <th scope="col">{t.status}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const state = stateOf(row);
                    const problem = problems[row.sku_id];
                    return (
                      <tr key={row.sku_id}>
                        <td>
                          {canOpen ? (
                            <Link href={`/master/products/${row.product_id}`}>
                              <strong>{row.product_name}</strong>
                            </Link>
                          ) : (
                            <strong>{row.product_name}</strong>
                          )}
                          <span className="inventory-secondary">{row.sku}</span>
                        </td>
                        <td className="num">
                          <Quantity value={row.on_hand} /> {row.base_unit_code}
                        </td>
                        <td>
                          {canEdit ? (
                            <>
                              <input
                                className="minimum-input"
                                inputMode="decimal"
                                autoComplete="off"
                                maxLength={24}
                                aria-label={t.minimumOf(row.product_name)}
                                aria-invalid={problem ? true : undefined}
                                aria-describedby={problem ? `min-${row.sku_id}` : undefined}
                                disabled={save.isPending}
                                value={
                                  drafts[row.sku_id]?.typed ??
                                  editableMinimum(row.min_stock, locale)
                                }
                                onChange={(event) => type(row, event.target.value)}
                              />
                              {problem ? (
                                <span id={`min-${row.sku_id}`} className="field-error" role="alert">
                                  {problem}
                                </span>
                              ) : null}
                            </>
                          ) : state === 'off' ? (
                            '-'
                          ) : (
                            <Quantity value={row.min_stock} />
                          )}
                        </td>
                        <td>
                          <StatusBadge tone={state}>
                            {state === 'bad' ? t.low : state === 'good' ? t.enough : t.unwatched}
                          </StatusBadge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </form>
        {pages.length || next ? (
          <nav className="inventory-pagination" aria-label={t.pages}>
            <IconButton
              icon="back"
              label={t.previous}
              disabled={!pages.length}
              onClick={() => setPages((now) => now.slice(0, -1))}
            />
            <IconButton
              icon="next"
              label={t.next}
              disabled={!next}
              onClick={() => next && setPages((now) => [...now, next])}
            />
          </nav>
        ) : null}
      </section>
    </PageShell>
  );
}
