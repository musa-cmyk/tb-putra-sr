'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PageShell } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import {
  createStockLocation,
  deactivateStockLocation,
  stockLocationPermissions as P,
  updateStockLocation,
  type StockLocationRecord,
  type WarehouseOption,
} from './stock-location-api';
import { Feedback, outcomeFor, type Messages, type Outcome } from './stock-location-feedback';
import { stockLocationMessages } from './stock-location-i18n';
import { Fold, IconButton, PageHelp } from '../../components/tidy';

// LOC-01 (Owner decision 2026-11-17): manage warehouse stock locations ("rak") from a menu.
export default function StockLocationsPage() {
  const { profile } = useSession();
  const boundary = JSON.stringify([
    profile?.user.id,
    profile?.session,
    profile?.permissions,
    profile?.effective_scopes,
  ]);
  return (
    <Protected permission={P.read}>
      <AppHeader />
      <StockLocationWorkspace key={boundary} boundary={boundary} />
    </Protected>
  );
}

function StockLocationWorkspace({ boundary }: { boundary: string }) {
  const { accessToken, profile } = useSession();
  const { locale } = useLocale();
  const t = stockLocationMessages[locale];
  const client = useQueryClient();
  const companyId = profile?.session.context.company_id;
  const permissions = profile?.permissions ?? [];
  const context = { accessToken: accessToken!, companyId: companyId! };
  const ready = Boolean(accessToken && companyId && permissions.includes(P.read));
  const [showInactive, setShowInactive] = useState(false);
  const path = `/api/v1/stock-locations?limit=100${showInactive ? '' : '&active=true'}`;
  const locations = useQuery({
    queryKey: ['stock-locations', boundary, path],
    enabled: ready,
    retry: false,
    queryFn: () => apiRequest<StockLocationRecord[]>(path, context),
  });
  const canReadWarehouses = permissions.includes('admin.warehouse.read');
  const warehouses = useQuery({
    queryKey: ['stock-location-warehouses', boundary],
    enabled: ready && canReadWarehouses,
    retry: false,
    queryFn: () => apiRequest<WarehouseOption[]>('/api/v1/warehouses?page_size=100', context),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ['stock-locations', boundary] });
  const rows = locations.data?.data ?? [];
  const activeWarehouses = (warehouses.data?.data ?? []).filter((w) => w.active);
  const groups = new Map<string, { label: string; rows: StockLocationRecord[] }>();
  for (const w of activeWarehouses) groups.set(w.id, { label: `${w.code} — ${w.name}`, rows: [] });
  for (const row of rows) {
    const group = groups.get(row.warehouse_id) ?? {
      label: `${row.warehouse_code} — ${row.warehouse_name} (${row.branch_name})`,
      rows: [],
    };
    group.rows.push(row);
    groups.set(row.warehouse_id, group);
  }

  return (
    <PageShell eyebrow={t.eyebrow} title={t.title}>
      <div className="stack">
        <PageHelp>{t.intro}</PageHelp>
        {permissions.includes(P.create) ? (
          canReadWarehouses && activeWarehouses.length ? (
            <CreateLocationForm warehouses={activeWarehouses} t={t} onCreated={refresh} />
          ) : canReadWarehouses ? null : (
            <p className="muted">{t.noWarehouse}</p>
          )
        ) : null}
        <section className="stack" aria-busy={locations.isFetching}>
          <label className="inline-check">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
            />{' '}
            {t.showInactive}
          </label>
          {locations.isPending && ready ? <p className="muted">{t.loading}</p> : null}
          {locations.isError ? (
            <div role="alert" className="notice notice-error">
              <p>{t.unavailable}</p>
              <IconButton
                icon="refresh"
                label={t.reload}
                onClick={() => void locations.refetch()}
              />
            </div>
          ) : null}
          {[...groups.entries()].map(([warehouseId, group]) => (
            <section key={warehouseId} className="card stack" aria-label={group.label}>
              <h2>{group.label}</h2>
              {group.rows.length ? (
                <ul className="location-list">
                  {group.rows.map((row) => (
                    <LocationRow
                      key={`${row.id}:${row.version_no}`}
                      row={row}
                      t={t}
                      canUpdate={permissions.includes(P.update)}
                      canDeactivate={permissions.includes(P.deactivate)}
                      onChanged={refresh}
                    />
                  ))}
                </ul>
              ) : (
                <p className="muted">{t.empty}</p>
              )}
            </section>
          ))}
        </section>
      </div>
    </PageShell>
  );
}

