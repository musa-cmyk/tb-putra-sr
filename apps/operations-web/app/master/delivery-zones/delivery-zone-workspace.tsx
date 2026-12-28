'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { Fold, IconButton, PageHelp } from '../../components/tidy';

// ZONE-01 (Owner 2026-12-07, provisional): the Owner sets each zone once - name, the villages or
// districts it covers, and one fee. The cashier picks the zone on a delivery sale and the fee is
// filled in. Zones are switched off, never deleted, so old sales keep their fee.
export type DeliveryZone = {
  id: string;
  name: string;
  areas: string;
  fee: string;
  active: boolean;
  version_no: number;
};
type Draft = { name: string; areas: string; fee: string; active: boolean };
const empty: Draft = { name: '', areas: '', fee: '', active: true };

const text = {
  'id-ID': {
    intro:
      'Atur zona sekali: nama, desa/kecamatan yang masuk zona, dan tarifnya. Di kasir, ongkir terisi otomatis dari zona yang dipilih. Menaikkan ongkir boleh; menurunkan di bawah tarif zona perlu Pemeriksa.',
    add: 'Tambah zona',
    name: 'Nama zona',
    areas: 'Desa/kecamatan (pisahkan dengan koma)',
    fee: 'Tarif (Rp)',
    active: 'Aktif (bisa dipilih di kasir)',
    save: 'Simpan zona',
    edit: 'Ubah',
    cancel: 'Batal',
    off: 'Nonaktif',
    empty: 'Belum ada zona. Tambahkan zona pertama di atas.',
    saved: (n: string) => `Zona ${n} tersimpan.`,
    unknown: 'Belum bisa disimpan. Coba lagi; data yang sama tidak tersimpan dua kali.',
  },
  'en-US': {
    intro:
      'Set each zone once: name, the villages/districts it covers, and its fee. At the counter the fee is filled in from the chosen zone. Raising the fee is allowed; going below the zone fee needs the Checker.',
    add: 'Add zone',
    name: 'Zone name',
    areas: 'Villages/districts (comma separated)',
    fee: 'Fee (Rp)',
    active: 'Active (can be chosen at the counter)',
    save: 'Save zone',
    edit: 'Edit',
    cancel: 'Cancel',
    off: 'Inactive',
    empty: 'No zones yet. Add the first zone above.',
    saved: (n: string) => `Zone ${n} saved.`,
    unknown: 'Could not save. Try again; the same data is not saved twice.',
  },
} as const;

export function DeliveryZoneWorkspace() {
  const { profile, accessToken } = useSession();
  const { locale } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const client = useQueryClient();
  const context = {
    ...(accessToken ? { accessToken } : {}),
    ...(profile ? { companyId: profile.session.context.company_id } : {}),
  };
  const canManage = profile?.permissions.includes('master.delivery_zone.manage') ?? false;
  const zones = useQuery({
    queryKey: ['delivery-zones', 'all', profile?.session.context.company_id],
    queryFn: async () =>
      (await apiRequest<DeliveryZone[]>('/api/v1/delivery-zones?include_inactive=true', context))
        .data,
  });
  const [editing, setEditing] = useState<DeliveryZone | null>(null);
  const [draft, setDraft] = useState<Draft>(empty);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const key = useRef<{ sig: string; key: string } | null>(null);
  const rupiah = (v: string) =>
    'Rp ' + new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Number(v));
  const ready = draft.name.trim().length > 0 && /^\d{1,10}$/u.test(draft.fee);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    const body = {
      name: draft.name.trim(),
      areas: draft.areas.trim(),
      fee: draft.fee.replace(/^0+(?=\d)/u, ''),
      active: draft.active,
      ...(editing ? { expected_version: editing.version_no } : {}),
    };
    const sig = JSON.stringify([editing?.id ?? null, body]);
    if (key.current?.sig !== sig) key.current = { sig, key: crypto.randomUUID() };
    setBusy(true);
    setMessage(null);
    try {
      const saved = (
        await apiRequest<DeliveryZone>(
          editing
            ? `/api/v1/delivery-zones/${encodeURIComponent(editing.id)}`
            : '/api/v1/delivery-zones',
          { ...context, method: editing ? 'PATCH' : 'POST', idempotencyKey: key.current.key, body },
        )
      ).data;
      key.current = null;
      setEditing(null);
      setDraft(empty);
      setMessage({ kind: 'success', text: t.saved(saved.name) });
      void client.invalidateQueries({ queryKey: ['delivery-zones'] });
    } catch (e) {
      if (e instanceof ApiError && (e.status ?? 500) < 500) key.current = null;
      setMessage({ kind: 'error', text: e instanceof ApiError ? e.message : t.unknown });
    } finally {
      setBusy(false);
    }
  }

  const list = zones.data ?? [];
  return (
    <div className="stack">
      <PageHelp>{t.intro}</PageHelp>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {canManage ? (
        <Fold
          key={editing?.id ?? 'new'}
          title={editing ? `${t.edit}: ${editing.name}` : t.add}
          open={Boolean(editing)}
        >
          <form
            className="form-grid"
            onSubmit={(e) => void save(e)}
            aria-label={editing ? t.edit : t.add}
          >
            <div className="field">
              <label htmlFor="zone-name">{t.name}</label>
              <input
                id="zone-name"
                maxLength={80}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="zone-areas">{t.areas}</label>
              <textarea
                id="zone-areas"
                maxLength={1000}
                value={draft.areas}
                onChange={(e) => setDraft({ ...draft, areas: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="zone-fee">{t.fee}</label>
              <input
                id="zone-fee"
                inputMode="numeric"
                maxLength={10}
                value={draft.fee}
                onChange={(e) => setDraft({ ...draft, fee: e.target.value.replace(/\D/gu, '') })}
              />
            </div>
            <label>
              <input
                type="checkbox"
                checked={draft.active}
                onChange={(e) => setDraft({ ...draft, active: e.target.checked })}
              />{' '}
              {t.active}
            </label>
            <div className="page-actions">
              <Button type="submit" disabled={busy || !ready}>
                {t.save}
              </Button>
              {editing ? (
                <Button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setEditing(null);
                    setDraft(empty);
                  }}
                >
                  {t.cancel}
                </Button>
              ) : null}
            </div>
          </form>
        </Fold>
      ) : null}
      {list.length ? (
        <ul className="row-list" aria-label={locale === 'en-US' ? 'Zones' : 'Daftar zona'}>
          {list.map((zone) => (
            <li key={zone.id}>
              <strong>{zone.name}</strong>
              <span className="muted">
                {zone.areas}
                {zone.active ? '' : ` · ${t.off}`}
              </span>
              <span className="num">{rupiah(zone.fee)}</span>
              {canManage ? (
                <IconButton
                  icon="edit"
                  label={`${t.edit} ${zone.name}`}
                  onClick={() => {
                    setEditing(zone);
                    setDraft({
                      name: zone.name,
                      areas: zone.areas,
                      fee: zone.fee.replace(/\.00$/u, ''),
                      active: zone.active,
                    });
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : zones.isSuccess ? (
        <p>{t.empty}</p>
      ) : null}
    </div>
  );
}
