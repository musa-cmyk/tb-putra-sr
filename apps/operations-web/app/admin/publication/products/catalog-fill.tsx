'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tbpsr/api-client';
import { Button, Notice, StatusBadge } from '@tbpsr/ui';
import { ApiError, apiRequest } from '../../../lib/api';
import { withErrorTrace } from '../../../lib/error-feedback';
import { usePublicationText } from '../publication-i18n';

type List = components['schemas']['ProductPublicationList'];
type Result = components['schemas']['ProductPublicationBulkResult'];
type Action = 'PUBLISH' | 'UNPUBLISH';
/** One request handles at most this many products; longer jobs go in steps. */
const STEP = 25;

// PUB-EASY-01 (Owner 2026-12-29): the catalog was filled one product at a time, with a web address
// to type for each. Here products are ticked, or all shown at once; the server makes the address.
export function CatalogFill({
  request,
  scope,
  canPublish,
  canHide,
  selected,
  onSelect,
}: {
  request: { accessToken?: string; companyId?: string };
  scope: string;
  canPublish: boolean;
  canHide: boolean;
  selected: string;
  onSelect: (id: string) => void;
}) {
  const t = usePublicationText();
  const cache = useQueryClient();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState({ q: '', after: null as string | null });
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const list = useQuery({
    queryKey: ['publication-list', scope, query],
    queryFn: () => {
      const params = new URLSearchParams({ page_size: '50' });
      if (query.q) params.set('q', query.q);
      if (query.after) params.set('after', query.after);
      return apiRequest<List>(`/api/v1/publication/products?${params}`, request);
    },
  });
  const run = useMutation({
    mutationFn: async ({ action, ids }: { action: Action; ids: string[] | null }) => {
      const total = { changed: 0, skipped: [] as Result['skipped'] };
      setProgress(0);
      const step = async (product_ids?: string[]) => {
        const { data } = await apiRequest<Result>('/api/v1/publication/products/bulk', {
          ...request,
          method: 'POST',
          idempotent: true,
          body: { action, ...(product_ids ? { product_ids } : {}) },
        });
        total.changed += data.changed;
        total.skipped.push(...data.skipped.filter((row) => row.reason !== 'UNCHANGED'));
        if (alive.current) setProgress(total.changed);
        return data;
      };
      if (ids)
        for (let from = 0; from < ids.length && alive.current; from += STEP)
          await step(ids.slice(from, from + STEP));
      // "Everything": the server picks the next products until none is left.
      else
        while (alive.current) {
          const data = await step();
          if (!data.remaining || !data.changed) break;
        }
      return { action, ...total };
    },
    // Also after a failure: earlier steps are saved.
    onSettled: async () => {
      setTicked(new Set());
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['publication-list', scope] }),
        cache.invalidateQueries({ queryKey: ['publication-state', scope] }),
      ]);
    },
  });
  const data = list.data?.data;
  const items = data?.items ?? [];
  const choosable = items.filter((row) => row.public_enabled || row.showable);
  const chosen = items.filter((row) => ticked.has(row.id));
  const toShow = chosen.filter((row) => !row.public_enabled).map((row) => row.id);
  const toHide = chosen.filter((row) => row.public_enabled).map((row) => row.id);
  const go = (next: typeof query) => {
    setTicked(new Set());
    setQuery(next);
  };
  const failure = (error: unknown) =>
    error instanceof ApiError
      ? withErrorTrace(
          ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code)
            ? t('productForbidden')
            : t('productFailure'),
          error,
        )
      : t('productFailure');
  return (
    <section className="card" aria-labelledby="catalog-fill-title">
      <div className="card-heading">
        <h2 id="catalog-fill-title">{t('fillTitle')}</h2>
        {data?.public_url && (
          <a
            className="button-link secondary-link"
            href={data.public_url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('openCatalog')}
          </a>
        )}
      </div>
      {data && (
        <p>
          <strong>
            {data.counts.shown} {t('countShown')}
          </strong>
          {', '}
          {data.counts.hidden} {t('countHidden')}
          {data.counts.unavailable ? `, ${data.counts.unavailable} ${t('countUnavailable')}` : ''}
        </p>
      )}
      <form
        className="search-row"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          go({ q: search.trim(), after: null });
        }}
      >
        <input
          aria-label={t('searchProducts')}
          placeholder={t('searchProducts')}
          value={search}
          maxLength={100}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Button type="submit" className="secondary">
          {t('search')}
        </Button>
      </form>
      {(canPublish || canHide) && (
        <div className="page-actions">
          {canPublish && (
            <>
              <Button
                disabled={run.isPending || !data?.counts.hidden}
                onClick={() => run.mutate({ action: 'PUBLISH', ids: null })}
              >
                {t('showAll')}
              </Button>
              <Button
                className="secondary"
                disabled={run.isPending || !toShow.length}
                onClick={() => run.mutate({ action: 'PUBLISH', ids: toShow })}
              >
                {t('showChosen')} ({toShow.length})
              </Button>
            </>
          )}
          {canHide && (
            <Button
              className="secondary"
              disabled={run.isPending || !toHide.length}
              onClick={() => run.mutate({ action: 'UNPUBLISH', ids: toHide })}
            >
              {t('hideChosen')} ({toHide.length})
            </Button>
          )}
        </div>
      )}
      <div aria-live="polite">
        {run.isPending && (
          <p className="loading-text">
            {t('working')} {progress}
          </p>
        )}
        {run.isSuccess && (
          <Notice kind="success">
            {run.data.changed} {run.data.action === 'PUBLISH' ? t('nowShown') : t('nowHidden')}
          </Notice>
        )}
        {run.isError && <Notice kind="error">{failure(run.error)}</Notice>}
        {run.data?.skipped.length ? (
          <Notice>
            {t('skipped')} {run.data.skipped.map((row) => row.name).join(', ')}
          </Notice>
        ) : null}
      </div>
      {list.isPending && <p className="loading-text">{t('loadingProducts')}</p>}
      {list.isError && <Notice kind="error">{failure(list.error)}</Notice>}
      {data && !items.length && <p>{t('noProducts')}</p>}
      {items.length > 0 && (
        <div className="table-wrap" tabIndex={0} role="region" aria-label={t('listTitle')}>
          <table>
            <thead>
              <tr>
                <th scope="col">
                  <input
                    type="checkbox"
                    aria-label={t('chooseAll')}
                    checked={choosable.length > 0 && choosable.every((row) => ticked.has(row.id))}
                    onChange={(event) =>
                      setTicked(new Set(event.target.checked ? choosable.map((r) => r.id) : []))
                    }
                  />
                </th>
                <th scope="col">{t('product')}</th>
                <th scope="col">{t('category')}</th>
                <th scope="col">{t('brand')}</th>
                <th scope="col">{t('photo')}</th>
                <th scope="col">{t('status')}</th>
                <th scope="col">
                  <span className="sr-only">{t('edit')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((row) => (
                <tr key={row.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${t('choose')} ${row.name}`}
                      disabled={!row.public_enabled && !row.showable}
                      checked={ticked.has(row.id)}
                      onChange={(event) => {
                        const next = new Set(ticked);
                        if (event.target.checked) next.add(row.id);
                        else next.delete(row.id);
                        setTicked(next);
                      }}
                    />
                  </td>
                  <td>
                    <strong>{row.name}</strong>
                    <br />
                    <span className="muted">{row.code}</span>
                  </td>
                  <td>{row.category_name}</td>
                  <td>{row.brand_name ?? '-'}</td>
                  <td>{row.has_photo ? t('hasPhoto') : t('noPhoto')}</td>
                  <td>
                    <StatusBadge tone={row.public_enabled ? 'good' : row.showable ? 'off' : 'bad'}>
                      {row.public_enabled
                        ? t('shown')
                        : row.showable
                          ? t('notShown')
                          : t('cannotShow')}
                    </StatusBadge>
                  </td>
                  <td>
                    <Button
                      className="secondary"
                      aria-label={`${t('edit')} ${row.name}`}
                      data-product={row.id}
                      aria-pressed={selected === row.id}
                      onClick={() => onSelect(row.id)}
                    >
                      {t('edit')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="page-actions">
        {data?.next_after && (
          <Button className="secondary" onClick={() => go({ ...query, after: data.next_after })}>
            {t('nextProducts')}
          </Button>
        )}
        {query.after && (
          <Button className="secondary" onClick={() => go({ ...query, after: null })}>
            {t('firstPage')}
          </Button>
        )}
      </div>
    </section>
  );
}
