'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import Link from 'next/link';
import type { Route } from 'next';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useSession } from '../../providers';
import {
  MasterApiError,
  canonicalCode,
  canonicalName,
  createProduct,
  formString,
  listBrands,
  listCategories,
  listProducts,
  type MasterContext,
} from '../master-api';
import { useMasterText } from '../master-i18n';

interface ProductFilters {
  search: string;
  active: '' | 'true' | 'false';
  categoryId: string;
  brandId: string;
}

const initialFilters: ProductFilters = { search: '', active: '', categoryId: '', brandId: '' };

function apiMessage(error: unknown, fallback: string, conflict: string) {
  if (!(error instanceof MasterApiError)) return fallback;
  if (error.code === 'VERSION_CONFLICT' || error.code === 'STATE_CONFLICT') return conflict;
  return `${error.code}: ${error.message}`;
}

export function ProductListContent() {
  const { accessToken, profile } = useSession();
  const t = useMasterText();
  const queryClient = useQueryClient();
  const companyId = profile?.session.context.company_id;
  const context = useMemo<MasterContext | null>(
    () => (accessToken && companyId ? { accessToken, companyId } : null),
    [accessToken, companyId],
  );
  const permissions = profile?.permissions ?? [];
  const [draft, setDraft] = useState(initialFilters);
  const [filters, setFilters] = useState(initialFilters);
  const [cursor, setCursor] = useState<string>();
  const [history, setHistory] = useState<string[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const feedbackRef = useRef<HTMLDivElement>(null);

  const references = useQuery({
    queryKey: ['master-product-references', companyId],
    enabled: Boolean(context),
    queryFn: async () => {
      const [categories, brands] = await Promise.all([
        listCategories(context!),
        listBrands(context!),
      ]);
      return { categories: categories.items, brands: brands.items };
    },
  });
  const products = useQuery({
    queryKey: ['master-products', companyId, filters, cursor],
    enabled: Boolean(context),
    queryFn: () =>
      listProducts(context!, {
        ...(filters.search ? { search: filters.search } : {}),
        ...(filters.active ? { active: filters.active === 'true' } : {}),
        ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
        ...(filters.brandId ? { brandId: filters.brandId } : {}),
        ...(cursor ? { cursor } : {}),
      }),
  });
  const create = useMutation({
    mutationFn: (value: {
      code: string;
      name: string;
      alias?: string;
      categoryId: string;
      brandId?: string;
      description?: string;
    }) =>
      createProduct(context!, {
        code: canonicalCode(value.code),
        name: canonicalName(value.name),
        alias: value.alias ? canonicalName(value.alias) : null,
        category_id: value.categoryId,
        brand_id: value.brandId || null,
        description: value.description?.trim() || null,
      }),
    onSuccess: async () => {
      setShowCreate(false);
      await queryClient.invalidateQueries({ queryKey: ['master-products', companyId] });
      feedbackRef.current?.focus();
    },
  });

  const categoryNames = new Map(references.data?.categories.map((item) => [item.id, item.name]));
  const brandNames = new Map(references.data?.brands.map((item) => [item.id, item.name]));
  const hasFilters = Object.values(filters).some(Boolean);
  const forbidden =
    products.error instanceof MasterApiError &&
    ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(products.error.code);

  function applyFilters() {
    setFilters({ ...draft, search: draft.search.trim() });
    setCursor(undefined);
    setHistory([]);
  }

  return (
    <PageShell
      eyebrow="F1-A.7 / MST-01"
      title={t('productList')}
      actions={
        <>
          <Link className="button-link secondary" href={{ pathname: '/master/reference' }}>
            {t('referenceData')}
          </Link>
          {permissions.includes('master.product.create') ? (
            <button type="button" onClick={() => setShowCreate(true)}>
              {t('createProduct')}
            </button>
          ) : null}
        </>
      }
    >
      <div ref={feedbackRef} tabIndex={-1} className="focus-feedback" aria-live="polite">
        {create.isSuccess ? <Notice kind="success">{t('saved')}</Notice> : null}
        {create.isError ? (
          <Notice kind="error">{apiMessage(create.error, t('unavailable'), t('conflict'))}</Notice>
        ) : null}
      </div>

      {showCreate ? (
        <ProductCreateForm
          categories={references.data?.categories ?? []}
          brands={references.data?.brands ?? []}
          pending={create.isPending}
          onCancel={() => setShowCreate(false)}
          onSubmit={(value) => create.mutate(value)}
        />
      ) : null}

      <section className="card master-filters" aria-labelledby="product-filter-heading">
        <h2 id="product-filter-heading">{t('search')}</h2>
        <div className="master-filter-grid">
          <div className="field">
            <label htmlFor="product-search">{t('searchProducts')}</label>
            <input
              id="product-search"
              value={draft.search}
              onChange={(event) =>
                setDraft((current) => ({ ...current, search: event.target.value }))
              }
            />
          </div>
          <div className="field">
            <label htmlFor="product-active">{t('status')}</label>
            <select
              id="product-active"
              value={draft.active}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  active: event.target.value as ProductFilters['active'],
                }))
              }
            >
              <option value="">{t('allStatuses')}</option>
              <option value="true">{t('active')}</option>
              <option value="false">{t('inactive')}</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="product-category">{t('category')}</label>
            <select
              id="product-category"
              value={draft.categoryId}
              onChange={(event) =>
                setDraft((current) => ({ ...current, categoryId: event.target.value }))
              }
            >
              <option value="">{t('none')}</option>
              {references.data?.categories.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.code} — {item.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="product-brand">{t('brand')}</label>
            <select
              id="product-brand"
              value={draft.brandId}
              onChange={(event) =>
                setDraft((current) => ({ ...current, brandId: event.target.value }))
              }
            >
              <option value="">{t('none')}</option>
              {references.data?.brands.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.code} — {item.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="page-actions">
          <button type="button" onClick={applyFilters}>
            {t('applyFilters')}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setDraft(initialFilters);
              setFilters(initialFilters);
              setCursor(undefined);
              setHistory([]);
            }}
          >
            {t('clear')}
          </button>
        </div>
      </section>

      <section className="master-results" aria-live="polite" aria-busy={products.isLoading}>
        {products.isLoading ? <div className="loading">{t('loading')}</div> : null}
        {forbidden ? <Notice kind="error">{t('forbidden')}</Notice> : null}
        {products.isError && !forbidden ? (
          <Notice kind="error">
            {t('unavailable')}{' '}
            <button className="secondary inline-action" onClick={() => void products.refetch()}>
              {t('retry')}
            </button>
          </Notice>
        ) : null}
        {products.data?.items.length === 0 ? (
          <Notice>{hasFilters ? t('filteredEmpty') : t('empty')}</Notice>
        ) : null}
        {products.data?.items.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('code')}</th>
                  <th>{t('name')}</th>
                  <th>{t('category')}</th>
                  <th>{t('brand')}</th>
                  <th>{t('status')}</th>
                  <th>{t('updatedAt')}</th>
                </tr>
              </thead>
              <tbody>
                {products.data.items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <Link href={`/master/products/${item.id}` as Route}>{item.code}</Link>
                    </td>
                    <td>{item.name}</td>
                    <td>{categoryNames.get(item.category_id) ?? item.category_id}</td>
                    <td>
                      {item.brand_id ? (brandNames.get(item.brand_id) ?? item.brand_id) : '—'}
                    </td>
                    <td>
                      <StatusBadge>{item.active ? t('active') : t('inactive')}</StatusBadge>
                    </td>
                    <td>
                      {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(
                        new Date(item.updated_at),
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      {products.data?.items.length ? (
        <nav className="master-pagination" aria-label={`${t('products')} pagination`}>
          <button
            type="button"
            className="secondary"
            disabled={history.length === 0}
            onClick={() => {
              const previous = history.at(-1);
              setHistory((current) => current.slice(0, -1));
              setCursor(previous || undefined);
            }}
          >
            {t('previous')}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!products.data.nextCursor}
            onClick={() => {
              if (!products.data?.nextCursor) return;
              setHistory((current) => [...current, cursor ?? '']);
              setCursor(products.data.nextCursor);
            }}
          >
            {t('next')}
          </button>
        </nav>
      ) : null}
    </PageShell>
  );
}

