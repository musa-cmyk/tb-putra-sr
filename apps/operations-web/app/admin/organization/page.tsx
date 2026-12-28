'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { ApiError } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import {
  getOrganization,
  listOrganization,
  type OrganizationContext,
  type OrganizationKind,
} from './organization-api';
import { organizationMessages } from './organization-i18n';
import { OrganizationNameEditor } from './organization-name-editor';
import { OrganizationCreateForm } from './organization-create-form';
import { OrganizationDeactivateForm } from './organization-deactivate-form';
import { IconButton } from '../../components/tidy';

const kinds = ['branch', 'warehouse', 'counter'] as const;
type Messages = (typeof organizationMessages)[keyof typeof organizationMessages];
function Failure({ error, retry, text }: { error: unknown; retry: () => void; text: Messages }) {
  const code = error instanceof ApiError ? error.code : '';
  const denied = [
    'FORBIDDEN',
    'SCOPE_FORBIDDEN',
    'AUTH_SESSION_REVOKED',
    'AUTH_SESSION_CHANGED',
    'AUTHENTICATION_REQUIRED',
  ].includes(code);
  return (
    <Notice kind="error">
      <p>{denied ? text.forbidden : code === 'RESOURCE_NOT_FOUND' ? text.missing : text.error}</p>
      {error instanceof ApiError && error.requestId ? (
        <p>
          {text.requestId}: {error.requestId}
        </p>
      ) : null}
      {!denied ? (
        <button type="button" onClick={retry}>
          {text.retry}
        </button>
      ) : null}
    </Notice>
  );
}

