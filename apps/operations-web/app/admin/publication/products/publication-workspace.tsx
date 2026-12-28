'use client';
import { useState, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Notice, PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useSession } from '../../../providers';
import { usePublicationText } from '../publication-i18n';
import { ApiError, apiRequest } from '../../../lib/api';
import { IconButton } from '../../../components/tidy';

interface Candidate {
  public_slug: string;
  public_name: string | null;
  public_description: string | null;
  seo_title: string | null;
  seo_description: string | null;
  public_sort_order: number;
}
interface State extends Omit<Candidate, 'public_slug'> {
  id: string;
  name: string;
  code: string;
  public_slug: string | null;
  public_enabled: boolean;
  version_no: number;
  ever_published: boolean;
  skus: Array<{
    id: string;
    sku: string;
    active: boolean;
    sales_enabled: boolean;
    public_enabled: boolean;
    version_no: number;
    base_unit_active: boolean;
  }>;
}
interface Preview {
  name: string;
  slug: string;
  description: string | null;
  variants: Array<{ label: string; unit: string }>;
  price: { mode: string };
  preview: true;
}
function useContext() {
  const { accessToken, profile } = useSession();
  return {
    ...(accessToken ? { accessToken } : {}),
    ...(profile ? { companyId: profile.session.context.company_id } : {}),
    scope: JSON.stringify([
      profile?.session.id,
      profile?.session.version_no,
      profile?.session.context,
      profile?.permissions,
    ]),
    can: (permission: string) => Boolean(profile?.permissions.includes(permission)),
  };
}
function errorMessage(error: unknown, t: ReturnType<typeof usePublicationText>) {
  if (error instanceof ApiError) {
    if (error.code === 'VERSION_CONFLICT') return t('productVersion');
    if (['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code)) return t('productForbidden');
    if (error.status === 422) return t('productValidation');
  }
  return t('productFailure');
}
function Editor({ state, onReload }: { state: State; onReload: () => Promise<unknown> }) {
  const t = usePublicationText();
  const context = useContext(),
    cache = useQueryClient();
  const [draft, setDraft] = useState<Candidate>({
    public_slug: state.public_slug ?? '',
    public_name: state.public_name,
    public_description: state.public_description,
    seo_title: state.seo_title,
    seo_description: state.seo_description,
    public_sort_order: state.public_sort_order,
  });
  const [preview, setPreview] = useState<Preview | null>(null),
    [notice, setNotice] = useState(false);
  const draftRef = useRef(draft);
  const change = (patch: Partial<Candidate>) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
    setPreview(null);
    setNotice(false);
  };
  const execute = useMutation({
    mutationFn: async (command: {
      kind: 'preview' | 'publish' | 'unpublish' | 'sku';
      sku?: State['skus'][number];
    }) => {
      setNotice(false);
      if (command.kind === 'preview') {
        const input = draftRef.current,
          identity = JSON.stringify(input);
        const r = await apiRequest<Preview>(`/api/v1/products/${state.id}/publication/preview`, {
          ...context,
          method: 'POST',
          body: input,
        });
        if (JSON.stringify(draftRef.current) === identity) setPreview(r.data);
        return;
      }
      const s = command.sku;
      const path = s
        ? `/api/v1/skus/${s.id}/publication/${s.public_enabled ? 'unpublish' : 'publish'}`
        : `/api/v1/products/${state.id}/publication/${command.kind}`;
      await apiRequest(path, {
        ...context,
        method: 'POST',
        idempotent: true,
        expectedVersion: s?.version_no ?? state.version_no,
        body: s
          ? {
              ...(!s.public_enabled ? { parent_candidate: draft } : {}),
              expected_version: s.version_no,
            }
          : command.kind === 'publish'
            ? { ...draft, expected_version: state.version_no }
            : { expected_version: state.version_no },
      });
      setPreview(null);
      setNotice(true);
      await cache.invalidateQueries({ queryKey: ['publication-state', context.scope, state.id] });
    },
    onError: () => setPreview(null),
  });
  return (
    <section className="card">
      <h2>{state.name}</h2>
      <p>
        {t('code')} {state.code} · {state.public_enabled ? t('published') : t('productHidden')}
      </p>
      <p>{t('productBoundary')}</p>
      <Field
        id="publication-slug"
        label={t('slug')}
        value={draft.public_slug}
        disabled={state.public_enabled || state.ever_published}
        onChange={(e) => change({ public_slug: e.target.value })}
      />
      <p className="tip-text">{t('slugHint')}</p>
      <Field
        id="publication-name"
        label={t('productName')}
        value={draft.public_name ?? ''}
        maxLength={200}
        onChange={(e) => change({ public_name: e.target.value || null })}
      />
      <Field
        id="publication-description"
        label={t('productDescription')}
        value={draft.public_description ?? ''}
        maxLength={10000}
        onChange={(e) => change({ public_description: e.target.value || null })}
      />
      <Field
        id="publication-seo-title"
        label={t('productSeoTitle')}
        value={draft.seo_title ?? ''}
        maxLength={160}
        onChange={(e) => change({ seo_title: e.target.value || null })}
      />
      <Field
        id="publication-seo-description"
        label={t('productSeoDescription')}
        value={draft.seo_description ?? ''}
        maxLength={320}
        onChange={(e) => change({ seo_description: e.target.value || null })}
      />
      <Field
        id="publication-sort"
        label={t('sort')}
        type="number"
        step={1}
        min={-2147483648}
        max={2147483647}
        value={draft.public_sort_order}
        onChange={(e) => change({ public_sort_order: Number(e.target.value) })}
      />
      <h3>{t('variants')}</h3>
      <ul>
        {state.skus.map((s) => (
          <li key={s.id}>
            {s.sku} — {s.public_enabled ? t('shown') : t('hidden')}{' '}
            {context.can('public.sku.publish') && (
              <Button
                disabled={
                  execute.isPending ||
                  (!s.public_enabled &&
                    (!s.active || !s.sales_enabled || !s.base_unit_active || !draft.public_slug))
                }
                onClick={() => {
                  void execute.mutateAsync({ kind: 'sku', sku: s }).catch(() => {});
                }}
              >
                {s.public_enabled ? t('hideVariant') : t('showVariant')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <p className="tip-text">{t('variantHint')}</p>
      <div className="page-actions">
        {context.can('public.product.preview') && (
          <Button
            disabled={execute.isPending || !draft.public_slug}
            onClick={() => execute.mutate({ kind: 'preview' })}
          >
            {t('makePreview')}
          </Button>
        )}
        {context.can('public.product.publish') && (
          <>
            <Button
              disabled={execute.isPending || !preview}
              onClick={() => execute.mutate({ kind: 'publish' })}
            >
              {t('publishProduct')}
            </Button>
            <Button
              className="secondary"
              disabled={execute.isPending || !state.public_enabled}
              onClick={() => execute.mutate({ kind: 'unpublish' })}
            >
              {t('unpublishProduct')}
            </Button>
          </>
        )}
        <IconButton
          icon="refresh"
          label={t('reload')}
          disabled={execute.isPending}
          onClick={() => {
            setPreview(null);
            void onReload();
          }}
        />
      </div>
      {execute.isError && <Notice kind="error">{errorMessage(execute.error, t)}</Notice>}
      {notice && <Notice kind="success">{t('productSaved')}</Notice>}
      {preview && (
        <section aria-label={t('productPreview')}>
          <h3>{t('unsavedPreview')}</h3>
          <h4>{preview.name}</h4>
          <p>{preview.description}</p>
          <p>
            {preview.price.mode === 'HIDDEN' ? t('priceHidden') : t('contactPrice')} ·{' '}
            {t('confirmStore')}
          </p>
          <ul>
            {preview.variants.map((s, i) => (
              <li key={i}>
                {s.label} ({s.unit})
              </li>
            ))}
          </ul>
          <p>
            {t('catalogAddress')}
            {preview.slug}
          </p>
        </section>
      )}
      <Notice>{t('noProductImage')}</Notice>
    </section>
  );
}
function Content() {
  const t = usePublicationText();
  const context = useContext(),
    [selected, setSelected] = useState(''),
    [cursor, setCursor] = useState<string | null>(null);
  const products = useQuery({
    queryKey: ['publication-products', context.scope, cursor],
    enabled: context.can('master.product.read'),
    queryFn: () =>
      apiRequest<Array<{ id: string; name: string; code: string }>>(
        '/api/v1/master/products?page_size=100' +
          (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
        context,
      ),
  });
  const state = useQuery({
    queryKey: ['publication-state', context.scope, selected],
    enabled: Boolean(selected),
    queryFn: () => apiRequest<State>(`/api/v1/products/${selected}/publication`, context),
  });
  return (
    <>
      <AppHeader />
      <PageShell eyebrow={t('catalog')} title={t('products')} help={t('productPreviewHint')}>
        {!context.can('master.product.read') ? (
          <Notice kind="error">{t('masterReadRequired')}</Notice>
        ) : (
          <div className="card field">
            <label htmlFor="publication-product">{t('chooseProduct')}</label>
            <select
              id="publication-product"
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              <option value="">{t('chooseProduct')}</option>
              {products.data?.data.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.name}
                </option>
              ))}
            </select>
            {products.isPending && <p>{t('loadingProducts')}</p>}
            {products.isError && <Notice kind="error">{errorMessage(products.error, t)}</Notice>}
            {products.data?.meta.next_cursor && (
              <Button
                onClick={() => {
                  setSelected('');
                  setCursor(products.data.meta.next_cursor ?? null);
                }}
              >
                {t('nextProducts')}
              </Button>
            )}
            {cursor && (
              <Button
                className="secondary"
                onClick={() => {
                  setSelected('');
                  setCursor(null);
                }}
              >
                {t('firstPage')}
              </Button>
            )}
          </div>
        )}
        {selected && state.isPending && <p>{t('loadingPublication')}</p>}
        {state.isError && <Notice kind="error">{errorMessage(state.error, t)}</Notice>}
        {state.data && (
          <Editor
            key={state.data.data.id + ':' + state.data.data.version_no}
            state={state.data.data}
            onReload={() => state.refetch()}
          />
        )}
      </PageShell>
    </>
  );
}
export function ProductPublicationWorkspace() {
  const t = usePublicationText();
  const context = useContext();
  return (
    <Protected>
      {context.can('public.product.read') ? (
        <Content key={context.scope} />
      ) : (
        <>
          <AppHeader />
          <PageShell eyebrow={t('catalog')} title={t('products')}>
            <Notice kind="error">{t('productReadRequired')}</Notice>
          </PageShell>
        </>
      )}
    </Protected>
  );
}