function ProductCreateForm({
  categories,
  brands,
  pending,
  onCancel,
  onSubmit,
}: {
  categories: Array<{ id: string; code: string; name: string; active: boolean }>;
  brands: Array<{ id: string; code: string; name: string; active: boolean }>;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (value: {
    code: string;
    name: string;
    alias?: string;
    categoryId: string;
    brandId?: string;
    description?: string;
  }) => void;
}) {
  const t = useMasterText();
  const [error, setError] = useState(false);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const code = formString(form, 'code');
    const name = formString(form, 'name');
    const categoryId = formString(form, 'category');
    if (!code.trim() || !name.trim() || !categoryId) {
      setError(true);
      return;
    }
    setError(false);
    onSubmit({
      code,
      name,
      categoryId,
      alias: formString(form, 'alias'),
      brandId: formString(form, 'brand'),
      description: formString(form, 'description'),
    });
  }
  return (
    <section className="card master-editor" aria-labelledby="create-product-heading">
      <h2 id="create-product-heading">{t('createProduct')}</h2>
      <p className="muted">{t('normalizeHint')}</p>
      {error ? <Notice kind="error">{t('validation')}</Notice> : null}
      <form className="form-stack" onSubmit={submit} noValidate>
        <div className="grid">
          <div className="field">
            <label htmlFor="new-product-code">{t('code')}</label>
            <input id="new-product-code" name="code" autoFocus aria-required="true" />
          </div>
          <div className="field">
            <label htmlFor="new-product-name">{t('name')}</label>
            <input id="new-product-name" name="name" aria-required="true" />
          </div>
          <div className="field">
            <label htmlFor="new-product-alias">{t('alias')}</label>
            <input id="new-product-alias" name="alias" />
          </div>
          <div className="field">
            <label htmlFor="new-product-category">{t('category')}</label>
            <select id="new-product-category" name="category" aria-required="true">
              <option value="">{t('none')}</option>
              {categories
                .filter((item) => item.active)
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.code} — {item.name}
                  </option>
                ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="new-product-brand">{t('brand')}</label>
            <select id="new-product-brand" name="brand">
              <option value="">{t('none')}</option>
              {brands
                .filter((item) => item.active)
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.code} — {item.name}
                  </option>
                ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="new-product-description">{t('description')}</label>
            <textarea id="new-product-description" name="description" rows={3} />
          </div>
        </div>
        <div className="page-actions">
          <button disabled={pending} type="submit">
            {t('save')}
          </button>
          <button className="secondary" type="button" onClick={onCancel}>
            {t('cancel')}
          </button>
        </div>
      </form>
    </section>
  );
}

export default function ProductListPage() {
  return (
    <Protected permission="master.product.read">
      <AppHeader />
      <ProductListContent />
    </Protected>
  );
}
