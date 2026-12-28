'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import { useSession } from '../../providers';
import { useLocale } from '../../lib/i18n';
import { ApiError } from '../../lib/api';
import { withErrorTrace } from '../../lib/error-feedback';
import { receiptListMessages } from './cash-receipt-list-i18n';
import {
  customerLookupScope,
  customerSearch,
  listReceiptCustomers,
  type ReceiptCustomer,
} from './receipt-customer-api';
import { IconButton } from '../../components/tidy';
export function ReceiptCustomerPicker({
  enabled,
  frame,
  selected,
  onChange,
}: {
  enabled: boolean;
  frame: string;
  selected: ReceiptCustomer | null;
  onChange: (value: ReceiptCustomer | null) => void;
}) {
  const s = useSession(),
    { locale } = useLocale(),
    t = receiptListMessages[locale],
    context = s.profile?.session.context;
  const can = Boolean(
    enabled &&
    s.status === 'authenticated' &&
    s.accessToken &&
    context &&
    s.profile?.permissions.includes('payment.receipt.read') &&
    s.profile.permissions.includes('master.customer.read') &&
    customerLookupScope(context, s.profile.effective_scopes),
  );
  const [search, setSearch] = useState(''),
    [submitted, setSubmitted] = useState<string | null>(null),
    [cursors, setCursors] = useState<Array<string | null>>([null]),
    [invalid, setInvalid] = useState(false);
  const cursor = cursors.at(-1) ?? null;
  const query = useQuery({
    queryKey: ['receipt-customer-options', frame, submitted, cursor],
    queryFn: () =>
      listReceiptCustomers(
        { accessToken: s.accessToken!, companyId: context!.company_id },
        submitted!,
        cursor,
      ),
    enabled: can && submitted !== null,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  const busy = query.isFetching,
    options = can && query.isSuccess && !busy ? query.data.items : [];
  const retained = can && selected && !options.some((o) => o.id === selected.id) ? [selected] : [];
  const label = (v: ReceiptCustomer) =>
    `${v.customer_no} — ${v.name}${v.active ? '' : ` (${t.customerInactive})`}`;
  function find() {
    if (!can || busy) return;
    const value = customerSearch(search);
    setInvalid(value === null);
    if (value !== null) {
      setSubmitted(value);
      setCursors([null]);
      if (value === submitted && cursor === null) void query.refetch();
    }
  }
  return (
    <fieldset className="filter-form picker" aria-busy={can && busy}>
      <legend>{t.customer}</legend>
      {!can ? <p>{enabled ? t.customerForbidden : t.customerDisabled}</p> : null}
      <label>
        {t.customerSearch}
        <input
          type="search"
          autoComplete="off"
          maxLength={200}
          value={can ? search : ''}
          disabled={!can}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              find();
            }
          }}
        />
      </label>
      <IconButton icon="search" label={t.findCustomer} disabled={!can || busy} onClick={find} />
      {invalid ? <Notice kind="error">{t.customerInvalid}</Notice> : null}
      {can && busy ? (
        <p role="status" className="loading-text">
          {t.customerLoading}
        </p>
      ) : null}
      {can && query.isError ? (
        <Notice kind="error">
          {withErrorTrace(t.customerError, query.error instanceof ApiError ? query.error : {})}{' '}
          <button type="button" disabled={busy} onClick={() => void query.refetch()}>
            {t.customerRetry}
          </button>{' '}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setCursors([null]);
              if (cursor === null) void query.refetch();
            }}
          >
            {t.customerRefresh}
          </button>
        </Notice>
      ) : null}
      {can && query.isSuccess && !busy && !options.length ? <p>{t.customerEmpty}</p> : null}
      <label>
        {t.customerSelect}
        <select
          value={can ? (selected?.id ?? '') : ''}
          disabled={!can || busy || !query.isSuccess}
          onChange={(e) => {
            if (!can || busy || !query.isSuccess) return;
            if (!e.target.value) {
              onChange(null);
              return;
            }
            const next = [...retained, ...options].find((o) => o.id === e.target.value);
            if (next) onChange(next);
          }}
        >
          <option value="">{t.customerAll}</option>
          {[...retained, ...options].map((v) => (
            <option key={v.id} value={v.id}>
              {label(v)}
            </option>
          ))}
        </select>
      </label>
      {can && selected ? (
        <p>
          {t.customerSelected}: {label(selected)}{' '}
          <IconButton icon="close" label={t.customerClear} onClick={() => onChange(null)} />
        </p>
      ) : null}
      <div>
        <IconButton
          icon="back"
          label={t.customerPrevious}
          disabled={!can || busy || cursors.length < 2}
          onClick={() => setCursors(cursors.slice(0, -1))}
        />
        <IconButton
          icon="next"
          label={t.customerNext}
          disabled={!can || busy || !query.isSuccess || !query.data.next}
          onClick={() => {
            if (query.data?.next) setCursors([...cursors, query.data.next]);
          }}
        />
      </div>
    </fieldset>
  );
}
