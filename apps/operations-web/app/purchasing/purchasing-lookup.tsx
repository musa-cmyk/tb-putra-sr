'use client';
import { useQuery } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import { useId, useState } from 'react';
import type { Locale } from '../lib/i18n';
import { supplierMessages } from './supplier-messages';
import { apiRequest } from '../lib/api';
import {
  purchasingError,
  purchasingText,
  type PurchasingContext,
  type PurchasingRow,
} from './purchasing-api';

interface LookupProps {
  locale?: Locale;
  context: PurchasingContext;
  path: string;
  label: string;
  labelField?: 'name' | 'sku';
  shape?: 'reference' | 'supplier';
  enabled: boolean;
  disabled?: boolean;
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
}

export function PurchasingLookup(props: LookupProps) {
  return (
    <LookupPage
      key={`${props.context.companyId}:${props.context.cacheScope ?? ''}:${props.path}:${props.enabled}`}
      {...props}
    />
  );
}

function LookupPage({
  locale = 'id-ID',
  context,
  path,
  label,
  labelField = 'name',
  shape = 'reference',
  enabled,
  disabled = false,
  required = false,
  value,
  onChange,
}: LookupProps) {
  const selectId = useId();
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [previous, setPrevious] = useState<Array<string | null>>([]);
  const [selected, setSelected] = useState<PurchasingRow | null>(null);
  const allowed = enabled && Boolean(context.accessToken && context.companyId) && !disabled;
  const page = useQuery({
    queryKey: [
      'purchase-lookup',
      context.companyId,
      context.cacheScope,
      path,
      shape,
      search,
      cursor,
    ],
    enabled: allowed,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const params = new URLSearchParams({ page_size: '100' });
      if (shape === 'reference') params.set('active', 'true');
      if (search) params.set('search', search);
      if (cursor) params.set('cursor', cursor);
      const result = await apiRequest<
        PurchasingRow[] | { items: PurchasingRow[]; next_cursor: string | null }
      >(`${path}?${params}`, { accessToken: context.accessToken, companyId: context.companyId });
      const rows =
        shape === 'reference'
          ? result.data
          : !Array.isArray(result.data)
            ? result.data.items
            : undefined;
      if (!Array.isArray(rows) || rows.length > 100)
        throw new Error('Invalid purchasing lookup response');
      const next =
        shape === 'reference'
          ? result.meta.next_cursor
          : !Array.isArray(result.data)
            ? result.data.next_cursor
            : null;
      return { items: rows.filter((row) => row.active !== false), next: next ?? null };
    },
  });
  // Query keys separate scope, search and cursor; no placeholder from a previous request.
  const rows = allowed && page.isSuccess && !page.isFetching ? page.data.items : [];
  const next = allowed && page.isSuccess && !page.isFetching ? page.data.next : null;
  const lower = label.toLowerCase();
  const text = supplierMessages(locale).purchase.lookup;
  const message = (key: keyof typeof text) => text[key].replace('{label}', lower);
  return (
    <div className="field">
      <label className="field">
        {message('search')}
        <input
          type="search"
          maxLength={shape === 'reference' ? 200 : 160}
          value={input}
          disabled={!allowed}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              searchPage();
            }
          }}
        />
      </label>
      <button type="button" disabled={!allowed} onClick={searchPage}>
        {message('search')}
      </button>
      <div className="field">
        <label htmlFor={selectId}>{label}</label>
        <select
          id={selectId}
          required={required}
          disabled={!allowed || page.isFetching || page.isError}
          value={value}
          onChange={(event) => {
            const id = event.target.value;
            setSelected(rows.find((row) => row.id === id) ?? null);
            onChange(id);
          }}
        >
          <option value="">{message('choose')}</option>
          {value && !rows.some((row) => row.id === value) ? (
            <option value={value}>
              {allowed && !page.isError && selected?.id === value
                ? purchasingText(selected[labelField])
                : text.saved}
            </option>
          ) : null}
          {rows.map((row) => (
            <option key={row.id} value={row.id}>
              {purchasingText(row[labelField])}
            </option>
          ))}
        </select>
      </div>
      {allowed && page.isFetching ? <Notice>{message('loading')}</Notice> : null}
      {allowed && page.isError ? (
        <Notice kind="error">{purchasingError(page.error, locale)}</Notice>
      ) : null}
      {allowed && page.isSuccess && !page.isFetching && rows.length === 0 ? (
        <Notice>{message('empty')}</Notice>
      ) : null}
      <div role="group" aria-label={message('pages')}>
        <button
          type="button"
          disabled={!allowed || page.isFetching || previous.length === 0}
          onClick={() => {
            setCursor(previous.at(-1) ?? null);
            setPrevious((history) => history.slice(0, -1));
          }}
        >
          {message('previous')}
        </button>
        <button
          type="button"
          disabled={!allowed || page.isFetching || !next || next === cursor}
          onClick={() => {
            setPrevious((history) => [...history, cursor]);
            setCursor(next);
          }}
        >
          {message('next')}
        </button>
      </div>
    </div>
  );
  function searchPage() {
    if (!allowed) return;
    const term = input.trim();
    if (term === search && cursor === null) void page.refetch();
    setSearch(term);
    setCursor(null);
    setPrevious([]);
  }
}