function CreateLocationForm({
  warehouses,
  t,
  onCreated,
}: {
  warehouses: WarehouseOption[];
  t: Messages;
  onCreated: () => Promise<void>;
}) {
  const { accessToken, profile } = useSession();
  const [draft, setDraft] = useState({ warehouse_id: '', code: '', name: '', sellable: true });
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' });
  const intent = useRef<{ key: string; body: typeof draft } | null>(null);
  async function submit() {
    if (outcome.kind === 'pending') return;
    const body = { ...draft, code: draft.code.trim(), name: draft.name.trim() };
    // Same intent → same key, so a retry after an unknown result cannot create twice.
    if (!intent.current || JSON.stringify(intent.current.body) !== JSON.stringify(body))
      intent.current = { key: crypto.randomUUID(), body };
    setOutcome({ kind: 'pending' });
    try {
      await createStockLocation(
        { accessToken: accessToken!, companyId: profile!.session.context.company_id },
        intent.current,
      );
      intent.current = null;
      setDraft({ warehouse_id: draft.warehouse_id, code: '', name: '', sellable: true });
      setOutcome({ kind: 'done' });
      void onCreated();
    } catch (error) {
      setOutcome(outcomeFor(error, t));
    }
  }
  return (
    <Fold title={t.newLocation}>
      <form
        aria-label={t.newLocation}
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="field">
          <label htmlFor="location-warehouse">{t.warehouse}</label>
          <select
            id="location-warehouse"
            required
            value={draft.warehouse_id}
            onChange={(e) => setDraft({ ...draft, warehouse_id: e.target.value })}
          >
            <option value="">{t.chooseWarehouse}</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} — {w.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="location-code">{t.code}</label>
          <input
            id="location-code"
            required
            maxLength={48}
            pattern="[A-Za-z0-9][A-Za-z0-9._\-]*"
            aria-describedby="location-code-hint"
            value={draft.code}
            onChange={(e) => setDraft({ ...draft, code: e.target.value.toUpperCase() })}
          />
          <small id="location-code-hint" className="tip-text">
            {t.codeHint}
          </small>
        </div>
        <div className="field">
          <label htmlFor="location-name">{t.name}</label>
          <input
            id="location-name"
            required
            maxLength={160}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </div>
        <label className="inline-check">
          <input
            type="checkbox"
            checked={draft.sellable}
            onChange={(e) => setDraft({ ...draft, sellable: e.target.checked })}
          />{' '}
          {t.sellable}
        </label>
        <div className="page-actions">
          <button type="submit" disabled={outcome.kind === 'pending'}>
            {t.create}
          </button>
        </div>
      </form>
      <Feedback outcome={outcome} success={t.created} />
    </Fold>
  );
}

function LocationRow({
  row,
  t,
  canUpdate,
  canDeactivate,
  onChanged,
}: {
  row: StockLocationRecord;
  t: Messages;
  canUpdate: boolean;
  canDeactivate: boolean;
  onChanged: () => Promise<void>;
}) {
  const { accessToken, profile } = useSession();
  const context = { accessToken: accessToken!, companyId: profile!.session.context.company_id };
  const [draft, setDraft] = useState({ name: row.name, sellable: row.sellable });
  const [confirming, setConfirming] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' });
  const [success, setSuccess] = useState<string>(t.saved);
  const updateKey = useRef<{ key: string; body: string } | null>(null);
  const deactivateKey = useRef(crypto.randomUUID());
  const changed = draft.name.trim() !== row.name || draft.sellable !== row.sellable;
  const editable = canUpdate && row.active;
  async function save() {
    const body = { name: draft.name.trim(), sellable: draft.sellable };
    const signature = JSON.stringify(body);
    if (!updateKey.current || updateKey.current.body !== signature)
      updateKey.current = { key: crypto.randomUUID(), body: signature };
    setOutcome({ kind: 'pending' });
    try {
      await updateStockLocation(context, row.id, {
        key: updateKey.current.key,
        version: row.version_no,
        body,
      });
      setSuccess(t.saved);
      setOutcome({ kind: 'done' });
      void onChanged();
    } catch (error) {
      setOutcome(outcomeFor(error, t));
    }
  }
  async function deactivate() {
    setOutcome({ kind: 'pending' });
    try {
      await deactivateStockLocation(context, row.id, {
        key: deactivateKey.current,
        version: row.version_no,
      });
      setSuccess(t.deactivated);
      setOutcome({ kind: 'done' });
      setConfirming(false);
      void onChanged();
    } catch (error) {
      setConfirming(false);
      setOutcome(outcomeFor(error, t));
    }
  }
  return (
    <li className="location-row stack">
      <div className="location-head">
        <strong>{row.code}</strong>
        <span className="status-badge">{row.active ? t.active : t.inactive}</span>
        <span className="muted">{row.sellable ? t.sellableYes : t.sellableNo}</span>
      </div>
      {editable ? (
        <form
          aria-label={`${t.save} ${row.code}`}
          className="filter-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="field">
            <label htmlFor={`location-name-${row.id}`}>{t.name}</label>
            <input
              id={`location-name-${row.id}`}
              required
              maxLength={160}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </div>
          <label className="inline-check">
            <input
              type="checkbox"
              checked={draft.sellable}
              onChange={(e) => setDraft({ ...draft, sellable: e.target.checked })}
            />{' '}
            {t.sellable}
          </label>
          <div className="filter-actions">
            <button
              type="submit"
              className="secondary"
              disabled={!changed || outcome.kind === 'pending'}
            >
              {t.save}
            </button>
            {canDeactivate && !confirming ? (
              <button
                type="button"
                className="danger"
                disabled={outcome.kind === 'pending'}
                onClick={() => setConfirming(true)}
              >
                {t.deactivate}
              </button>
            ) : null}
          </div>
        </form>
      ) : (
        <p>{row.name}</p>
      )}
      {!editable && canDeactivate && row.active && !confirming ? (
        <div className="filter-actions">
          <button type="button" className="danger" onClick={() => setConfirming(true)}>
            {t.deactivate}
          </button>
        </div>
      ) : null}
      {confirming ? (
        <div className="filter-actions" role="group" aria-label={`${t.deactivate} ${row.code}`}>
          <button
            type="button"
            className="danger"
            disabled={outcome.kind === 'pending'}
            onClick={() => void deactivate()}
          >
            {t.confirmDeactivate}
          </button>
          <button type="button" className="secondary" onClick={() => setConfirming(false)}>
            {t.cancel}
          </button>
        </div>
      ) : null}
      <Feedback outcome={outcome} success={success} />
    </li>
  );
}
