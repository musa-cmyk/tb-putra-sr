'use client';

import { Button, Notice } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../lib/api';
import type { Locale } from '../lib/i18n';
import { useSession } from '../providers';

// DLV-05/06/07: the warehouse assigns the driver, marks the surat jalan ready to load, then
// dispatches it. Dispatch is when stock leaves the warehouse (to "dalam perjalanan"); each button
// appears only for those allowed and only in the status where the server accepts it.
export type DispatchState = {
  id: string;
  status: string;
  version_no: number;
  assignment: {
    driver_employee_id: string;
    driver_name: string;
    vehicle_reference: string | null;
  } | null;
  dispatched_at: string | null;
  drivers: { id: string; name: string }[];
};

const text = {
  'id-ID': {
    title: 'Langkah pengiriman',
    driver: 'Sopir',
    noDriver: 'Belum ada sopir.',
    vehicle: 'Kendaraan',
    pickDriver: 'Pilih sopir',
    vehicleField: 'Nomor kendaraan (boleh kosong)',
    assign: 'Tugaskan sopir',
    reassign: 'Ganti sopir',
    noDrivers: 'Belum ada karyawan aktif di cabang ini. Tambahkan karyawan dulu.',
    ready: 'Tandai siap dimuat',
    readyHint: 'Tekan setelah barang selesai disiapkan dan dikemas.',
    dispatch: 'Berangkatkan',
    dispatchHint:
      'Saat berangkat, stok surat jalan ini keluar dari gudang menjadi "dalam perjalanan".',
    needDriver: 'Tugaskan sopir dulu sebelum berangkat.',
    left: (at: string) => `Berangkat ${at}.`,
    unknown: 'Belum bisa diproses. Muat ulang lalu coba lagi.',
  },
  'en-US': {
    title: 'Delivery steps',
    driver: 'Driver',
    noDriver: 'No driver yet.',
    vehicle: 'Vehicle',
    pickDriver: 'Choose driver',
    vehicleField: 'Vehicle number (optional)',
    assign: 'Assign driver',
    reassign: 'Change driver',
    noDrivers: 'No active employees in this branch yet. Add an employee first.',
    ready: 'Mark ready to load',
    readyHint: 'Press when the goods are picked and packed.',
    dispatch: 'Dispatch',
    dispatchHint: 'On dispatch, this delivery note’s stock leaves the warehouse as "in transit".',
    needDriver: 'Assign a driver before dispatch.',
    left: (at: string) => `Dispatched ${at}.`,
    unknown: 'Could not be processed. Reload and try again.',
  },
} as const;

export function DeliveryDispatchSteps({
  doc,
  locale,
  formatDateTime,
  onDone,
}: {
  doc: DispatchState;
  locale: Locale;
  formatDateTime: (iso: string, style: 'medium') => string;
  onDone: () => void;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const can = (p: string) => Boolean(profile?.permissions.includes(p));
  const [driver, setDriver] = useState(doc.assignment?.driver_employee_id ?? '');
  const [vehicle, setVehicle] = useState(doc.assignment?.vehicle_reference ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // One key per action and version; a retry after an uncertain result reuses it.
  const intent = useRef<{ action: string; version: number; key: string } | null>(null);
  const beforeLeaving = ['WAITING', 'PREPARING', 'READY'].includes(doc.status);
  if (doc.status === 'CANCELLED') return null;

  async function run(action: 'assign' | 'ready' | 'dispatch', body: Record<string, unknown>) {
    if (busy || !accessToken || !companyId) return;
    if (
      !intent.current ||
      intent.current.action !== action ||
      intent.current.version !== doc.version_no
    )
      intent.current = { action, version: doc.version_no, key: crypto.randomUUID() };
    setBusy(true);
    setProblem('');
    try {
      await apiRequest(`/api/v1/delivery-orders/${encodeURIComponent(doc.id)}/${action}`, {
        method: 'POST',
        accessToken,
        companyId,
        idempotencyKey: intent.current.key,
        body: { expected_version: doc.version_no, ...body },
      });
      intent.current = null;
      onDone();
    } catch (e) {
      if (e instanceof ApiError && (e.status ?? 500) < 500) intent.current = null;
      setProblem(e instanceof ApiError ? e.message : t.unknown);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="stack" aria-label={t.title}>
      <h2>{t.title}</h2>
      <dl className="master-definition-grid">
        <div>
          <dt>{t.driver}</dt>
          <dd>{doc.assignment ? doc.assignment.driver_name : t.noDriver}</dd>
        </div>
        {doc.assignment?.vehicle_reference ? (
          <div>
            <dt>{t.vehicle}</dt>
            <dd>{doc.assignment.vehicle_reference}</dd>
          </div>
        ) : null}
      </dl>
      {doc.dispatched_at ? <p>{t.left(formatDateTime(doc.dispatched_at, 'medium'))}</p> : null}
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      {beforeLeaving && can('delivery.assign') ? (
        doc.drivers.length ? (
          <fieldset className="form-grid" disabled={busy} aria-busy={busy}>
            <legend>{doc.assignment ? t.reassign : t.assign}</legend>
            <label className="field">
              <span>{t.pickDriver}</span>
              <select value={driver} onChange={(e) => setDriver(e.target.value)}>
                <option value="">—</option>
                {doc.drivers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t.vehicleField}</span>
              <input maxLength={96} value={vehicle} onChange={(e) => setVehicle(e.target.value)} />
            </label>
            <Button
              disabled={!driver}
              onClick={() =>
                void run('assign', {
                  driver_employee_id: driver,
                  vehicle_reference: vehicle.trim() || null,
                })
              }
            >
              {doc.assignment ? t.reassign : t.assign}
            </Button>
          </fieldset>
        ) : (
          <Notice>{t.noDrivers}</Notice>
        )
      ) : null}
      {['WAITING', 'PREPARING'].includes(doc.status) && can('delivery.prepare') ? (
        <div>
          <p className="muted">{t.readyHint}</p>
          <Button disabled={busy} onClick={() => void run('ready', {})}>
            {t.ready}
          </Button>
        </div>
      ) : null}
      {doc.status === 'READY' && can('delivery.dispatch') ? (
        <div>
          <p>{doc.assignment ? t.dispatchHint : t.needDriver}</p>
          <Button disabled={busy || !doc.assignment} onClick={() => void run('dispatch', {})}>
            {t.dispatch}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
