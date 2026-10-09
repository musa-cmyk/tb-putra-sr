'use client';
import { useState } from 'react';
import { purchasingText, type PurchasingRow } from './purchasing-api';
export function SupplierContacts({
  rows,
  permissions,
  pending,
  onSave,
  onDeactivate,
}: {
  rows: PurchasingRow[];
  permissions: string[];
  pending: boolean;
  onSave: (body: Record<string, unknown>, row?: PurchasingRow) => void;
  onDeactivate: (row: PurchasingRow) => void;
}) {
  const [selected, setSelected] = useState<PurchasingRow>();
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [primary, setPrimary] = useState(false);
  const canCreate = permissions.includes('master.supplier_contact.create'),
    canUpdate = permissions.includes('master.supplier_contact.update'),
    canDeactivate = permissions.includes('master.supplier_contact.deactivate');
  function edit(row?: PurchasingRow) {
    setSelected(row);
    setEditing(true);
    setValues(
      Object.fromEntries(
        ['name', 'role_title', 'phone', 'email'].map((key) => [
          key,
          purchasingText(row?.[key] ?? ''),
        ]),
      ),
    );
    setPrimary(Boolean(row?.is_primary));
  }
  return (
    <section className="card">
      <h2>Kontak pemasok</h2>
      {!rows.length ? <p>Belum ada kontak pemasok.</p> : null}
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            {row.name} {row.is_primary ? '· Utama' : ''} {row.active === false ? '· Nonaktif' : ''}
            <p>
              {purchasingText(row.role_title ?? '—')} · {purchasingText(row.phone ?? '—')} ·{' '}
              {purchasingText(row.email ?? '—')}
            </p>
            {canUpdate ? (
              <button disabled={pending} onClick={() => edit(row)}>
                Edit kontak
              </button>
            ) : null}
            {canDeactivate && row.active !== false ? (
              <button disabled={pending} onClick={() => onDeactivate(row)}>
                Nonaktifkan kontak
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {canCreate ? (
        <button disabled={pending} onClick={() => edit()}>
          Tambah kontak
        </button>
      ) : null}
      {editing && (selected ? canUpdate : canCreate) ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSave(
              {
                name: values.name,
                role_title: values.role_title || null,
                phone: values.phone || null,
                email: values.email || null,
                is_primary: primary,
              },
              selected,
            );
          }}
        >
          <fieldset disabled={pending}>
            <legend>{selected ? 'Edit kontak' : 'Kontak baru'}</legend>
            {[
              ['name', 'Nama kontak'],
              ['role_title', 'Jabatan'],
              ['phone', 'Telepon kontak'],
              ['email', 'Email kontak'],
            ].map(([key, label]) => (
              <label key={key} className="field">
                {label}
                <input
                  required={key === 'name'}
                  type={key === 'email' ? 'email' : 'text'}
                  value={values[key!] ?? ''}
                  onChange={(event) =>
                    setValues((previous) => ({ ...previous, [key!]: event.target.value }))
                  }
                />
              </label>
            ))}
            <label>
              <input
                type="checkbox"
                checked={primary}
                onChange={(event) => setPrimary(event.target.checked)}
              />
              Kontak utama
            </label>
            <button type="submit">Simpan kontak</button>
            <button type="button" className="secondary" onClick={() => setEditing(false)}>
              Batal
            </button>
          </fieldset>
        </form>
      ) : null}
    </section>
  );
}
