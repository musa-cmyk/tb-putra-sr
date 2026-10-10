'use client';
import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import type { components } from '@tbpsr/api-client';
import { Protected } from '../../components/protected';
import { AppHeader } from '../../components/app-header';
import { useSession } from '../../providers';
import { ApiError, apiRequest, type ApiEnvelope } from '../../lib/api';
import { useCustomerMessages } from './customer-i18n';
import styles from './customer-workspace.module.css';
type Customer = components['schemas']['Customer'];
type CustomerType = components['schemas']['CustomerType'];
type Messages = ReturnType<typeof useCustomerMessages>;
function formText(data: FormData, key: string) {
  const value = data.get(key);
  return typeof value === 'string' ? value.trim() : '';
}
function errorMessage(error: unknown, t: Messages) {
  if (!(error instanceof ApiError)) return t.unavailable;
  if (error.fieldErrors.some((e) => e.code === 'CUSTOMER_DUPLICATE_REVIEW_REQUIRED'))
    return t.duplicate;
  if (error.code === 'VERSION_CONFLICT') return t.conflict;
  if (['FORBIDDEN', 'SCOPE_FORBIDDEN', 'RESOURCE_NOT_FOUND'].includes(error.code))
    return t.forbidden;
  if (error.status === 401 || error.code === 'AUTH_SESSION_CHANGED') return t.expired;
  if (['VALIDATION_FAILED', 'DUPLICATE_BUSINESS_KEY'].includes(error.code)) return t.validation;
  return t.unavailable;
}
function useCustomerContext() {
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
function useTypes() {
  const context = useCustomerContext();
  return useQuery({
    queryKey: ['customer-types', context.scope],
    enabled: context.can('master.customer_type.read'),
    queryFn: async () => {
      const rows: CustomerType[] = [];
      let cursor: string | null = null;
      do {
        const result: ApiEnvelope<CustomerType[]> = await apiRequest<CustomerType[]>(
          `/api/v1/customer-types?page_size=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
          context,
        );
        rows.push(...result.data);
        cursor = result.meta.next_cursor ?? null;
      } while (cursor);
      return rows;
    },
  });
}
function CommandError({ error }: { error: unknown }) {
  const t = useCustomerMessages();
  if (!error) return null;
  return (
    <Notice kind="error">
      {errorMessage(error, t)}
      {error instanceof ApiError && error.fieldErrors.length ? (
        <ul>
          {error.fieldErrors.map((e, i) => (
            <li key={i}>
              {e.field}: {e.code ?? 'VALIDATION_FAILED'}
            </li>
          ))}
        </ul>
      ) : null}
    </Notice>
  );
}
function CustomerForm({
  row,
  onSaved,
  onCancel,
}: {
  row?: Customer;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const t = useCustomerMessages(),
    context = useCustomerContext(),
    types = useTypes();
  const [identityClear, setIdentityClear] = useState(false),
    [taxClear, setTaxClear] = useState(false);
  const [selectedType, setSelectedType] = useState(row?.customer_type_id ?? '');
  const command = useRef<Record<string, unknown>>({});
  const mutation = useMutation({
    mutationFn: async () =>
      apiRequest<Customer>(row ? `/api/v1/customers/${row.id}` : '/api/v1/customers', {
        ...context,
        method: row ? 'PATCH' : 'POST',
        idempotent: true,
        ...(row ? { expectedVersion: row.version_no } : {}),
        body: command.current,
      }),
    onSuccess: () => {
      command.current = {};
      onSaved();
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget),
      body: Record<string, unknown> = {};
    for (const key of ['customer_no', 'name', 'customer_type_id', 'alias', 'phone', 'email'])
      body[key] = formText(form, key) || null;
    for (const key of ['tax_number', 'identity_number']) {
      const value = formText(form, key);
      if (value) body[key] = value;
      else if (key === 'tax_number' ? taxClear : identityClear) body[key] = null;
    }
    // Never persist sensitive inputs as browser drafts or query data.
    for (const key of ['tax_number', 'identity_number']) {
      const field = event.currentTarget.elements.namedItem(key);
      if (field instanceof HTMLInputElement) field.value = '';
    }
    command.current = body;
    mutation.mutate();
  }
  const activeTypes = types.isSuccess ? types.data.filter((item) => item.active) : [];
  return (
    <section className={styles.stack} aria-label={row ? t.edit : t.create}>
      <h2>{row ? t.edit : t.create}</h2>
      <CommandError error={mutation.error} />
      {!context.can('master.customer_type.read') ? (
        <Notice kind="error">{t.typeAccess}</Notice>
      ) : types.isError ? (
        <Notice kind="error">
          {errorMessage(types.error, t)}
          <Button onClick={() => void types.refetch()}>{t.retry}</Button>
        </Notice>
      ) : !activeTypes.length ? (
        <Notice>{types.isPending ? t.loading : t.noTypes}</Notice>
      ) : null}
      <form className={styles.form} onSubmit={submit}>
        <Field
          id="customer_no"
          name="customer_no"
          label={t.number}
          defaultValue={row?.customer_no}
          required
          maxLength={48}
        />
        <Field
          id="customer_name"
          name="name"
          label={t.name}
          defaultValue={row?.name}
          required
          maxLength={200}
        />
        <div className="field">
          <label htmlFor="customer_type_id">{t.type}</label>
          <select
            id="customer_type_id"
            name="customer_type_id"
            required
            value={selectedType}
            onChange={(e) => setSelectedType(e.target.value)}
          >
            <option value="">{t.select}</option>
            {activeTypes.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        <Field
          id="customer_alias"
          name="alias"
          label={t.alias}
          defaultValue={row?.alias ?? ''}
          maxLength={200}
        />
        <Field
          id="customer_phone"
          name="phone"
          label={t.phone}
          defaultValue={row?.phone ?? ''}
          maxLength={32}
          type="tel"
        />
        <Field
          id="customer_email"
          name="email"
          label={t.email}
          defaultValue={row?.email ?? ''}
          maxLength={160}
          type="email"
        />
        <fieldset>
          <legend>{t.identity}</legend>
          <p>{row?.identity_number ? t.masked : t.replace}</p>
          <Field
            id="customer_identity"
            name="identity_number"
            label={t.identity}
            type="password"
            autoComplete="off"
            maxLength={200}
          />
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              checked={identityClear}
              onChange={(e) => setIdentityClear(e.target.checked)}
            />
            {t.clear} — {t.identity}
          </label>
          <Field
            id="customer_tax"
            name="tax_number"
            label={t.tax}
            type="password"
            autoComplete="off"
            maxLength={64}
          />
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              checked={taxClear}
              onChange={(e) => setTaxClear(e.target.checked)}
            />
            {t.clear} — {t.tax}
          </label>
          <p>{t.replace}</p>
        </fieldset>
        <div className={styles.actions}>
          <Button disabled={mutation.isPending || !types.isSuccess || !activeTypes.length}>
            {t.save}
          </Button>
          {mutation.isError ? (
            <Button
              type="button"
              onClick={() => {
                if (
                  mutation.error instanceof ApiError &&
                  mutation.error.code === 'VERSION_CONFLICT'
                ) {
                  command.current = {};
                  onSaved();
                } else mutation.mutate();
              }}
            >
              {t.retry}
            </Button>
          ) : null}
          <Button
            type="button"
            onClick={() => {
              command.current = {};
              onCancel();
            }}
          >
            {t.cancel}
          </Button>
        </div>
      </form>
    </section>
  );
}
function CustomerTypeSetup() {
  const t = useCustomerMessages(),
    context = useCustomerContext(),
    query = useTypes(),
    client = useQueryClient();
  const [editing, setEditing] = useState<CustomerType>();
  const mutation = useMutation({
    mutationFn: (body: Record<string, string>) =>
      apiRequest<CustomerType>(
        editing ? `/api/v1/customer-types/${editing.id}` : '/api/v1/customer-types',
        {
          ...context,
          method: editing ? 'PATCH' : 'POST',
          idempotent: true,
          ...(editing ? { expectedVersion: editing.version_no } : {}),
          body,
        },
      ),
    onSuccess: async () => {
      setEditing(undefined);
      await client.invalidateQueries({ queryKey: ['customer-types', context.scope] });
    },
  });
  if (!context.can('master.customer_type.read')) return null;
  return (
    <section className={styles.stack}>
      <h2>{t.types}</h2>
      <CommandError error={query.error ?? mutation.error} />
      {mutation.isSuccess ? <Notice kind="success">{t.saved}</Notice> : null}
      <div className={styles.cards}>
        {query.isSuccess
          ? query.data.map((item) => (
              <div key={item.id} className={styles.card}>
                {item.code} — {item.name}{' '}
                <StatusBadge>{item.active ? t.active : t.inactive}</StatusBadge>
                {context.can('master.customer_type.update') ? (
                  <Button
                    onClick={() => {
                      mutation.reset();
                      setEditing(item);
                    }}
                  >
                    {t.editType}
                  </Button>
                ) : null}
              </div>
            ))
          : null}
      </div>
      {(
        editing
          ? context.can('master.customer_type.update')
          : context.can('master.customer_type.create')
      ) ? (
        <form
          key={`${editing?.id ?? 'new'}-${editing?.version_no ?? 0}`}
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            mutation.mutate({ code: formText(data, 'code'), name: formText(data, 'name') });
          }}
        >
          <Field
            id="type_code"
            name="code"
            label={t.code}
            required
            maxLength={32}
            defaultValue={editing?.code}
          />
          <Field
            id="type_name"
            name="name"
            label={t.name}
            required
            maxLength={96}
            defaultValue={editing?.name}
          />
          <div className={styles.actions}>
            <Button disabled={mutation.isPending}>{editing ? t.save : t.createType}</Button>
            {editing ? (
              <Button
                type="button"
                onClick={() => {
                  setEditing(undefined);
                  mutation.reset();
                }}
              >
                {t.cancel}
              </Button>
            ) : null}
            <Button
              type="button"
              onClick={() => {
                setEditing(undefined);
                mutation.reset();
                void query.refetch();
              }}
            >
              {t.retry}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
export function CustomerWorkspace({ id }: { id?: string }) {
  const context = useCustomerContext();
  return (
    <Protected permission="master.customer.read">
      <AppHeader />
      <CustomerContent key={`${context.scope}:${id ?? 'list'}`} id={id} />
    </Protected>
  );
}
function CustomerContent({ id }: { id?: string | undefined }) {
  const t = useCustomerMessages(),
    context = useCustomerContext(),
    client = useQueryClient();
  const types = useTypes();
  const [editing, setEditing] = useState(false),
    [search, setSearch] = useState(''),
    [filter, setFilter] = useState(''),
    [cursors, setCursors] = useState<Array<string | null>>([null]);
  const [submitted, setSubmitted] = useState({ search: '', active: '' }),
    cursor = cursors.at(-1);
  const query = useQuery<ApiEnvelope<Customer | Customer[]>>({
    queryKey: ['customers', context.scope, id ?? null, submitted, cursor],
    enabled: context.can('master.customer.read'),
    queryFn: () =>
      id
        ? apiRequest<Customer>(`/api/v1/customers/${id}`, context)
        : apiRequest<Customer[]>(
            `/api/v1/customers?page_size=25&search=${encodeURIComponent(submitted.search)}${submitted.active ? `&active=${submitted.active}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
            context,
          ),
  });
  const row = query.isSuccess && id ? (query.data.data as Customer) : undefined,
    rows = query.isSuccess && !id ? (query.data.data as Customer[]) : [];
  async function saved() {
    setEditing(false);
    await client.invalidateQueries({ queryKey: ['customers', context.scope] });
  }
  return (
    <PageShell
      title={id ? t.profile : t.title}
      eyebrow={t.title}
      actions={
        !id && context.can('master.customer.create') ? (
          <Button onClick={() => setEditing(true)}>{t.create}</Button>
        ) : row?.active && context.can('master.customer.update') ? (
          <Button onClick={() => setEditing(true)}>{t.edit}</Button>
        ) : null
      }
    >
      <div className={styles.stack}>
        <Notice>{t.finance}</Notice>
        <p>{t.deferred}</p>
        {query.isPending ? (
          <p role="status">{t.loading}</p>
        ) : query.isError ? (
          <>
            <CommandError error={query.error} />
            <Button
              onClick={() => {
                setEditing(false);
                void query.refetch();
              }}
            >
              {t.retry}
            </Button>
          </>
        ) : null}
        {editing && query.isSuccess ? (
          <CustomerForm
            key={row?.version_no ?? 'new'}
            {...(row ? { row } : {})}
            onSaved={() => void saved()}
            onCancel={() => setEditing(false)}
          />
        ) : null}
        {id ? (
          <>
            <Link href={{ pathname: '/master/customers' }}>{t.back}</Link>
            {row ? (
              <dl className={styles.summary}>
                {(
                  [
                    [t.number, row.customer_no],
                    [
                      t.type,
                      (types.isSuccess
                        ? types.data.find((item) => item.id === row.customer_type_id)?.name
                        : null) ?? row.customer_type_id,
                    ],
                    [t.name, row.name],
                    [t.alias, row.alias],
                    [t.phone, row.phone],
                    [t.email, row.email],
                    [t.tax, row.tax_number ? t.masked : null],
                    [t.identity, row.identity_number ? t.masked : null],
                    [t.version, String(row.version_no)],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value ?? '—'}</dd>
                  </div>
                ))}
                <div>
                  <dt>{t.status}</dt>
                  <dd>
                    <StatusBadge>{row.active ? t.active : t.inactive}</StatusBadge>
                  </dd>
                </div>
              </dl>
            ) : null}
          </>
        ) : (
          <>
            <form
              className={styles.form}
              onSubmit={(e) => {
                e.preventDefault();
                setCursors([null]);
                setSubmitted({ search, active: filter });
              }}
            >
              <Field
                id="customer_search"
                label={t.search}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <div className="field">
                <label htmlFor="customer_status">{t.status}</label>
                <select
                  id="customer_status"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="">{t.all}</option>
                  <option value="true">{t.active}</option>
                  <option value="false">{t.inactive}</option>
                </select>
              </div>
              <Button>{t.apply}</Button>
            </form>
            {query.isSuccess && !rows.length ? <Notice>{t.empty}</Notice> : null}
            <div className={styles.cards}>
              {rows.map((item) => (
                <article key={item.id} className={styles.card}>
                  <Link href={{ pathname: `/master/customers/${item.id}` }}>
                    {item.customer_no} — {item.name}
                  </Link>{' '}
                  <StatusBadge>{item.active ? t.active : t.inactive}</StatusBadge>
                </article>
              ))}
            </div>
            <div className={styles.actions}>
              <Button
                disabled={cursors.length === 1 || query.isPending}
                onClick={() => setCursors((v) => v.slice(0, -1))}
              >
                {t.previous}
              </Button>
              <Button
                disabled={!query.isSuccess || !query.data.meta.next_cursor}
                onClick={() => setCursors((v) => [...v, query.data?.meta.next_cursor ?? null])}
              >
                {t.next}
              </Button>
            </div>
            <CustomerTypeSetup />
          </>
        )}
      </div>
    </PageShell>
  );
}