export function OrganizationDirectory({
  context,
  identity,
  permissions,
}: {
  context: OrganizationContext;
  identity: string;
  permissions: string[];
}) {
  const { locale } = useLocale();
  const text = organizationMessages[locale];
  const allowed = kinds.filter((kind) => permissions.includes(`admin.${kind}.read`));
  const [kind, setKind] = useState<OrganizationKind>(allowed[0] ?? 'branch');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [active, setActive] = useState('');
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const [selected, setSelected] = useState<string | null>(null);
  const [nameBusy, setWriteBusy] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [deactivateBusy, setDeactivateBusy] = useState(false);
  const writeBusy = nameBusy || createBusy || deactivateBusy;
  const [saved, setSaved] = useState(false);
  const queryClient = useQueryClient();
  const permitted = allowed.includes(kind);
  const cursor = cursors.at(-1);
  const page = useQuery({
    queryKey: ['organization-directory', identity, kind, search, active, cursor],
    queryFn: () =>
      listOrganization(context, kind, { search, active, ...(cursor ? { cursor } : {}) }),
    enabled: permitted,
    retry: false,
  });
  const detail = useQuery({
    queryKey: ['organization-directory-detail', identity, kind, selected],
    queryFn: () => getOrganization(context, kind, selected!),
    enabled: permitted && selected !== null,
    retry: false,
  });
  const reset = () => {
    setCursors([undefined]);
    setSelected(null);
  };
  if (!permitted)
    return (
      <PageShell eyebrow="ADM-02" title={text.title}>
        <Notice kind="error">{text.forbidden}</Notice>
      </PageShell>
    );
  return (
    <PageShell eyebrow="ADM-02" title={text.title} help={text.description}>
      <div role="group" className="tab-row" aria-label={text.title}>
        {allowed.map((value) => (
          <button
            key={value}
            type="button"
            disabled={writeBusy}
            aria-pressed={kind === value}
            onClick={() => {
              setKind(value);
              reset();
            }}
          >
            {text[value]}
          </button>
        ))}
      </div>
      <OrganizationCreateForm
        key={`${identity}:${kind}`}
        context={context}
        identity={identity}
        kind={kind}
        permissions={permissions}
        onBlockingChange={setCreateBusy}
        disabled={nameBusy || deactivateBusy}
      />
      <form
        className="card filter-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (writeBusy) return;
          setSearch(searchInput.trim());
          reset();
        }}
      >
        <div className="field">
          <label htmlFor="organization-search">{text.search}</label>
          <input
            id="organization-search"
            disabled={writeBusy}
            value={searchInput}
            maxLength={160}
            onChange={(event) => setSearchInput(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="organization-active">{text.status}</label>
          <select
            id="organization-active"
            disabled={writeBusy}
            value={active}
            onChange={(event) => {
              setActive(event.target.value);
              reset();
            }}
          >
            <option value="">{text.all}</option>
            <option value="true">{text.active}</option>
            <option value="false">{text.inactive}</option>
          </select>
        </div>
        <IconButton
          icon="search"
          tone="primary"
          label={text.apply}
          type="submit"
          disabled={writeBusy}
        />
      </form>
      {saved ? <p role="status">{text.nameSaved}</p> : null}
      {page.isFetching ? (
        <p role="status" className="loading-text">
          {text.loading}
        </p>
      ) : null}
      {page.isError ? (
        <Failure
          error={page.error}
          retry={() => {
            void page.refetch();
          }}
          text={text}
        />
      ) : null}
      {selected ? (
        <section className="card stack" aria-labelledby="organization-detail-title">
          <div className="section-head">
            <h2 id="organization-detail-title">{text.detailTitle}</h2>
            <IconButton
              icon="close"
              label={text.close}
              disabled={writeBusy}
              onClick={() => setSelected(null)}
            />
          </div>
          {detail.isFetching ? (
            <p role="status" className="loading-text">
              {text.loading}
            </p>
          ) : null}
          {detail.isError ? (
            <Failure
              error={detail.error}
              retry={() => {
                void detail.refetch();
              }}
              text={text}
            />
          ) : null}
          {!detail.isError && detail.data ? (
            <>
              <dl>
                <div>
                  <dt>{text.code}</dt>
                  <dd>{detail.data.code}</dd>
                </div>
                <div>
                  <dt>{text.name}</dt>
                  <dd>{detail.data.name}</dd>
                </div>
                <div>
                  <dt>{text.status}</dt>
                  <dd>{detail.data.active ? text.active : text.inactive}</dd>
                </div>
                <div>
                  <dt>{text.branch}</dt>
                  <dd>{detail.data.branch_name ?? text.none}</dd>
                </div>
                <div>
                  <dt>{text.defaultWarehouse}</dt>
                  <dd>{detail.data.warehouse_name ?? text.none}</dd>
                </div>
                <div>
                  <dt>{text.salesIssue}</dt>
                  <dd>
                    {detail.data.allow_sales_issue === null
                      ? text.none
                      : detail.data.allow_sales_issue
                        ? text.yes
                        : text.no}
                  </dd>
                </div>
              </dl>
              {permissions.includes(`admin.${kind}.update`) ? (
                <fieldset disabled={createBusy || deactivateBusy}>
                  <OrganizationNameEditor
                    key={`${kind}:${selected}`}
                    context={context}
                    kind={kind}
                    record={detail.data}
                    onBlockingChange={setWriteBusy}
                    onReload={async () => {
                      const result = await detail.refetch();
                      if (result.isError) throw result.error;
                      return result.data;
                    }}
                    onSaved={() => {
                      setSelected(null);
                      setWriteBusy(false);
                      setSaved(true);
                      void queryClient.invalidateQueries({
                        queryKey: ['organization-directory', identity],
                      });
                      void queryClient.invalidateQueries({
                        queryKey: ['organization-directory-detail', identity],
                      });
                    }}
                  />
                </fieldset>
              ) : null}
              <OrganizationDeactivateForm
                key={`deactivate:${identity}:${kind}:${selected}`}
                context={context}
                kind={kind}
                record={detail.data}
                permissions={permissions}
                disabled={nameBusy || createBusy}
                onBlockingChange={setDeactivateBusy}
                onReload={async () => {
                  const result = await detail.refetch();
                  if (result.isError) throw result.error;
                  return result.data;
                }}
              />
            </>
          ) : null}
        </section>
      ) : null}
      {!page.isError && page.data ? (
        <>
          {page.data.items.length === 0 ? (
            <p role="status">{text.empty}</p>
          ) : (
            <div className="table-wrap">
              <table>
                <caption>{text[kind]}</caption>
                <thead>
                  <tr>
                    <th>{text.code}</th>
                    <th>{text.name}</th>
                    <th>{text.branch}</th>
                    <th>{text.status}</th>
                    <th>
                      <span className="sr-only">{text.details}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {page.data.items.map((row) => (
                    <tr key={row.id}>
                      <th scope="row">{row.code}</th>
                      <td>{row.name}</td>
                      <td>{row.branch_name ?? text.none}</td>
                      <td>
                        <StatusBadge status={row.active}>
                          {row.active ? text.active : text.inactive}
                        </StatusBadge>
                      </td>
                      <td>
                        <IconButton
                          icon="open"
                          label={`${text.details} ${row.code}`}
                          disabled={writeBusy}
                          onClick={() => setSelected(row.id)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}
      <nav className="pager" aria-label={text.page}>
        <IconButton
          icon="back"
          label={text.previous}
          disabled={cursors.length === 1 || page.isFetching || writeBusy}
          onClick={() => {
            setCursors((values) => values.slice(0, -1));
            setSelected(null);
          }}
        />
        <span aria-live="polite">
          {text.page} {cursors.length}
        </span>
        <IconButton
          icon="next"
          label={text.next}
          disabled={!page.data?.nextCursor || page.isFetching || page.isError || writeBusy}
          onClick={() => {
            const next = page.data?.nextCursor;
            if (next) {
              setCursors((values) => [...values, next]);
              setSelected(null);
            }
          }}
        />
      </nav>
    </PageShell>
  );
}

export default function OrganizationPage() {
  const { accessToken, profile } = useSession();
  const identity = profile
    ? JSON.stringify([
        profile.session.id,
        profile.session.version_no,
        profile.session.context,
        profile.permissions,
        profile.effective_scopes,
      ])
    : '';
  return (
    <Protected>
      <AppHeader />
      {accessToken && profile ? (
        <OrganizationDirectory
          key={identity}
          identity={identity}
          context={{ accessToken, companyId: profile.session.context.company_id }}
          permissions={profile.permissions}
        />
      ) : null}
    </Protected>
  );
}
