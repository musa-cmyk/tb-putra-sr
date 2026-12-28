'use client';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { components } from '@tbpsr/api-client/src/generated.js';
import { Notice } from '@tbpsr/ui';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import {
  listOrganization,
  type OrganizationContext,
  type OrganizationKind,
} from './organization-api';
import { organizationCreateMessages } from './organization-create-i18n';
import { Fold, IconButton } from '../../components/tidy';

type Queued = components['schemas']['OrganizationCreationQueued'];
type Body =
  | components['schemas']['BranchCreationRequest']
  | components['schemas']['WarehouseCreationRequest']
  | components['schemas']['CounterCreationRequest'];
type Intent = Readonly<{ key: string; body: Readonly<Body> }>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function ParentPicker({
  context,
  identity,
  kind,
  branch,
  value,
  onChange,
  disabled,
}: {
  context: OrganizationContext;
  identity: string;
  kind: 'branch' | 'warehouse';
  branch?: string;
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
}) {
  const { locale } = useLocale(),
    t = organizationCreateMessages[locale];
  const [input, setInput] = useState(''),
    [search, setSearch] = useState('');
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const [selected, setSelected] = useState<{ id: string; label: string } | null>(null);
  const cursor = cursors.at(-1);
  const page = useQuery({
    queryKey: ['organization-creation-parents', identity, kind, branch, search, cursor],
    queryFn: () =>
      listOrganization(context, kind, {
        search,
        active: 'true',
        ...(branch ? { branch_id: branch } : {}),
        ...(cursor ? { cursor } : {}),
      }),
    enabled: !disabled && (kind === 'branch' || Boolean(branch)),
    retry: false,
  });
  const label = kind === 'branch' ? t.branch : t.warehouse;
  return (
    <div className="field">
      <label htmlFor={`create-${kind}-search`}>
        {t.search} ({label})
      </label>
      <input
        id={`create-${kind}-search`}
        disabled={disabled}
        maxLength={160}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            setSearch(input.trim());
            setCursors([undefined]);
          }
        }}
      />
      <IconButton
        icon="search"
        tone="primary"
        label={t.apply}
        type="submit"
        disabled={disabled}
        onClick={() => {
          setSearch(input.trim());
          setCursors([undefined]);
        }}
      />
      <label htmlFor={`create-${kind}`}>{label}</label>
      <select
        id={`create-${kind}`}
        required
        disabled={disabled || page.isError || page.isFetching}
        value={value}
        onChange={(e) => {
          const r = page.data?.items.find((r) => r.id === e.target.value);
          setSelected(r ? { id: r.id, label: `${r.code} — ${r.name}` } : null);
          onChange(e.target.value);
        }}
      >
        <option value="">{t.choose}</option>
        {selected && !page.data?.items.some((r) => r.id === selected.id) ? (
          <option value={selected.id}>{selected.label}</option>
        ) : null}
        {!page.isError
          ? page.data?.items.map((r) => (
              <option key={r.id} value={r.id}>
                {r.code} — {r.name}
              </option>
            ))
          : null}
      </select>
      {page.isFetching ? (
        <p role="status" className="loading-text">
          {t.loading}
        </p>
      ) : null}
      {page.isError ? (
        <p role="alert">
          {t.parentError}
          <IconButton
            icon="refresh"
            label={t.reload}
            disabled={disabled}
            onClick={() => void page.refetch()}
          />
        </p>
      ) : null}
      {!page.isError && page.data?.items.length === 0 ? <p>{t.empty}</p> : null}
      <IconButton
        icon="back"
        label={t.previous}
        disabled={disabled || page.isFetching || cursors.length === 1}
        onClick={() => setCursors((v) => v.slice(0, -1))}
      />
      <IconButton
        icon="next"
        label={t.next}
        disabled={disabled || page.isFetching || page.isError || !page.data?.nextCursor}
        onClick={() => {
          const c = page.data?.nextCursor;
          if (c) setCursors((v) => [...v, c]);
        }}
      />
    </div>
  );
}
export function OrganizationCreateForm({
  context,
  identity,
  kind,
  permissions,
  onBlockingChange,
  disabled = false,
}: {
  context: OrganizationContext;
  identity: string;
  kind: OrganizationKind;
  permissions: string[];
  onBlockingChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  const { locale } = useLocale(),
    t = organizationCreateMessages[locale];
  const [code, setCode] = useState(''),
    [name, setName] = useState(''),
    [address, setAddress] = useState(''),
    [branch, setBranch] = useState(''),
    [warehouse, setWarehouse] = useState(''),
    [salesIssue, setSalesIssue] = useState(''),
    [predecessor, setPredecessor] = useState('');
  const [status, setStatus] = useState<
    'idle' | 'pending' | 'unknown' | 'error' | 'blocked' | 'queued'
  >('idle');
  const [intent, setIntent] = useState<Intent | null>(null),
    [queued, setQueued] = useState<Queued | null>(null),
    [requestId, setRequestId] = useState<string>();
  const busy = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const locked = ['pending', 'unknown', 'queued', 'blocked'].includes(status);
  useEffect(() => {
    onBlockingChange(status === 'pending' || status === 'unknown');
    return () => onBlockingChange(false);
  }, [status, onBlockingChange]);
  const allowed = permissions.includes(`admin.${kind}.create`);
  const parentsAllowed =
    kind === 'branch' ||
    (permissions.includes('admin.branch.read') &&
      (kind !== 'counter' || permissions.includes('admin.warehouse.read')));
  async function submit() {
    if (
      disabled ||
      !allowed ||
      !parentsAllowed ||
      busy.current ||
      status === 'queued' ||
      status === 'blocked'
    )
      return;
    let command = intent;
    if (!command) {
      let addressObject: Record<string, unknown> = {};
      try {
        if (kind !== 'counter') {
          const line1 = address.normalize('NFC').trim();
          if (!line1 || line1.length > 2000 || line1.includes('\0')) throw new Error();
          // Existing branch projection's canonical address key; users enter an address, not JSON.
          addressObject = { line1 };
        }
        if (
          !code.trim() ||
          !name.trim() ||
          (kind !== 'branch' && !uuid.test(branch)) ||
          (kind === 'counter' && !uuid.test(warehouse)) ||
          (kind === 'warehouse' && !['yes', 'no'].includes(salesIssue)) ||
          (predecessor.trim() && !uuid.test(predecessor.trim()))
        )
          throw new Error();
      } catch {
        setStatus('error');
        return;
      }
      const common = {
        code: code.normalize('NFC').trim(),
        name: name.normalize('NFC').trim(),
        supersedes_approval_request_id: predecessor.trim().toLowerCase() || null,
      };
      const body: Body =
        kind === 'branch'
          ? { ...common, address_json: addressObject }
          : kind === 'warehouse'
            ? {
                ...common,
                branch_id: branch,
                address_json: addressObject,
                allow_sales_issue: salesIssue === 'yes',
              }
            : { ...common, branch_id: branch, default_warehouse_id: warehouse };
      command = Object.freeze({ key: crypto.randomUUID(), body: Object.freeze(body) });
      setIntent(command);
    }
    busy.current = true;
    setStatus('pending');
    setRequestId(undefined);
    try {
      const resources = {
        branch: 'api/v1/branches',
        warehouse: 'api/v1/warehouses',
        counter: 'api/v1/counters',
      } as const;
      const result = await apiRequest<Queued>(`/${resources[kind]}`, {
        ...context,
        method: 'POST',
        body: command.body,
        idempotencyKey: command.key,
        idempotent: true,
      });
      const r = result.data;
      if (
        !r ||
        !uuid.test(r.approval_request_id) ||
        !uuid.test(r.organization_id) ||
        r.status !== 'PENDING' ||
        r.version_no !== 1 ||
        typeof r.document_no !== 'string' ||
        !r.document_no.length ||
        r.document_no.length > 64
      )
        throw new Error('Invalid admission receipt');
      if (mounted.current) {
        setQueued(r);
        setStatus('queued');
      }
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ApiError && /^[\w-]{1,96}$/.test(error.requestId ?? ''))
        setRequestId(error.requestId);
      if (!(error instanceof ApiError) || error.status === undefined || error.status >= 500)
        setStatus('unknown');
      else {
        setIntent(null);
        setStatus(
          [401, 403].includes(error.status) ||
            ['AUTH_SESSION_CHANGED', 'IDEMPOTENCY_CONFLICT'].includes(error.code)
            ? 'blocked'
            : 'error',
        );
      }
    } finally {
      busy.current = false;
    }
  }
  if (!allowed) return null;
  return (
    <Fold title={t.title}>
      <p id="organization-create-help" className="muted">
        {t.help}
      </p>
      {!parentsAllowed ? <Notice kind="error">{t.parentAccess}</Notice> : null}
      <form
        aria-label={t.title}
        aria-describedby="organization-create-help"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset className="form-grid" disabled={disabled || locked || !parentsAllowed}>
          <div className="field">
            <label htmlFor="org-create-code">{t.code}</label>
            <input
              id="org-create-code"
              required
              maxLength={32}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="org-create-name">{t.name}</label>
            <input
              id="org-create-name"
              required
              maxLength={kind === 'counter' ? 96 : 160}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {kind !== 'branch' && parentsAllowed ? (
            <ParentPicker
              context={context}
              identity={identity}
              kind="branch"
              value={branch}
              disabled={disabled || locked}
              onChange={(v) => {
                setBranch(v);
                setWarehouse('');
              }}
            />
          ) : null}
          {kind === 'counter' && parentsAllowed ? (
            <ParentPicker
              key={branch}
              context={context}
              identity={identity}
              kind="warehouse"
              branch={branch}
              value={warehouse}
              disabled={disabled || locked || !branch}
              onChange={setWarehouse}
            />
          ) : null}
          {kind !== 'counter' ? (
            <>
              <div className="field">
                <label htmlFor="org-create-address">{t.address}</label>
                <textarea
                  id="org-create-address"
                  required
                  maxLength={2000}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  aria-describedby="org-address-help"
                />
                <p className="tip-text" id="org-address-help">
                  {t.addressHelp}
                </p>
              </div>
            </>
          ) : null}
          {kind === 'warehouse' ? (
            <>
              <div className="field">
                <label htmlFor="org-create-issue">{t.salesIssue}</label>
                <select
                  id="org-create-issue"
                  required
                  value={salesIssue}
                  onChange={(e) => setSalesIssue(e.target.value)}
                >
                  <option value="">{t.choose}</option>
                  <option value="yes">{t.yes}</option>
                  <option value="no">{t.no}</option>
                </select>
              </div>
            </>
          ) : null}
          <div className="field">
            <label htmlFor="org-create-predecessor">{t.predecessor}</label>
            <input
              id="org-create-predecessor"
              maxLength={36}
              value={predecessor}
              onChange={(e) => setPredecessor(e.target.value)}
              aria-describedby="org-predecessor-help"
            />
            <p className="tip-text" id="org-predecessor-help">
              {t.predecessorHelp}
            </p>
          </div>
        </fieldset>
        {status !== 'queued' ? (
          <button
            type="submit"
            disabled={disabled || !parentsAllowed || status === 'pending' || status === 'blocked'}
          >
            {status === 'pending' ? t.pending : status === 'unknown' ? t.retry : t.submit}
          </button>
        ) : null}
        {status === 'unknown' ? <p role="status">{t.unknown}</p> : null}
        {status === 'error' || status === 'blocked' ? (
          <p role="alert">{status === 'blocked' ? t.blocked : t.error}</p>
        ) : null}
        {requestId ? (
          <p>
            {t.request}: {requestId}
          </p>
        ) : null}
        {queued ? (
          <div role="status">
            <p>
              {t.queued}: {queued.document_no}
            </p>
            <p>{t.queuedHelp}</p>
            {permissions.includes('approval.request.read') ? (
              <a href={`/approvals/${encodeURIComponent(queued.approval_request_id)}`}>{t.open}</a>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setCode('');
                setName('');
                setAddress('');
                setBranch('');
                setWarehouse('');
                setSalesIssue('');
                setPredecessor('');
                setIntent(null);
                setQueued(null);
                setStatus('idle');
              }}
            >
              {t.another}
            </button>
          </div>
        ) : null}
      </form>
    </Fold>
  );
}
