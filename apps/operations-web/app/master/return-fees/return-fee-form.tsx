'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import { useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { PageHelp } from '../../components/tidy';

// FEE-01 (Owner 2026-12-07, provisional): the restocking fee taken from a sales return, by the
// condition the goods come back in. 0% = no fee. The settle screen shows the fee before saving.
type Settings = { sellable_pct: string; damaged_pct: string; version_no: number | null };
const text = {
  'id-ID': {
    intro:
      'Saat retur diselesaikan, toko menahan persen ini dari nilai barang yang dikembalikan. Isi 0 bila tanpa biaya. Paling besar 50%.',
    sellable: 'Barang utuh / layak jual (%)',
    damaged: 'Barang rusak / kemasan terbuka (%)',
    save: 'Simpan biaya restocking',
    saved: 'Biaya restocking tersimpan. Berlaku untuk retur yang diselesaikan mulai sekarang.',
    readOnly: 'Hanya Pemilik yang bisa mengubah persen ini.',
    unknown: 'Belum bisa disimpan. Coba lagi; data yang sama tidak tersimpan dua kali.',
  },
  'en-US': {
    intro:
      'When a return is settled, the store keeps this percentage of the returned value. Use 0 for no fee. At most 50%.',
    sellable: 'Intact / sellable goods (%)',
    damaged: 'Damaged goods / opened packaging (%)',
    save: 'Save restocking fee',
    saved: 'Restocking fee saved. It applies to returns settled from now on.',
    readOnly: 'Only the Owner can change these percentages.',
    unknown: 'Could not save. Try again; the same data is not saved twice.',
  },
} as const;
const valid = (v: string) => /^\d{1,2}(?:\.\d{1,2})?$/u.test(v) && Number(v) <= 50;
const shown = (v: string) => String(Number(v));

export function ReturnFeeForm() {
  const { profile, accessToken } = useSession();
  const { locale } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const client = useQueryClient();
  const context = {
    ...(accessToken ? { accessToken } : {}),
    ...(profile ? { companyId: profile.session.context.company_id } : {}),
  };
  const canManage = profile?.permissions.includes('master.return_fee.manage') ?? false;
  const settings = useQuery({
    queryKey: ['return-fee-settings', profile?.session.context.company_id],
    queryFn: async () => (await apiRequest<Settings>('/api/v1/return-fee-settings', context)).data,
  });
  const [sellable, setSellable] = useState('');
  const [damaged, setDamaged] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const key = useRef<{ sig: string; key: string } | null>(null);
  useEffect(() => {
    if (!settings.data) return;
    setSellable(shown(settings.data.sellable_pct));
    setDamaged(shown(settings.data.damaged_pct));
  }, [settings.data]);
  if (!settings.data) return null;
  const ready = valid(sellable) && valid(damaged);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || busy || !settings.data) return;
    const body = {
      sellable_pct: sellable,
      damaged_pct: damaged,
      expected_version: settings.data.version_no,
    };
    const sig = JSON.stringify(body);
    if (key.current?.sig !== sig) key.current = { sig, key: crypto.randomUUID() };
    setBusy(true);
    setMessage(null);
    try {
      await apiRequest<Settings>('/api/v1/return-fee-settings', {
        ...context,
        method: 'PUT',
        idempotencyKey: key.current.key,
        body,
      });
      key.current = null;
      setMessage({ kind: 'success', text: t.saved });
      void client.invalidateQueries({ queryKey: ['return-fee-settings'] });
    } catch (e) {
      if (e instanceof ApiError && (e.status ?? 500) < 500) key.current = null;
      setMessage({ kind: 'error', text: e instanceof ApiError ? e.message : t.unknown });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={(e) => void save(e)}>
      <PageHelp>{t.intro}</PageHelp>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      <fieldset disabled={!canManage || busy} className="form-grid">
        <div className="field">
          <label htmlFor="fee-sellable">{t.sellable}</label>
          <input
            id="fee-sellable"
            inputMode="decimal"
            maxLength={5}
            value={sellable}
            onChange={(e) => setSellable(e.target.value.trim())}
          />
        </div>
        <div className="field">
          <label htmlFor="fee-damaged">{t.damaged}</label>
          <input
            id="fee-damaged"
            inputMode="decimal"
            maxLength={5}
            value={damaged}
            onChange={(e) => setDamaged(e.target.value.trim())}
          />
        </div>
      </fieldset>
      {canManage ? (
        <div className="page-actions">
          <Button type="submit" disabled={busy || !ready}>
            {t.save}
          </Button>
        </div>
      ) : (
        <p>{t.readOnly}</p>
      )}
    </form>
  );
}
