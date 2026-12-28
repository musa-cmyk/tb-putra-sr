'use client';
import { useRef, useState, type FormEvent } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Notice, StatusBadge } from '@tbpsr/ui';
import type { components } from '@tbpsr/api-client';
import { ApiError, apiRequest } from '../../lib/api';
import { useCustomerMessages } from './customer-i18n';
import { CommandError, useCustomerContext } from './customer-context';
import styles from './customer-workspace.module.css';
import { IconButton } from '../../components/tidy';
type Child = components['schemas']['CustomerContact'] | components['schemas']['CustomerAddress'];
type Customer = components['schemas']['Customer'];
type Kind = 'contact' | 'address';
const textValue = (value: unknown) => (typeof value === 'string' ? value : '');
export function CustomerChildrenPanel({ customer, kind }: { customer: Customer; kind: Kind }) {
  const t = useCustomerMessages(),
    context = useCustomerContext(),
    client = useQueryClient();
  const prefix = `master.customer_${kind}`,
    nested = kind === 'contact' ? 'contacts' : 'addresses';
  const [editing, setEditing] = useState<Child | 'new' | null>(null),
    [cursor, setCursor] = useState<string | null>(null);
  const queryKey = ['customer-children', context.scope, customer.id, kind, cursor];
  const query = useQuery({
    queryKey,
    enabled: context.can(`${prefix}.read`),
    queryFn: () =>
      apiRequest<Child[]>(
        `/api/v1/customers/${customer.id}/${nested}?page_size=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        context,
      ),
  });
  async function reload() {
    setEditing(null);
    await client.invalidateQueries({
      queryKey: ['customer-children', context.scope, customer.id, kind],
    });
  }
  return (
    <section
      className={`card ${styles.stack}`}
      aria-label={kind === 'contact' ? t.contacts : t.addresses}
    >
      <div className="section-head">
        <h2>{kind === 'contact' ? t.contacts : t.addresses}</h2>
        {query.isSuccess && customer.active && context.can(`${prefix}.create`) ? (
          <IconButton
            icon="plus"
            label={kind === 'contact' ? t.addContact : t.addAddress}
            onClick={() => setEditing('new')}
          />
        ) : null}
      </div>
      {!context.can(`${prefix}.read`) ? (
        <Notice>{t.childDenied}</Notice>
      ) : query.isPending ? (
        <p role="status" className="loading-text">
          {t.childLoading}
        </p>
      ) : query.isError ? (
        <>
          <CommandError error={query.error} />
          <Button onClick={() => void reload()}>{t.retry}</Button>
        </>
      ) : (
        <>
          {editing ? (
            <ChildForm
              key={editing === 'new' ? 'new' : `${editing.id}:${editing.version_no}`}
              kind={kind}
              customerId={customer.id}
              {...(editing === 'new' ? {} : { row: editing })}
              onSaved={() => void reload()}
              onCancel={() => setEditing(null)}
            />
          ) : null}
          {!query.data.data.length ? <Notice>{t.childEmpty}</Notice> : null}
          <div className="row-list">
            {query.data.data.map((row) => (
              <article key={row.id}>
                <div className="row-title">
                  <h3>{'name' in row ? row.name : row.label}</h3>
                  <StatusBadge status={row.active}>
                    {row.active ? t.active : t.inactive}
                  </StatusBadge>
                </div>
                <dl>
                  {('name' in row
                    ? [
                        [t.roleTitle, row.role_title],
                        [t.phone, row.phone],
                        [t.email, row.email],
                        [t.primary, row.is_primary ? t.primary : '—'],
                      ]
                    : [
                        [t.addressType, row.address_type === 'BILLING' ? t.billing : t.delivery],
                        [t.addressLine, row.address_line],
                        [t.province, row.province],
                        [t.city, row.city],
                        [t.postalCode, row.postal_code],
                        [t.latitude, row.latitude],
                        [t.longitude, row.longitude],
                        [t.defaultAddress, row.is_default ? t.defaultAddress : '—'],
                      ]
                  )
                    .filter(([, value]) => value && value !== '—')
                    .map(([label, value]) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{value ?? '—'}</dd>
                      </div>
                    ))}
                </dl>
                {customer.active && row.active && context.can(`${prefix}.update`) ? (
                  <IconButton
                    icon="edit"
                    label={kind === 'contact' ? t.editContact : t.editAddress}
                    onClick={() => setEditing(row)}
                  />
                ) : null}
              </article>
            ))}
          </div>
          {cursor || query.data.meta.next_cursor ? (
            <div className="pager">
              <IconButton
                icon="back"
                label={t.back}
                disabled={!cursor}
                onClick={() => {
                  setEditing(null);
                  setCursor(null);
                }}
              />
              <IconButton
                icon="next"
                label={t.next}
                disabled={!query.data.meta.next_cursor}
                onClick={() => {
                  setEditing(null);
                  setCursor(query.data.meta.next_cursor ?? null);
                }}
              />
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
function ChildForm({
  kind,
  customerId,
  row,
  onSaved,
  onCancel,
}: {
  kind: Kind;
  customerId: string;
  row?: Child;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const t = useCustomerMessages(),
    context = useCustomerContext(),
    body = useRef<Record<string, unknown>>({});
  const data = (row ?? {}) as Record<string, unknown>,
    prefix = kind === 'contact' ? 'customer-contacts' : 'customer-addresses';
  const fields =
    kind === 'contact'
      ? ([
          ['name', t.name, 160, true],
          ['role_title', t.roleTitle, 96, false],
          ['phone', t.phone, 32, false],
          ['email', t.email, 160, false],
        ] as const)
      : ([
          ['label', t.label, 96, true],
          ['address_line', t.addressLine, 10000, true],
          ['province', t.province, 96, false],
          ['city', t.city, 96, false],
          ['postal_code', t.postalCode, 16, false],
          ['latitude', t.latitude, 12, false],
          ['longitude', t.longitude, 12, false],
        ] as const);
  const mutation = useMutation({
    mutationFn: () =>
      apiRequest<Child>(row ? `/api/v1/${prefix}/${row.id}` : `/api/v1/${prefix}`, {
        ...context,
        method: row ? 'PATCH' : 'POST',
        idempotent: true,
        ...(row ? { expectedVersion: row.version_no } : {}),
        body: body.current,
      }),
    onSuccess: () => {
      body.current = {};
      onSaved();
    },
  });
  const conflict =
    mutation.error instanceof ApiError &&
    ['VERSION_CONFLICT', 'STATE_CONFLICT'].includes(mutation.error.code);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget),
      input: Record<string, unknown> = row ? {} : { customer_id: customerId };
    for (const [key] of fields) input[key] = textValue(form.get(key)).trim() || null;
    const flag = kind === 'contact' ? 'is_primary' : 'is_default';
    input[flag] = form.has(flag);
    if (kind === 'address') input.address_type = form.get('address_type');
    body.current = input;
    mutation.mutate();
  }
  return (
    <form
      className={styles.form}
      onSubmit={submit}
      aria-label={kind === 'contact' ? t.contacts : t.addresses}
    >
      <div className={styles.actions}>
        <CommandError error={mutation.error} />
        {mutation.error instanceof ApiError && mutation.error.code === 'STATE_CONFLICT' ? (
          <Notice>{t.defaultConflict}</Notice>
        ) : null}
      </div>
      {kind === 'address' ? (
        <div className="field">
          <label htmlFor="child_address_type">{t.addressType}</label>
          <select
            id="child_address_type"
            name="address_type"
            defaultValue={textValue(data.address_type) || 'BILLING'}
          >
            <option value="BILLING">{t.billing}</option>
            <option value="DELIVERY">{t.delivery}</option>
          </select>
        </div>
      ) : null}
      {fields.map(([key, label, max, required]) => (
        <Field
          key={key}
          id={`child_${key}`}
          name={key}
          label={label}
          defaultValue={textValue(data[key])}
          required={required}
          maxLength={max}
          type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'}
        />
      ))}
      <label className={styles.checkbox}>
        <input
          type="checkbox"
          name={kind === 'contact' ? 'is_primary' : 'is_default'}
          defaultChecked={Boolean(data[kind === 'contact' ? 'is_primary' : 'is_default'])}
        />
        {kind === 'contact' ? t.primary : t.defaultAddress}
      </label>
      <div className={styles.actions}>
        <Button disabled={mutation.isPending || conflict}>{t.save}</Button>
        {mutation.isError ? (
          <Button
            type="button"
            onClick={() => {
              if (conflict) {
                body.current = {};
                onSaved();
              } else mutation.mutate();
            }}
          >
            {t.retry}
          </Button>
        ) : null}
        <Button
          type="button"
          disabled={mutation.isPending}
          onClick={() => {
            body.current = {};
            onCancel();
          }}
        >
          {t.cancel}
        </Button>
      </div>
    </form>
  );
}
