'use client';

import { useQuery } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import { useEffect, useId, useState } from 'react';
import { useSession } from '../providers';
import {
  listBrands,
  listCategories,
  listUnits,
  type MasterContext,
  type Page,
  type ReferenceKind,
} from './master-api';
import { useMasterText } from './master-i18n';
import { IconButton } from '../components/tidy';

type ReferenceOption = { id: string; code: string; name: string; active: boolean };

export function useProductReferenceScope() {
  const { accessToken, profile } = useSession();
  return JSON.stringify([
    Boolean(accessToken),
    profile?.user?.id,
    profile?.session.id,
    profile?.session.context,
    profile?.permissions,
  ]);
}

export function useReferenceOptions(
  context: MasterContext | null,
  kind: ReferenceKind,
  search = '',
  cursor?: string,
) {
  const scope = useProductReferenceScope();
  const { accessToken, profile } = useSession();
  return useQuery<Page<ReferenceOption>>({
    queryKey: ['master-reference-options', context?.companyId, scope, kind, search.trim(), cursor],
    enabled: Boolean(
      context &&
      accessToken &&
      context.companyId === profile?.session.context.company_id &&
      profile?.permissions.includes('master.product.read'),
    ),
    queryFn: () => {
      const filters = {
        pageSize: 100,
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(cursor ? { cursor } : {}),
      };
      if (kind === 'category') return listCategories(context!, filters);
      if (kind === 'brand') return listBrands(context!, filters);
      return listUnits(context!, filters);
    },
  });
}

type ReferenceSelectProps = {
  context: MasterContext | null;
  kind: ReferenceKind;
  label: string;
  id?: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  activeOnly?: boolean;
  required?: boolean;
  autoFocus?: boolean;
  /** Text of the empty choice; a filter says "Semua …", a form "Tidak ada". */
  emptyLabel?: string;
};

export function ReferenceSelect(props: ReferenceSelectProps) {
  const scope = useProductReferenceScope();
  return <ReferenceSelectInput key={scope} {...props} />;
}

function ReferenceSelectInput({
  context,
  kind,
  label,
  id,
  name,
  value,
  defaultValue = '',
  onChange,
  activeOnly = false,
  required = false,
  autoFocus = false,
  emptyLabel,
}: ReferenceSelectProps) {
  const t = useMasterText();
  const generatedId = useId();
  const selectId = id ?? generatedId;
  const [selected, setSelected] = useState(defaultValue);
  const selectedId = value ?? selected;
  const [pinned, setPinned] = useState<ReferenceOption>();
  const [view, setView] = useState({ search: '', cursors: [] as string[] });
  const cursor = view.cursors.at(-1);
  const options = useReferenceOptions(context, kind, view.search, cursor);
  const nextCursor = options.data?.nextCursor;
  const cyclic = Boolean(nextCursor && view.cursors.includes(nextCursor));
  const failed = options.isError || cyclic;
  // Searching and paging only help when the list does not fit in the dropdown.
  const paged = Boolean(nextCursor || view.cursors.length || view.search);
  const rows = failed ? [] : (options.data?.items ?? []);
  const selectedRow = rows.find((item) => item.id === selectedId);
  useEffect(() => {
    if (selectedRow) setPinned(selectedRow);
  }, [selectedRow]);
  const visible = rows.filter((item) => !activeOnly || item.active || item.id === selectedId);
  const retained = selectedRow ?? (!failed && pinned?.id === selectedId ? pinned : undefined);
  const optionLabel = (item: ReferenceOption) =>
    `${item.code} - ${item.name}${item.active ? '' : ` (${t('inactive')})`}`;
  return (
    <div className="field" aria-busy={options.isFetching}>
      <label htmlFor={selectId}>{label}</label>
      <select
        id={selectId}
        name={name}
        value={selectedId}
        required={required}
        aria-required={required}
        autoFocus={autoFocus}
        onChange={(event) => {
          const next = event.target.value;
          setSelected(next);
          setPinned(rows.find((item) => item.id === next));
          onChange?.(next);
        }}
      >
        <option value="">{emptyLabel ?? t('none')}</option>
        {selectedId && !visible.some((item) => item.id === selectedId) ? (
          <option value={selectedId}>{retained ? optionLabel(retained) : selectedId}</option>
        ) : null}
        {visible.map((item) => (
          <option key={item.id} value={item.id}>
            {optionLabel(item)}
          </option>
        ))}
      </select>
      {paged ? (
        <input
          id={`${selectId}-search`}
          aria-label={`${t('search')} ${label}`}
          placeholder={`${t('search')} ${label}`}
          value={view.search}
          maxLength={200}
          onChange={(event) => setView({ search: event.target.value, cursors: [] })}
        />
      ) : null}
      {options.isFetching ? <span role="status">{t('loading')}</span> : null}
      {failed ? (
        <Notice kind="error">
          {t('unavailable')}{' '}
          <button
            type="button"
            className="secondary"
            aria-label={`${t('retry')} ${label}`}
            disabled={options.isFetching}
            onClick={() => void options.refetch()}
          >
            {t('retry')}
          </button>
        </Notice>
      ) : null}
      {paged ? (
        <div className="reference-pager">
          <IconButton
            icon="back"
            label={`${t('previous')} ${label}`}
            disabled={options.isFetching || view.cursors.length === 0}
            onClick={() =>
              setView((current) => ({ ...current, cursors: current.cursors.slice(0, -1) }))
            }
          />
          <IconButton
            icon="next"
            label={`${t('next')} ${label}`}
            disabled={options.isFetching || failed || !nextCursor}
            onClick={() => {
              if (nextCursor)
                setView((current) => ({ ...current, cursors: [...current.cursors, nextCursor] }));
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
